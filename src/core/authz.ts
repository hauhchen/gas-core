/**
 * @layer core
 * @responsibility 5 級 RBAC 角色授權、加密白名單完整 CRUD（查詢／新增更新／移除）與最後一位 ACTIVE OWNER 保護
 * @sideEffects base/storage, base/audit-buffer, base/ops-tools
 * @invariants 系統必至少保留 1 位 ACTIVE OWNER；僅 OWNER 可指派、修改或移除 OWNER；零直接 GAS API 呼叫
 */

import { baseAppendAuditLog } from '../base/audit-buffer';
import { baseGetEffectiveUserEmail } from '../base/ops-tools';
import { baseReadJson, baseWriteJson } from '../base/storage';
import type {
  CoreAccountStatus,
  CoreLifecycleHooks,
  CoreRequestContext,
  CoreResolvedUserAccess,
  CoreUserRole,
  CoreWhitelistEntry,
  CoreWhitelistListFilter,
  CoreWhitelistListResult,
  CoreWhitelistRemoveResult,
  CoreWhitelistStore,
  CoreWhitelistUserView,
} from '../types/core';
import { GasAppError } from '../types/error';
import { CORE_DEFAULTS, CORE_ERRORS, CORE_ROLE_LEVELS } from './config';

/** 讀取或初始化站台加密白名單（_vault/whitelist.enc.json） */
function loadWhitelistWithMeta(sitePath: string): { store: CoreWhitelistStore; lastUpdated: string | null } {
  const res = baseReadJson<CoreWhitelistStore>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    sitePath,
    '_vault',
    CORE_DEFAULTS.WHITELIST_FILE
  );
  if (res.ok && res.data && res.data.users) {
    return { store: res.data, lastUpdated: res.lastUpdated };
  }

  const effectiveEmail = baseGetEffectiveUserEmail();
  const seedStore: CoreWhitelistStore = {
    users: {},
    updatedAt: new Date().toISOString(),
  };
  if (effectiveEmail) {
    seedStore.users[effectiveEmail] = {
      email: effectiveEmail,
      name: 'System Owner',
      role: 'OWNER',
      status: 'ACTIVE',
      expiresAt: null,
      updatedAt: new Date().toISOString(),
      updatedBy: 'system-bootstrap',
    };
  }
  return { store: seedStore, lastUpdated: null };
}

/** 依到期時間計算白名單成員即時有效狀態 */
function resolveEffectiveAccountStatus(entry: CoreWhitelistEntry, nowMs: number): CoreAccountStatus {
  if (entry.status === 'ACTIVE' && entry.expiresAt) {
    const expMs = Date.parse(entry.expiresAt);
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      return 'EXPIRED';
    }
  }
  return entry.status;
}

/** 查詢單一使用者於指定站台之白名單紀錄（供核心模組跨層核驗與顯示識別） */
export function coreGetWhitelistUserEntry(sitePath: string, email: string | null): CoreWhitelistEntry | null {
  if (!email) {
    return null;
  }
  const cleanEmail = email.toLowerCase().trim();
  if (!cleanEmail) {
    return null;
  }
  return loadWhitelistWithMeta(sitePath).store.users[cleanEmail] || null;
}

/** 解析使用者在指定站台的角色與帳號狀態（支援強型別 hooks.onResolveUserRole 動態覆寫） */
export function coreResolveUserRoleAndStatus(
  sitePath: string,
  email: string | null,
  hooks?: CoreLifecycleHooks
): CoreResolvedUserAccess {
  if (!email) {
    return { role: 'GUEST', status: 'ACTIVE', entry: null };
  }

  const cleanEmail = email.toLowerCase().trim();
  const store = loadWhitelistWithMeta(sitePath).store;
  const entry = store.users[cleanEmail] || null;

  let resolvedRole: CoreUserRole = entry ? entry.role : 'GUEST';
  const resolvedStatus: CoreAccountStatus = entry ? resolveEffectiveAccountStatus(entry, Date.now()) : 'ACTIVE';

  if (hooks?.onResolveUserRole) {
    const customRole = hooks.onResolveUserRole(cleanEmail, sitePath);
    if (customRole && CORE_ROLE_LEVELS[customRole] !== undefined) {
      resolvedRole = customRole;
    }
  }

  return { role: resolvedRole, status: resolvedStatus, entry };
}

