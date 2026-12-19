/**
 * @layer base
 * @responsibility 寫入角色分級 2FA 設備指紋綁定、EDITOR 6 位數 Email OTP、ADMIN/OWNER 12 碼救援碼與設備撤銷
 * @sideEffects DriveApp (via storage), CacheService, LockService, PropertiesService, MailApp, Utilities
 * @invariants 憑證與雜湊比對必用常數時間比對；OTP 錯誤維持剩餘 TTL 不延長且滿 3 次即作廢；救援碼每小時限誤 5 次並觸發安全告警
 */

import type {
  BaseActionResult,
  BaseApprovedDeviceRecord,
  BaseApprovedDevicesStore,
  BaseDeviceRegistrationResult,
  BaseDeviceVerifyResult,
  BaseOtpChallengeRecord,
} from '../types/base';
import { baseSendAlertOnce } from './alert';
import { BASE_DEFAULTS, BASE_ERRORS, BASE_ROLES, BASE_SYS_KEYS, baseBuildCacheKey } from './config';
import { baseHashSha256Hex, baseIsConstantTimeEqualStr } from './crypto';
import {
  baseCheckRateLimit,
  baseConsumeRateLimit,
  baseIncrementRateCounter,
  baseResetRateCounter,
} from './rate-limit';
import { baseReadSystemJson, baseWriteSystemJsonNoLock } from './storage';

export const BASE_APPROVED_DEVICES_FILE = BASE_DEFAULTS.APPROVED_DEVICES_FILE;

/** 組裝未通過設備綁定驗證之標準回應 */
function buildDeviceUnboundResult(isPrivileged: boolean, message: string): BaseDeviceVerifyResult {
  return {
    ok: false,
    code: isPrivileged
      ? BASE_ERRORS.ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED
      : BASE_ERRORS.ERR_BASE_AUTH_DEVICE_UNBOUND,
    requiresAdminApproval: isPrivileged,
    message,
  };
}

/** 讀取系統已核准設備清單 */
export function baseGetApprovedDevicesStore(): BaseApprovedDevicesStore {
  const store = baseReadSystemJson<BaseApprovedDevicesStore>(BASE_APPROVED_DEVICES_FILE);
  return store && Array.isArray(store.devices) ? store : { devices: [] };
}

/** 核對寫入角色之 2FA 設備綁定與穩定環境指紋雜湊 */
export function baseVerifyBoundDevice(
  email: string,
  role: string,
  deviceId?: string,
  deviceToken?: string,
  stableFingerprintHash?: string
): BaseDeviceVerifyResult {
  if (role === BASE_ROLES.VIEWER || role === 'MEMBER') {
    return { ok: true, code: BASE_ERRORS.OK, requiresAdminApproval: false, message: '唯讀角色通過' };
  }

  const isPrivileged = role === BASE_ROLES.ADMIN || role === BASE_ROLES.OWNER;
  const cleanEmail = email.toLowerCase().trim();

  if (!deviceId || !deviceToken || !stableFingerprintHash) {
    return buildDeviceUnboundResult(
      isPrivileged,
      isPrivileged
        ? '高權限角色新設備須由已綁定設備核准或輸入離線救援碼'
        : '此新設備尚未完成 2FA 綁定，請先進行 Email 驗證碼認證'
    );
  }

  const store = baseGetApprovedDevicesStore();
  const now = Date.now();
  const matched = store.devices.find((d) => d.email === cleanEmail && d.deviceId === deviceId);

  if (!matched || matched.expiresAt <= now) {
    return buildDeviceUnboundResult(isPrivileged, '設備未綁定或已超過 90 天有效期，請重新完成設備認證');
  }

  if (!baseIsConstantTimeEqualStr(matched.tokenHash, baseHashSha256Hex(deviceToken))) {
    return buildDeviceUnboundResult(isPrivileged, '設備認證令牌不符，請重新綁定設備');
  }

  if (!baseIsConstantTimeEqualStr(matched.fingerprintHash, stableFingerprintHash)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_AUTH_FINGERPRINT_MISMATCH,
      requiresAdminApproval: isPrivileged,
      message: '偵測到作業系統或瀏覽器環境特徵變更，請重新驗證此設備',
    };
  }

  return { ok: true, code: BASE_ERRORS.OK, requiresAdminApproval: false, message: '設備 2FA 驗證通過' };
}

