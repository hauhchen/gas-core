import { describe, expect, it } from 'vitest';
import { baseResolveActiveRoot } from '../../../src/base';
import { installGasMockEnv } from '../../../src/testing';

describe('gas-core/testing 測試夾具與故障注入驗證', () => {
  it('應支援初始化與執行期故障注入（lockBusy / cache / properties / drive 配額異常）', () => {
    const env = installGasMockEnv({
      mailQuota: 25,
      effectiveUserEmail: 'tester@example.com',
      faults: { lockBusy: true },
    });

    expect(MailApp.getRemainingDailyQuota()).toBe(25);
    expect(Session.getEffectiveUser().getEmail()).toBe('tester@example.com');
    expect(LockService.getScriptLock().tryLock(100)).toBe(false);

    env.setFaults({ lockBusy: false, cacheQuotaExceeded: true });
    expect(LockService.getScriptLock().tryLock(100)).toBe(true);
    expect(() => CacheService.getScriptCache().put('k', 'v', 60)).toThrowError(/cache/i);

    env.setFaults({ cacheQuotaExceeded: false, propertiesQuotaExceeded: true });
    expect(() => PropertiesService.getScriptProperties().setProperty('p', '1')).toThrowError(/properties/i);

    env.setFaults({ propertiesQuotaExceeded: false, driveQuotaExceeded: true });
    expect(() => DriveApp.createFolder('blocked-folder')).toThrowError(/drive/i);

    env.setFaults({ driveQuotaExceeded: false });
    const root1 = baseResolveActiveRoot();
    expect(root1.folderId).toBeTruthy();

    // 重新安裝新環境時，globalThis 根目錄快取應自動重置不殘留舊 folderId
    installGasMockEnv();
    const root2 = baseResolveActiveRoot();
    expect(root2.folderId).toBeTruthy();
    expect(root2.folderId).toBe(root1.folderId); // 新環境從 idCounter=1 重新建立
  });
});
