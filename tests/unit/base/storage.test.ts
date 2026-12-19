import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_DEFAULTS,
  BASE_ERRORS,
  BASE_ZONE_POLICIES,
  baseGetVaultHistoryFolder,
  baseListHistorySnapshots,
  basePurgeExpiredTrashFiles,
  baseReadAuditLogs,
  baseReadHistorySnapshot,
  baseReadJson,
  baseSoftDeleteJson,
  baseWriteJson,
} from '../../../src/base';
import { GasAppError } from '../../../src/types/error';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/storage, soft-delete & history-snapshot', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('BASE_ZONE_POLICIES 必須確保 _vault 強制加密且不進公開快取', () => {
    expect(BASE_ZONE_POLICIES.public).toEqual({ usePublicCache: true, encrypted: false });
    expect(BASE_ZONE_POLICIES.member).toEqual({ usePublicCache: false, encrypted: false });
    expect(BASE_ZONE_POLICIES.data).toEqual({ usePublicCache: false, encrypted: false });
    expect(BASE_ZONE_POLICIES._vault).toEqual({ usePublicCache: false, encrypted: true });
  });

  it('public 分區應支援讀取快取、負快取與寫入後快取失效', () => {
    const missing1 = baseReadJson('site', 'default', 'public', 'not-found.json');
    expect(missing1.ok).toBe(false);
    expect(missing1.fromCache).toBe(false);

    const missing2 = baseReadJson('site', 'default', 'public', 'not-found.json');
    expect(missing2.ok).toBe(false);
    expect(missing2.fromCache).toBe(true);

    const writeRes = baseWriteJson('site', 'default', 'public', 'catalog.json', { items: [1, 2] });
    expect(writeRes.ok).toBe(true);

    const firstRead = baseReadJson<{ items: number[] }>('site', 'default', 'public', 'catalog.json');
    expect(firstRead.ok).toBe(true);
    expect(firstRead.fromCache).toBe(false);
    expect(firstRead.data).toEqual({ items: [1, 2] });

    const cachedRead = baseReadJson<{ items: number[] }>('site', 'default', 'public', 'catalog.json');
    expect(cachedRead.ok).toBe(true);
    expect(cachedRead.fromCache).toBe(true);

    baseWriteJson('site', 'default', 'public', 'catalog.json', { items: [1, 2, 3] }, writeRes.lastUpdated);
    const refreshed = baseReadJson<{ items: number[] }>('site', 'default', 'public', 'catalog.json');
    expect(refreshed.fromCache).toBe(false);
    expect(refreshed.data).toEqual({ items: [1, 2, 3] });
  });

  it('_vault 分區寫入時應自動加密落盤，歷史快照讀取時亦應自動解密並攔截跨檔還原', () => {
    const v1 = { users: { 'admin@example.com': { role: 'OWNER' } } };
    const v2 = { users: { 'admin@example.com': { role: 'OWNER' }, 'ed@example.com': { role: 'EDITOR' } } };
    const w1 = baseWriteJson('site', 'default', '_vault', 'whitelist.enc.json', v1);
    expect(w1.ok).toBe(true);
    const w2 = baseWriteJson('site', 'default', '_vault', 'whitelist.enc.json', v2, w1.lastUpdated);
    expect(w2.ok).toBe(true);

    const rawOnDrive = env.getRawFileContent(['site', 'default', '_vault', 'whitelist.enc.json']);
    expect(rawOnDrive).not.toBeNull();
    expect(rawOnDrive).not.toContain('admin@example.com');

    const snapshots = baseListHistorySnapshots('site', 'default', '_vault', 'whitelist.enc.json');
    expect(snapshots.length).toBe(1);

    // 自動解密還原 v1
    const restored = baseReadHistorySnapshot<typeof v1>(
      'site',
      'default',
      '_vault',
      'whitelist.enc.json',
      snapshots[0].snapshotName
    );
    expect(restored).toEqual(v1);

    // 跨檔還原必須攔截
    try {
      baseReadHistorySnapshot('site', 'default', 'data', 'other.json', snapshots[0].snapshotName);
      expect.unreachable('應攔截跨檔快照讀取');
    } catch (err) {
      expect(err).toBeInstanceOf(GasAppError);
      expect((err as GasAppError).code).toBe(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD);
    }
  });

  it('覆蓋寫入應檢核樂觀鎖版本衝突並自動留存最多 5 份寫前快照', () => {
    const w1 = baseWriteJson('site', 'default', 'data', 'orders.json', { rev: 1 });
    expect(w1.ok).toBe(true);

    const conflict = baseWriteJson('site', 'default', 'data', 'orders.json', { rev: 2 }, '1999-01-01T00:00:00.000Z');
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe(BASE_ERRORS.ERR_BASE_VERSION_CONFLICT);

    let version = w1.lastUpdated;
    for (let rev = 2; rev <= 8; rev++) {
      const res = baseWriteJson('site', 'default', 'data', 'orders.json', { rev }, version, 'editor@example.com');
      expect(res.ok).toBe(true);
      version = res.lastUpdated;
    }

    const snapshots = env.listFolderFileNames(['site', 'default', '_vault', '_history']);
    expect(snapshots.length).toBe(BASE_DEFAULTS.HISTORY_MAX_VERSIONS);
  });

  it('baseSoftDeleteJson 應搬移至 _vault/_trash/、清除快取、記錄稽核，並支援過期垃圾桶清理', () => {
    baseWriteJson('site', 'default', 'public', 'promo.json', { active: true });
    // 先暖機公開快取
    expect(baseReadJson('site', 'default', 'public', 'promo.json').ok).toBe(true);

    const delRes = baseSoftDeleteJson('site', 'default', 'public', 'promo.json', 'admin@example.com');
    expect(delRes.ok).toBe(true);
    expect(delRes.archivedName).toMatch(/^public__promo\.json__deleted-/);

    // 原檔已不可讀（快取已失效）
    expect(baseReadJson('site', 'default', 'public', 'promo.json').ok).toBe(false);

    // 垃圾桶內有歸檔副本且稽核有記錄
    const trashFiles = env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_TRASH_DIR]);
    expect(trashFiles).toContain(delRes.archivedName);
    const logs = baseReadAuditLogs('site', 'default', 5);
    expect(logs.some((l) => l.action === 'SOFT_DELETE' && l.resourceKey === 'public/promo.json')).toBe(true);

    // 將垃圾桶副本時間調回 40 天前，驗證自動清理
    const expiredDate = new Date(Date.now() - 40 * BASE_DEFAULTS.DAY_TTL_SEC * 1000);
    env.setFileLastUpdated(
      ['site', 'default', '_vault', BASE_DEFAULTS.VAULT_TRASH_DIR, delRes.archivedName as string],
      expiredDate
    );
    expect(basePurgeExpiredTrashFiles('site', 'default', 30)).toBe(1);
    expect(env.listFolderFileNames(['site', 'default', '_vault', BASE_DEFAULTS.VAULT_TRASH_DIR]).length).toBe(0);
  });

  it('baseReadJson / baseWriteJson 應攔截非法檔名，且 drive-fs 暖機後查詢深層目錄應透過葉節點快取短路僅耗 1 次 getFolderById', () => {
    expect(() => baseReadJson('site', 'default', 'data', '../secret.json')).toThrow(GasAppError);
    expect(() => baseWriteJson('site', 'default', 'data', 'a/b.json', { x: 1 })).toThrow(GasAppError);

    // 首次建立 _vault/_history 暖機快取
    baseGetVaultHistoryFolder('site', 'default');
    const beforeCalls = env.rpcCounts.getFolderById;
    baseGetVaultHistoryFolder('site', 'default');
    expect(env.rpcCounts.getFolderById - beforeCalls).toBe(1);
  });
});
