/**
 * @layer admin-pipeline
 * @responsibility 管理 3 層前端儲存策略、sitePath+role 隔離頁面快取、pendingChanges 草稿集與 invalidatedPages 失效聯動
 * @sideEffects 僅透過可注入 StorageLike 介面讀寫（全面 try/catch 降級記憶體 Map，零直接 DOM 存取）
 * @invariants 快取鍵必含 sitePath 與 role；業務列資料 rows 嚴禁寫入 persistentStorage（僅存記憶體）；Storage 拋錯必降級純記憶體；登出必清空敏感資料與草稿
 */

import type {
  AppManifest,
  AuthContext,
  BatchCommitItemResult,
  PageLoadResponse,
  PendingChange,
  StorageLike,
} from '../types';

export interface CachedPageEntry<TRow = Record<string, unknown>> {
  version: string;
  response: PageLoadResponse<TRow>;
  cachedAt: number;
}

export interface StateStoreOptions {
  persistentStorage?: StorageLike;
  sessionStorage?: StorageLike;
  initialTheme?: string;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/** 包裝任意 StorageLike，所有呼叫皆具 try/catch 並於 SecurityError 時自動降級記憶體 Map */
export function createSafeStorage(primary?: StorageLike): StorageLike {
  const fallback = createMemoryStorage();
  if (!primary) {
    return fallback;
  }
  return {
    getItem: (key) => {
      try {
        const val = primary.getItem(key);
        return val !== null ? val : fallback.getItem(key);
      } catch {
        return fallback.getItem(key);
      }
    },
    setItem: (key, value) => {
      fallback.setItem(key, value);
      try {
        primary.setItem(key, value);
      } catch {
        // GAS HtmlService iframe 第三方 Cookie 封鎖下自動降級純記憶體
      }
    },
    removeItem: (key) => {
      fallback.removeItem(key);
      try {
        primary.removeItem(key);
      } catch {
        // 忽略受限環境清理錯誤
      }
    },
  };
}

const THEME_STORAGE_KEY = 'aw:theme';
const SESSION_DRAFTS_KEY = 'aw:session:pending_changes';

export interface AdminStateStore {
  getAuth: () => AuthContext;
  setAuth: (auth: AuthContext) => void;
  getManifest: () => AppManifest | null;
  setManifest: (manifest: AppManifest) => void;
  isReadOnlyMode: () => boolean;
  setReadOnlyMode: (readOnly: boolean) => void;
  getTheme: () => string;
  setTheme: (themeId: string) => void;
  getDictionaries: () => Record<string, Array<{ value: string; label: string }>>;
  mergeDictionaries: (dicts?: Record<string, Array<{ value: string; label: string }>>) => void;
  buildPageCacheKey: (pageId: string) => string;
  getCachedPage: (pageId: string) => CachedPageEntry | null;
  getCachedPageSchema: (pageId: string) => { version: string; schema: PageLoadResponse['schema'] } | null;
  setCachedPage: (pageId: string, response: PageLoadResponse) => void;
  invalidatePages: (pageIds: string[]) => void;
  getPendingChanges: () => PendingChange[];
  upsertPendingChange: (change: Omit<PendingChange, 'status' | 'errorMessage'>) => void;
  removePendingChange: (clientChangeId: string) => void;
  discardAllPendingChanges: () => void;
  applyBatchCommitResults: (results: BatchCommitItemResult[]) => { succeededIds: string[]; failedIds: string[] };
  clearSensitiveOnLogout: () => void;
  subscribe: (listener: () => void) => () => void;
}

const DEFAULT_AUTH: AuthContext = {
  authenticated: false,
  email: null,
  name: null,
  externalRef: null,
  role: 'GUEST',
  accountStatus: 'ACTIVE',
  deviceBound: false,
  sitePath: 'default',
  lang: 'zh-TW',
};

/** 建立 admin-web 單一狀態中心（唯一狀態寫入點） */
export function createAdminStateStore(options?: StateStoreOptions): AdminStateStore {
  const persistent = createSafeStorage(options?.persistentStorage);
  const session = createSafeStorage(options?.sessionStorage);

  let auth: AuthContext = { ...DEFAULT_AUTH };
  let manifest: AppManifest | null = null;
  let readOnlyMode = false;
  let theme = persistent.getItem(THEME_STORAGE_KEY) || options?.initialTheme || 'light';
  let dictionaries: Record<string, Array<{ value: string; label: string }>> = {};
  const pageCache = new Map<string, CachedPageEntry>();
  let pendingChanges: PendingChange[] = loadSessionDrafts();
  const listeners = new Set<() => void>();

  function loadSessionDrafts(): PendingChange[] {
    const raw = session.getItem(SESSION_DRAFTS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as PendingChange[]) : [];
    } catch {
      return [];
    }
  }

