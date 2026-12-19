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

  it('gas-mock 應嚴格強制 GAS CacheService (21600s/100KB/250鍵) 與 PropertiesService (9KB) 硬上限，且 rate-limit 自動 clamp 至 21600s', () => {
    const cache = CacheService.getScriptCache();
    expect(() => cache.put('k', 'v', 86400)).toThrow(/21600/);
    expect(() => cache.put('k'.repeat(251), 'v', 60)).toThrow(/250/);
    expect(() => cache.put('k', 'x'.repeat(101 * 1024), 60)).toThrow(/100KB/);

    const props = PropertiesService.getScriptProperties();
    expect(() => props.setProperty('big', 'x'.repeat(10 * 1024))).toThrow(/9KB/);

    // 即使呼叫端傳入超過 21600 的 fixed windowSec，baseConsumeRateLimit 亦應自動 clamp 不拋錯
    const clamped = baseConsumeRateLimit({
      scope: 'oversized_ttl',
      orgType: 'site',
      tenantId: 'default',
      actorKey: 'user@example.com',
      window: 'fixed',
      windowSec: 86400,
      maxCount: 3,
    });
    expect(clamped.allowed).toBe(true);
  });
});