/** 斷言當前帳號處於有效啟用狀態（非 GUEST 不可為 EXPIRED 或 SUSPENDED） */
export function coreAssertAccountActive(ctx: CoreRequestContext): void {
  if (ctx.role === 'GUEST') {
    return;
  }
  if (ctx.accountStatus === 'EXPIRED') {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_MEMBERSHIP_EXPIRED, '會員資格已到期，請先完成續約');
  }
  if (ctx.accountStatus === 'SUSPENDED') {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_ACCOUNT_SUSPENDED, '此帳號目前已被停權');
  }
}

/** 斷言當前請求者角色至少達到指定門檻（非 GUEST 自動連帶驗證帳號啟用狀態） */
export function coreAssertMinRole(
  ctx: CoreRequestContext,
  minRole: CoreUserRole,
  requireActive = true
): void {
  const currentLevel = CORE_ROLE_LEVELS[ctx.role] || 0;
  const requiredLevel = CORE_ROLE_LEVELS[minRole] || 0;
  if (currentLevel < requiredLevel) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN,
      `權限不足（需要 ${minRole}，目前為 ${ctx.role}）`
    );
  }
  if (requireActive && requiredLevel > CORE_ROLE_LEVELS.GUEST) {
    coreAssertAccountActive(ctx);
  }
}

/** 查詢站台加密白名單成員清單（ADMIN 以上，支援 role / status / keyword 篩選並回傳即時 effectiveStatus） */
export function coreListWhitelistUsers(
  ctx: CoreRequestContext,
  filter?: CoreWhitelistListFilter
): CoreWhitelistListResult {
  coreAssertMinRole(ctx, 'ADMIN');

  const { store } = loadWhitelistWithMeta(ctx.sitePath);
  const nowMs = Date.now();
  const roleFilter = filter?.role;
  const statusFilter = filter?.status;
  const keyword = typeof filter?.keyword === 'string' ? filter.keyword.trim().toLowerCase() : '';

  const users: CoreWhitelistUserView[] = Object.keys(store.users)
    .map((key) => {
      const entry = store.users[key];
      return {
        ...entry,
        effectiveStatus: resolveEffectiveAccountStatus(entry, nowMs),
      };
    })
    .filter((item) => {
      if (roleFilter && item.role !== roleFilter) {
        return false;
      }
      if (statusFilter && item.effectiveStatus !== statusFilter) {
        return false;
      }
      if (keyword) {
        const haystack = [item.email, item.name || '', item.externalRef || '', item.note || '']
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      const roleDiff = (CORE_ROLE_LEVELS[b.role] || 0) - (CORE_ROLE_LEVELS[a.role] || 0);
      if (roleDiff !== 0) {
        return roleDiff;
      }
      return a.email.localeCompare(b.email);
    });

  return {
    users,
    total: users.length,
    updatedAt: store.updatedAt,
  };
}

/** 更新或新增白名單成員（內建最後一位 ACTIVE OWNER 防呆保護、高權限階層限制與選用 externalRef 關聯鍵） */
export function coreUpsertWhitelistUser(
  ctx: CoreRequestContext,
  targetEntry: {
    email: string;
    name?: string;
    role: CoreUserRole;
    status?: CoreAccountStatus;
    expiresAt?: string | null;
    externalRef?: string;
    note?: string;
  }
): CoreWhitelistEntry {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，已暫停變更白名單');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  const cleanEmail = String(targetEntry.email || '').toLowerCase().trim();
  if (!cleanEmail) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'email 為必填');
  }
  if (CORE_ROLE_LEVELS[targetEntry.role] === undefined) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, `不合法的角色 (${targetEntry.role})`);
  }

  if (targetEntry.role === 'OWNER' && ctx.role !== 'OWNER') {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '僅 OWNER 可指派最高擁有者權限');
  }

  const loaded = loadWhitelistWithMeta(ctx.sitePath);
  const store = loaded.store;
  const existing = store.users[cleanEmail];
  if (existing && existing.role === 'OWNER' && ctx.role !== 'OWNER') {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '僅 OWNER 可修改其他 OWNER 帳號');
  }

  const nextStatus: CoreAccountStatus = targetEntry.status || 'ACTIVE';
  const nextExternalRef =
    targetEntry.externalRef !== undefined
      ? String(targetEntry.externalRef).trim().slice(0, 128) || undefined
      : existing?.externalRef;
  const nextNote =
    targetEntry.note !== undefined
      ? String(targetEntry.note).trim().slice(0, 300) || undefined
      : existing?.note;

  const nextRecord: CoreWhitelistEntry = {
    email: cleanEmail,
    name: targetEntry.name !== undefined ? String(targetEntry.name).trim() : existing ? existing.name : '',
    role: targetEntry.role,
    status: nextStatus,
    expiresAt: targetEntry.expiresAt !== undefined ? targetEntry.expiresAt : null,
    ...(nextExternalRef !== undefined ? { externalRef: nextExternalRef } : {}),
    ...(nextNote !== undefined ? { note: nextNote } : {}),
    updatedAt: new Date().toISOString(),
    updatedBy: ctx.identity ? ctx.identity.email : 'system',
  };

  store.users[cleanEmail] = nextRecord;

  const activeOwners = Object.keys(store.users).filter((k) => {
    const u = store.users[k];
    return u.role === 'OWNER' && u.status === 'ACTIVE';
  });
  if (activeOwners.length === 0) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_LAST_OWNER_PROTECTED, '系統必須至少保留一位啟用中的 OWNER');
  }

  store.updatedAt = new Date().toISOString();
  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.WHITELIST_FILE,
    store,
    loaded.lastUpdated,
    ctx.identity ? ctx.identity.email : 'system'
  );
  if (!writeRes.ok) {
    throw new GasAppError(writeRes.code, writeRes.message);
  }

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'WHITELIST_UPSERT',
    actor: ctx.identity ? ctx.identity.email : 'system',
    targetEmail: cleanEmail,
    role: nextRecord.role,
    status: nextRecord.status,
    ...(nextExternalRef ? { externalRef: nextExternalRef } : {}),
  });

  return nextRecord;
}

