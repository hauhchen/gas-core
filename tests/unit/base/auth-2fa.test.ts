import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_ERRORS,
  BASE_SYS_KEYS,
  baseHashSha256Hex,
  baseRevokeDevice,
  baseSendEditorEmailOtp,
  baseUnlockAdminWithRecoveryCode,
  baseVerifyBoundDevice,
  baseVerifyEditorEmailOtp,
  baseVerifyGoogleIdToken,
} from '../../../src/base';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/auth-token & auth-device-2fa', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('未設定 GOOGLE_CLIENT_ID 時應 Fail-Closed 回傳 ERR_BASE_AUTH_CONFIG_MISSING', () => {
    env.setFetchHandler(() => ({
      code: 200,
      text: JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: 'client-123',
        exp: Math.floor(Date.now() / 1000) + 3600,
        email_verified: 'true',
        email: 'user@example.com',
        sub: 'sub-001',
        name: 'Tester',
      }),
    }));

    const denied = baseVerifyGoogleIdToken('fake-token-1');
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_CONFIG_MISSING);

    env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = 'client-123';
    const verified = baseVerifyGoogleIdToken('fake-token-1');
    expect(verified.ok).toBe(true);
    expect(verified.email).toBe('user@example.com');
    expect(verified.sub).toBe('sub-001');
  });

  it('EDITOR 應可完成 6 位數 Email OTP 綁定，且驗證指紋不符與撤銷後皆會被拒絕', () => {
    const email = 'editor@example.com';
    const fpHash = baseHashSha256Hex('Win11|Chrome');

    // 未綁定前應拒絕
    const preCheck = baseVerifyBoundDevice(email, 'EDITOR', 'dev-1', 'bad-token', fpHash);
    expect(preCheck.ok).toBe(false);
    expect(preCheck.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_DEVICE_UNBOUND);

    // 發送 OTP 並從寄出信件萃取 6 碼
    const sendRes = baseSendEditorEmailOtp(email, 'dev-1');
    expect(sendRes.ok).toBe(true);
    expect(env.sentEmails.length).toBe(1);
    const otpMatch = env.sentEmails[0].subject.match(/(\d{6})/);
    expect(otpMatch).not.toBeNull();
    const otpCode = otpMatch?.[1] as string;

    // 連續發送觸發 60 秒冷卻
    const cooldownRes = baseSendEditorEmailOtp(email, 'dev-1');
    expect(cooldownRes.ok).toBe(false);
    expect(cooldownRes.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_OTP_RATE_LIMIT);

    // 驗證 OTP 並綁定設備
    const verifyRes = baseVerifyEditorEmailOtp(email, 'dev-1', otpCode, fpHash, 'Work Laptop');
    expect(verifyRes.ok).toBe(true);
    const deviceToken = verifyRes.data?.deviceToken as string;

    // 正確指紋通過
    expect(baseVerifyBoundDevice(email, 'EDITOR', 'dev-1', deviceToken, fpHash).ok).toBe(true);

    // 指紋變更應回傳 ERR_BASE_AUTH_FINGERPRINT_MISMATCH
    const mismatch = baseVerifyBoundDevice(email, 'EDITOR', 'dev-1', deviceToken, baseHashSha256Hex('Mac|Safari'));
    expect(mismatch.ok).toBe(false);
    expect(mismatch.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_FINGERPRINT_MISMATCH);

    // 撤銷後應無法再通過
    baseRevokeDevice(email, 'dev-1');
    expect(baseVerifyBoundDevice(email, 'EDITOR', 'dev-1', deviceToken, fpHash).ok).toBe(false);
  });

  it('ADMIN 救援碼錯誤滿 5 次應觸發速率鎖定與告警信，正確救援碼可核准設備', () => {
    const email = 'admin@example.com';
    const fpHash = baseHashSha256Hex('AdminDevice');
    env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'security@example.com';
    env.props[BASE_SYS_KEYS.RECOVERY_HASH] = baseHashSha256Hex('ABCD1234EFGH');

    // 正確救援碼核准並寄送啟用通知
    const unlockOk = baseUnlockAdminWithRecoveryCode(email, 'dev-adm', 'ABCD-1234-EFGH', fpHash);
    expect(unlockOk.ok).toBe(true);
    expect(baseVerifyBoundDevice(email, 'ADMIN', 'dev-adm', unlockOk.data?.deviceToken, fpHash).ok).toBe(true);
    expect(env.sentEmails.some((m) => m.subject.includes('離線緊急救援碼已啟用通知'))).toBe(true);

    // 錯誤嘗試 5 次應鎖定並寄發異常嘗試告警
    for (let i = 0; i < 5; i++) {
      const fail = baseUnlockAdminWithRecoveryCode('attacker@example.com', 'dev-x', '0000-0000-0000', fpHash);
      expect(fail.ok).toBe(false);
      expect(fail.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED);
    }
    const locked = baseUnlockAdminWithRecoveryCode('attacker@example.com', 'dev-x', 'ABCD-1234-EFGH', fpHash);
    expect(locked.ok).toBe(false);
    expect(locked.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_RECOVERY_RATE_LIMIT);
    expect(env.sentEmails.some((m) => m.subject.includes('高權限救援碼異常嘗試警告'))).toBe(true);
  });

  it('OTP 寄信失敗時應自動回滾 60 秒冷卻與挑戰鍵，避免使用者未收到信卻遭鎖定', () => {
    const email = 'retry-editor@example.com';
    env.setMailSendError(new Error('Transient MailApp failure'));
    expect(() => baseSendEditorEmailOtp(email, 'dev-retry')).toThrow(/Transient MailApp failure/);

    // 寄信恢復後可立即重送，不受 60 秒冷卻阻擋
    env.setMailSendError(null);
    const retryRes = baseSendEditorEmailOtp(email, 'dev-retry');
    expect(retryRes.ok).toBe(true);
    expect(env.sentEmails.length).toBe(1);
  });
});
