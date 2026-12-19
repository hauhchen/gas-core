/**
 * @layer admin-shell
 * @responsibility admin-web 頂層外殼組裝器（mountAdminWebApp），串聯 ApiClient、4 步管線、LayoutRegistry、固定 3 區塊與 SDUI 頁面引擎
 * @sideEffects 操控掛載節點與 <html data-theme>，呼叫 ApiClient.invoke 載入與提交資料（禁 .style.、禁 innerHTML）
 * @invariants 單向資料流（所有寫入經 StateStore）；Layout 切換不重抓資料；固定提供動態主頁與 #/settings/profile
 */

import { type CustomPageRenderer, createPageRenderer } from '../engine/page-renderer';
import { commitPendingChanges } from '../pipeline/batch-commit';
import { resolveErrorDirective } from '../pipeline/error-handler';
import { normalizeApiResponse } from '../pipeline/normalizer';
import { canAccessPage, createPermissionChecker } from '../pipeline/permission';
import { type AdminStateStore, createAdminStateStore } from '../pipeline/state-store';
import type {
  ApiClient,
  BootstrapResponse,
  ComponentHandle,
  LayoutDefinition,
  LayoutHandle,
  LayoutId,
  PageLoadRequest,
  PageLoadResponse,
  PermissionHook,
  RouteLocation,
} from '../types';
import {
  promptUnsavedLeaveConfirm,
  readBrowserStorage,
  renderShellDashboardView,
  renderShellProfileView,
} from './builtin-views';
import { createTranslator } from './i18n';
import { createLayoutRegistry } from './layouts/layout-registry';
import { minimalLayout } from './layouts/minimal-layout';
import { sidebarLayout } from './layouts/sidebar-layout';
import { topnavLayout } from './layouts/topnav-layout';
import { createHashRouter } from './router';
import { createToastController } from './toast';

export interface MountAdminWebOptions {
  root: HTMLElement;
  apiClient: ApiClient;
  layouts?: LayoutDefinition[];
  customPages?: Record<string, CustomPageRenderer>;
  permissionHook?: PermissionHook;
  onLogout?: () => void;
}

export interface MountedAdminWebApp {
  store: AdminStateStore;
  switchTheme: (themeId: string) => void;
  switchLayout: (layoutId: LayoutId) => void;
  reloadCurrentPage: (bypassCache?: boolean) => Promise<void>;
  destroy: () => void;
}

