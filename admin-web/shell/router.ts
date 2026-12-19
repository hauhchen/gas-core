/**
 * @layer admin-shell
 * @responsibility Hash 路由管理器（支援 #/<pageId>?<query> 解析與 beforeLeave 離頁草稿守衛）
 * @sideEffects 監聽 window hashchange 與 beforeunload 事件，讀寫 window.location.hash
 * @invariants 強制 Hash 模式以相容 GAS HtmlService iframe 與靜態子路徑部署；destroy() 必移除所有監聽
 */

import type { RouteLocation, Router } from '../types';

/** 解析 Hash 字串為 RouteLocation（例：#/users?role=ADMIN -> { pageId: 'users', params: { role: 'ADMIN' } }） */
export function parseHashLocation(hashStr: string, defaultPageId = 'dashboard'): RouteLocation {
  const stripped = String(hashStr || '').replace(/^#\/?/, '').trim();
  if (!stripped) {
    return { pageId: defaultPageId, params: {} };
  }
  const [rawPath, rawQuery = ''] = stripped.split('?');
  const pageId = rawPath.replace(/^\/+|\/+$/g, '') || defaultPageId;
  const params: Record<string, string> = {};
  if (rawQuery) {
    const search = new URLSearchParams(rawQuery);
    search.forEach((value, key) => {
      params[key] = value;
    });
  }
  return { pageId, params };
}

/** 將 pageId 與查詢參數格式化為標準 Hash 網址 */
export function formatHashLocation(pageId: string, params?: Record<string, string>): string {
  const cleanId = pageId.replace(/^\/+|\/+$/g, '');
  if (!params || Object.keys(params).length === 0) {
    return `#/${cleanId}`;
  }
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      search.set(k, v);
    }
  }
  const qs = search.toString();
  return qs ? `#/${cleanId}?${qs}` : `#/${cleanId}`;
}

/** 建立瀏覽器 Hash Router（含離頁守衛與未存草稿 beforeunload 保護） */
export function createHashRouter(options?: {
  defaultPageId?: string;
  hasUnsavedChanges?: () => boolean;
}): Router {
  const defaultPageId = options?.defaultPageId || 'dashboard';
  let current: RouteLocation = parseHashLocation(
    typeof window !== 'undefined' ? window.location.hash : '',
    defaultPageId
  );
  let beforeLeaveGuard: ((nextLoc: RouteLocation) => boolean | Promise<boolean>) | null = null;
  const listeners = new Set<(loc: RouteLocation) => void>();
  let reverting = false;

  async function applyLocation(nextLoc: RouteLocation): Promise<void> {
    if (beforeLeaveGuard) {
      const allowed = await beforeLeaveGuard(nextLoc);
      if (!allowed) {
        if (typeof window !== 'undefined') {
          reverting = true;
          window.location.hash = formatHashLocation(current.pageId, current.params);
        }
        return;
      }
    }
    current = nextLoc;
    listeners.forEach((fn) => fn(current));
  }

  const onHashChange = (): void => {
    if (reverting) {
      reverting = false;
      return;
    }
    const nextLoc = parseHashLocation(window.location.hash, defaultPageId);
    void applyLocation(nextLoc);
  };

  const onBeforeUnload = (ev: BeforeUnloadEvent): void => {
    if (options?.hasUnsavedChanges?.()) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('beforeunload', onBeforeUnload);
  }

  return {
    getCurrent: () => ({ pageId: current.pageId, params: { ...current.params } }),
    navigate: (pageId, params) => {
      const targetHash = formatHashLocation(pageId, params);
      if (typeof window !== 'undefined' && window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      } else {
        void applyLocation({ pageId, params: params ? { ...params } : {} });
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setBeforeLeave: (guard) => {
      beforeLeaveGuard = guard;
    },
    destroy: () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('hashchange', onHashChange);
        window.removeEventListener('beforeunload', onBeforeUnload);
      }
      listeners.clear();
    },
  };
}
