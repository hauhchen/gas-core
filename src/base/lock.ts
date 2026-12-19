/**
 * @layer base
 * @responsibility 即時 90 秒編輯排他鎖、心跳續命、釋放、寫入權檢核與管理者強制接管
 * @sideEffects LockService, CacheService, AuditLog (via baseAppendAuditLog)
 * @invariants 所有鎖狀態變更必在 ScriptLock 內執行並於 finally 釋放；強制接管必須寫入 FORCE_OVERRIDE_LOCK 稽核紀錄
 */

import type { BaseEditLockRecord, BaseLockCheckResult, BaseLockResult } from '../types/base';
import { baseAppendAuditLog } from './audit-buffer';
import { BASE_DEFAULTS, BASE_ERRORS, baseBuildCacheKey } from './config';

/** 安全解析快取中的編輯鎖紀錄（遇毀損 JSON 自動清除該鍵防死鎖） */
function parseCachedLock(
  cache: GoogleAppsScript.Cache.Cache,
  lockKey: string,
  raw: string | null
): BaseEditLockRecord | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as BaseEditLockRecord;
    if (parsed && typeof parsed === 'object' && typeof parsed.expiresAt === 'number') {
      return parsed;
    }
  } catch {
    // 毀損快取自動清除
  }
  cache.remove(lockKey);
  return null;
}

/** 取得 90 秒編輯排他鎖（同帳號同設備可無感接管） */
export function baseAcquireEditLock(
  orgType: string,
  tenantId: string,
  resourceKey: string,
  userEmail: string,
  deviceId: string
): BaseLockResult {
  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      lock: null,
      message: '系統鎖服務忙碌中，請稍候再試',
    };
  }

  try {
    const cache = CacheService.getScriptCache();
    const lockKey = baseBuildCacheKey('LOCK', orgType, tenantId, resourceKey);
    const existing = parseCachedLock(cache, lockKey, cache.get(lockKey));
    const now = Date.now();
    const ttlMs = BASE_DEFAULTS.EDIT_LOCK_TTL_SEC * 1000;

    if (existing) {
      const isSameHolder = existing.holderEmail === userEmail && existing.deviceId === deviceId;

      if (!isSameHolder && existing.expiresAt > now) {
        return {
          ok: false,
          code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
          lock: existing,
          message: `目前由 ${existing.holderEmail} 正在編輯中，已鎖定寫入`,
        };
      }
    }

    const newLock: BaseEditLockRecord = {
      resourceKey,
      holderEmail: userEmail,
      deviceId,
      acquiredAt: now,
      expiresAt: now + ttlMs,
    };

    cache.put(lockKey, JSON.stringify(newLock), BASE_DEFAULTS.EDIT_LOCK_TTL_SEC);

    return {
      ok: true,
      code: BASE_ERRORS.OK,
      lock: newLock,
      message: '已取得編輯鎖',
    };
  } finally {
    scriptLock.releaseLock();
  }
}

/** 編輯期間心跳續命編輯鎖（含 ScriptLock 併發保護） */
export function baseRenewEditLock(
  orgType: string,
  tenantId: string,
  resourceKey: string,
  userEmail: string,
  deviceId: string
): BaseLockResult {
  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      lock: null,
      message: '系統鎖服務忙碌中，請稍候再試',
    };
  }

  try {
    const cache = CacheService.getScriptCache();
    const lockKey = baseBuildCacheKey('LOCK', orgType, tenantId, resourceKey);
    const existing = parseCachedLock(cache, lockKey, cache.get(lockKey));
    const now = Date.now();
    const ttlMs = BASE_DEFAULTS.EDIT_LOCK_TTL_SEC * 1000;

    if (!existing) {
      const newLock: BaseEditLockRecord = {
        resourceKey,
        holderEmail: userEmail,
        deviceId,
        acquiredAt: now,
        expiresAt: now + ttlMs,
      };
      cache.put(lockKey, JSON.stringify(newLock), BASE_DEFAULTS.EDIT_LOCK_TTL_SEC);
      return {
        ok: true,
        code: BASE_ERRORS.OK,
        lock: newLock,
        message: '已重新取得編輯鎖',
      };
    }

    const isSameHolder = existing.holderEmail === userEmail && existing.deviceId === deviceId;
    if (!isSameHolder && existing.expiresAt > now) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
        lock: existing,
        message: `編輯鎖已被 ${existing.holderEmail} 接管，請勿覆蓋儲存`,
      };
    }

    const renewedLock: BaseEditLockRecord = isSameHolder
      ? {
          resourceKey: existing.resourceKey,
          holderEmail: existing.holderEmail,
          deviceId: existing.deviceId,
          acquiredAt: existing.acquiredAt,
          expiresAt: now + ttlMs,
          overriddenFrom: existing.overriddenFrom,
        }
      : {
          resourceKey,
          holderEmail: userEmail,
          deviceId,
          acquiredAt: now,
          expiresAt: now + ttlMs,
        };

    cache.put(lockKey, JSON.stringify(renewedLock), BASE_DEFAULTS.EDIT_LOCK_TTL_SEC);

    return {
      ok: true,
      code: BASE_ERRORS.OK,
      lock: renewedLock,
      message: '編輯鎖續命成功',
    };
  } finally {
    scriptLock.releaseLock();
  }
}

