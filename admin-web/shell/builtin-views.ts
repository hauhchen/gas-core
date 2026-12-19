/**
 * @layer admin-shell
 * @responsibility 內建固定外殼視圖：動態主頁卡片（Dashboard）與固定個人設定頁（#/settings/profile，含即時主題與佈局切換）
 * @sideEffects 建立節點掛載至 contentSlot 與綁定按鈕事件（禁 .style.、禁 innerHTML）
 * @invariants 卡片依 canAccessPage 動態隱藏不留空位；個人設定頁所有登入角色皆可存取
 */

import { renderDialog } from '../engine/components/dialog';
import { canAccessPage } from '../pipeline/permission';
import type { AdminStateStore } from '../pipeline/state-store';
import type { LayoutId, PermissionHook, Router, StorageLike } from '../types';
import type { ToastController } from './toast';

/** 安全取得瀏覽器 Storage（防止 GAS HtmlService iframe 存取 getter 直接拋 SecurityError） */
export function readBrowserStorage(kind: 'localStorage' | 'sessionStorage'): StorageLike | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    return window[kind];
  } catch {
    return undefined;
  }
}

/** 離頁草稿確認對話框（純 DOM Dialog，取代受 iframe 封鎖的 window.confirm） */
export function promptUnsavedLeaveConfirm(hostSlot: HTMLElement, pendingCount: number): Promise<boolean> {
  const modalHost = document.createElement('div');
  hostSlot.appendChild(modalHost);
  return new Promise<boolean>((resolve) => {
    const cleanup = (allowed: boolean): void => {
      dialogHandle.destroy?.();
      modalHost.remove();
      resolve(allowed);
    };
    const dialogHandle = renderDialog(modalHost, {
      open: true,
      title: '尚有未儲存變更',
      message: `目前有 ${pendingCount} 筆草稿尚未送出，確定要離開此頁嗎？（草稿仍會暫存於本次工作階段）`,
      confirmLabel: '確定離開',
      cancelLabel: '留在本頁',
      onConfirm: () => cleanup(true),
      onCancel: () => cleanup(false),
    });
  });
}

export interface BuiltinViewsContext {
  store: AdminStateStore;
  router: Router;
  toast: ToastController;
  permissionHook?: PermissionHook;
  onApplyTheme: (themeId: string) => void;
  onSwitchLayout: (layoutId: LayoutId) => void;
  onLogout?: () => void;
}

/** 渲染動態主頁卡片（無權限卡片自動隱藏不留空位） */
export function renderShellDashboardView(slot: HTMLElement, ctx: BuiltinViewsContext): void {
  const manifest = ctx.store.getManifest()!;
  const auth = ctx.store.getAuth();
  const grid = document.createElement('div');
  grid.setAttribute('data-role', 'widget-grid');

  for (const w of manifest.widgets || []) {
    if (!canAccessPage(auth, w.minRole, w.targetPageId || w.id, ctx.permissionHook)) continue;
    const card = document.createElement('div');
    card.setAttribute('data-role', 'widget-card');
    const h = document.createElement('h3');
    h.textContent = w.title;
    const val = document.createElement('div');
    val.setAttribute('data-role', 'widget-value');
    val.textContent = w.value || '—';
    const desc = document.createElement('p');
    desc.textContent = w.description || '';
    card.appendChild(h);
    card.appendChild(val);
    card.appendChild(desc);

    if (w.targetPageId) {
      const goBtn = document.createElement('button');
      goBtn.type = 'button';
      goBtn.setAttribute('data-role', 'btn-secondary');
      goBtn.textContent = '前往管理';
      goBtn.addEventListener('click', () => ctx.router.navigate(w.targetPageId!));
      card.appendChild(goBtn);
    }
    grid.appendChild(card);
  }

  slot.replaceChildren(ctx.toast.element, grid);
}

/** 渲染固定個人設定頁（#/settings/profile：唯讀帳號與 2FA 狀態、Theme 與 Layout 即時切換、登出） */
export function renderShellProfileView(slot: HTMLElement, ctx: BuiltinViewsContext): void {
  const auth = ctx.store.getAuth();
  const manifest = ctx.store.getManifest()!;
  const card = document.createElement('div');
  card.setAttribute('data-role', 'profile-card');

  const heading = document.createElement('h2');
  heading.textContent = '個人帳號與外觀設定';

  const info = document.createElement('p');
  info.textContent = `帳號：${auth.email || '訪客'} ｜ 角色：${auth.role} ｜ 2FA 狀態：${auth.deviceBound ? '已綁定' : '未綁定'}`;

  const themeRow = document.createElement('div');
  themeRow.setAttribute('data-role', 'form-actions');
  for (const themeId of manifest.themes || ['light', 'dark']) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-role', 'mode-tab');
    btn.setAttribute('data-state', ctx.store.getTheme() === themeId ? 'active' : 'idle');
    btn.textContent = `主題：${themeId}`;
    btn.addEventListener('click', () => {
      ctx.onApplyTheme(themeId);
      renderShellProfileView(slot, ctx);
      ctx.toast.show(`已切換主題為 ${themeId}`, 'ok');
    });
    themeRow.appendChild(btn);
  }

  const layoutRow = document.createElement('div');
  layoutRow.setAttribute('data-role', 'form-actions');
  for (const lid of ['sidebar', 'topnav', 'minimal'] as LayoutId[]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-role', 'btn-secondary');
    btn.textContent = `切換佈局：${lid}`;
    btn.addEventListener('click', () => {
      ctx.onSwitchLayout(lid);
      ctx.toast.show(`已切換佈局為 ${lid}（0 次 API 呼叫）`, 'ok');
    });
    layoutRow.appendChild(btn);
  }

  const logoutBtn = document.createElement('button');
  logoutBtn.type = 'button';
  logoutBtn.setAttribute('data-role', 'btn-danger');
  logoutBtn.textContent = '登出並清空敏感資料';
  logoutBtn.addEventListener('click', () => {
    ctx.store.clearSensitiveOnLogout();
    ctx.toast.show('已清空本機敏感資料與草稿', 'warn');
    ctx.onLogout?.();
  });

  card.appendChild(heading);
  card.appendChild(info);
  card.appendChild(themeRow);
  card.appendChild(layoutRow);
  card.appendChild(logoutBtn);
  slot.replaceChildren(ctx.toast.element, card);
}