/** 掛載並啟動完整 admin-web SPA 實例 */
export async function mountAdminWebApp(options: MountAdminWebOptions): Promise<MountedAdminWebApp> {
  const store = createAdminStateStore({
    persistentStorage: readBrowserStorage('localStorage'),
    sessionStorage: readBrowserStorage('sessionStorage'),
  });

  const registry = createLayoutRegistry([sidebarLayout, topnavLayout, minimalLayout, ...(options.layouts || [])]);
  const pageRenderer = createPageRenderer();
  if (options.customPages) {
    for (const [key, fn] of Object.entries(options.customPages)) {
      pageRenderer.registerCustomPage(key, fn);
    }
  }

  const toast = createToastController();
  const router = createHashRouter({
    defaultPageId: 'dashboard',
    hasUnsavedChanges: () => store.getPendingChanges().length > 0,
  });

  let activePageHandle: ComponentHandle | null = null;
  let activeLayoutHandle: LayoutHandle | null = null;
  let activeLayoutSlot: HTMLElement | null = null;
  let layoutOverride: LayoutId | undefined;
  let editingRecord: Record<string, unknown> | null = null;
  let confirmDialog: {
    open: boolean;
    title: string;
    message: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null = null;
  let currentSearchValues: Record<string, unknown> = {};
  let currentPageNum = 1;
  let sortBy: string | undefined;
  let sortDir: 'asc' | 'desc' = 'asc';

  // 未儲存草稿離頁確認守衛（以安全 DOM Dialog 取代 window.confirm，完整相容 GAS iframe）
  router.setBeforeLeave(async () => {
    const pendingCount = store.getPendingChanges().length;
    if (pendingCount === 0 || !activeLayoutSlot) return true;
    return promptUnsavedLeaveConfirm(activeLayoutSlot, pendingCount);
  });

  function applyTheme(themeId: string): void {
    store.setTheme(themeId);
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', themeId);
    }
  }
  applyTheme(store.getTheme());

  // 1. 進站 app.bootstrap
  const bootRaw = await options.apiClient.invoke<unknown, BootstrapResponse>({ action: 'app.bootstrap' });
  const bootRes = normalizeApiResponse<BootstrapResponse>(bootRaw);
  if (!bootRes.ok || !bootRes.data) {
    const dir = resolveErrorDirective(bootRes);
    const errBox = document.createElement('div');
    errBox.setAttribute('data-role', 'state-banner');
    errBox.setAttribute('data-state', 'error');
    errBox.textContent = dir.message || '系統初始化失敗';
    options.root.replaceChildren(errBox);
    return {
      store,
      switchTheme: applyTheme,
      switchLayout: () => {},
      reloadCurrentPage: async () => {},
      destroy: () => router.destroy(),
    };
  }

  store.setAuth(bootRes.data.auth);
  store.setManifest(bootRes.data.manifest);
  store.setReadOnlyMode(Boolean(bootRes.data.readOnlyMode || bootRes.meta?.readOnlyMode));
  store.mergeDictionaries(bootRes.data.dictionaries);

  const t = createTranslator(store.getAuth().lang);

  function ensureLayout(pageLayout?: LayoutId): HTMLElement {
    const manifest = store.getManifest()!;
    const { handle } = registry.mountOrSwitch(
      {
        root: options.root,
        manifest,
        auth: store.getAuth(),
        router,
        readOnlyMode: store.isReadOnlyMode(),
        t,
        permissionHook: options.permissionHook,
        onThemeChange: applyTheme,
      },
      layoutOverride || pageLayout,
      manifest.defaultLayout
    );
    activeLayoutHandle = handle;
    activeLayoutSlot = handle.contentSlot;
    if (!activeLayoutSlot.contains(toast.element)) {
      activeLayoutSlot.prepend(toast.element);
    }
    return activeLayoutSlot;
  }

  const viewsCtx = {
    store,
    router,
    toast,
    permissionHook: options.permissionHook,
    onApplyTheme: applyTheme,
    onSwitchLayout: (lid: LayoutId) => {
      layoutOverride = lid;
      ensureLayout(lid);
    },
    onLogout: options.onLogout,
  };

  async function renderRoute(loc: RouteLocation, bypassCache = false): Promise<void> {
    activePageHandle?.destroy?.();
    activePageHandle = null;

    if (loc.pageId === 'settings/profile') {
      const slot = ensureLayout();
      activeLayoutHandle?.syncActivePage?.(loc.pageId);
      renderShellProfileView(slot, viewsCtx);
      return;
    }

    if (loc.pageId === 'dashboard') {
      const slot = ensureLayout();
      activeLayoutHandle?.syncActivePage?.(loc.pageId);
      renderShellDashboardView(slot, viewsCtx);
      return;
    }

    const manifest = store.getManifest()!;
    const menuItem = manifest.menu.find((m) => m.pageId === loc.pageId);
    if (menuItem && !canAccessPage(store.getAuth(), menuItem.minRole, loc.pageId, options.permissionHook)) {
      toast.show('無此頁面存取權限，已導回首頁', 'warn');
      router.navigate('dashboard');
      return;
    }

    const slot = ensureLayout(menuItem?.layout);
    activeLayoutHandle?.syncActivePage?.(loc.pageId);
    const viewHost = document.createElement('div');
    slot.replaceChildren(toast.element, viewHost);

    const cached = store.getCachedPage(loc.pageId);
    const hasFilterParams = Object.keys(loc.params).length > 0 || Object.keys(currentSearchValues).length > 0;
    const reqParams: Record<string, string> = { ...loc.params };
    for (const [k, v] of Object.entries(currentSearchValues)) {
      if (v !== undefined && String(v).trim() !== '') reqParams[k] = String(v);
    }

    const rawLoad = await options.apiClient.invoke<PageLoadRequest, PageLoadResponse>({
      action: 'page.load',
      sitePath: store.getAuth().sitePath,
      lang: store.getAuth().lang,
      payload: {
        pageId: loc.pageId,
        params: reqParams,
        cachedVersion: !bypassCache && !hasFilterParams && cached ? cached.version : undefined,
        bypassCache: bypassCache || hasFilterParams,
      },
    });
    const loadRes = normalizeApiResponse<PageLoadResponse>(rawLoad);
    if (!loadRes.ok || !loadRes.data) {
      const dir = resolveErrorDirective(loadRes);
      toast.show(dir.message, dir.toastLevel);
      return;
    }

    const pageData = loadRes.data.notModified && cached ? cached.response : loadRes.data;
    if (!loadRes.data.notModified && !hasFilterParams) {
      store.setCachedPage(loc.pageId, loadRes.data);
    }
    if (!pageData.schema) return;

    const schema = pageData.schema;
    const allRows = [...(pageData.rows || [])];
    if (sortBy) {
      allRows.sort((a, b) => {
        const cmp = String(a[sortBy!] ?? '').localeCompare(String(b[sortBy!] ?? ''));
        return sortDir === 'asc' ? cmp : -cmp;
      });
    }

    const can = createPermissionChecker(store.getAuth(), {
      readOnlyMode: store.isReadOnlyMode(),
      allowedActions: pageData.allowedActions,
      hook: options.permissionHook,
    });

    if (schema.mode === 'custom') {
      activePageHandle = pageRenderer.renderCustomPage(viewHost, {
        schema,
        rows: allRows,
        params: loc.params,
        readOnlyMode: store.isReadOnlyMode(),
        onAction: () => {},
      });
      return;
    }

    const pageSize = 10;
    const pageRows = allRows.slice((currentPageNum - 1) * pageSize, currentPageNum * pageSize);

    activePageHandle = pageRenderer.renderCrudPage(viewHost, {
      schema,
      rows: pageRows,
      meta: { page: currentPageNum, pageSize, total: allRows.length, sortBy, sortDir },
      state: allRows.length === 0 ? 'empty' : 'idle',
      readOnlyMode: store.isReadOnlyMode(),
      pendingCount: store.getPendingChanges().length,
      searchValues: currentSearchValues,
      editingRecord,
      confirmDialog,
      visibleActions: (schema.actions || []).filter((a) => can.action(a)),
      visibleRowActions: (schema.rowActions || []).filter((a) => can.action(a)),
      onSearch: (q) => {
        currentSearchValues = q;
        currentPageNum = 1;
        void renderRoute(loc, true);
      },
      onResetSearch: () => {
        currentSearchValues = {};
        currentPageNum = 1;
        void renderRoute(loc, false);
      },
      onSort: (field, dir) => {
        sortBy = field;
        sortDir = dir;
        void renderRoute(loc, false);
      },
      onPageChange: (p) => {
        currentPageNum = p;
        void renderRoute(loc, false);
      },
      onInvokeAction: (actionId) => {
        if (actionId === 'create') {
          editingRecord = {};
          void renderRoute(loc, false);
        } else if (actionId === 'refresh') {
          void renderRoute(loc, true);
        } else if (actionId === 'batch.discard') {
          const count = store.getPendingChanges().length;
          confirmDialog = {
            open: true,
            title: '確認捨棄全部草稿',
            message: `確定要捨棄目前暫存的 ${count} 筆未儲存變更嗎？此操作無法復原。`,
            danger: true,
            onConfirm: () => {
              confirmDialog = null;
              store.discardAllPendingChanges();
              toast.show('已捨棄全部草稿', 'info');
              void renderRoute(loc, false);
            },
          };
          void renderRoute(loc, false);
        } else if (actionId === 'batch.commit') {
          const pending = store.getPendingChanges();
          const summary = pending.map((p) => `${p.op.toUpperCase()} ${p.recordKey}`).join('、');
          confirmDialog = {
            open: true,
            title: `確認批次送出（共 ${pending.length} 筆）`,
            message: `即將送出以下變更：${summary}`,
            onConfirm: () => {
              confirmDialog = null;
              void commitPendingChanges(options.apiClient, store).then((outcome) => {
                toast.show(
                  outcome.ok ? `批次提交成功（${outcome.succeededIds.length} 筆）` : outcome.directive.message,
                  outcome.ok ? 'ok' : outcome.directive.toastLevel
                );
                editingRecord = null;
                void renderRoute(loc, true);
              });
            },
          };
          void renderRoute(loc, false);
        }
      },
      onRowAction: (actionId, row) => {
        const recordKey = String(row[schema.keyField] ?? '');
        if (actionId === 'edit') {
          editingRecord = { ...row };
          void renderRoute(loc, false);
        } else if (actionId === 'delete') {
          store.upsertPendingChange({
            clientChangeId: `del-${loc.pageId}-${recordKey}`,
            pageId: loc.pageId,
            op: 'delete',
            recordKey,
            expectedVersion: pageData.version,
          });
          toast.show(`已加入刪除草稿 (${recordKey})，請點「批次送出變更」`, 'warn');
          void renderRoute(loc, false);
        }
      },
      onFormSubmit: (values) => {
        const recordKey = String(values[schema.keyField] ?? `new-${Date.now()}`);
        const isExisting = allRows.some((r) => String(r[schema.keyField]) === recordKey);
        store.upsertPendingChange({
          clientChangeId: `${isExisting ? 'upd' : 'cre'}-${loc.pageId}-${recordKey}`,
          pageId: loc.pageId,
          op: isExisting ? 'update' : 'create',
          recordKey,
          expectedVersion: isExisting ? pageData.version : null,
          data: values,
        });
        editingRecord = null;
        toast.show(`已暫存至變更草稿（目前共 ${store.getPendingChanges().length} 筆）`, 'ok');
        void renderRoute(loc, false);
      },
      onFormCancel: () => {
        editingRecord = null;
        void renderRoute(loc, false);
      },
      onCloseDialog: () => {
        confirmDialog = null;
        void renderRoute(loc, false);
      },
    });
  }

  router.subscribe((loc) => {
    editingRecord = null;
    currentSearchValues = {};
    currentPageNum = 1;
    void renderRoute(loc, false);
  });

  await renderRoute(router.getCurrent(), false);

  return {
    store,
    switchTheme: applyTheme,
    switchLayout: (lid) => {
      layoutOverride = lid;
      ensureLayout(lid);
    },
    reloadCurrentPage: (bypass = true) => renderRoute(router.getCurrent(), bypass),
    destroy: () => {
      activePageHandle?.destroy?.();
      registry.destroyActive();
      router.destroy();
    },
  };
}