/** 主動釋放本人持有的編輯鎖 */
export function baseReleaseEditLock(
  orgType: string,
  tenantId: string,
  resourceKey: string,
  userEmail: string,
  deviceId: string
): BaseLockResult {
  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      message: '系統鎖服務忙碌中，請稍候再試',
    };
  }

  try {
    const cache = CacheService.getScriptCache();
    const lockKey = baseBuildCacheKey('LOCK', orgType, tenantId, resourceKey);
    const existing = parseCachedLock(cache, lockKey, cache.get(lockKey));

    if (!existing) {
      return { ok: true, code: BASE_ERRORS.OK, message: '編輯鎖已釋放' };
    }

    if (existing.holderEmail === userEmail && existing.deviceId === deviceId) {
      cache.remove(lockKey);
      return { ok: true, code: BASE_ERRORS.OK, message: '已主動釋放編輯鎖' };
    }

    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      message: '無權釋放他人持有的編輯鎖',
    };
  } finally {
    scriptLock.releaseLock();
  }
}

/** 寫入前驗證呼叫者是否合法持有鎖 */
export function baseCheckWriteLockPermission(
  orgType: string,
  tenantId: string,
  resourceKey: string,
  userEmail: string,
  deviceId: string
): BaseLockCheckResult {
  const cache = CacheService.getScriptCache();
  const lockKey = baseBuildCacheKey('LOCK', orgType, tenantId, resourceKey);
  const existing = parseCachedLock(cache, lockKey, cache.get(lockKey));

  if (!existing) {
    return { allowed: true, holder: null };
  }

  if (existing.expiresAt <= Date.now()) {
    return { allowed: true, holder: null };
  }

  const isOwner = existing.holderEmail === userEmail && existing.deviceId === deviceId;
  return {
    allowed: isOwner,
    holder: existing,
  };
}

/** 管理者強制接管他人編輯鎖並寫入稽核紀錄 */
export function baseForceOverrideLock(
  orgType: string,
  tenantId: string,
  resourceKey: string,
  adminEmail: string,
  adminDeviceId: string
): BaseLockResult {
  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      lock: null,
      message: '系統鎖服務忙碌中，請稍候再試',
    };
  }

  let previousHolder = 'none';
  let overrideLock: BaseEditLockRecord;
  try {
    const cache = CacheService.getScriptCache();
    const lockKey = baseBuildCacheKey('LOCK', orgType, tenantId, resourceKey);
    const previous = parseCachedLock(cache, lockKey, cache.get(lockKey));
    previousHolder = previous ? previous.holderEmail : 'none';

    const now = Date.now();
    overrideLock = {
      resourceKey,
      holderEmail: adminEmail,
      deviceId: adminDeviceId,
      acquiredAt: now,
      expiresAt: now + BASE_DEFAULTS.EDIT_LOCK_TTL_SEC * 1000,
      overriddenFrom: previousHolder,
    };

    cache.put(lockKey, JSON.stringify(overrideLock), BASE_DEFAULTS.EDIT_LOCK_TTL_SEC);
  } finally {
    scriptLock.releaseLock();
  }

  baseAppendAuditLog(orgType, tenantId, {
    action: 'FORCE_OVERRIDE_LOCK',
    actor: adminEmail,
    resourceKey,
    previousHolder,
  });

  return {
    ok: true,
    code: BASE_ERRORS.OK,
    lock: overrideLock,
    message: `已強制接管編輯鎖 (原持有者: ${previousHolder})`,
  };
}
