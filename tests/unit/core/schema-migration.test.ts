import { describe, expect, it, vi } from 'vitest';
import { BASE_ERRORS, BASE_SYS_KEYS, baseReadJson, baseWriteJson } from '../../../src/base';
import {
  CORE_DEFAULTS,
  CORE_ERRORS,
  coreCreateMigrationRegistry,
  coreMigrateSsotData,
  createGasApp,
} from '../../../src/core';
import type {
  BaseHistorySnapshotInfo,
  CoreBundleReadEntry,
  CoreSchemaMigrationSpec,
  CoreSsotMigrateResult,
} from '../../../src/types';
import { installGasMockEnv } from '../../helpers/gas-mock';

const TEST_CLIENT_ID = 'mig-test-client.apps.googleusercontent.com';

function createMemberMigrations(): CoreSchemaMigrationSpec[] {
  return [
    {
      resourceKey: 'data/members.json',
      currentVersion: 2,
      steps: {
        0: (raw) => {
          const obj = raw as { clubName?: string; list?: Array<{ name: string }> };
          return {
            title: obj.clubName || '未命名分會',
            members: (obj.list || []).map((m) => ({ displayName: m.name, status: 'ACTIVE' })),
          };
        },
        1: (raw) => {
          const obj = raw as { title: string; members: Array<{ displayName: string; status: string }> };
          return {
            ...obj,
            members: obj.members.map((m, idx) => ({ ...m, memberNo: `M-${idx + 1}` })),
          };
        },
      },
    },
    {
      resourceKey: 'public/home.json',
      currentVersion: 1,
      steps: {
        0: (raw) => {
          const obj = raw as { heading?: string; 'heading--en'?: string };
          return {
            title: obj.heading || '',
            ...(obj['heading--en'] ? { 'title--en': obj['heading--en'] } : {}),
          };
        },
      },
    },
  ];
}

function setupMigrationEnv(migrations = createMemberMigrations(), hooks?: { onBeforeValidate?: (ctx: unknown, path: string, payload: unknown) => void }) {
  const env = installGasMockEnv();
  env.setEffectiveUserEmail('owner@example.com');
  env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = TEST_CLIENT_ID;
  env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'backup@example.com';

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const tokens: Record<string, string> = {
    'tok-owner': 'owner@example.com',
    'tok-editor': 'editor@example.com',
  };
  env.setFetchHandler((url) => {
    const m = url.match(/id_token=([^&]+)/);
    const tok = m ? decodeURIComponent(m[1]) : '';
    const email = tokens[tok];
    return email
      ? {
          code: 200,
          text: JSON.stringify({
            iss: 'https://accounts.google.com',
            aud: TEST_CLIENT_ID,
            sub: `sub-${tok}`,
            email,
            email_verified: true,
            exp: futureExp,
          }),
        }
      : { code: 400, text: '{}' };
  });

  const app = createGasApp({ migrations, hooks });
  app.initOrVerifySystem();

  const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
  const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';
  const unlock = app.dispatch({
    action: 'auth.unlockRecovery',
    auth: { idToken: 'tok-owner', deviceId: 'dev-owner' },
    payload: { recoveryCode, stableFingerprintHash: 'fp-owner' },
  }).data as { deviceId: string; deviceToken: string };
  const ownerAuth = {
    idToken: 'tok-owner',
    deviceId: unlock.deviceId,
    deviceToken: unlock.deviceToken,
    stableFingerprintHash: 'fp-owner',
  };

  app.dispatch({
    action: 'authz.whitelist.upsert',
    auth: ownerAuth,
    payload: { email: 'editor@example.com', role: 'EDITOR', status: 'ACTIVE' },
  });
  const edDev = app.dispatch({
    action: 'auth.approveDevice',
    auth: ownerAuth,
    payload: { targetEmail: 'editor@example.com', deviceId: 'dev-ed', stableFingerprintHash: 'fp-ed' },
  }).data as { deviceId: string; deviceToken: string };
  const editorAuth = {
    idToken: 'tok-editor',
    deviceId: edDev.deviceId,
    deviceToken: edDev.deviceToken,
    stableFingerprintHash: 'fp-ed',
  };

  return { app, ownerAuth, editorAuth };
}

