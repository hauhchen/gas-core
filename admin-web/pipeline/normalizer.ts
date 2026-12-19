/**
 * @layer admin-pipeline
 * @responsibility 將後端 CoreApiResponse 或前端 ApiResponse 正規化為統一 ApiEnvelope 並映射標準錯誤碼
 * @sideEffects 無（純函式，零 DOM、零 I/O）
 * @invariants 必保留 rawCode 與 requestId 供追蹤；所有 ERR_BASE_* / ERR_CORE_* 依策略表精準映射
 */

import type { AdminErrorCode, ApiResponse } from '../types';

export const CORE_ERROR_CODE_MAP: Readonly<Record<string, AdminErrorCode>> = Object.freeze({
  ERR_BASE_AUTH_UNAUTHORIZED: 'UNAUTHENTICATED',
  ERR_BASE_AUTH_CONFIG_MISSING: 'UNAUTHENTICATED',
  ERR_BASE_AUTH_DEVICE_UNBOUND: 'DEVICE_2FA_REQUIRED',
  ERR_BASE_AUTH_FINGERPRINT_MISMATCH: 'DEVICE_2FA_REQUIRED',
  ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED: 'DEVICE_2FA_REQUIRED',
  ERR_CORE_AUTHZ_FORBIDDEN: 'FORBIDDEN',
  ERR_CORE_MEMBERSHIP_EXPIRED: 'FORBIDDEN',
  ERR_CORE_ACCOUNT_SUSPENDED: 'FORBIDDEN',
  ERR_CORE_READ_ONLY_MODE: 'READ_ONLY',
  ERR_BASE_LOCK_CONFLICT: 'LOCK_CONFLICT',
  ERR_BASE_VERSION_CONFLICT: 'LOCK_CONFLICT',
  ERR_CORE_RATE_LIMIT: 'RATE_LIMITED',
  ERR_BASE_CIRCUIT_OPEN: 'RATE_LIMITED',
  ERR_CORE_INVALID_REQUEST: 'INVALID_REQUEST',
  ERR_CORE_INTERNAL_ERROR: 'INTERNAL_ERROR',
});

/** 將後端原始錯誤碼正規化為前端語意錯誤碼 */
export function normalizeErrorCode(rawCode: string | undefined): AdminErrorCode {
  const clean = String(rawCode || '').trim();
  if (!clean) {
    return 'INTERNAL_ERROR';
  }
  return CORE_ERROR_CODE_MAP[clean] || clean;
}

/** 統一正規化 gas-core CoreApiResponse 與前端標準 ApiResponse */
export function normalizeApiResponse<T = unknown>(raw: unknown): ApiResponse<T> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        rawCode: 'INVALID_ENVELOPE',
        message: '後端回傳無效的回應格式',
      },
    };
  }

  const record = raw as Record<string, unknown>;
  const ok = Boolean(record.ok);
  const requestId = typeof record.requestId === 'string' ? record.requestId : undefined;
  const rawMeta = record.meta && typeof record.meta === 'object' ? (record.meta as Record<string, unknown>) : undefined;

  const meta = rawMeta
    ? {
        version: typeof rawMeta.version === 'string' ? rawMeta.version : undefined,
        readOnlyMode: typeof rawMeta.readOnlyMode === 'boolean' ? rawMeta.readOnlyMode : undefined,
        notModified: typeof rawMeta.notModified === 'boolean' ? rawMeta.notModified : undefined,
      }
    : undefined;

  if (ok) {
    return {
      ok: true,
      requestId,
      data: record.data as T,
      meta,
    };
  }

  // 優先相容已具備 error 物件之前端標準格式，其次相容 gas-core 的 { code, message }
  const errObj = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : null;
  const rawCode = String(errObj?.rawCode || errObj?.code || record.code || 'INTERNAL_ERROR');
  const code = normalizeErrorCode(String(errObj?.code || record.code || 'INTERNAL_ERROR'));
  const message = String(errObj?.message || record.message || code);

  return {
    ok: false,
    requestId,
    meta,
    error: {
      code,
      rawCode,
      message,
    },
  };
}
