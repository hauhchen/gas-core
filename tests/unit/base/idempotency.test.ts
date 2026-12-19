import { beforeEach, describe, expect, it } from 'vitest';
import {
  baseClaimIdempotencyKey,
  baseCompleteIdempotencyKey,
  baseReleaseIdempotencyKey,
} from '../../../src/base';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/idempotency', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('應依序支援 CLAIMED -> IN_FLIGHT -> COMPLETED 快取重放，且釋放後允許重新認領', () => {
    const first = baseClaimIdempotencyKey('site', 'default', 'app.order.create', 'alice@example.com', 'idem-001');
    expect(first.status).toBe('CLAIMED');

    // 尚未完成前重複認領必回 IN_FLIGHT
    const concurrent = baseClaimIdempotencyKey('site', 'default', 'app.order.create', 'alice@example.com', 'idem-001');
    expect(concurrent.status).toBe('IN_FLIGHT');

    // 模擬失敗釋放後可重新認領
    baseReleaseIdempotencyKey('site', 'default', 'app.order.create', 'alice@example.com', 'idem-001');
    const retry = baseClaimIdempotencyKey('site', 'default', 'app.order.create', 'alice@example.com', 'idem-001');
    expect(retry.status).toBe('CLAIMED');

    // 完成後寫入快取，再次認領直接重放結果
    const stored = baseCompleteIdempotencyKey(
      'site',
      'default',
      'app.order.create',
      'alice@example.com',
      'idem-001',
      { orderId: 'ORD-100', total: 1200 },
      999999 // 超過 21600s 應自動安全夾限不報錯
    );
    expect(stored).toEqual({ stored: true, responseCached: true });

    const replay = baseClaimIdempotencyKey<{ orderId: string; total: number }>(
      'site',
      'default',
      'app.order.create',
      'alice@example.com',
      'idem-001'
    );
    expect(replay.status).toBe('COMPLETED');
    expect(replay.responseCached).toBe(true);
    expect(replay.cachedResult).toEqual({ orderId: 'ORD-100', total: 1200 });
  });

  it('不同操作者、動作或站台使用相同 idempotencyKey 必須嚴格隔離，絕不互洩快取結果', () => {
    baseClaimIdempotencyKey('site', 'default', 'app.order.create', 'alice@example.com', 'shared-key');
    baseCompleteIdempotencyKey('site', 'default', 'app.order.create', 'alice@example.com', 'shared-key', {
      secret: 'alice-only',
    });

    const bobClaim = baseClaimIdempotencyKey('site', 'default', 'app.order.create', 'bob@example.com', 'shared-key');
    expect(bobClaim.status).toBe('CLAIMED');

    const otherSite = baseClaimIdempotencyKey('site', 'site-b', 'app.order.create', 'alice@example.com', 'shared-key');
    expect(otherSite.status).toBe('CLAIMED');

    const otherAction = baseClaimIdempotencyKey(
      'site',
      'default',
      'app.invoice.create',
      'alice@example.com',
      'shared-key'
    );
    expect(otherAction.status).toBe('CLAIMED');
  });

  it('鎖忙時應 Fail-Closed 回傳 IN_FLIGHT，且回應超過 90KB 時降級僅存已完成標記避免爆 100KB 上限', () => {
    env.setLockBusy(true);
    const busyClaim = baseClaimIdempotencyKey('site', 'default', 'app.order.create', 'a@x.com', 'busy-key');
    expect(busyClaim.status).toBe('IN_FLIGHT');
    env.setLockBusy(false);

    baseClaimIdempotencyKey('site', 'default', 'app.bulk.write', 'a@x.com', 'huge-key');
    const hugeRes = baseCompleteIdempotencyKey('site', 'default', 'app.bulk.write', 'a@x.com', 'huge-key', {
      blob: 'Z'.repeat(95000),
    });
    expect(hugeRes).toEqual({ stored: true, responseCached: false });

    const replayHuge = baseClaimIdempotencyKey('site', 'default', 'app.bulk.write', 'a@x.com', 'huge-key');
    expect(replayHuge.status).toBe('COMPLETED');
    expect(replayHuge.responseCached).toBe(false);
    expect(replayHuge.cachedResult).toBeUndefined();
  });
});
