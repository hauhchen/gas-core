/**
 * @layer base
 * @responsibility 基於 ScriptLock 與 CacheService 之短時冪等鍵狀態機原語（CLAIMED / IN_FLIGHT / COMPLETED）
 * @sideEffects CacheService, LockService, Utilities
 * @invariants 快取鍵必經 SHA-256 隔離租戶、動作與操作者；TTL 必 clamp 至 <= 21600s；回應超過 90KB 時降級僅記已完成防爆 CacheService 100KB 上限
 */

import type { BaseIdempotencyCheckResult } from '../types/base';
import { GasAppError } from '../types/error';
import { BASE_DEFAULTS, BASE_ERRORS, baseBuildCacheKey } from './config';
import { baseHashSha256Hex } from './crypto';

interface StoredIdempotencyEntry<T = unknown> {
  status: 'IN_FLIGHT' | 'COMPLETED';
  responseCached?: boolean;
  claimedAt?: number;
  completedAt?: number;
  result?: T;
}

/** 組合租戶、範圍、操作者與原始冪等鍵之 SHA-256 隔離快取鍵 */
function buildIdempotencyCacheKey(
  orgType: string,
  tenantId: string,
  scope: string,
  actorKey: string,
  idempotencyKey: string
): string {
  const cleanKey = String(idempotencyKey || '').trim();
  if (!cleanKey) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, 'idempotencyKey 不可為空');
  }
  const cleanScope = String(scope || '').trim().toLowerCase();
  const cleanActor = String(actorKey || 'anon').trim().toLowerCase();
  const digest = baseHashSha256Hex(`${cleanScope}|${cleanActor}|${cleanKey}`).slice(0, 40);
  return baseBuildCacheKey('IDEM', orgType, tenantId, digest);
}

/** 將任意 TTL 安全夾限於 GAS CacheService 21,600 秒硬上限內 */
function clampIdempotencyTtlSec(rawTtlSec: number | undefined, fallbackSec: number): number {
  const candidate = Number(rawTtlSec ?? fallbackSec);
  if (!Number.isFinite(candidate) || candidate <= 0) {
    return fallbackSec;
  }
  return Math.max(10, Math.min(BASE_DEFAULTS.CACHE_MAX_TTL_SEC, Math.floor(candidate)));
}

/** 解析快取內冪等紀錄（損毀 JSON 視為無效並允許重新認領） */
function parseStoredEntry<T>(raw: string | null): StoredIdempotencyEntry<T> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      ((parsed as StoredIdempotencyEntry<T>).status === 'IN_FLIGHT' ||
        (parsed as StoredIdempotencyEntry<T>).status === 'COMPLETED')
    ) {
      return parsed as StoredIdempotencyEntry<T>;
    }
  } catch {
    // 損毀快取條目視為不存在
  }
  return null;
}

/**
 * 嘗試認領短時冪等鍵（採 ScriptLock 防止併發競態）：
 * - COMPLETED：回傳先前已快取之回應（或 responseCached=false 標記）
 * - IN_FLIGHT：已有同鍵請求正在執行中（或鎖忙無法安全判定，Fail-Closed 回傳 IN_FLIGHT）
 * - CLAIMED：成功寫入 IN_FLIGHT 佔位，呼叫端可執行實際寫入
 */
export function baseClaimIdempotencyKey<T = unknown>(
  orgType: string,
  tenantId: string,
  scope: string,
  actorKey: string,
  idempotencyKey: string,
  inFlightTtlSec?: number
): BaseIdempotencyCheckResult<T> {
  const cacheKey = buildIdempotencyCacheKey(orgType, tenantId, scope, actorKey, idempotencyKey);
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS);
  if (!hasLock) {
    return { status: 'IN_FLIGHT', responseCached: false };
  }

  try {
    const existing = parseStoredEntry<T>(cache.get(cacheKey));
    if (existing) {
      if (existing.status === 'COMPLETED') {
        return {
          status: 'COMPLETED',
          responseCached: Boolean(existing.responseCached),
          cachedResult: existing.responseCached ? existing.result : undefined,
        };
      }
      return { status: 'IN_FLIGHT', responseCached: false };
    }

    const ttl = clampIdempotencyTtlSec(inFlightTtlSec, BASE_DEFAULTS.IDEMPOTENCY_IN_FLIGHT_TTL_SEC);
    const marker: StoredIdempotencyEntry = {
      status: 'IN_FLIGHT',
      claimedAt: Date.now(),
    };
    cache.put(cacheKey, JSON.stringify(marker), ttl);
    return { status: 'CLAIMED', responseCached: false };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 標記冪等鍵為已完成並視大小決定是否快取完整回應（超過 90KB 僅存已完成標記防爆 100KB 上限）
 */
export function baseCompleteIdempotencyKey<T = unknown>(
  orgType: string,
  tenantId: string,
  scope: string,
  actorKey: string,
  idempotencyKey: string,
  result: T,
  ttlSec?: number
): { stored: boolean; responseCached: boolean } {
  const cacheKey = buildIdempotencyCacheKey(orgType, tenantId, scope, actorKey, idempotencyKey);
  const cache = CacheService.getScriptCache();
  const ttl = clampIdempotencyTtlSec(ttlSec, BASE_DEFAULTS.IDEMPOTENCY_TTL_SEC);

  let serializedFull: string | null = null;
  try {
    serializedFull = JSON.stringify({
      status: 'COMPLETED',
      responseCached: true,
      completedAt: Date.now(),
      result,
    } satisfies StoredIdempotencyEntry<T>);
  } catch {
    serializedFull = null;
  }

  if (serializedFull) {
    const byteLen = Utilities.newBlob(serializedFull, 'application/json').getBytes().length;
    if (byteLen <= BASE_DEFAULTS.IDEMPOTENCY_MAX_CACHE_BYTES) {
      cache.put(cacheKey, serializedFull, ttl);
      return { stored: true, responseCached: true };
    }
  }

  const markerOnly: StoredIdempotencyEntry = {
    status: 'COMPLETED',
    responseCached: false,
    completedAt: Date.now(),
  };
  cache.put(cacheKey, JSON.stringify(markerOnly), ttl);
  return { stored: true, responseCached: false };
}

/** 寫入失敗時主動釋放 IN_FLIGHT 冪等佔位，允許客戶端修正後重試 */
export function baseReleaseIdempotencyKey(
  orgType: string,
  tenantId: string,
  scope: string,
  actorKey: string,
  idempotencyKey: string
): void {
  try {
    const cacheKey = buildIdempotencyCacheKey(orgType, tenantId, scope, actorKey, idempotencyKey);
    CacheService.getScriptCache().remove(cacheKey);
  } catch {
    // 清理失敗不遮蔽原始業務錯誤
  }
}
