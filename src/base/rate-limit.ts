/**
 * @layer base
 * @responsibility 通用 CacheService 時間桶速率限制器（支援 fixed / hour / day 三種視窗與可選 ScriptLock 原子遞增）
 * @sideEffects CacheService, LockService, Utilities
 * @invariants 所有時間桶鍵皆隔離於根目錄與租戶命名空間；useLock=true 時必於 finally 釋放鎖
 */

import type { BaseRateLimitOptions, BaseRateLimitResult } from '../types/base';
import { BASE_DEFAULTS, baseBuildCacheKey } from './config';

interface ResolvedRateBucket {
  cacheKey: string;
  ttlSec: number;
}

/** 依據視窗策略計算對應的 CacheService 鍵名與 TTL（強制不超過 GAS 21600 秒硬上限） */
function resolveRateBucket(options: BaseRateLimitOptions): ResolvedRateBucket {
  const safeActor = String(options.actorKey || 'anon').toLowerCase().trim();
  const safeScope = String(options.scope || 'default').toLowerCase().trim();
  const clampCacheTtlSec = (sec: number): number =>
    Math.min(BASE_DEFAULTS.CACHE_MAX_TTL_SEC, Math.max(1, Math.floor(sec)));

  if (options.window === 'hour') {
    const bucket = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM-dd-HH');
    return {
      cacheKey: baseBuildCacheKey('RATE', options.orgType, options.tenantId, `${safeScope}_${safeActor}_${bucket}`),
      ttlSec: clampCacheTtlSec(BASE_DEFAULTS.HOUR_BUCKET_TTL_SEC),
    };
  }

  if (options.window === 'day') {
    const bucket = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM-dd');
    return {
      cacheKey: baseBuildCacheKey('RATE', options.orgType, options.tenantId, `${safeScope}_${safeActor}_${bucket}`),
      // GAS CacheService 單鍵 TTL 硬上限為 21600 秒（6 小時），嚴禁傳入 86400 避免實機拋錯
      ttlSec: BASE_DEFAULTS.CACHE_MAX_TTL_SEC,
    };
  }

  return {
    cacheKey: baseBuildCacheKey('RATE', options.orgType, options.tenantId, `${safeScope}_${safeActor}_fixed`),
    ttlSec: clampCacheTtlSec(Number(options.windowSec || 60)),
  };
}

/** 僅檢核目前計數是否未達上限（不遞增計數） */
export function baseCheckRateLimit(options: BaseRateLimitOptions): BaseRateLimitResult {
  const { cacheKey } = resolveRateBucket(options);
  const cache = CacheService.getScriptCache();
  const current = Number(cache.get(cacheKey) || '0');
  const limit = Math.max(1, Number(options.maxCount));
  const allowed = current < limit;
  return {
    allowed,
    currentCount: current,
    limit,
    remaining: Math.max(0, limit - current),
  };
}

/** 檢查並原子遞增速率計數器（達上限則回傳 allowed=false 且不再累加） */
export function baseConsumeRateLimit(options: BaseRateLimitOptions): BaseRateLimitResult {
  const { cacheKey, ttlSec } = resolveRateBucket(options);
  const limit = Math.max(1, Number(options.maxCount));
  const scriptLock = options.useLock ? LockService.getScriptLock() : null;
  const hasLock = scriptLock ? scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_CIRCUIT_MS) : false;

  try {
    const cache = CacheService.getScriptCache();
    const current = Number(cache.get(cacheKey) || '0');
    if (current >= limit) {
      return {
        allowed: false,
        currentCount: current,
        limit,
        remaining: 0,
      };
    }

    const next = current + 1;
    cache.put(cacheKey, String(next), ttlSec);
    return {
      allowed: true,
      currentCount: next,
      limit,
      remaining: Math.max(0, limit - next),
    };
  } finally {
    if (scriptLock && hasLock) {
      scriptLock.releaseLock();
    }
  }
}

/** 無條件遞增失敗計數器並回傳最新狀態（供 OTP、救援碼、來賓通行碼失敗累加使用） */
export function baseIncrementRateCounter(options: BaseRateLimitOptions): BaseRateLimitResult {
  const { cacheKey, ttlSec } = resolveRateBucket(options);
  const limit = Math.max(1, Number(options.maxCount));
  const cache = CacheService.getScriptCache();
  const next = Number(cache.get(cacheKey) || '0') + 1;
  cache.put(cacheKey, String(next), ttlSec);
  return {
    allowed: next < limit,
    currentCount: next,
    limit,
    remaining: Math.max(0, limit - next),
  };
}

/** 清除指定速率計數器（驗證成功後重置失敗次數） */
export function baseResetRateCounter(options: BaseRateLimitOptions): void {
  const { cacheKey } = resolveRateBucket(options);
  CacheService.getScriptCache().remove(cacheKey);
}
