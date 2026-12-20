/**
 * @layer core
 * @responsibility 定義 Tier 2 核心治理引擎常數、RBAC 權重表、保留命名空間與標準錯誤碼
 * @sideEffects 無
 * @invariants 保留命名空間禁止被下游業務 Action 覆寫；RBAC 權重由 GUEST(0) 至 OWNER(4) 嚴格遞增
 */

import type { CoreUserRole } from '../types/core';

export const CORE_DEFAULTS = Object.freeze({
  VERSION: '1.2.0',
  ORG_NAMESPACE: 'site',
  DEFAULT_SITE_PATH: 'default',
  DEFAULT_LANG: 'zh-TW',
  WHITELIST_FILE: 'whitelist.enc.json',
  OPS_SETTINGS_FILE: 'ops-settings.json',
  GUEST_PASSES_FILE: 'guest-passes.enc.json',
  SHEET_LEDGER_FILE: '_sheet-idempotency-ledger.json',
  DAILY_TRIGGER_HANDLER: 'runDailyMaintenanceJob',
  WEEKLY_TRIGGER_HANDLER: 'runWeeklyBackupJob',
  DAILY_TRIGGER_HOUR: 3,
  WEEKLY_TRIGGER_HOUR: 4,
});

export const CORE_DEFAULT_METRIC_KEYS = Object.freeze([
  'api.requests',
  'public.views',
  'member.views',
] as readonly string[]);

export const CORE_RESERVED_NAMESPACES = Object.freeze([
  'system.',
  'auth.',
  'authz.',
  'view.',
  'ssot.',
  'lock.',
  'audit.',
  'history.',
  'sheet.',
  'export.',
  'analytics.',
] as readonly string[]);

export const CORE_ROLE_LEVELS: Readonly<Record<CoreUserRole, number>> = Object.freeze({
  GUEST: 0,
  MEMBER: 1,
  EDITOR: 2,
  ADMIN: 3,
  OWNER: 4,
});

export const CORE_ERRORS = Object.freeze({
  OK: 'OK',
  ERR_CORE_INVALID_REQUEST: 'ERR_CORE_INVALID_REQUEST',
  ERR_CORE_METHOD_NOT_ALLOWED: 'ERR_CORE_METHOD_NOT_ALLOWED',
  ERR_CORE_UNKNOWN_ACTION: 'ERR_CORE_UNKNOWN_ACTION',
  ERR_CORE_AUTHZ_FORBIDDEN: 'ERR_CORE_AUTHZ_FORBIDDEN',
  ERR_CORE_MEMBERSHIP_EXPIRED: 'ERR_CORE_MEMBERSHIP_EXPIRED',
  ERR_CORE_ACCOUNT_SUSPENDED: 'ERR_CORE_ACCOUNT_SUSPENDED',
  ERR_CORE_READ_ONLY_MODE: 'ERR_CORE_READ_ONLY_MODE',
  ERR_CORE_LAST_OWNER_PROTECTED: 'ERR_CORE_LAST_OWNER_PROTECTED',
  ERR_CORE_GUEST_PASS_INVALID: 'ERR_CORE_GUEST_PASS_INVALID',
  ERR_CORE_RATE_LIMIT: 'ERR_CORE_RATE_LIMIT',
  ERR_CORE_NOT_FOUND: 'ERR_CORE_NOT_FOUND',
  ERR_CORE_SHEET_IDEMPOTENCY_CONFLICT: 'ERR_CORE_SHEET_IDEMPOTENCY_CONFLICT',
  ERR_CORE_IDEMPOTENCY_IN_FLIGHT: 'ERR_CORE_IDEMPOTENCY_IN_FLIGHT',
  ERR_CORE_IDEMPOTENCY_CONFLICT: 'ERR_CORE_IDEMPOTENCY_CONFLICT',
  ERR_CORE_SCHEMA_VERSION_UNSUPPORTED: 'ERR_CORE_SCHEMA_VERSION_UNSUPPORTED',
  ERR_CORE_INTERNAL_ERROR: 'ERR_CORE_INTERNAL_ERROR',
});
