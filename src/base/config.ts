/**
 * @layer base
 * @responsibility 定義 Tier 1 核心常數、錯誤碼、分區策略表（BASE_ZONE_POLICIES）、根目錄 ID 鎖定與快取鍵原語
 * @sideEffects PropertiesService, DriveApp, Utilities（皆為 Lazy 執行，無頂層副作用）
 * @invariants 根目錄首次解析後必鎖定 ID 至 ScriptProperties；_vault 分區必設為 encrypted=true 且 usePublicCache=false
 */

import type {
  BaseResolvedRoot,
  BaseRole,
  BaseStandardResponse,
  BaseStorageZone,
  BaseTenantStatus,
  BaseZonePolicy,
} from '../types/base';

export const BASE_DEFAULTS = Object.freeze({
  VERSION: '1.0.0',
  TIMEZONE: 'Asia/Taipei',
  DEFAULT_ROOT_FOLDER_NAME: 'G-Base-Root',
  SYSTEM_DIR_NAME: '_base-system',
  TENANT_SUBDIRS: Object.freeze(['public', 'member', 'data', '_vault'] as readonly BaseStorageZone[]),
  VAULT_HISTORY_DIR: '_history',
  VAULT_TRASH_DIR: '_trash',
  VAULT_AUDIT_PENDING_DIR: '_audit-pending',
  VAULT_AUDIT_DEADLETTER_DIR: '_audit-deadletter',
  ANALYTICS_DAILY_FILE: '_analytics-daily.json',
  ANALYTICS_RETENTION_DAYS: 90,
  ANALYTICS_BUCKET_TTL_SEC: 21600,
  APPROVED_DEVICES_FILE: 'approved-devices.json',
  TRASH_RETENTION_DAYS: 30,
  MAX_TENANTS_PER_INSTANCE: 5,
  MAX_DEVICES_PER_USER: 3,
  DEVICE_TTL_DAYS: 90,
  OTP_TTL_SEC: 180,
  OTP_MAX_ATTEMPTS: 3,
  OTP_COOLDOWN_SEC: 60,
  OTP_DAILY_USER_LIMIT: 5,
  RECOVERY_MAX_ATTEMPTS_PER_HOUR: 5,
  GUEST_PASS_MAX_ATTEMPTS_PER_HOUR: 10,
  MAIL_EMERGENCY_RESERVE: 15,
  MAIL_ALERT_MIN_QUOTA: 3,
  EDIT_LOCK_TTL_SEC: 90,
  LOCK_WAIT_SHORT_MS: 5000,
  LOCK_WAIT_WRITE_MS: 10000,
  LOCK_WAIT_CIRCUIT_MS: 3000,
  FOLDER_CACHE_TTL_SEC: 21600,
  HOUR_BUCKET_TTL_SEC: 3900,
  ALERT_DEDUP_TTL_SEC: 7200,
  DAY_TTL_SEC: 86400,
  CACHE_MAX_TTL_SEC: 21600,
  CACHE_MAX_BYTES: 51200,
  CACHE_BASE_TTL_SEC: 300,
  CACHE_JITTER_SEC: 300,
  NEGATIVE_CACHE_TTL_SEC: 60,
  PROPERTIES_MAX_VALUE_BYTES: 8800,
  HISTORY_MAX_VERSIONS: 5,
  AUDIT_MAX_BYTES: 2097152,
  AUDIT_CHUNK_MAX_BYTES: 65536,
  AUDIT_SHEET_MAX_ROWS: 50000,
  AUDIT_FLUSH_SOFT_LIMIT_MS: 240000,
  AUDIT_FLUSH_MAX_RETRIES: 3,
  IDEMPOTENCY_TTL_SEC: 600,
  IDEMPOTENCY_IN_FLIGHT_TTL_SEC: 120,
  IDEMPOTENCY_MAX_CACHE_BYTES: 90000,
  GOOGLE_SHEET_MIME_TYPE: 'application/vnd.google-apps.spreadsheet',
  HOURLY_WRITE_CIRCUIT_LIMIT: 300,
  HEARTBEAT_STALE_HOURS: 36,
  BACKUP_MAX_ATTACHMENT_BYTES: 20971520,
  BACKUP_MAX_ZIP_SOURCE_BYTES: 47185920,
});

