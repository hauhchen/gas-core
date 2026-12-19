/**
 * @layer core
 * @responsibility 5 級 RBAC 角色授權、加密白名單管理、最後一位 ACTIVE OWNER 保護與 auth.* 2FA 設備綁定閉環
 * @sideEffects base/storage, base/auth-device-2fa, base/audit-buffer, base/ops-tools
 * @invariants 系統必至少保留 1 位 ACTIVE OWNER；僅 OWNER 可指派或修改 OWNER；高權限角色禁用 Email OTP；零直接 GAS API 呼叫
 */

import { baseAppendAuditLog } from '../base/audit-buffer';
import {
  baseRegisterApprovedDevice,
  baseRevokeDevice,
  baseSendEditorEmailOtp,
  baseUnlockAdminWithRecoveryCode,
  baseVerifyBoundDevice,
  baseVerifyEditorEmailOtp,
} from '../base/auth-device-2fa';
import { BASE_ERRORS } from '../base/config';
import { baseGetEffectiveUserEmail } from '../base/ops-tools';
import { baseReadJson, baseWriteJson } from '../base/storage';
import type {
  BaseActionResult,
  BaseAuthContext,
  BaseDeviceRegistrationResult,
} from '../types/base';
import type {
  CoreAccountStatus,
  CoreAuthStatusResult,
  CoreLifecycleHooks,
  CoreRequestContext,
  CoreResolvedUserAccess,
  CoreUserRole,
  CoreWhitelistEntry,
  CoreWhitelistStore,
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
  let resolvedStatus: CoreAccountStatus = entry ? entry.status : 'ACTIVE';

  if (entry && entry.expiresAt && resolvedStatus === 'ACTIVE') {
    const expMs = Date.parse(entry.expiresAt);
    if (!Number.isNaN(expMs) && expMs <= Date.now()) {
      resolvedStatus = 'EXPIRED';
    }
  }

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

/** 更新白名單成員（內建最後一位 ACTIVE OWNER 防呆保護與高權限階層限制） */
export function coreUpsertWhitelistUser(
  ctx: CoreRequestContext,
  targetEntry: {
    email: string;
    name?: string;
    role: CoreUserRole;
    status?: CoreAccountStatus;
    expiresAt?: string | null;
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
  const nextRecord: CoreWhitelistEntry = {
    email: cleanEmail,
    name: targetEntry.name || (existing ? existing.name : ''),
    role: targetEntry.role,
    status: nextStatus,
    expiresAt: targetEntry.expiresAt !== undefined ? targetEntry.expiresAt : null,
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
  });

  return nextRecord;
}

/** 查詢當前登入者之角色、帳號狀態與設備 2FA 綁定狀態（auth.status） */
export function coreGetAuthStatus(
  ctx: CoreRequestContext,
  auth: BaseAuthContext,
  payload: Record<string, unknown>
): CoreAuthStatusResult {
  const isPrivilegedRole = CORE_ROLE_LEVELS[ctx.role] >= CORE_ROLE_LEVELS.EDITOR;
  let deviceBound = !isPrivilegedRole;
  let requiresAdminApproval = false;

  if (isPrivilegedRole && ctx.identity) {
    const check = baseVerifyBoundDevice(
      ctx.identity.email,
      ctx.role,
      ctx.identity.deviceId || auth.deviceId,
      String(payload.deviceToken || auth.deviceToken || '') || undefined,
      String(payload.stableFingerprintHash || auth.stableFingerprintHash || '') || undefined
    );
    deviceBound = check.ok;
    requiresAdminApproval = check.requiresAdminApproval;
  }

  return {
    authenticated: Boolean(ctx.identity),
    email: ctx.identity ? ctx.identity.email : null,
    role: ctx.role,
    accountStatus: ctx.accountStatus,
    deviceBound,
    requiresAdminApproval,
  };
}

/** EDITOR 專屬：發送新設備 6 位數 Email OTP 驗證碼（auth.sendOtp） */
export function coreSendEditorOtp(
  ctx: CoreRequestContext,
  payload: Record<string, unknown>
): BaseActionResult {
  coreAssertMinRole(ctx, 'EDITOR');
  if (ctx.role === 'ADMIN' || ctx.role === 'OWNER') {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED,
      '高權限角色須透過已綁定設備核准或離線救援碼解鎖，不適用 Email OTP'
    );
  }
  if (!ctx.identity) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED, '缺少登入身分');
  }
  const deviceId = String(payload.deviceId || ctx.identity.deviceId || '') || undefined;
  const res = baseSendEditorEmailOtp(ctx.identity.email, deviceId);
  if (!res.ok) {
    throw new GasAppError(res.code, res.message);
  }
  return res;
}

