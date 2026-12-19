import { describe, expect, it } from 'vitest';
import {
  MAX_BATCH_COMMIT_ITEMS,
  buildBatchCommitRequest,
  commitPendingChanges,
  createAdminStateStore,
  createPermissionChecker,
  normalizeApiResponse,
  resolveErrorDirective,
} from '../../../admin-web/pipeline';
import { usersPageSpec } from '../../../admin-web/pages';
import { createMockAdapter } from '../../../admin-web/shell/api/mock-adapter';
import type { AuthContext, StorageLike } from '../../../admin-web/types';

const ADMIN_AUTH: AuthContext = {
  authenticated: true,
  email: 'admin@example.com',
  name: 'Admin',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  deviceBound: true,
  sitePath: 'club-a',
  lang: 'zh-TW',
};

describe('admin-web/pipeline 純資料管線單元測試', () => {
  it('normalizer 與 error-handler 應精準映射 gas-core 錯誤碼並保護未儲存草稿', () => {
    const cases: Array<[string, string, string]> = [
      ['ERR_BASE_AUTH_UNAUTHORIZED', 'UNAUTHENTICATED', 'REDIRECT_LOGIN'],
      ['ERR_BASE_AUTH_DEVICE_UNBOUND', 'DEVICE_2FA_REQUIRED', 'PROMPT_2FA'],
      ['ERR_CORE_AUTHZ_FORBIDDEN', 'FORBIDDEN', 'SHOW_FORBIDDEN'],
      ['ERR_CORE_READ_ONLY_MODE', 'READ_ONLY', 'ENTER_READ_ONLY'],
      ['ERR_BASE_LOCK_CONFLICT', 'LOCK_CONFLICT', 'KEEP_CONFLICT_DRAFT'],
      ['ERR_CORE_RATE_LIMIT', 'RATE_LIMITED', 'NOTIFY_ERROR'],
    ];

    for (const [rawCode, expectedCode, expectedAction] of cases) {
      const normalized = normalizeApiResponse({
        ok: false,
        requestId: 'req-1',
        code: rawCode,
        message: '後端錯誤訊息',
      });
      expect(normalized.ok).toBe(false);
      expect(normalized.error?.code).toBe(expectedCode);
      expect(normalized.error?.rawCode).toBe(rawCode);

      const directive = resolveErrorDirective(normalized);
      expect(directive.action).toBe(expectedAction);
      expect(directive.preserveDraft).toBe(true);
    }

    const offlineDir = resolveErrorDirective({ ok: false, error: { code: 'OFFLINE', message: '離線' } });
    expect(offlineDir.action).toBe('NOTIFY_OFFLINE');
    expect(offlineDir.preserveDraft).toBe(true);
  });

  it('permission 引擎應整合 RBAC、帳號狀態、唯讀模式、_allowedActions 與三層 Fail-Safe Hook', () => {
    const can = createPermissionChecker(ADMIN_AUTH, {
      readOnlyMode: false,
      allowedActions: ['edit', 'view'],
      hook: {
        canPage: (pageId) => pageId !== 'secret-page',
        canAction: (actionId) => {
          if (actionId === 'edit') throw new Error('hook crash');
          return true;
        },
        canField: (fieldKey, mode) => !(fieldKey === 'role' && mode === 'edit'),
      },
    });

    expect(can.page('users', 'ADMIN')).toBe(true);
    expect(can.page('users', 'OWNER')).toBe(false);
    expect(can.page('secret-page', 'ADMIN')).toBe(false);

    // Hook 拋錯必須 Fail-Safe 拒絕，絕不誤放行
    expect(can.action({ id: 'edit', label: '編輯', minRole: 'ADMIN', isWriteAction: true })).toBe(false);
    // 不在 _allowedActions 內必拒
    expect(can.action({ id: 'delete', label: '刪除', minRole: 'ADMIN', isWriteAction: true })).toBe(false);
    expect(can.action({ id: 'view', label: '檢視', minRole: 'ADMIN', isWriteAction: false })).toBe(true);

    // 欄位層級控制
    expect(can.field('role', 'view')).toBe(true);
    expect(can.field('role', 'edit')).toBe(false);

    // 唯讀模式下寫入動作必拒；過期帳號必拒
    const roCan = createPermissionChecker(ADMIN_AUTH, { readOnlyMode: true });
    expect(roCan.action({ id: 'create', label: '新增', minRole: 'ADMIN', isWriteAction: true })).toBe(false);

    const expiredCan = createPermissionChecker({ ...ADMIN_AUTH, accountStatus: 'EXPIRED' });
    expect(expiredCan.page('users', 'MEMBER')).toBe(false);
  });

  it('state-store 應隔離 sitePath+role 快取鍵、Storage SecurityError 自動降級記憶體，且正確處理 invalidatedPages 與登出清理', () => {
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError: storage blocked');
      },
      setItem: () => {
        throw new Error('SecurityError: storage blocked');
      },
      removeItem: () => {
        throw new Error('SecurityError: storage blocked');
      },
    };

    const store = createAdminStateStore({
      persistentStorage: throwingStorage,
      sessionStorage: throwingStorage,
    });

    store.setAuth(ADMIN_AUTH);
    store.setCachedPage('users', { pageId: 'users', version: 'v1', rows: [{ email: 'a@x.com' }] });
    expect(store.buildPageCacheKey('users')).toBe('aw:page:club-a:ADMIN:users');
    expect(store.getCachedPage('users')?.version).toBe('v1');

    // 切換站台時快取鍵必須隔離，不可讀到舊站台資料
    store.setAuth({ ...ADMIN_AUTH, sitePath: 'club-b' });
    expect(store.getCachedPage('users')).toBeNull();

    store.setAuth(ADMIN_AUTH);
    store.invalidatePages(['users']);
    expect(store.getCachedPage('users')).toBeNull();

    // 登出必清空敏感草稿與認證狀態
    store.upsertPendingChange({
      clientChangeId: 'chg-1',
      pageId: 'users',
      op: 'create',
      recordKey: 'new@x.com',
      data: { email: 'new@x.com' },
    });
    expect(store.getPendingChanges().length).toBe(1);
    store.clearSensitiveOnLogout();
    expect(store.getPendingChanges().length).toBe(0);
    expect(store.getAuth().role).toBe('GUEST');

    // 資安紅線：驗證業務列資料（rows）絕不寫入 persistentStorage（僅存非敏感 schema）
    const persisted = new Map<string, string>();
    const inspectStorage: StorageLike = {
      getItem: (k) => persisted.get(k) ?? null,
      setItem: (k, v) => {
        persisted.set(k, v);
      },
      removeItem: (k) => {
        persisted.delete(k);
      },
    };
    const secStore = createAdminStateStore({ persistentStorage: inspectStorage });
    secStore.setAuth(ADMIN_AUTH);
    secStore.setCachedPage('users', {
      pageId: 'users',
      version: 'v3',
      schema: usersPageSpec,
      rows: [{ email: 'secret-vip@example.com', name: 'VIP' }],
    });
    const allPersistedValues = Array.from(persisted.values()).join('\n');
    expect(allPersistedValues).not.toContain('secret-vip@example.com');
    expect(secStore.getCachedPageSchema('users')?.version).toBe('v3');
    secStore.clearSensitiveOnLogout();
    expect(secStore.getCachedPage('users')).toBeNull();
  });

  it('batch-commit 應限制單批 ≤ 20 筆，且部分 LOCK_CONFLICT 時僅保留失敗草稿、清除成功項並失效受影響頁面', async () => {
    const tooMany = Array.from({ length: MAX_BATCH_COMMIT_ITEMS + 1 }, (_, i) => ({
      clientChangeId: `c-${i}`,
      pageId: 'users',
      op: 'create' as const,
      recordKey: `u${i}@x.com`,
      status: 'dirty' as const,
    }));
    const overLimit = buildBatchCommitRequest(tooMany);
    expect(overLimit.ok).toBe(false);

    const mock = createMockAdapter({
      auth: ADMIN_AUTH,
      manifest: { brandTitle: 'Test', defaultLayout: 'sidebar', menu: [] },
      pages: {
        users: {
          schema: usersPageSpec,
          version: 2,
          rows: [{ email: 'a@x.com', name: 'A', role: 'MEMBER', status: 'ACTIVE' }],
        },
      },
      invalidationMap: { users: ['dashboard'] },
    });

    const store = createAdminStateStore();
    store.setAuth(ADMIN_AUTH);
    store.setCachedPage('users', { pageId: 'users', version: 'v2', rows: [] });
    store.setCachedPage('dashboard', { pageId: 'dashboard', version: 'v1', rows: [] });

    // 第一筆成功（expectedVersion 匹配 v2），第二筆刻意帶過期 expectedVersion='v1' 觸發 LOCK_CONFLICT
    store.upsertPendingChange({
      clientChangeId: 'ok-1',
      pageId: 'users',
      op: 'create',
      recordKey: 'b@x.com',
      expectedVersion: 'v2',
      data: { email: 'b@x.com', name: 'B', role: 'MEMBER', status: 'ACTIVE' },
    });
    store.upsertPendingChange({
      clientChangeId: 'conflict-2',
      pageId: 'users',
      op: 'update',
      recordKey: 'a@x.com',
      expectedVersion: 'v1',
      data: { email: 'a@x.com', name: 'Stale', role: 'MEMBER', status: 'ACTIVE' },
    });

    const outcome = await commitPendingChanges(mock, store, { idempotencyKey: 'idem-batch-1' });
    expect(outcome.ok).toBe(false);
    expect(outcome.succeededIds).toEqual(['ok-1']);
    expect(outcome.failedIds).toEqual(['conflict-2']);
    expect(outcome.invalidatedPages).toEqual(['users', 'dashboard']);

    // 成功項已清空、衝突項完整保留於草稿且標記 conflict，快取已主動失效
    const remaining = store.getPendingChanges();
    expect(remaining.length).toBe(1);
    expect(remaining[0].clientChangeId).toBe('conflict-2');
    expect(remaining[0].status).toBe('conflict');
    expect(store.getCachedPage('users')).toBeNull();
    expect(store.getCachedPage('dashboard')).toBeNull();
  });
});
