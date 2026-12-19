/**
 * @layer core
 * @responsibility auth.* 登入狀態查詢、分級 2FA 設備綁定閉環（Email OTP / 離線救援碼 / 核准 / 列表 / 撤銷）
 * @sideEffects base/auth-device-2fa, base/audit-buffer, core/authz
 * @invariants 高權限角色禁用 Email OTP；僅 OWNER 可查詢、核准或撤銷 OWNER 設備；裝置列表嚴禁外洩 tokenHash 與 fingerprintHash；零直接 GAS API 呼叫
 */

import { baseAppendAuditLog } from '../base/audit-buffer';
import {
  baseGetApprovedDevicesStore,
  baseRegisterApprovedDevice,
  baseRevokeDevice,
  baseSendEditorEmailOtp,
  baseUnlockAdminWithRecoveryCode,
  baseVerifyBoundDevice,
  baseVerifyEditorEmailOtp,
} from '../base/auth-device-2fa';
import { BASE_ERRORS } from '../base/config';
import type {
  BaseActionResult,
  BaseAuthContext,
  BaseDeviceRegistrationResult,
} from '../types/base';
import type {
  CoreAuthStatusResult,
  CoreDeviceListResult,
  CoreDeviceSummary,
  CoreRequestContext,
} from '../types/core';
import { GasAppError } from '../types/error';
import { coreAssertMinRole, coreGetWhitelistUserEntry } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS, CORE_ROLE_LEVELS } from './config';

/** 查詢當前登入者之角色、帳號狀態、基本識別（name / externalRef）與設備 2FA 綁定狀態（auth.status） */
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

  const entry = ctx.identity ? coreGetWhitelistUserEntry(ctx.sitePath, ctx.identity.email) : null;

  return {
    authenticated: Boolean(ctx.identity),
    email: ctx.identity ? ctx.identity.email : null,
    name: entry?.name || null,
    externalRef: entry?.externalRef || null,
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
  const targetEntry = coreGetWhitelistUserEntry(ctx.sitePath, targetEmail);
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

/** 查詢已綁定且未過期的裝置清單（本人 EDITOR+ 或 ADMIN+ 查指定成員；僅 OWNER 可查 OWNER；嚴禁回傳雜湊憑證） */
export function coreListBoundDevices(
  ctx: CoreRequestContext,
  payload?: Record<string, unknown>
): CoreDeviceListResult {
  coreAssertMinRole(ctx, 'EDITOR');
  if (!ctx.identity) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED, '缺少登入身分');
  }
  const requestedEmail = payload && payload.targetEmail ? String(payload.targetEmail).toLowerCase().trim() : '';
  const targetEmail = requestedEmail || ctx.identity.email.toLowerCase().trim();

  if (targetEmail !== ctx.identity.email.toLowerCase().trim()) {
    coreAssertMinRole(ctx, 'ADMIN');
    const targetEntry = coreGetWhitelistUserEntry(ctx.sitePath, targetEmail);
    if (targetEntry && targetEntry.role === 'OWNER' && ctx.role !== 'OWNER') {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '僅 OWNER 可查詢 OWNER 帳號之已綁定裝置');
    }
  }

  const nowMs = Date.now();
  const currentDeviceId = ctx.identity.deviceId || '';
  const store = baseGetApprovedDevicesStore();
  const devices: CoreDeviceSummary[] = store.devices
    .filter((d) => d.email === targetEmail && d.expiresAt > nowMs)
    .sort((a, b) => b.boundAt - a.boundAt)
    .map((d) => ({
      email: d.email,
      deviceId: d.deviceId,
      label: d.label,
      boundAt: new Date(d.boundAt).toISOString(),
      expiresAt: new Date(d.expiresAt).toISOString(),
      isCurrentDevice: targetEmail === ctx.identity!.email.toLowerCase().trim() && d.deviceId === currentDeviceId,
    }));

  return { email: targetEmail, devices };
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
    const targetEntry = coreGetWhitelistUserEntry(ctx.sitePath, targetEmail);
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