/** 於 ScriptLock 保護下登記已核准設備（每帳號保留最新 3 台、有效期 90 天） */
export function baseRegisterApprovedDevice(
  email: string,
  deviceId: string | undefined,
  stableFingerprintHash: string,
  deviceLabel?: string
): BaseDeviceRegistrationResult {
  const cleanEmail = email.toLowerCase().trim();
  const cleanDeviceId = (deviceId || Utilities.getUuid()).trim();
  const newToken = `${Utilities.getUuid()}-${Utilities.getUuid()}`;
  const now = Date.now();
  const expiresAt = now + BASE_DEFAULTS.DEVICE_TTL_DAYS * BASE_DEFAULTS.DAY_TTL_SEC * 1000;

  const scriptLock = LockService.getScriptLock();
  scriptLock.waitLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS);
  try {
    const store = baseGetApprovedDevicesStore();
    const others = store.devices.filter(
      (d) => d.expiresAt > now && !(d.email === cleanEmail && d.deviceId === cleanDeviceId)
    );
    const userDevices = others
      .filter((d) => d.email === cleanEmail)
      .sort((a, b) => a.boundAt - b.boundAt);
    while (userDevices.length >= BASE_DEFAULTS.MAX_DEVICES_PER_USER) {
      userDevices.shift();
    }

    const newRecord: BaseApprovedDeviceRecord = {
      email: cleanEmail,
      deviceId: cleanDeviceId,
      tokenHash: baseHashSha256Hex(newToken),
      fingerprintHash: stableFingerprintHash,
      label: (deviceLabel || 'Web Browser').slice(0, 60),
      boundAt: now,
      expiresAt,
    };
    const nonUserDevices = others.filter((d) => d.email !== cleanEmail);

    store.devices = nonUserDevices.concat(userDevices, [newRecord]);
    baseWriteSystemJsonNoLock(BASE_APPROVED_DEVICES_FILE, store);
  } finally {
    scriptLock.releaseLock();
  }

  return { deviceId: cleanDeviceId, deviceToken: newToken, expiresAt };
}

