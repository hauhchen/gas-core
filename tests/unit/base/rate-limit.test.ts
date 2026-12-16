import { beforeEach, describe, expect, it } from 'vitest';
import {
  baseCheckRateLimit,
  baseConsumeRateLimit,
  baseIncrementRateCounter,
  baseResetRateCounter,
} from '../../../src/base';
import { installGasMockEnv } from '../../helpers/gas-mock';

describe('base/rate-limit', () => {
  beforeEach(() => {
    installGasMockEnv();
  });

  it('baseConsumeRateLimit 應於達到上限後拒絕繼續消耗', () => {
    const opts = {
      scope: 'guest_pass',
      orgType: 'site',
      tenantId: 'default',
      actorKey: 'user@example.com',
      window: 'hour' as const,
      maxCount: 3,
      useLock: true,
    };

    expect(baseCheckRateLimit(opts)).toEqual({ allowed: true, currentCount: 0, limit: 3, remaining: 3 });
    expect(baseConsumeRateLimit(opts)).toEqual({ allowed: true, currentCount: 1, limit: 3, remaining: 2 });
    expect(baseConsumeRateLimit(opts)).toEqual({ allowed: true, currentCount: 2, limit: 3, remaining: 1 });
    expect(baseConsumeRateLimit(opts)).toEqual({ allowed: true, currentCount: 3, limit: 3, remaining: 0 });
    expect(baseConsumeRateLimit(opts)).toEqual({ allowed: false, currentCount: 3, limit: 3, remaining: 0 });
  });

  it('應支援 fixed 與 day 視窗累計失敗並在驗證成功後透過 baseResetRateCounter 歸零', () => {
    const opts = {
      scope: 'otp_fail',
      orgType: 'sys',
      tenantId: 'otp',
      actorKey: 'editor@example.com',
      window: 'day' as const,
      maxCount: 2,
    };

    expect(baseIncrementRateCounter(opts).allowed).toBe(true);
    expect(baseIncrementRateCounter(opts).allowed).toBe(false);
    expect(baseCheckRateLimit(opts).allowed).toBe(false);

    baseResetRateCounter(opts);
    expect(baseCheckRateLimit(opts)).toEqual({ allowed: true, currentCount: 0, limit: 2, remaining: 2 });
  });
});