export const BASE_SYS_KEYS = Object.freeze({
  ROOT_FOLDER_ID: 'GBASE:SYS:ROOT_FOLDER_ID',
  ROOT_FOLDER_NAME: 'GBASE:SYS:ROOT_FOLDER_NAME',
  TENANTS: 'GBASE:SYS:TENANTS',
  RECOVERY_HASH: 'GBASE:SYS:RECOVERY_HASH',
  HEALTH_FLAGS: 'GBASE:SYS:HEALTH_FLAGS',
  BACKUP_EMAIL: 'GBASE:SYS:BACKUP_EMAIL',
  GOOGLE_CLIENT_ID: 'GBASE:SYS:GOOGLE_CLIENT_ID',
});

export const BASE_TENANT_STATUS: Readonly<Record<BaseTenantStatus, BaseTenantStatus>> = Object.freeze({
  ACTIVE: 'ACTIVE',
  READ_ONLY: 'READ_ONLY',
  MIGRATED: 'MIGRATED',
  SUSPENDED: 'SUSPENDED',
});

export const BASE_ROLES: Readonly<Record<BaseRole, BaseRole>> = Object.freeze({
  VIEWER: 'VIEWER',
  EDITOR: 'EDITOR',
  ADMIN: 'ADMIN',
  OWNER: 'OWNER',
});

export const BASE_ERRORS = Object.freeze({
  OK: 'OK',
  ERR_BASE_AUTH_UNAUTHORIZED: 'ERR_BASE_AUTH_UNAUTHORIZED',
  ERR_BASE_AUTH_CONFIG_MISSING: 'ERR_BASE_AUTH_CONFIG_MISSING',
  ERR_BASE_AUTH_DEVICE_UNBOUND: 'ERR_BASE_AUTH_DEVICE_UNBOUND',
  ERR_BASE_AUTH_FINGERPRINT_MISMATCH: 'ERR_BASE_AUTH_FINGERPRINT_MISMATCH',
  ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED: 'ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED',
  ERR_BASE_AUTH_OTP_INVALID: 'ERR_BASE_AUTH_OTP_INVALID',
  ERR_BASE_AUTH_OTP_RATE_LIMIT: 'ERR_BASE_AUTH_OTP_RATE_LIMIT',
  ERR_BASE_AUTH_RECOVERY_RATE_LIMIT: 'ERR_BASE_AUTH_RECOVERY_RATE_LIMIT',
  ERR_BASE_MAIL_QUOTA_RESERVED: 'ERR_BASE_MAIL_QUOTA_RESERVED',
  ERR_BASE_TENANT_INACTIVE: 'ERR_BASE_TENANT_INACTIVE',
  ERR_BASE_STORAGE_NOT_FOUND: 'ERR_BASE_STORAGE_NOT_FOUND',
  ERR_BASE_VERSION_CONFLICT: 'ERR_BASE_VERSION_CONFLICT',
  ERR_BASE_LOCK_CONFLICT: 'ERR_BASE_LOCK_CONFLICT',
  ERR_BASE_CIRCUIT_OPEN: 'ERR_BASE_CIRCUIT_OPEN',
  ERR_BASE_INVALID_PAYLOAD: 'ERR_BASE_INVALID_PAYLOAD',
  ERR_BASE_CRYPTO_INTEGRITY: 'ERR_BASE_CRYPTO_INTEGRITY',
});

/**
 * Strategy 模式：集中宣告四分區之快取與加密策略
 */
export const BASE_ZONE_POLICIES: Readonly<Record<BaseStorageZone, BaseZonePolicy>> = Object.freeze({
  public: Object.freeze({ usePublicCache: true, encrypted: false }),
  member: Object.freeze({ usePublicCache: false, encrypted: false }),
  data: Object.freeze({ usePublicCache: false, encrypted: false }),
  _vault: Object.freeze({ usePublicCache: false, encrypted: true }),
});