/** 寄發 EDITOR 新設備 6 位數安全 Email OTP（短鎖原子控管冷卻與日限，寄信失敗自動回滾冷卻） */
export function baseSendEditorEmailOtp(email: string, deviceId?: string): BaseActionResult {
  const cleanEmail = email.toLowerCase().trim();
  const cache = CacheService.getScriptCache();
  const cooldownOpts = {
    scope: 'otp_cooldown',
    orgType: 'sys',
    tenantId: 'otp',
    actorKey: cleanEmail,
    window: 'fixed' as const,
    maxCount: 1,
    windowSec: BASE_DEFAULTS.OTP_COOLDOWN_SEC,
  };
  const dailyOpts = {
    scope: 'otp_daily',
    orgType: 'sys',
    tenantId: 'otp',
    actorKey: cleanEmail,
    window: 'day' as const,
    maxCount: BASE_DEFAULTS.OTP_DAILY_USER_LIMIT,
  };
  const otpChallengeKey = baseBuildCacheKey('OTP', 'sys', cleanEmail, `challenge_${deviceId || 'default'}`);
  let otpCode = '';

  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      message: '系統驗證服務忙碌中，請稍後再試',
    };
  }

  try {
    if (!baseCheckRateLimit(cooldownOpts).allowed) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_AUTH_OTP_RATE_LIMIT,
        message: '驗證碼發送過於頻繁，請於 60 秒後再試',
      };
    }
    if (!baseCheckRateLimit(dailyOpts).allowed) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_AUTH_OTP_RATE_LIMIT,
        message: '今日 Email 驗證碼發送次數已達上限 (5 次)，請聯繫管理員協助',
      };
    }
    if (MailApp.getRemainingDailyQuota() <= BASE_DEFAULTS.MAIL_EMERGENCY_RESERVE) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_MAIL_QUOTA_RESERVED,
        message: '系統今日寄信配額已進入緊急保留水位，請聯繫管理員直接核准設備',
      };
    }

    const otpDigest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      `${Utilities.getUuid()}:${Utilities.getUuid()}:${Date.now()}`,
      Utilities.Charset.UTF_8
    );
    const randInt =
      (((otpDigest[0] & 0xff) << 24) |
        ((otpDigest[1] & 0xff) << 16) |
        ((otpDigest[2] & 0xff) << 8) |
        (otpDigest[3] & 0xff)) >>>
      0;
    otpCode = String(100000 + (randInt % 900000));

    const challengeData: BaseOtpChallengeRecord = {
      codeHash: baseHashSha256Hex(otpCode),
      attempts: 0,
      expiresAt: Date.now() + BASE_DEFAULTS.OTP_TTL_SEC * 1000,
    };

    cache.put(otpChallengeKey, JSON.stringify(challengeData), BASE_DEFAULTS.OTP_TTL_SEC);
    baseConsumeRateLimit(cooldownOpts);
    baseConsumeRateLimit(dailyOpts);
  } finally {
    scriptLock.releaseLock();
  }

  try {
    MailApp.sendEmail({
      to: cleanEmail,
      subject: `[系統安全驗證] 新設備登入 6 位數驗證碼：${otpCode}`,
      body:
        `您好，\n\n偵測到您的帳號正在新設備上登入後台編輯系統。\n您的 6 位數安全驗證碼為：${otpCode}` +
        '\n\n請於 3 分鐘內輸入完成驗證（最多可嘗試 3 次）。若非本人操作，請立即通知系統管理員。',
    });
  } catch (err: unknown) {
    cache.remove(otpChallengeKey);
    baseResetRateCounter(cooldownOpts);
    throw err;
  }

  return { ok: true, code: BASE_ERRORS.OK, message: `6 位數驗證碼已寄送至 ${cleanEmail}` };
}

/** 驗證 Email OTP 並綁定設備（短鎖防併發重放、維持剩餘 TTL 不延長、上限 3 次即作廢） */
export function baseVerifyEditorEmailOtp(
  email: string,
  deviceId: string | undefined,
  otpCode: string,
  stableFingerprintHash: string,
  deviceLabel?: string
): BaseActionResult<BaseDeviceRegistrationResult> {
  const cleanEmail = email.toLowerCase().trim();
  const cache = CacheService.getScriptCache();
  const otpChallengeKey = baseBuildCacheKey('OTP', 'sys', cleanEmail, `challenge_${deviceId || 'default'}`);

  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      data: null,
      message: '系統驗證服務忙碌中，請稍後再試',
    };
  }

  try {
    const raw = cache.get(otpChallengeKey);
    if (!raw) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_AUTH_OTP_INVALID,
        data: null,
        message: '驗證碼已過期或尚未發送，請重新取得驗證碼',
      };
    }

    const challenge = JSON.parse(raw) as BaseOtpChallengeRecord;
    const nowMs = Date.now();
    if (challenge.expiresAt <= nowMs || challenge.attempts >= BASE_DEFAULTS.OTP_MAX_ATTEMPTS) {
      cache.remove(otpChallengeKey);
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_AUTH_OTP_INVALID,
        data: null,
        message: '驗證碼已過期或錯誤次數已達上限，請重新發送',
      };
    }

    const inputHash = baseHashSha256Hex(String(otpCode || '').trim());
    if (!baseIsConstantTimeEqualStr(inputHash, challenge.codeHash)) {
      challenge.attempts += 1;
      const remainingSec = Math.max(1, Math.ceil((challenge.expiresAt - nowMs) / 1000));
      if (challenge.attempts >= BASE_DEFAULTS.OTP_MAX_ATTEMPTS) {
        cache.remove(otpChallengeKey);
      } else {
        cache.put(otpChallengeKey, JSON.stringify(challenge), remainingSec);
      }
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_AUTH_OTP_INVALID,
        data: null,
        message: `驗證碼錯誤 (剩餘嘗試次數: ${Math.max(0, BASE_DEFAULTS.OTP_MAX_ATTEMPTS - challenge.attempts)})`,
      };
    }

    cache.remove(otpChallengeKey);
  } finally {
    scriptLock.releaseLock();
  }

  const bound = baseRegisterApprovedDevice(cleanEmail, deviceId, stableFingerprintHash, deviceLabel);
  return { ok: true, code: BASE_ERRORS.OK, data: bound, message: '新設備 2FA 綁定成功（有效期 90 天）' };
}

