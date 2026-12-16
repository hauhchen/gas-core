import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_ERRORS,
  baseAcquireEditLock,
  baseCheckWriteLockPermission,
  baseForceOverrideLock,
  baseReadAuditLogs,
  baseReleaseEditLock,
  baseRenewEditLock,
} from '../../../src/base';
import { installGasMockEnv } from '../../helpers/gas-mock';

describe('base/lock', () => {
  beforeEach(() => {
    installGasMockEnv();
  });

  it('應支援取得編輯鎖、同帳號同設備無感接管、他人衝突拒絕與主動釋放', () => {
    const acq1 = baseAcquireEditLock('site', 'default', 'data/orders.json', 'a@example.com', 'dev-a');
    expect(acq1.ok).toBe(true);
    expect(acq1.lock?.holderEmail).toBe('a@example.com');

    const renew = baseRenewEditLock('site', 'default', 'data/orders.json', 'a@example.com', 'dev-a');
    expect(renew.ok).toBe(true);

    const conflict = baseAcquireEditLock('site', 'default', 'data/orders.json', 'b@example.com', 'dev-b');
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe(BASE_ERRORS.ERR_BASE_LOCK_CONFLICT);

    expect(baseCheckWriteLockPermission('site', 'default', 'data/orders.json', 'a@example.com', 'dev-a').allowed).toBe(
      true
    );
    expect(baseCheckWriteLockPermission('site', 'default', 'data/orders.json', 'b@example.com', 'dev-b').allowed).toBe(
      false
    );

    expect(baseReleaseEditLock('site', 'default', 'data/orders.json', 'b@example.com', 'dev-b').ok).toBe(false);
    expect(baseReleaseEditLock('site', 'default', 'data/orders.json', 'a@example.com', 'dev-a').ok).toBe(true);
    expect(baseAcquireEditLock('site', 'default', 'data/orders.json', 'b@example.com', 'dev-b').ok).toBe(true);
  });

  it('管理者強制接管鎖後應寫入 FORCE_OVERRIDE_LOCK 熱緩衝稽核並即時可查', () => {
    baseAcquireEditLock('site', 'default', 'data/orders.json', 'editor@example.com', 'dev-1');
    const override = baseForceOverrideLock('site', 'default', 'data/orders.json', 'admin@example.com', 'dev-admin');

    expect(override.ok).toBe(true);
    expect(override.lock?.holderEmail).toBe('admin@example.com');
    expect(override.lock?.overriddenFrom).toBe('editor@example.com');

    const logs = baseReadAuditLogs('site', 'default', 5);
    expect(logs.length).toBe(1);
    expect(logs[0].action).toBe('FORCE_OVERRIDE_LOCK');
    expect(logs[0].actor).toBe('admin@example.com');
    expect(logs[0].detail?.previousHolder).toBe('editor@example.com');
  });
});
