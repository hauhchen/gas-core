import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_APPROVED_DEVICES_FILE,
  BASE_DEFAULTS,
  BASE_HEARTBEAT_FILE,
  BASE_SYS_KEYS,
  baseAppendAuditLog,
  baseCheckAndIncrementWriteCircuit,
  baseCheckHeartbeatFreshness,
  baseCreateOrUpdateTenant,
  baseEnsureSystemBootstrap,
  baseFlushAuditLogsToSheet,
  baseGetRemainingMailQuota,
  baseListManagedTenants,
  basePruneExpiredDevices,
  baseRecordSystemHeartbeat,
  baseSendBackupArchiveForTenants,
  baseVerifyMasterKeyAvailable,
  baseWriteJson,
  baseWriteSystemJson,
} from '../../../src/base';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/system-health, backup & ops-tools (purified primitives)', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
    env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'ops@example.com';
  });

  it('寫入熔斷於達單小時上限 (300 次) 時應拒絕寫入並發送單次節流告警', () => {
    for (let i = 1; i <= BASE_DEFAULTS.HOURLY_WRITE_CIRCUIT_LIMIT; i++) {
      const res = baseCheckAndIncrementWriteCircuit();
      expect(res.allowed).toBe(true);
      expect(res.currentCount).toBe(i);
    }

    const blocked1 = baseCheckAndIncrementWriteCircuit();
    expect(blocked1.allowed).toBe(false);
    expect(env.sentEmails.filter((m) => m.subject.includes('寫入熔斷觸發警告')).length).toBe(1);

    const blocked2 = baseCheckAndIncrementWriteCircuit();
    expect(blocked2.allowed).toBe(false);
    expect(env.sentEmails.filter((m) => m.subject.includes('寫入熔斷觸發警告')).length).toBe(1);
  });

  it('基礎引導、過期設備清理、心跳記錄與純打包備份應各自獨立且避開 Google Sheet 轉 PDF 雷區', () => {
    const boot = baseEnsureSystemBootstrap();
    expect(boot.ok).toBe(true);
    expect(boot.recoveryCodeGenerated).toBe(true);
    // base 層不主動註冊上層排程 Trigger
    expect(env.triggers.length).toBe(0);
    expect(baseVerifyMasterKeyAvailable()).toBe(true);
    expect(baseGetRemainingMailQuota()).toBe(100);

    // 寫入 1 筆過期設備 + 1 筆有效設備，驗證清理原語
    baseWriteSystemJson(BASE_APPROVED_DEVICES_FILE, {
      devices: [
        { email: 'a@x.com', deviceId: 'old', tokenHash: 'h', fingerprintHash: 'f', label: 'old', boundAt: 1, expiresAt: Date.now() - 1000 },
        { email: 'b@x.com', deviceId: 'new', tokenHash: 'h', fingerprintHash: 'f', label: 'new', boundAt: 1, expiresAt: Date.now() + 60000 },
      ],
    });
    expect(basePruneExpiredDevices()).toBe(1);

    baseCreateOrUpdateTenant('site', 'club-a', 'Club A', 'owner@example.com');
    baseWriteJson('site', 'club-a', 'data', 'members.json', { count: 10 });
    baseAppendAuditLog('site', 'club-a', { action: 'CUSTOM_LOG', actor: 'owner@example.com' });

    // 先歸檔至 Google Sheet，確保 _vault/ 內已有 Google Sheet 檔案
    const flushRes = baseFlushAuditLogsToSheet('site', 'club-a');
    expect(flushRes.rowsArchived).toBeGreaterThanOrEqual(2);

    // 記錄系統心跳
    const hb = baseRecordSystemHeartbeat({
      tenantsChecked: baseListManagedTenants().length,
      remainingMailQuota: baseGetRemainingMailQuota(),
      issues: [],
    });
    expect(hb.status).toBe('HEALTHY');

    // 再寫一筆未歸檔熱日誌，驗證週備份打包略過 Google Sheet 且不拋錯
    baseAppendAuditLog('site', 'club-a', { action: 'UNFLUSHED_PENDING', actor: 'owner@example.com' });
    const backupRes = baseSendBackupArchiveForTenants([{ orgType: 'site', tenantId: 'club-a' }]);
    expect(backupRes.ok).toBe(true);
    expect(backupRes.tenantCount).toBe(1);
    expect(backupRes.mode).toBe('EMAIL_ATTACHMENT');
  });

  it('心跳超過 36 小時未更新時應回報不健康並寄送逾時告警', () => {
    const staleMs = Date.now() - (BASE_DEFAULTS.HEARTBEAT_STALE_HOURS + 2) * 3600000;
    baseWriteSystemJson(BASE_HEARTBEAT_FILE, { lastHeartbeatMs: staleMs });

    const freshness = baseCheckHeartbeatFreshness();
    expect(freshness.healthy).toBe(false);
    expect(freshness.hoursSinceLastBeat).toBeGreaterThan(BASE_DEFAULTS.HEARTBEAT_STALE_HOURS);
    expect(env.sentEmails.some((m) => m.subject.includes('系統巡檢心跳逾時警告'))).toBe(true);
  });

  it('baseCreateOrUpdateTenant 寫入租戶屬性超過 GAS 9KB 安全水位時應主動攔截拋出 GasAppError', () => {
    const oversizedName = 'X'.repeat(BASE_DEFAULTS.PROPERTIES_MAX_VALUE_BYTES + 100);
    expect(() => baseCreateOrUpdateTenant('site', 'huge', oversizedName, 'owner@example.com')).toThrow(/9KB/);
  });
});