/** 移除白名單成員（ADMIN 以上；僅 OWNER 可移除 OWNER，且強制保護最後一位 ACTIVE OWNER） */
export function coreRemoveWhitelistUser(
  ctx: CoreRequestContext,
  email: string
): CoreWhitelistRemoveResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，已暫停移除白名單');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'email 為必填');
  }

  const loaded = loadWhitelistWithMeta(ctx.sitePath);
  const store = loaded.store;
  const existing = store.users[cleanEmail];
  if (!existing) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_NOT_FOUND, `找不到白名單帳號 (${cleanEmail})`);
  }

  if (existing.role === 'OWNER' && ctx.role !== 'OWNER') {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '僅 OWNER 可移除 OWNER 帳號');
  }

  delete store.users[cleanEmail];

  const activeOwners = Object.keys(store.users).filter((k) => {
    const u = store.users[k];
    return u.role === 'OWNER' && u.status === 'ACTIVE';
  });
  if (activeOwners.length === 0) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_LAST_OWNER_PROTECTED, '系統必須至少保留一位啟用中的 OWNER');
  }

  store.updatedAt = new Date().toISOString();
  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.WHITELIST_FILE,
    store,
    loaded.lastUpdated,
    ctx.identity ? ctx.identity.email : 'system'
  );
  if (!writeRes.ok) {
    throw new GasAppError(writeRes.code, writeRes.message);
  }

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'WHITELIST_REMOVE',
    actor: ctx.identity ? ctx.identity.email : 'system',
    targetEmail: cleanEmail,
    previousRole: existing.role,
  });

  return { removed: true, email: cleanEmail };
}