  function persistSessionDrafts(): void {
    session.setItem(SESSION_DRAFTS_KEY, JSON.stringify(pendingChanges));
  }

  function notify(): void {
    listeners.forEach((fn) => fn());
  }

  function buildPageCacheKey(pageId: string): string {
    return `aw:page:${auth.sitePath}:${auth.role}:${pageId}`;
  }

  return {
    getAuth: () => auth,
    setAuth: (nextAuth) => {
      auth = { ...nextAuth };
      notify();
    },
    getManifest: () => manifest,
    setManifest: (nextManifest) => {
      manifest = nextManifest;
      notify();
    },
    isReadOnlyMode: () => readOnlyMode,
    setReadOnlyMode: (next) => {
      readOnlyMode = Boolean(next);
      notify();
    },
    getTheme: () => theme,
    setTheme: (themeId) => {
      theme = themeId;
      persistent.setItem(THEME_STORAGE_KEY, themeId);
      notify();
    },
    getDictionaries: () => dictionaries,
    mergeDictionaries: (dicts) => {
      if (!dicts) return;
      dictionaries = { ...dictionaries, ...dicts };
      notify();
    },
    buildPageCacheKey,
    getCachedPage: (pageId) => {
      const key = buildPageCacheKey(pageId);
      return pageCache.get(key) || null;
    },
    getCachedPageSchema: (pageId) => {
      const schemaKey = `${buildPageCacheKey(pageId)}:schema`;
      const raw = persistent.getItem(schemaKey);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as { version?: string; schema?: PageLoadResponse['schema'] };
        if (parsed && typeof parsed.version === 'string' && parsed.schema) {
          return { version: parsed.version, schema: parsed.schema };
        }
      } catch {
        // 損毀 schema 快取視為 miss
      }
      return null;
    },
    setCachedPage: (pageId, response) => {
      const key = buildPageCacheKey(pageId);
      const entry: CachedPageEntry = {
        version: response.version,
        response,
        cachedAt: Date.now(),
      };
      // 完整業務列資料（rows）僅存記憶體，登出即刻清除，嚴禁落盤 localStorage
      pageCache.set(key, entry);
      if (response.schema) {
        persistent.setItem(
          `${key}:schema`,
          JSON.stringify({ version: response.version, schema: response.schema })
        );
      }
      notify();
    },
    invalidatePages: (pageIds) => {
      for (const pageId of pageIds) {
        const key = buildPageCacheKey(pageId);
        pageCache.delete(key);
        persistent.removeItem(`${key}:schema`);
      }
      notify();
    },
    getPendingChanges: () => pendingChanges.map((c) => ({ ...c })),
    upsertPendingChange: (change) => {
      const idx = pendingChanges.findIndex((c) => c.clientChangeId === change.clientChangeId);
      const next: PendingChange = { ...change, status: 'dirty' };
      if (idx >= 0) {
        pendingChanges[idx] = next;
      } else {
        pendingChanges.push(next);
      }
      persistSessionDrafts();
      notify();
    },
    removePendingChange: (clientChangeId) => {
      pendingChanges = pendingChanges.filter((c) => c.clientChangeId !== clientChangeId);
      persistSessionDrafts();
      notify();
    },
    discardAllPendingChanges: () => {
      pendingChanges = [];
      session.removeItem(SESSION_DRAFTS_KEY);
      notify();
    },
    applyBatchCommitResults: (results) => {
      const resultMap = new Map(results.map((r) => [r.clientChangeId, r]));
      const succeededIds: string[] = [];
      const failedIds: string[] = [];
      const nextDrafts: PendingChange[] = [];

      for (const item of pendingChanges) {
        const res = resultMap.get(item.clientChangeId);
        if (!res) {
          nextDrafts.push(item);
          continue;
        }
        if (res.ok) {
          succeededIds.push(item.clientChangeId);
        } else {
          failedIds.push(item.clientChangeId);
          nextDrafts.push({
            ...item,
            status: 'conflict',
            errorMessage: res.error?.message || res.error?.code || '提交衝突，請檢查後重試',
          });
        }
      }

      pendingChanges = nextDrafts;
      persistSessionDrafts();
      notify();
      return { succeededIds, failedIds };
    },
    clearSensitiveOnLogout: () => {
      auth = { ...DEFAULT_AUTH };
      readOnlyMode = false;
      pendingChanges = [];
      pageCache.clear();
      session.removeItem(SESSION_DRAFTS_KEY);
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
