import { describe, expect, it, vi } from 'vitest';
import {
  BASE_DEFAULTS,
  BASE_ERRORS,
  BASE_SYS_KEYS,
  baseCheckAndIncrementWriteCircuit,
  baseCreateOrUpdateTenant,
  baseGetAuditPendingFolder,
} from '../../../src/base';
import { CORE_ERRORS, createGasApp } from '../../../src/core';
import type { CoreAlertEvent } from '../../../src/types';
import { installGasMockEnv } from '../../helpers/gas-mock';

const TEST_CLIENT_ID = 'svc-test-client.apps.googleusercontent.com';

function createServiceTestEnv() {
  const env = installGasMockEnv();
  env.setEffectiveUserEmail('owner@example.com');
  env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = TEST_CLIENT_ID;
  env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'backup@example.com';

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const tokens: Record<string, Record<string, unknown>> = {
    'tok-owner': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-owner',
      email: 'owner@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-member': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-member',
      email: 'alice@example.com',
      email_verified: true,
      exp: futureExp,
    },
  };
  env.setFetchHandler((url) => {
    const m = url.match(/id_token=([^&]+)/);
    const tok = m ? decodeURIComponent(m[1]) : '';
    return tokens[tok]
      ? { code: 200, text: JSON.stringify(tokens[tok]) }
      : { code: 400, text: '{}' };
  });

  const onDailyMaintenance = vi.fn();
  const onWeeklyBackup = vi.fn();
  const app = createGasApp({ hooks: { onDailyMaintenance, onWeeklyBackup } });
  const initRes = app.initOrVerifySystem();
  expect(initRes.triggersRegistered).toEqual(['runDailyMaintenanceJob', 'runWeeklyBackupJob']);

  const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
  const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';
  const unlock = app.dispatch({
    action: 'auth.unlockRecovery',
    auth: { idToken: 'tok-owner', deviceId: 'dev-o' },
    payload: { recoveryCode, stableFingerprintHash: 'fp-o' },
  }).data as { deviceId: string; deviceToken: string };

  const ownerAuth = {
    idToken: 'tok-owner',
    deviceId: unlock.deviceId,
    deviceToken: unlock.deviceToken,
    stableFingerprintHash: 'fp-o',
  };

  app.dispatch({
    action: 'authz.whitelist.upsert',
    auth: ownerAuth,
    payload: { email: 'alice@example.com', role: 'MEMBER', status: 'ACTIVE' },
  });

  return { env, app, ownerAuth, memberAuth: { idToken: 'tok-member' }, onDailyMaintenance, onWeeklyBackup };
}