const ROOT_CACHE_GLOBAL_KEY = '__GAS_CORE_EXEC_ROOT_CACHE__';

function getExecRootCache(): BaseResolvedRoot | null {
  return ((globalThis as Record<string, unknown>)[ROOT_CACHE_GLOBAL_KEY] as BaseResolvedRoot | null) ?? null;
}

function setExecRootCache(val: BaseResolvedRoot | null): void {
  (globalThis as Record<string, unknown>)[ROOT_CACHE_GLOBAL_KEY] = val;
}

/** 清除單次執行生命週期內的根目錄記憶體快取（供根目錄異動或測試環境隔離使用） */
export function baseResetRuntimeCache(): void {
  setExecRootCache(null);
}

/** 判斷字串是否為合法的儲存分區 */
export function baseIsValidStorageZone(zone: string): zone is BaseStorageZone {
  return Object.prototype.hasOwnProperty.call(BASE_ZONE_POLICIES, zone);
}

/** 解析並鎖定當前啟用的 Google Drive 根目錄（ID 優先並自動回寫防手動改名） */
export function baseResolveActiveRoot(): BaseResolvedRoot {
  const cached = getExecRootCache();
  if (cached) {
    return cached;
  }

  const props = PropertiesService.getScriptProperties();
  let folderId = (props.getProperty(BASE_SYS_KEYS.ROOT_FOLDER_ID) || '').trim();
  let folder: GoogleAppsScript.Drive.Folder | null = null;

  if (folderId) {
    try {
      const candidate = DriveApp.getFolderById(folderId);
      if (!candidate.isTrashed()) {
        folder = candidate;
      }
    } catch {
      folder = null;
    }
  }

  if (!folder) {
    const targetName = (
      props.getProperty(BASE_SYS_KEYS.ROOT_FOLDER_NAME) || BASE_DEFAULTS.DEFAULT_ROOT_FOLDER_NAME
    ).trim();

    const iter = DriveApp.getFoldersByName(targetName);
    while (iter.hasNext()) {
      const candidate = iter.next();
      if (!candidate.isTrashed()) {
        folder = candidate;
        break;
      }
    }

    if (!folder) {
      folder = DriveApp.createFolder(targetName);
    }
    folderId = folder.getId();
    props.setProperty(BASE_SYS_KEYS.ROOT_FOLDER_ID, folderId);
  }

  const folderName = folder.getName();
  const rootNs = folderId.slice(0, 12);
  const resolved: BaseResolvedRoot = {
    folderId,
    folderName,
    rootNs,
  };
  setExecRootCache(resolved);
  return resolved;
}

/** 產生隔離於當前根目錄命名空間的系統屬性鍵名 */
export function baseGetRootScopedPropKey(suffix: string): string {
  const root = baseResolveActiveRoot();
  return `GBASE:${root.rootNs}:${suffix}`;
}

/** 產生隔離於根目錄與站台分區的 CacheService 鍵名（超過 240 字元自動 SHA-256 截斷） */
export function baseBuildCacheKey(type: string, orgType: string, tenantId: string, key: string): string {
  const root = baseResolveActiveRoot();
  const safeOrg = (orgType || 'sys').toLowerCase().trim();
  const safeTenant = (tenantId || 'global').toLowerCase().trim();
  const raw = `GBASE:${root.rootNs}:${type}:${safeOrg}:${safeTenant}:${key}`;
  if (raw.length <= 240) {
    return raw;
  }
  const digest = Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw)
  ).slice(0, 32);
  return `GBASE:${root.rootNs}:${type}:HASH:${digest}`;
}

/** 安全萃取例外訊息字串（相容 Error 與非 Error 拋出值） */
export function baseFormatErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

/** 組裝底座標準 JSON 回應封包 */
export function baseBuildStandardResponse<T = unknown>(
  ok: boolean,
  code: string,
  data?: T | null,
  message?: string
): BaseStandardResponse<T> {
  return {
    ok: Boolean(ok),
    code: code || (ok ? BASE_ERRORS.OK : BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD),
    data: data !== undefined ? data : null,
    message: message || '',
    ts: new Date().toISOString(),
  };
}
