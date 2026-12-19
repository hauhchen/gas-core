import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_DEFAULTS,
  baseAppendAuditLog,
  baseFlushAuditLogsToSheet,
  baseGetAuditPendingFolder,
  baseReadArchivedAuditLogs,
  baseReadAuditLogs,
  baseReadPendingAuditLogs,
} from '../../../src/base';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/audit WAL (Hot Buffer -> Cold Google Sheet)', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('熱路徑寫入應寫至 _audit-pending 小檔、不建立 Spreadsheet，且超過 64KB 自動輪轉開新小檔', () => {
    const bigNote = 'X'.repeat(35000);
    baseAppendAuditLog('site', 'default', { action: 'WRITE_1', actor: 'a@example.com', note: bigNote });
    baseAppendAuditLog('site', 'default', { action: 'WRITE_2', actor: 'a@example.com', note: bigNote });
    baseAppendAuditLog('site', 'default', { action: 'WRITE_3', actor: 'a@example.com', note: 'small' });

    // 熱路徑零 SpreadsheetApp 呼叫
    expect(env.spreadsheets.size).toBe(0);

    // 超過 64KB 自動切到第二個小檔 (-002.jsonl)
    const pendingFiles = env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR]);
    expect(pendingFiles.length).toBe(2);
    expect(pendingFiles.some((f) => f.endsWith('-001.jsonl'))).toBe(true);
    expect(pendingFiles.some((f) => f.endsWith('-002.jsonl'))).toBe(true);

    // 未歸檔前即可即時查到最新 3 筆
    const pendingLogs = baseReadPendingAuditLogs('site', 'default', 10);
    expect(pendingLogs.length).toBe(3);
  });

  it('高併發鎖忙時應優雅降級為 audit-overflow 獨立微檔，絕不遺失事件', () => {
    env.setLockBusy(true);
    const rec = baseAppendAuditLog('site', 'default', { action: 'OVERFLOW_TEST', actor: 'busy@example.com' });
    env.setLockBusy(false);

    expect(rec).not.toBeNull();
    const pendingFiles = env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR]);
    expect(pendingFiles.length).toBe(1);
    expect(pendingFiles[0].startsWith('audit-overflow-')).toBe(true);

    const flushRes = baseFlushAuditLogsToSheet('site', 'default');
    expect(flushRes.filesFlushed).toBe(1);
    expect(flushRes.rowsArchived).toBe(1);
  });

  it('排程批次歸檔應將小檔寫入按年 Google Sheet 按月分頁、消毒公式注入字元並清除已歸檔小檔', () => {
    baseAppendAuditLog('site', 'default', {
      eventId: 'evt-1',
      ts: '2026-12-18T10:00:00.000Z',
      action: 'ORDER_CREATE',
      actor: 'editor@example.com',
      resourceKey: '=CMD|evil',
      detail: { amount: 500 },
    });
    baseAppendAuditLog('site', 'default', {
      eventId: 'evt-2',
      ts: '2026-12-18T11:00:00.000Z',
      action: 'ORDER_UPDATE',
      actor: 'admin@example.com',
      resourceKey: 'data/orders.json',
      detail: { amount: 800 },
    });

    const flushRes = baseFlushAuditLogsToSheet('site', 'default');
    expect(flushRes.filesFlushed).toBe(1);
    expect(flushRes.rowsArchived).toBe(2);
    expect(flushRes.stoppedByTimeLimit).toBe(false);

    // 小檔確認寫入後已移至垃圾桶
    const remainingPending = env.listFolderFileNames([
      'site',
      'default',
      '_vault',
      BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR,
    ]);
    expect(remainingPending.length).toBe(0);

    // 驗證按年試算表與按月分頁結構，以及公式注入已加上前置單引號
    const ss = env.getSpreadsheetByName('audit-log-2026');
    expect(ss).not.toBeNull();
    const tab = ss?.sheets.find((s) => s.name === '2026-12');
    expect(tab).toBeDefined();
    expect(tab?.frozenRows).toBe(1);
    expect(tab?.rows.length).toBe(3); // 1 header + 2 data rows
    expect(tab?.rows[1][6]).toBe(`'=CMD|evil`);

    // 驗證讀取冷歸檔還原結構
    const archived = baseReadArchivedAuditLogs('site', 'default', 10, '2026-12');
    expect(archived.length).toBe(2);
    expect(archived[0].eventId).toBe('evt-2');
    expect(archived[1].resourceKey).toBe('=CMD|evil');
    expect(archived[1].detail).toEqual({ amount: 500 });
  });

  it('baseReadAuditLogs 應合併未歸檔熱小檔＋已歸檔冷 Sheet 並依 eventId 去重倒序回傳', () => {
    const nowMonth = new Date().toISOString().slice(0, 7);
    const oldTs = `${nowMonth}-01T08:00:00.000Z`;
    const newTs = `${nowMonth}-18T12:00:00.000Z`;

    baseAppendAuditLog('site', 'default', { eventId: 'evt-old', ts: oldTs, action: 'OLD_EVENT', actor: 'a@x.com' });
    baseFlushAuditLogsToSheet('site', 'default');

    // 新增一筆尚未歸檔的熱事件
    baseAppendAuditLog('site', 'default', { eventId: 'evt-hot', ts: newTs, action: 'HOT_EVENT', actor: 'b@x.com' });

    const combined = baseReadAuditLogs('site', 'default', 10);
    expect(combined.map((r) => r.eventId)).toEqual(['evt-hot', 'evt-old']);
  });

  it('含部分毀損 JSONL 行的小檔應正常歸檔有效列，並將毀損行另存至 _audit-deadletter 並回報計數', () => {
    const pendingFolder = baseGetAuditPendingFolder('site', 'default');
    const validLine = JSON.stringify({
      eventId: 'evt-good',
      ts: '2026-12-18T09:00:00.000Z',
      orgType: 'site',
      tenantId: 'default',
      action: 'GOOD_WRITE',
      actor: 'editor@example.com',
    });
    pendingFolder.createFile(
      'audit-pending-20261218-09-001.jsonl',
      `${validLine}\n{broken-json-line\n[1,2,3]\n`,
      'text/plain'
    );

    const flushRes = baseFlushAuditLogsToSheet('site', 'default');
    expect(flushRes.filesFlushed).toBe(1);
    expect(flushRes.rowsArchived).toBe(1);
    expect(flushRes.malformedLines).toBe(2);
    expect(flushRes.deadLetteredFiles).toBe(1);

    const deadFiles = env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_AUDIT_DEADLETTER_DIR]);
    expect(deadFiles.length).toBe(1);
    expect(deadFiles[0].startsWith('malformed-')).toBe(true);
  });

  it('整檔皆毀損的小檔應直接移入 _audit-deadletter，且不影響其他正常小檔歸檔', () => {
    const pendingFolder = baseGetAuditPendingFolder('site', 'default');
    pendingFolder.createFile('audit-pending-20261218-08-001.jsonl', 'NOT_JSON\n{also-bad\n', 'text/plain');
    baseAppendAuditLog('site', 'default', {
      eventId: 'evt-ok',
      ts: '2026-12-18T10:00:00.000Z',
      action: 'HEALTHY_ACTION',
      actor: 'ok@example.com',
    });

    const flushRes = baseFlushAuditLogsToSheet('site', 'default');
    expect(flushRes.filesFlushed).toBe(1);
    expect(flushRes.rowsArchived).toBe(1);
    expect(flushRes.malformedLines).toBe(2);
    expect(flushRes.deadLetteredFiles).toBe(1);

    const remainingPending = env.listFolderFileNames([
      'site',
      'default',
      '_vault',
      BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR,
    ]);
    expect(remainingPending.length).toBe(0);

    const deadFiles = env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_AUDIT_DEADLETTER_DIR]);
    expect(deadFiles.length).toBe(1);
  });

  it('單檔連續歸檔失敗達 maxRetries 次時應移入 _audit-deadletter 終止無限重試', () => {
    baseAppendAuditLog('site', 'default', {
      eventId: 'evt-poison',
      ts: '2026-12-18T12:00:00.000Z',
      action: 'POISON_ROW',
      actor: 'poison@example.com',
    });

    const failingSink = {
      appendBatch: () => {
        throw new Error('Sheet cell limit exceeded');
      },
      readRecent: () => [],
    };

    const r1 = baseFlushAuditLogsToSheet('site', 'default', { sink: failingSink, maxRetries: 3 });
    expect(r1.skippedFiles).toBe(1);
    expect(r1.deadLetteredFiles).toBe(0);

    const r2 = baseFlushAuditLogsToSheet('site', 'default', { sink: failingSink, maxRetries: 3 });
    expect(r2.skippedFiles).toBe(1);
    expect(r2.deadLetteredFiles).toBe(0);

    const r3 = baseFlushAuditLogsToSheet('site', 'default', { sink: failingSink, maxRetries: 3 });
    expect(r3.skippedFiles).toBe(1);
    expect(r3.deadLetteredFiles).toBe(1);

    // 確認壞檔已移出 _audit-pending 並進入 _audit-deadletter
    const remainingPending = env.listFolderFileNames([
      'site',
      'default',
      '_vault',
      BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR,
    ]);
    expect(remainingPending.length).toBe(0);

    const deadFiles = env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_AUDIT_DEADLETTER_DIR]);
    expect(deadFiles.length).toBe(1);
  });
});