/** EDITOR 專屬：驗證 Email OTP 並完成設備 2FA 綁定（auth.verifyOtp） */
export function coreVerifyEditorOtp(
  ctx: CoreRequestContext,
  payload: Record<string, unknown>
): BaseDeviceRegistrationResult {
  coreAssertMinRole(ctx, 'EDITOR');
  if (ctx.role === 'ADMIN' || ctx.role === 'OWNER') {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED,
      '高權限角色須透過已綁定設備核准或離線救援碼解鎖'
    );
  }
  if (!ctx.identity) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED, '缺少登入身分');
  }
  const fpHash = String(payload.stableFingerprintHash || '').trim();
  if (!fpHash) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '缺少 stableFingerprintHash');
  }
  const res = baseVerifyEditorEmailOtp(
    ctx.identity.email,
    String(payload.deviceId || ctx.identity.deviceId || '') || undefined,
    String(payload.otpCode || ''),
    fpHash,
    payload.deviceLabel ? String(payload.deviceLabel) : undefined
  );
  if (!res.ok || !res.data) {
    throw new GasAppError(res.code, res.message);
  }
  return res.data;
}

/** ADMIN / OWNER 專屬：透過 12 碼離線救援碼核准新設備（auth.unlockRecovery） */
export function coreUnlockAdminRecovery(
  ctx: CoreRequestContext,
  payload: Record<string, unknown>
): BaseDeviceRegistrationResult {
  coreAssertMinRole(ctx, 'ADMIN');
  if (!ctx.identity) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED, '缺少登入身分');
  }
  const fpHash = String(payload.stableFingerprintHash || '').trim();
  if (!fpHash) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '缺少 stableFingerprintHash');
  }
  const res = baseUnlockAdminWithRecoveryCode(
    ctx.identity.email,
    String(payload.deviceId || ctx.identity.deviceId || '') || undefined,
    String(payload.recoveryCode || ''),
    fpHash,
    payload.deviceLabel ? String(payload.deviceLabel) : undefined
  );
  if (!res.ok || !res.data) {
    throw new GasAppError(res.code, res.message);
  }
  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'AUTH_UNLOCK_RECOVERY',
    actor: ctx.identity.email,
    deviceId: res.data.deviceId,
  });
  return res.data;
}

/** 已綁定之 ADMIN / OWNER 直接核准新設備（auth.approveDevice；僅 OWNER 可核准 OWNER 設備） */
export function coreApproveDevice(
  ctx: CoreRequestContext,
  payload: Record<string, unknown>
): BaseDeviceRegistrationResult {
  coreAssertMinRole(ctx, 'ADMIN');
  const targetEmail = String(payload.targetEmail || '').toLowerCase().trim();
  const fpHash = String(payload.stableFingerprintHash || '').trim();
  if (!targetEmail || !fpHash) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'targetEmail 與 stableFingerprintHash 為必填');
  }
  const targetEntry = loadWhitelistWithMeta(ctx.sitePath).store.users[targetEmail];
  if (targetEntry && targetEntry.role === 'OWNER' && ctx.role !== 'OWNER') {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '僅 OWNER 可核准 OWNER 帳號之設備');
  }
  const reg = baseRegisterApprovedDevice(
    targetEmail,
    payload.deviceId ? String(payload.deviceId) : undefined,
    fpHash,
    payload.deviceLabel ? String(payload.deviceLabel) : undefined
  );
  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'AUTH_APPROVE_DEVICE',
    actor: ctx.identity ? ctx.identity.email : 'admin',
    targetEmail,
    deviceId: reg.deviceId,
  });
  return reg;
}

/** 撤銷已綁定設備授權（本人或 ADMIN 以上可操作；僅 OWNER 可撤銷 OWNER 設備，auth.revokeDevice） */
export function coreRevokeDevice(
  ctx: CoreRequestContext,
  payload: Record<string, unknown>
): BaseActionResult {
  coreAssertMinRole(ctx, 'EDITOR');
  if (!ctx.identity) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED, '缺少登入身分');
  }
  const targetEmail = String(payload.targetEmail || ctx.identity.email).toLowerCase().trim();
  const targetDeviceId = String(payload.deviceId || '').trim();
  if (!targetDeviceId) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'deviceId 為必填');
  }
  if (targetEmail !== ctx.identity.email) {
    coreAssertMinRole(ctx, 'ADMIN');
    const targetEntry = loadWhitelistWithMeta(ctx.sitePath).store.users[targetEmail];
    if (targetEntry && targetEntry.role === 'OWNER' && ctx.role !== 'OWNER') {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '僅 OWNER 可撤銷 OWNER 帳號之設備');
    }
  }
  const res = baseRevokeDevice(targetEmail, targetDeviceId);
  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'AUTH_REVOKE_DEVICE',
    actor: ctx.identity.email,
    targetEmail,
    deviceId: targetDeviceId,
  });
  return res;
}