/** 透過 12 碼離線緊急救援碼核准高權限設備（每小時限誤 5 次並寄發安全告警信） */
export function baseUnlockAdminWithRecoveryCode(
  email: string,
  deviceId: string | undefined,
  recoveryCode: string,
  stableFingerprintHash: string,
  deviceLabel?: string
): BaseActionResult<BaseDeviceRegistrationResult> {
  const cleanEmail = email.toLowerCase().trim();
  const cleanCode = String(recoveryCode || '').replace(/[\s-]/g, '').toUpperCase().trim();
  if (!cleanCode) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
      data: null,
      message: '請輸入離線緊急救援碼',
    };
  }

  const rateOpts = {
    scope: 'recovery_unlock',
    orgType: 'sys',
    tenantId: 'otp',
    actorKey: cleanEmail,
    window: 'hour' as const,
    maxCount: BASE_DEFAULTS.RECOVERY_MAX_ATTEMPTS_PER_HOUR,
  };
  const rateCheck = baseCheckRateLimit(rateOpts);
  if (!rateCheck.allowed) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_AUTH_RECOVERY_RATE_LIMIT,
      data: null,
      message: '救援碼驗證錯誤次數過多，已暫時鎖定 1 小時',
    };
  }

  const props = PropertiesService.getScriptProperties();
  const savedHash = (props.getProperty(BASE_SYS_KEYS.RECOVERY_HASH) || '').trim();
  if (!savedHash || !baseIsConstantTimeEqualStr(baseHashSha256Hex(cleanCode), savedHash)) {
    const updated = baseIncrementRateCounter(rateOpts);
    if (!updated.allowed) {
      const hourBucket = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM-dd-HH');
      baseSendAlertOnce(
        `RECOVERY_BRUTE_${hourBucket}`,
        '高權限救援碼異常嘗試警告',
        `帳號 ${cleanEmail} 連續輸入錯誤離線救援碼已達上限。`
      );
    }
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED,
      data: null,
      message: '離線緊急救援碼錯誤',
    };
  }

  baseResetRateCounter(rateOpts);
  const bound = baseRegisterApprovedDevice(
    cleanEmail,
    deviceId,
    stableFingerprintHash,
    deviceLabel || 'Recovery-Device'
  );
  baseSendAlertOnce(
    `RECOVERY_USED_${bound.deviceId}`,
    '離線緊急救援碼已啟用通知',
    `帳號 ${cleanEmail} 已使用離線救援碼核准新設備 (${bound.deviceId})。`
  );
  return {
    ok: true,
    code: BASE_ERRORS.OK,
    data: bound,
    message: '已透過離線救援碼核准此高權限設備（有效期 90 天）',
  };
}

/** 於 ScriptLock 保護下撤銷指定帳號之設備授權 */
export function baseRevokeDevice(targetEmail: string, targetDeviceId: string): BaseActionResult {
  const cleanEmail = targetEmail.toLowerCase().trim();
  const scriptLock = LockService.getScriptLock();
  scriptLock.waitLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS);
  try {
    const store = baseGetApprovedDevicesStore();
    const beforeLen = store.devices.length;
    store.devices = store.devices.filter((d) => !(d.email === cleanEmail && d.deviceId === targetDeviceId));
    if (store.devices.length !== beforeLen) {
      baseWriteSystemJsonNoLock(BASE_APPROVED_DEVICES_FILE, store);
    }
  } finally {
    scriptLock.releaseLock();
  }
  return { ok: true, code: BASE_ERRORS.OK, message: '已撤銷該設備授權' };
}
