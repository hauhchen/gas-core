import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_ERRORS,
  baseLogError,
  baseLogInfo,
  baseLogWarn,
  baseRedactSensitiveObject,
} from '../../../src/base';
import { GasAppError } from '../../../src/types/error';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/logger', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('baseRedactSensitiveObject 應遞迴將敏感鍵名遮罩為 [REDACTED]', () => {
    const redacted = baseRedactSensitiveObject({
      email: 'user@example.com',
      idToken: 'secret-jwt',
      nested: {
        deviceToken: 'dev-secret',
        otpCode: '123456',
        recoveryCode: 'ABCD-1234-EFGH',
        safeField: 'visible',
      },
      items: [{ authorization: 'Bearer xxx', name: 'ok' }],
    }) as Record<string, unknown>;

    expect(redacted.email).toBe('user@example.com');
    expect(redacted.idToken).toBe('[REDACTED]');
    const nested = redacted.nested as Record<string, unknown>;
    expect(nested.deviceToken).toBe('[REDACTED]');
    expect(nested.otpCode).toBe('[REDACTED]');
    expect(nested.recoveryCode).toBe('[REDACTED]');
    expect(nested.safeField).toBe('visible');
    const items = redacted.items as Array<Record<string, unknown>>;
    expect(items[0].authorization).toBe('[REDACTED]');
    expect(items[0].name).toBe('ok');
  });

  it('baseLogInfo / baseLogWarn / baseLogError 應輸出單行結構化 JSON 並萃取 GasAppError 錯誤碼', () => {
    baseLogInfo('系統啟動', { requestId: 'req-1', idToken: 'should-hide' });
    baseLogWarn('快取略過', { sitePath: 'default' });
    baseLogError('解密失敗', new GasAppError(BASE_ERRORS.ERR_BASE_CRYPTO_INTEGRITY, 'MAC mismatch'), {
      requestId: 'req-2',
    });

    expect(env.logs.length).toBe(3);

    const log0 = JSON.parse(env.logs[0]);
    expect(log0.level).toBe('INFO');
    expect(log0.meta.requestId).toBe('req-1');
    expect(log0.meta.idToken).toBe('[REDACTED]');

    const log1 = JSON.parse(env.logs[1]);
    expect(log1.level).toBe('WARN');

    const log2 = JSON.parse(env.logs[2]);
    expect(log2.level).toBe('ERROR');
    expect(log2.meta.code).toBe(BASE_ERRORS.ERR_BASE_CRYPTO_INTEGRITY);
    expect(log2.meta.errorMessage).toBe('MAC mismatch');
  });
});
