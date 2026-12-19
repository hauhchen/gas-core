/**
 * @layer base
 * @responsibility 系統健康度原子原語：單小時寫入熔斷、寄信配額查詢、主金鑰核檢、過期設備清理與心跳讀寫（不含排程流程編排）
 * @sideEffects CacheService, LockService, PropertiesService, MailApp, DriveApp (via storage), Utilities
 * @invariants 寫入熔斷必經 ScriptLock 原子計數；心跳逾時超過 HEARTBEAT_STALE_HOURS (36h) 必發節流告警；絕不包含上層排程編排
 */

import type {
  BaseApprovedDevicesStore,
  BaseCircuitCheckResult,
  BaseHeartbeatFreshnessResult,
  BaseHeartbeatRecord,
} from '../types/base';
import { baseSendAlertOnce } from './alert';
import { BASE_DEFAULTS, BASE_SYS_KEYS, baseResolveActiveRoot } from './config';
import { baseGetMasterKey } from './crypto';
import { baseConsumeRateLimit } from './rate-limit';
import { baseReadSystemJson, baseWriteSystemJson, baseWriteSystemJsonNoLock } from './storage';

export const BASE_HEARTBEAT_FILE = 'system-heartbeat.json';

/** 檢查並遞增單小時寫入熔斷計數器（透過共用 rate-limit 含 ScriptLock 與告警節流） */
export function baseCheckAndIncrementWriteCircuit(): BaseCircuitCheckResult {
  const limit = BASE_DEFAULTS.HOURLY_WRITE_CIRCUIT_LIMIT;
  const result = baseConsumeRateLimit({
    scope: 'write_circuit',
    orgType: 'sys',
    tenantId: 'circuit',
    actorKey: 'global',
    window: 'hour',
    maxCount: limit,
    useLock: true,
  });

  if (!result.allowed) {
    const hourBucket = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM-dd-HH');
    baseSendAlertOnce(
      `CIRCUIT_OPEN_${hourBucket}`,
      '寫入熔斷觸發警告',
      `單小時寫入次數已達上限 (${limit} 次)，已暫停寫入以保護配額。`
    );
  }

  return {
    allowed: result.allowed,
    currentCount: result.currentCount,
    limit: result.limit,
  };
}

/** 查詢今日剩餘寄信配額（供 core 層免直接呼叫 MailApp） */
export function baseGetRemainingMailQuota(): number {
  return MailApp.getRemainingDailyQuota();
}

/** 核檢作用中加密主金鑰是否可用 */
export function baseVerifyMasterKeyAvailable(): boolean {
  try {
    const master = baseGetMasterKey();
    return Boolean(master && master.keyBytes && master.keyBytes.length > 0);
  } catch {
    return false;
  }
}

/** 於 ScriptLock 保護下清理已超過 90 天有效期之核准設備，回傳清理筆數（避免與併發綁定產生 Lost Update） */
export function basePruneExpiredDevices(nowMs = Date.now()): number {
  const scriptLock = LockService.getScriptLock();
  scriptLock.waitLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS);
  try {
    const rawStore = baseReadSystemJson<BaseApprovedDevicesStore>(BASE_DEFAULTS.APPROVED_DEVICES_FILE);
    const devStore: BaseApprovedDevicesStore =
      rawStore && Array.isArray(rawStore.devices) ? rawStore : { devices: [] };
    const beforeCount = devStore.devices.length;
    devStore.devices = devStore.devices.filter((d) => d.expiresAt > nowMs);
    const removed = beforeCount - devStore.devices.length;
    if (removed > 0) {
      baseWriteSystemJsonNoLock(BASE_DEFAULTS.APPROVED_DEVICES_FILE, devStore);
    }
    return removed;
  } finally {
    scriptLock.releaseLock();
  }
}

/** 寫入最新系統巡檢心跳檔（system-heartbeat.json）與 HEALTH_FLAGS 屬性 */
export function baseRecordSystemHeartbeat(params: {
  tenantsChecked: number;
  remainingMailQuota: number;
  issues: string[];
  now?: Date;
}): BaseHeartbeatRecord {
  const root = baseResolveActiveRoot();
  const now = params.now || new Date();
  const status: 'HEALTHY' | 'DEGRADED' = params.issues.length === 0 ? 'HEALTHY' : 'DEGRADED';

  const record: BaseHeartbeatRecord = {
    lastHeartbeatAt: now.toISOString(),
    lastHeartbeatMs: now.getTime(),
    rootFolderName: root.folderName,
    tenantsChecked: params.tenantsChecked,
    remainingMailQuota: params.remainingMailQuota,
    status,
  };

  baseWriteSystemJson(BASE_HEARTBEAT_FILE, record);

  PropertiesService.getScriptProperties().setProperty(
    BASE_SYS_KEYS.HEALTH_FLAGS,
    JSON.stringify({
      lastOkAt: record.lastHeartbeatAt,
      status,
    })
  );

  if (params.issues.length > 0) {
    baseSendAlertOnce('DAILY_INSPECT_ISSUE', '每日系統巡檢發現異常', params.issues.join('\n'));
  }

  return record;
}

/** 檢查最近一次系統巡檢心跳是否逾時 */
export function baseCheckHeartbeatFreshness(): BaseHeartbeatFreshnessResult {
  const hb = baseReadSystemJson<{ lastHeartbeatMs?: number }>(BASE_HEARTBEAT_FILE);
  if (!hb || !hb.lastHeartbeatMs) {
    return { healthy: true, hoursSinceLastBeat: 0 };
  }

  const diffHours = (Date.now() - Number(hb.lastHeartbeatMs)) / 3600000;
  if (diffHours > BASE_DEFAULTS.HEARTBEAT_STALE_HOURS) {
    baseSendAlertOnce(
      'HEARTBEAT_STALE',
      '系統巡檢心跳逾時警告',
      `系統已超過 ${Math.round(diffHours)} 小時未執行每日巡檢，請檢查 GAS 觸發器狀態。`
    );
    return { healthy: false, hoursSinceLastBeat: diffHours };
  }

  return { healthy: true, hoursSinceLastBeat: diffHours };
}