describe('core/schema-migration (SSOT 版本偵測、惰性遷移與手動 ssot.migrate)', () => {
  it('純函式註冊表與遷移引擎：檢核非法定義、不可變多步升級、正向版本 Fail-Closed 與純陣列支援', () => {
    // 1. 啟動期註冊檢核
    expect(() =>
      coreCreateMigrationRegistry([{ resourceKey: 'invalid-no-zone', currentVersion: 1, steps: {} }])
    ).toThrowError();
    expect(() =>
      coreCreateMigrationRegistry([{ resourceKey: 'unknown/a.json', currentVersion: 1, steps: {} }])
    ).toThrowError();
    expect(() =>
      coreCreateMigrationRegistry([{ resourceKey: 'data/../evil.json', currentVersion: 1, steps: {} }])
    ).toThrowError();
    expect(() =>
      coreCreateMigrationRegistry([
        { resourceKey: 'data/a.json', currentVersion: 1, steps: {} },
        { resourceKey: 'data/a.json', currentVersion: 2, steps: {} },
      ])
    ).toThrowError();
    expect(() =>
      coreCreateMigrationRegistry([{ resourceKey: 'data/a.json', currentVersion: 0, steps: {} }])
    ).toThrowError();
    expect(() =>
      coreCreateMigrationRegistry([
        { resourceKey: 'data/a.json', currentVersion: 1, steps: { 1: (d) => d } },
      ])
    ).toThrowError();
    expect(() =>
      coreCreateMigrationRegistry([
        {
          resourceKey: 'data/a.json',
          currentVersion: 1,
          steps: { '': (d: unknown) => d, 0: (d: unknown) => d } as unknown as Record<number, (d: unknown) => unknown>,
        },
      ])
    ).toThrowError();

    const undefRegistry = coreCreateMigrationRegistry([
      { resourceKey: 'data/undef.json', currentVersion: 1, steps: { 0: () => undefined } },
    ]);
    expect(() => coreMigrateSsotData('data/undef.json', { x: 1 }, undefRegistry)).toThrowError(/不可為 undefined/);

    const registry = coreCreateMigrationRegistry(createMemberMigrations());

    // 2. 不可變多步升級 v0 -> v1 -> v2（不修改原始輸入物件）
    const original = { clubName: '台北分會', list: [{ name: 'Alice' }] };
    const migrated = coreMigrateSsotData<{ _schemaVersion: number; title: string; members: Array<{ displayName: string; memberNo: string }> }>(
      'data/members.json',
      original,
      registry
    );
    expect(migrated.isMigrated).toBe(true);
    expect(migrated.fromVersion).toBe(0);
    expect(migrated.toVersion).toBe(2);
    expect(migrated.stepsApplied).toBe(2);
    expect(migrated.data._schemaVersion).toBe(2);
    expect(migrated.data.title).toBe('台北分會');
    expect(migrated.data.members[0]).toEqual({ displayName: 'Alice', status: 'ACTIVE', memberNo: 'M-1' });
    expect(original).toEqual({ clubName: '台北分會', list: [{ name: 'Alice' }] });

    // 3. 高版本資料 Fail-Closed（拒絕靜默降級）
    expect(() =>
      coreMigrateSsotData('data/members.json', { _schemaVersion: 5, title: 'Future' }, registry)
    ).toThrowError(/高於系統支援版本/);

    // 4. 缺少中間步驟拋出 ERR_CORE_SCHEMA_VERSION_UNSUPPORTED
    const brokenRegistry = coreCreateMigrationRegistry([
      { resourceKey: 'data/gap.json', currentVersion: 2, steps: { 0: (d) => d } },
    ]);
    expect(() => coreMigrateSsotData('data/gap.json', { a: 1 }, brokenRegistry)).toThrowError(/缺少由 v1 升至 v2/);

    // 5. 純陣列檔案透過自訂 detectVersion 升級，不強塞 _schemaVersion
    const arrayRegistry = coreCreateMigrationRegistry([
      {
        resourceKey: 'data/tags.json',
        currentVersion: 1,
        detectVersion: (raw) =>
          Array.isArray(raw) && raw.every((item) => typeof item === 'object' && item !== null && 'code' in item) ? 1 : 0,
        steps: {
          0: (raw) => (Array.isArray(raw) ? raw.map((tag) => ({ code: String(tag) })) : []),
        },
      },
    ]);
    const arrRes = coreMigrateSsotData<Array<{ code: string }>>('data/tags.json', ['dues', 'venue'], arrayRegistry);
    expect(arrRes.isMigrated).toBe(true);
    expect(Array.isArray(arrRes.data)).toBe(true);
    expect(arrRes.data).toEqual([{ code: 'dues' }, { code: 'venue' }]);
    expect('_schemaVersion' in arrRes.data).toBe(false);
  });

  it('讀取期採記憶體內惰性遷移（零額外寫入＋支援多語系投影）；寫入期自動標記 _schemaVersion 並攔截高版本寫入', () => {
    const onBeforeValidate = vi.fn();
    const { app, ownerAuth } = setupMigrationEnv(createMemberMigrations(), { onBeforeValidate });

    // 直接寫入未含 _schemaVersion 的舊版 v0 檔案於 Drive
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json', {
      clubName: '舊分會',
      list: [{ name: 'Bob' }],
    }, null, 'seed');
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'public', 'home.json', {
      heading: '中文標題',
      'heading--en': 'English Heading',
    }, null, 'seed');
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'future.json', {
      _schemaVersion: 9,
      note: '來自新版程式',
    }, null, 'seed');

    // 1. view.public 惰性遷移並保留多語系投影能力
    const pubEn = app.dispatch({
      action: 'view.public',
      lang: 'en',
      payload: { fileName: 'home.json' },
    });
    expect(pubEn.ok).toBe(true);
    expect(pubEn.data).toEqual({ _schemaVersion: 1, title: 'English Heading' });

    // 2. ssot.readBundle 惰性遷移並單項隔離高版本檔案，且不改動 Drive 上原始舊檔（零額外寫入）
    const bundleRes = app.dispatch({
      action: 'ssot.readBundle',
      auth: ownerAuth,
      payload: {
        items: [
          { key: 'members', zone: 'data', fileName: 'members.json' },
          { key: 'future', zone: 'data', fileName: 'future.json' },
        ],
      },
    });
    expect(bundleRes.ok).toBe(true);
    const entries = bundleRes.data as Record<string, CoreBundleReadEntry>;
    expect(entries.members.ok).toBe(true);
    expect((entries.members.data as { _schemaVersion: number; title: string })._schemaVersion).toBe(2);
    expect((entries.members.data as { title: string }).title).toBe('舊分會');
    expect(entries.future.ok).toBe(true); // 未註冊遷移之檔案不受影響

    // 同為已註冊遷移之 data/members.json 若暫存高版本於另一鍵，應在 bundle 內被單項隔離
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'public', 'home.json', {
      _schemaVersion: 9,
      title: '未來首頁',
    }, null, 'seed');
    const isolatedBundle = app.dispatch({
      action: 'ssot.readBundle',
      auth: ownerAuth,
      payload: {
        items: [
          { key: 'members', zone: 'data', fileName: 'members.json' },
          { key: 'home', zone: 'public', fileName: 'home.json' },
        ],
      },
    });
    const isolatedEntries = isolatedBundle.data as Record<string, CoreBundleReadEntry>;
    expect(isolatedEntries.members.ok).toBe(true);
    expect(isolatedEntries.home.ok).toBe(false);
    expect(isolatedEntries.home.code).toBe(CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED);

    const rawOnDrive = baseReadJson<Record<string, unknown>>(
      CORE_DEFAULTS.ORG_NAMESPACE,
      'default',
      'data',
      'members.json'
    );
    expect(rawOnDrive.data?._schemaVersion).toBeUndefined();
    expect(rawOnDrive.data?.clubName).toBe('舊分會');

    // 3. ssot.mutate 寫入新版 payload（未手動填 _schemaVersion）-> 自動標記 _schemaVersion: 2 並交給 onBeforeValidate
    const mutateRes = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: {
        zone: 'data',
        fileName: 'members.json',
        data: { title: '新版分會', members: [{ displayName: 'Carol', status: 'ACTIVE', memberNo: 'M-1' }] },
        expectedLastUpdated: rawOnDrive.lastUpdated,
      },
    });
    expect(mutateRes.ok).toBe(true);
    expect(onBeforeValidate).toHaveBeenCalledTimes(1);
    expect((onBeforeValidate.mock.calls[0][2] as { _schemaVersion: number })._schemaVersion).toBe(2);

    const writtenOnDrive = baseReadJson<Record<string, unknown>>(
      CORE_DEFAULTS.ORG_NAMESPACE,
      'default',
      'data',
      'members.json'
    );
    expect(writtenOnDrive.data?._schemaVersion).toBe(2);

    // 4. 嘗試透過 ssot.mutate 寫入高於 currentVersion 的資料 -> ERR_CORE_SCHEMA_VERSION_UNSUPPORTED
    const futureWrite = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: {
        zone: 'data',
        fileName: 'members.json',
        data: { _schemaVersion: 99, title: '來自未來' },
      },
    });
    expect(futureWrite.ok).toBe(false);
    expect(futureWrite.code).toBe(CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED);
  });

  it('ssot.migrate 手動落盤升級：驗證 RBAC、唯讀保護、90s 編輯鎖衝突、WAL 稽核與第二次冪等免寫', () => {
    const { app, ownerAuth, editorAuth } = setupMigrationEnv();

    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json', {
      clubName: '待升級分會',
      list: [{ name: 'Dave' }],
    }, null, 'seed');

    // 1. EDITOR 無權呼叫 ssot.migrate
    const edForbidden = app.dispatch({
      action: 'ssot.migrate',
      auth: editorAuth,
      payload: { zone: 'data', fileName: 'members.json' },
    });
    expect(edForbidden.ok).toBe(false);
    expect(edForbidden.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    // 2. readOnlyMode 開啟時拒絕遷移
    app.dispatch({ action: 'system.setReadOnlyMode', auth: ownerAuth, payload: { readOnlyMode: true } });
    const roRes = app.dispatch({
      action: 'ssot.migrate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'members.json' },
    });
    expect(roRes.ok).toBe(false);
    expect(roRes.code).toBe(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE);
    app.dispatch({ action: 'system.setReadOnlyMode', auth: ownerAuth, payload: { readOnlyMode: false } });

    // 3. 他人持有 90s 編輯鎖時拒絕遷移（ERR_BASE_LOCK_CONFLICT）
    app.dispatch({
      action: 'lock.acquire',
      auth: editorAuth,
      payload: { resourceKey: 'data/members.json' },
    });
    const lockBlocked = app.dispatch({
      action: 'ssot.migrate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'members.json' },
    });
    expect(lockBlocked.ok).toBe(false);
    expect(lockBlocked.code).toBe(BASE_ERRORS.ERR_BASE_LOCK_CONFLICT);
    app.dispatch({
      action: 'lock.release',
      auth: editorAuth,
      payload: { resourceKey: 'data/members.json' },
    });

    // 4. OWNER 正式執行 ssot.migrate -> 升級落盤、寫入 SSOT_MIGRATE 稽核
    const migRes = app.dispatch({
      action: 'ssot.migrate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'members.json' },
    });
    expect(migRes.ok).toBe(true);
    const migData = migRes.data as CoreSsotMigrateResult;
    expect(migData.isMigrated).toBe(true);
    expect(migData.fromVersion).toBe(0);
    expect(migData.toVersion).toBe(2);
    expect(migData.stepsApplied).toBe(2);

    const driveAfter = baseReadJson<{ _schemaVersion: number; title: string }>(
      CORE_DEFAULTS.ORG_NAMESPACE,
      'default',
      'data',
      'members.json'
    );
    expect(driveAfter.data?._schemaVersion).toBe(2);
    expect(driveAfter.data?.title).toBe('待升級分會');

    const audits = app.dispatch({ action: 'audit.list', auth: ownerAuth, payload: { limit: 20 } });
    expect((audits.data as Array<{ action: string }>).some((e) => e.action === 'SSOT_MIGRATE')).toBe(true);

    // 5. 第二次呼叫 ssot.migrate -> 冪等免寫
    const secondMig = app.dispatch({
      action: 'ssot.migrate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'members.json' },
    });
    expect(secondMig.ok).toBe(true);
    const secondData = secondMig.data as CoreSsotMigrateResult;
    expect(secondData.isMigrated).toBe(false);
    expect(secondData.stepsApplied).toBe(0);
    expect(secondData.lastUpdated).toBe(migData.lastUpdated);

    // 6. 未註冊遷移規格或檔案不存在
    const unregistered = app.dispatch({
      action: 'ssot.migrate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'unknown.json' },
    });
    expect(unregistered.ok).toBe(false);
    expect(unregistered.code).toBe(CORE_ERRORS.ERR_CORE_INVALID_REQUEST);

    const missingFile = app.dispatch({
      action: 'ssot.migrate',
      auth: ownerAuth,
      payload: { zone: 'public', fileName: 'home.json' },
    });
    expect(missingFile.ok).toBe(false);
    expect(missingFile.code).toBe(CORE_ERRORS.ERR_CORE_NOT_FOUND);
  });

  it('history.restore 還原舊版 v0 歷史快照時自動升級至最新 v2 Schema，確保快照相容不壞檔', () => {
    const { app, ownerAuth } = setupMigrationEnv();

    // 1. 寫入舊版 v0 檔案於 Drive，再透過 ssot.mutate 覆寫（自動產生 v0 寫前快照）
    const seedRes = baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json', {
      clubName: '歷史快照分會',
      list: [{ name: 'OldMember' }],
    }, null, 'seed');

    const overwriteRes = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: {
        zone: 'data',
        fileName: 'members.json',
        data: { title: '誤覆寫的新資料', members: [] },
        expectedLastUpdated: seedRes.lastUpdated,
      },
    });
    expect(overwriteRes.ok).toBe(true);

    // 2. 取得歷史快照並執行 history.restore -> 自動升級舊 v0 快照為 v2 寫回
    const histRes = app.dispatch({
      action: 'history.list',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'members.json' },
    });
    const snapshots = histRes.data as BaseHistorySnapshotInfo[];
    expect(snapshots.length).toBeGreaterThan(0);

    const restoreRes = app.dispatch({
      action: 'history.restore',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'members.json', snapshotName: snapshots[0].snapshotName },
    });
    expect(restoreRes.ok).toBe(true);

    const restoredOnDrive = baseReadJson<{
      _schemaVersion: number;
      title: string;
      members: Array<{ displayName: string; memberNo: string }>;
    }>(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json');
    expect(restoredOnDrive.data?._schemaVersion).toBe(2);
    expect(restoredOnDrive.data?.title).toBe('歷史快照分會');
    expect(restoredOnDrive.data?.members[0]).toEqual({
      displayName: 'OldMember',
      status: 'ACTIVE',
      memberNo: 'M-1',
    });
  });

  it('整合一致性：view.guestPass.redeem 套用惰性遷移；sheet.commit 匯入前升級舊檔並攔截未來版本寫入', () => {
    const { app, ownerAuth } = setupMigrationEnv();

    // 1. view.guestPass.redeem 解鎖 public/home.json（舊 v0 格式）時回傳遷移後 v1 內容
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'public', 'home.json', {
      heading: '來賓手冊標題',
    }, null, 'seed');
    const passRes = app.dispatch({
      action: 'view.guestPass.create',
      auth: ownerAuth,
      payload: { targetFile: 'home.json', label: '來賓測試' },
    });
    expect(passRes.ok).toBe(true);
    const passCode = (passRes.data as { passCode: string }).passCode;
    const redeemRes = app.dispatch({
      action: 'view.guestPass.redeem',
      payload: { passCode },
    });
    expect(redeemRes.ok).toBe(true);
    expect((redeemRes.data as { content: { _schemaVersion: number; title: string } }).content).toEqual({
      _schemaVersion: 1,
      title: '來賓手冊標題',
    });

    // 2. sheet.commit 匯入至舊版 v0 的 data/members.json -> 先升級為 v2 (members 陣列) 再合併寫回 _schemaVersion: 2
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json', {
      clubName: '匯入分會',
      list: [{ name: 'LegacyOne' }],
    }, null, 'seed');

    const ss = SpreadsheetApp.create('member-import');
    const sheet = ss.insertSheet('NewMembers');
    sheet.getRange(1, 1, 2, 2).setValues([
      ['memberNo', 'displayName'],
      ['M-99', 'SheetNewcomer'],
    ]);

    const commitRes = app.dispatch({
      action: 'sheet.commit',
      auth: ownerAuth,
      payload: {
        spreadsheetId: ss.getId(),
        sheetName: 'NewMembers',
        idempotencyField: 'memberNo',
        requiredFields: ['memberNo', 'displayName'],
        targetZone: 'data',
        targetFileName: 'members.json',
        mergeArrayField: 'members',
      },
    });
    expect(commitRes.ok).toBe(true);

    const afterCommit = baseReadJson<{
      _schemaVersion: number;
      title: string;
      members: Array<{ displayName: string; memberNo: string }>;
    }>(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json');
    expect(afterCommit.data?._schemaVersion).toBe(2);
    expect(afterCommit.data?.title).toBe('匯入分會');
    expect(afterCommit.data?.members.map((m) => m.displayName)).toEqual(['LegacyOne', 'SheetNewcomer']);

    // 3. 若目標檔已為未來版本 (v99)，sheet.commit 必 Fail-Closed 拒絕覆寫
    baseWriteJson(CORE_DEFAULTS.ORG_NAMESPACE, 'default', 'data', 'members.json', {
      _schemaVersion: 99,
      title: '未來分會',
      members: [],
    }, null, 'seed');
    const ss2 = SpreadsheetApp.create('member-import-2');
    const sheet2 = ss2.insertSheet('NewMembers2');
    sheet2.getRange(1, 1, 2, 2).setValues([
      ['memberNo', 'displayName'],
      ['M-100', 'ShouldFail'],
    ]);
    const blockedCommit = app.dispatch({
      action: 'sheet.commit',
      auth: ownerAuth,
      payload: {
        spreadsheetId: ss2.getId(),
        sheetName: 'NewMembers2',
        idempotencyField: 'memberNo',
        requiredFields: ['memberNo', 'displayName'],
        targetZone: 'data',
        targetFileName: 'members.json',
        mergeArrayField: 'members',
      },
    });
    expect(blockedCommit.ok).toBe(false);
    expect(blockedCommit.code).toBe(CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED);
  });
});
