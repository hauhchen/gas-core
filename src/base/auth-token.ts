/**
 * @layer base
 * @responsibility Google GIS id_token Fail-Closed 驗證（含 5 分鐘快取）與系統租戶白名單存取檢查
 * @sideEffects UrlFetchApp, PropertiesService, CacheService
 * @invariants 未設定 GOOGLE_CLIENT_ID 時必須 Fail-Closed 回傳 ERR_BASE_AUTH_CONFIG_MISSING；必須校驗 iss、aud、exp 與 email_verified
 */

import type { BaseIdTokenVerifyResult, BaseTenantAccessResult, BaseTenantRecord } from '../types/base';
import { BASE_ERRORS, BASE_SYS_KEYS, BASE_TENANT_STATUS, baseBuildCacheKey } from './config';
import { baseHashSha256Hex } from './crypto';

const BASE_VALID_GOOGLE_ISSUERS = Object.freeze(['https://accounts.google.com', 'accounts.google.com']);

interface GoogleTokenInfoClaims {
  iss?: string;
  aud?: string;
  exp?: string | number;
  email_verified?: string | boolean;
  email?: string;
  sub?: string;
  name?: string;
}

/** 建立 id_token 驗證失敗回應 */
function buildUnauthorizedTokenResult(code: string, message: string): BaseIdTokenVerifyResult {
  return {
    ok: false,
    code,
    email: '',
    sub: '',
    name: '',
    message,
  };
}

/** 驗證 Google GIS id_token（Fail-Closed 檢驗 aud / iss / exp / email_verified，快取最長 5 分鐘） */
export function baseVerifyGoogleIdToken(idToken?: string): BaseIdTokenVerifyResult {
  const token = (idToken || '').trim();
  if (!token) {
    return buildUnauthorizedTokenResult(
      BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
      '缺少 Google 登入憑證 (id_token)'
    );
  }

  const tokenHash = baseHashSha256Hex(token).slice(0, 32);
  const cacheKey = baseBuildCacheKey('AUTH', 'sys', 'token', tokenHash);
  const cache = CacheService.getScriptCache();
  const cached = cache.get(cacheKey);
  if (cached) {
    return JSON.parse(cached) as BaseIdTokenVerifyResult;
  }

  try {
    const resp = UrlFetchApp.fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`,
      { muteHttpExceptions: true }
    );
    if (resp.getResponseCode() !== 200) {
      return buildUnauthorizedTokenResult(
        BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
        'Google 登入憑證無效或已過期'
      );
    }

    const claims = JSON.parse(resp.getContentText()) as GoogleTokenInfoClaims;
    if (claims.iss && BASE_VALID_GOOGLE_ISSUERS.indexOf(String(claims.iss)) === -1) {
      return buildUnauthorizedTokenResult(
        BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
        'Google 憑證簽發者 (iss) 不合法'
      );
    }

    const expectedAud = (
      PropertiesService.getScriptProperties().getProperty(BASE_SYS_KEYS.GOOGLE_CLIENT_ID) || ''
    ).trim();
    if (!expectedAud) {
      return buildUnauthorizedTokenResult(
        BASE_ERRORS.ERR_BASE_AUTH_CONFIG_MISSING,
        '系統尚未設定 GBASE:SYS:GOOGLE_CLIENT_ID，已拒絕登入驗證（Fail-Closed）'
      );
    }

    if (claims.aud !== expectedAud) {
      return buildUnauthorizedTokenResult(
        BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
        'Google Client ID (aud) 不符'
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.exp || Number(claims.exp) <= nowSec) {
      return buildUnauthorizedTokenResult(
        BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
        'Google 登入憑證已過期，請重新登入'
      );
    }

    if (claims.email_verified !== 'true' && claims.email_verified !== true) {
      return buildUnauthorizedTokenResult(
        BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
        'Google 帳號信箱尚未完成驗證'
      );
    }

    const cleanEmail = String(claims.email || '').toLowerCase().trim();
    const result: BaseIdTokenVerifyResult = {
      ok: true,
      code: BASE_ERRORS.OK,
      email: cleanEmail,
      sub: String(claims.sub || cleanEmail),
      name: String(claims.name || cleanEmail),
      message: 'OK',
    };

    const ttlSec = Math.min(300, Math.max(30, Number(claims.exp) - nowSec - 10));
    cache.put(cacheKey, JSON.stringify(result), ttlSec);
    return result;
  } catch {
    return buildUnauthorizedTokenResult(
      BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
      '驗證 Google 憑證時發生連線異常'
    );
  }
}

/** 檢查帳號於系統租戶清單中的授權角色與狀態 */
export function baseCheckTenantAccess(
  orgType: string,
  tenantId: string,
  email: string
): BaseTenantAccessResult {
  const props = PropertiesService.getScriptProperties();
  const rawTenants = props.getProperty(BASE_SYS_KEYS.TENANTS);
  const tenantsMap: Record<string, BaseTenantRecord> = rawTenants
    ? (JSON.parse(rawTenants) as Record<string, BaseTenantRecord>)
    : {};
  const key = `${orgType}:${tenantId}`.toLowerCase().trim();
  const tenant = tenantsMap[key];

  if (!tenant) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND,
      role: '',
      tenant: null,
      message: `找不到指定的租戶設定 (${key})`,
    };
  }
  if (tenant.status !== BASE_TENANT_STATUS.ACTIVE) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_TENANT_INACTIVE,
      role: '',
      tenant,
      message: `此群組目前狀態為 ${tenant.status}，已暫停寫入操作`,
    };
  }

  const members = tenant.members || {};
  const role = (members[email.toLowerCase().trim()] || '').toUpperCase();
  if (!role) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
      role: '',
      tenant,
      message: `您的帳號 (${email}) 不在此群組授權白名單內`,
    };
  }

  return { ok: true, code: BASE_ERRORS.OK, role, tenant, message: 'OK' };
}