describe('core services (views, bundle, history, sheet-sync, export, scheduler)', () => {
  it('Bundle Read 分區權限隔離、多語系投影與 Member personalScoped 隔離', () => {
    const { app, ownerAuth, memberAuth } = createServiceTestEnv();

    app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: {
        zone: 'public',
        fileName: 'home.json',
        data: { title: '首頁', 'title--en': 'Home' },
      },
    });
    app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: {
        zone: 'member',
        fileName: 'records.json',
        data: [
          { email: 'alice@example.com', note: 'Alice Only' },
          { email: 'bob@example.com', note: 'Bob Secret' },
        ],
      },
    });
    app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'secret.json', data: { internal: 1 } },
    });

    // GUEST 批次讀取：public 成功展開英文、member 與 data 獨立標記越權不中斷整批
    const guestBundle = app.dispatch({
      action: 'ssot.readBundle',
      lang: 'en',
      payload: {
        items: [
          { key: 'home', zone: 'public', fileName: 'home.json' },
          { key: 'memberRec', zone: 'member', fileName: 'records.json' },
          { key: 'dataRec', zone: 'data', fileName: 'secret.json' },
        ],
      },
    });
    expect(guestBundle.ok).toBe(true);
    const bData = guestBundle.data as Record<string, { ok: boolean; code?: string; data: unknown }>;
    expect(bData.home.ok).toBe(true);
    expect((bData.home.data as { title: string }).title).toBe('Home');
    expect(bData.memberRec.ok).toBe(false);
    expect(bData.memberRec.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);
    expect(bData.dataRec.ok).toBe(false);

    // MEMBER personalScoped 只看得到本人資料
    const personal = app.dispatch({
      action: 'view.member',
      auth: memberAuth,
      payload: { fileName: 'records.json', personalScoped: true },
    });
    expect(personal.ok).toBe(true);
    expect(personal.data).toEqual([{ email: 'alice@example.com', note: 'Alice Only' }]);
  });

  it('來賓通行碼建立、兌換與每小時錯誤 10 次速率限制', () => {
    const { app, ownerAuth } = createServiceTestEnv();

    app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'member', fileName: 'event-guide.json', data: { venue: 'Taipei 101' } },
    });

    const created = app.dispatch({
      action: 'view.guestPass.create',
      auth: ownerAuth,
      payload: { targetFile: 'event-guide.json', label: 'Annual Event', ttlHours: 4 },
    });
    expect(created.ok).toBe(true);
    const passCode = (created.data as { passCode: string }).passCode;

    const redeemed = app.dispatch({
      action: 'view.guestPass.redeem',
      payload: { passCode },
    });
    expect(redeemed.ok).toBe(true);
    expect((redeemed.data as { content: { venue: string } }).content.venue).toBe('Taipei 101');

    // 錯誤嘗試滿 10 次應觸發 ERR_CORE_RATE_LIMIT
    for (let i = 0; i < BASE_DEFAULTS.GUEST_PASS_MAX_ATTEMPTS_PER_HOUR; i++) {
      const fail = app.dispatch({ action: 'view.guestPass.redeem', payload: { passCode: 'WRONG999' } });
      expect(fail.ok).toBe(false);
      expect(fail.code).toBe(CORE_ERRORS.ERR_CORE_GUEST_PASS_INVALID);
    }
    const rateLimited = app.dispatch({ action: 'view.guestPass.redeem', payload: { passCode } });
    expect(rateLimited.ok).toBe(false);
    expect(rateLimited.code).toBe(CORE_ERRORS.ERR_CORE_RATE_LIMIT);
  });

  it('歷史快照還原、軟刪除、兩段式冪等試算表匯入、策略脫敏匯出與排程編排', () => {
    const { app, ownerAuth, onDailyMaintenance, onWeeklyBackup } = createServiceTestEnv();

    // 1. 寫入兩版並還原第一版
    const w1 = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'doc.json', data: { rev: 1 } },
    });
    const w2 = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: {
        zone: 'data',
        fileName: 'doc.json',
        data: { rev: 2 },
        expectedLastUpdated: (w1.data as { lastUpdated: string }).lastUpdated,
      },
    });
    expect(w2.ok).toBe(true);

    const snaps = app.dispatch({
      action: 'history.list',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'doc.json' },
    }).data as Array<{ snapshotName: string }>;
    expect(snaps.length).toBe(1);

    const restored = app.dispatch({
      action: 'history.restore',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'doc.json', snapshotName: snaps[0].snapshotName },
    });
    expect(restored.ok).toBe(true);

    const afterRestore = app.dispatch({
      action: 'ssot.readBundle',
      auth: ownerAuth,
      payload: { items: [{ key: 'doc', zone: 'data', fileName: 'doc.json' }] },
    }).data as Record<string, { data: { rev: number } }>;
    expect(afterRestore.doc.data.rev).toBe(1);

    // 2. 兩段式冪等試算表匯入
    const ss = SpreadsheetApp.create('external-form');
    const sheet = ss.insertSheet('Signups');
    sheet.getRange(1, 1, 4, 3).setValues([
      ['orderNo', 'name', 'phone'],
      ['S-01', '王小明', '0912345678'],
      ['S-02', '', '0922222222'], // 缺 name 應標為 invalid
      ['S-01', '重複單', '0912345678'], // 同批重複應跳過
    ]);

    const preview = app.dispatch({
      action: 'sheet.preview',
      auth: ownerAuth,
      payload: {
        spreadsheetId: ss.getId(),
        sheetName: 'Signups',
        idempotencyField: 'orderNo',
        requiredFields: ['orderNo', 'name'],
      },
    });
    expect(preview.ok).toBe(true);
    const pData = preview.data as { validRows: number; skippedDuplicateRows: number; invalidRows: unknown[] };
    expect(pData.validRows).toBe(1);
    expect(pData.skippedDuplicateRows).toBe(1);
    expect(pData.invalidRows.length).toBe(1);

    const commit1 = app.dispatch({
      action: 'sheet.commit',
      auth: ownerAuth,
      payload: {
        spreadsheetId: ss.getId(),
        sheetName: 'Signups',
        idempotencyField: 'orderNo',
        requiredFields: ['orderNo', 'name'],
        targetFileName: 'signups.json',
      },
    });
    expect(commit1.ok).toBe(true);
    expect((commit1.data as { committedCount: number }).committedCount).toBe(1);

    // 二次重跑應因冪等帳本全部跳過（0 筆寫入）
    const commit2 = app.dispatch({
      action: 'sheet.commit',
      auth: ownerAuth,
      payload: {
        spreadsheetId: ss.getId(),
        sheetName: 'Signups',
        idempotencyField: 'orderNo',
        requiredFields: ['orderNo', 'name'],
        targetFileName: 'signups.json',
      },
    });
    expect((commit2.data as { committedCount: number }).committedCount).toBe(0);
    expect((commit2.data as { skippedDuplicateCount: number }).skippedDuplicateCount).toBe(2);

    // 3. Strategy 脫敏匯出（CSV 防公式注入）
    const exported = app.dispatch({
      action: 'export.records',
      auth: ownerAuth,
      payload: {
        format: 'csv',
        maskFields: ['phone'],
        records: [{ name: '=EVIL()', phone: '0912345678' }],
      },
    });
    expect(exported.ok).toBe(true);
    const csv = (exported.data as { content: string }).content;
    expect(csv).toContain(`'=EVIL()`);
    expect(csv).toContain('09***8');

    // 4. 每日巡檢排程與每週備份排程編排（含下游業務鉤子與 dirtyFlag 清除）
    const dailyReport = app.runDailyMaintenanceJob();
    expect(dailyReport.flushedAuditRows).toBeGreaterThan(0);
    expect(onDailyMaintenance).toHaveBeenCalledWith('default');

    const weeklyRes = app.runWeeklyBackupJob(true);
    expect(weeklyRes.ok).toBe(true);
    expect(weeklyRes.clearedDirtySites).toContain('default');
    expect(onWeeklyBackup).toHaveBeenCalledTimes(1);

    // 清除 dirtyFlag 後再次執行 onlyIfDirty 應自動跳過
    const weeklyClean = app.runWeeklyBackupJob(true);
    expect(weeklyClean.ok).toBe(true);
    expect(weeklyClean.skippedClean).toBe(true);

    // 5. 查詢指標與冷熱合併稽核日誌
    const summary = app.dispatch({ action: 'analytics.summary', auth: ownerAuth });
    expect(summary.ok).toBe(true);
    expect((summary.data as { counters: Record<string, number> }).counters['api.requests']).toBeGreaterThan(0);

    const audits = app.dispatch({ action: 'audit.list', auth: ownerAuth, payload: { limit: 10 } });
    expect(audits.ok).toBe(true);
    expect((audits.data as unknown[]).length).toBeGreaterThan(0);

    // 6. 整檔軟刪除
    const delRes = app.dispatch({
      action: 'ssot.softDelete',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'doc.json' },
    });
    expect(delRes.ok).toBe(true);
  });

  it('view.member personalScoped 遇非陣列／非 byEmail 物件必 Fail-Closed，ssot.readBundle 單項非法檔名應隔離不中斷整批', () => {
    const { app, ownerAuth, memberAuth } = createServiceTestEnv();

    app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'public', fileName: 'ok.json', data: { ok: 1 } },
    });
    app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'member', fileName: 'unscoped-obj.json', data: { secret: 'other-members-data' } },
    });

    const personalFailClosed = app.dispatch({
      action: 'view.member',
      auth: memberAuth,
      payload: { fileName: 'unscoped-obj.json', personalScoped: true },
    });
    expect(personalFailClosed.ok).toBe(true);
    expect(personalFailClosed.data).toBeNull();

    const bundle = app.dispatch({
      action: 'ssot.readBundle',
      payload: {
        items: [
          { key: 'good', zone: 'public', fileName: 'ok.json' },
          { key: 'bad', zone: 'public', fileName: '../escape.json' },
        ],
      },
    });
    expect(bundle.ok).toBe(true);
    const bData = bundle.data as Record<string, { ok: boolean; data: unknown }>;
    expect(bData.good.ok).toBe(true);
    expect(bData.bad.ok).toBe(false);
  });

  it('sheet.preview 強制 idempotencyField 必填與列值驗證，scheduler 下游異常不中斷主排程，lock.forceOverride 與 JSON 匯出正常', () => {
    const env = installGasMockEnv();
    env.setEffectiveUserEmail('owner@example.com');
    env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = TEST_CLIENT_ID;
    env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'backup@example.com';

    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    env.setFetchHandler(() => ({
      code: 200,
      text: JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: TEST_CLIENT_ID,
        sub: 'sub-owner',
        email: 'owner@example.com',
        email_verified: true,
        exp: futureExp,
      }),
    }));

    const app = createGasApp({
      hooks: {
        onDailyMaintenance: () => {
          throw new Error('downstream daily crash');
        },
        onWeeklyBackup: () => {
          throw new Error('downstream weekly crash');
        },
      },
    });
    app.initOrVerifySystem();

    const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
    const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';
    const unlock = app.dispatch({
      action: 'auth.unlockRecovery',
      auth: { idToken: 'tok-owner', deviceId: 'dev-o' },
      payload: { recoveryCode, stableFingerprintHash: 'fp-o' },
    }).data as { deviceId: string; deviceToken: string };
    const ownerAuth = {
      idToken: 'tok-owner',
      deviceId: unlock.deviceId,
      deviceToken: unlock.deviceToken,
      stableFingerprintHash: 'fp-o',
    };

    // 1. sheet.preview 缺 idempotencyField 必拒絕；即使 requiredFields 未列 idempotencyField 亦強制攔截空鍵列
    const ss = SpreadsheetApp.create('idem-test');
    const sheet = ss.insertSheet('Rows');
    sheet.getRange(1, 1, 3, 2).setValues([
      ['code', 'name'],
      ['', 'Missing Key'],
      ['K-1', 'Valid Row'],
    ]);

    const missingFieldRes = app.dispatch({
      action: 'sheet.preview',
      auth: ownerAuth,
      payload: { spreadsheetId: ss.getId(), sheetName: 'Rows', idempotencyField: '' },
    });
    expect(missingFieldRes.ok).toBe(false);
    expect(missingFieldRes.code).toBe(CORE_ERRORS.ERR_CORE_INVALID_REQUEST);

    const previewRes = app.dispatch({
      action: 'sheet.preview',
      auth: ownerAuth,
      payload: { spreadsheetId: ss.getId(), sheetName: 'Rows', idempotencyField: 'code', requiredFields: ['name'] },
    });
    expect(previewRes.ok).toBe(true);
    const pData = previewRes.data as { validRows: number; invalidRows: unknown[] };
    expect(pData.validRows).toBe(1);
    expect(pData.invalidRows.length).toBe(1);

    // 2. JSON 格式脫敏匯出與強制接管鎖
    const jsonExport = app.dispatch({
      action: 'export.records',
      auth: ownerAuth,
      payload: { format: 'json', maskFields: ['phone'], records: [{ phone: '0912345678' }] },
    });
    expect(jsonExport.ok).toBe(true);
    expect((jsonExport.data as { content: string }).content).toContain('09***8');

    const forced = app.dispatch({
      action: 'lock.forceOverride',
      auth: ownerAuth,
      payload: { resourceKey: 'data/locked.json' },
    });
    expect(forced.ok).toBe(true);

    // 3. scheduler 下游鉤子拋錯不應中斷整體巡檢或備份，且會記錄於 issues
    const report = app.runDailyMaintenanceJob();
    expect(report.issues.some((i) => i.includes('下游每日維運失敗'))).toBe(true);

    const weekly = app.runWeeklyBackupJob(false);
    expect(weekly.ok).toBe(true);
  });

  it('可插拔異常告警 Hook (onAlert)：WAL 死信、每日巡檢異常、每週備份失敗與寫入熔斷皆觸發，且 Hook 拋錯絕不中斷主流程', () => {
    const env = installGasMockEnv();
    env.setMailQuota(1);
    env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = TEST_CLIENT_ID;
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    env.setFetchHandler((url) => {
      if (url.includes('tok-owner')) {
        return {
          code: 200,
          text: JSON.stringify({
            iss: 'https://accounts.google.com',
            aud: TEST_CLIENT_ID,
            sub: 'sub-owner',
            email: 'owner@example.com',
            email_verified: 'true',
            exp: String(futureExp),
          }),
        };
      }
      return { code: 400, text: '{}' };
    });

    const alerts: CoreAlertEvent[] = [];
    let throwInAlert = false;
    const app = createGasApp({
      hooks: {
        onAlert: (ev) => {
          alerts.push(ev);
          if (throwInAlert) {
            throw new Error('webhook timeout');
          }
        },
      },
    });

    app.initOrVerifySystem();
    baseCreateOrUpdateTenant('site', 'default', 'owner@example.com', 'ACTIVE');
    const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
    const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';
    const unlock = app.dispatch({
      action: 'auth.unlockRecovery',
      auth: { idToken: 'tok-owner', deviceId: 'dev-o' },
      payload: { recoveryCode, stableFingerprintHash: 'fp-o' },
    }).data as { deviceId: string; deviceToken: string };
    const ownerAuth = {
      idToken: 'tok-owner',
      deviceId: unlock.deviceId,
      deviceToken: unlock.deviceToken,
      stableFingerprintHash: 'fp-o',
    };

    // 1. 寫入全毀損 WAL 檔並執行每日巡檢（同時測試 onAlert 拋錯隔離）
    alerts.length = 0;
    const pendingFolder = baseGetAuditPendingFolder('site', 'default');
    pendingFolder.createFile('audit-pending-20261218-01-001.jsonl', '{corrupt-line\n', 'text/plain');

    throwInAlert = true;
    const report = app.runDailyMaintenanceJob();
    throwInAlert = false;

    expect(report.issues.length).toBeGreaterThan(0);
    expect(alerts.some((a) => a.code === 'ALERT_CORE_WAL_FLUSH_DEGRADED' && a.severity === 'ERROR')).toBe(true);
    expect(alerts.some((a) => a.code === 'ALERT_CORE_DAILY_HEALTH_DEGRADED')).toBe(true);

    // 2. 每週備份寄信失敗應觸發 ALERT_CORE_WEEKLY_BACKUP_FAILED
    alerts.length = 0;
    env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'backup@example.com';
    env.setMailQuota(50);
    env.setMailSendError(new Error('SMTP rejected'));
    const backupRes = app.runWeeklyBackupJob(false);
    env.setMailSendError(null);
    expect(backupRes.ok).toBe(false);
    expect(alerts.some((a) => a.code === 'ALERT_CORE_WEEKLY_BACKUP_FAILED' && a.severity === 'ERROR')).toBe(true);

    // 3. 寫入熔斷開啟應觸發 CRITICAL 告警並回傳 ERR_BASE_CIRCUIT_OPEN
    alerts.length = 0;
    for (let i = 0; i < BASE_DEFAULTS.HOURLY_WRITE_CIRCUIT_LIMIT; i++) {
      baseCheckAndIncrementWriteCircuit();
    }

    const blockedWrite = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'circuit.json', data: { x: 1 } },
    });
    expect(blockedWrite.ok).toBe(false);
    expect(blockedWrite.code).toBe(BASE_ERRORS.ERR_BASE_CIRCUIT_OPEN);
    expect(alerts.some((a) => a.code === BASE_ERRORS.ERR_BASE_CIRCUIT_OPEN && a.severity === 'CRITICAL')).toBe(true);
  });
});
