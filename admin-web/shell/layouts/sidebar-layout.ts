/**
 * @layer admin-shell
 * @responsibility 側邊欄經典佈局（sidebar），動態過濾 RBAC + PermissionHook 選單、支援 syncActivePage 與固定個人設定入口
 * @sideEffects 建立外殼 DOM 並綁定導覽事件（禁 .style.、禁 innerHTML）
 * @invariants 透過 data-layout="sidebar" 與 data-role 輸出語意屬性；destroy() 完整清理節點
 */

import { canAccessPage } from '../../pipeline/permission';
import type { LayoutDefinition } from '../../types';

export const sidebarLayout: LayoutDefinition = {
  id: 'sidebar',
  init: (ctx) => {
    const shell = document.createElement('div');
    shell.setAttribute('data-layout', 'sidebar');

    const aside = document.createElement('aside');
    aside.setAttribute('data-role', 'sidebar');

    const brand = document.createElement('div');
    brand.setAttribute('data-role', 'brand');
    const title = document.createElement('div');
    title.setAttribute('data-role', 'brand-title');
    title.textContent = ctx.manifest.brandTitle;
    const sub = document.createElement('div');
    sub.setAttribute('data-role', 'brand-subtitle');
    sub.textContent = ctx.manifest.brandSubtitle || '';
    brand.appendChild(title);
    brand.appendChild(sub);

    const nav = document.createElement('nav');
    nav.setAttribute('data-role', 'nav-list');
    const navButtons = new Map<string, HTMLButtonElement>();

    const currentLoc = ctx.router.getCurrent();
    for (const item of ctx.manifest.menu) {
      if (!canAccessPage(ctx.auth, item.minRole, item.pageId, ctx.permissionHook)) {
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-role', 'nav-item');
      btn.setAttribute('data-action-id', `nav.${item.pageId}`);
      btn.setAttribute('data-state', currentLoc.pageId === item.pageId ? 'active' : 'idle');
      btn.textContent = item.label;
      btn.addEventListener('click', () => ctx.router.navigate(item.pageId));
      navButtons.set(item.pageId, btn);
      nav.appendChild(btn);
    }

    const profileBtn = document.createElement('button');
    profileBtn.type = 'button';
    profileBtn.setAttribute('data-role', 'nav-item');
    profileBtn.setAttribute('data-action-id', 'nav.settings/profile');
    profileBtn.setAttribute('data-state', currentLoc.pageId === 'settings/profile' ? 'active' : 'idle');
    profileBtn.textContent = ctx.t('nav.profile', '個人設定與主題');
    profileBtn.addEventListener('click', () => ctx.router.navigate('settings/profile'));
    navButtons.set('settings/profile', profileBtn);
    nav.appendChild(profileBtn);

    aside.appendChild(brand);
    aside.appendChild(nav);

    const mainWrap = document.createElement('div');
    mainWrap.setAttribute('data-role', 'main-wrap');

    const topbar = document.createElement('header');
    topbar.setAttribute('data-role', 'topbar');

    const userSpan = document.createElement('span');
    userSpan.setAttribute('data-role', 'user-indicator');
    userSpan.textContent = `${ctx.auth.name || ctx.auth.email || '訪客'} (${ctx.auth.role})`;

    const roBadge = document.createElement('span');
    roBadge.setAttribute('data-role', 'badge');
    roBadge.setAttribute('data-state', ctx.readOnlyMode ? 'dirty' : 'active');
    roBadge.textContent = ctx.readOnlyMode ? ctx.t('status.readonly', '唯讀維護模式') : ctx.t('status.normal', '正常運作');

    topbar.appendChild(userSpan);
    topbar.appendChild(roBadge);

    const contentSlot = document.createElement('main');
    contentSlot.setAttribute('data-role', 'content-slot');

    mainWrap.appendChild(topbar);
    mainWrap.appendChild(contentSlot);

    shell.appendChild(aside);
    shell.appendChild(mainWrap);
    ctx.root.replaceChildren(shell);

    return {
      contentSlot,
      syncActivePage: (pageId) => {
        navButtons.forEach((btn, id) => {
          btn.setAttribute('data-state', id === pageId ? 'active' : 'idle');
        });
      },
      destroy: () => {
        navButtons.clear();
        ctx.root.replaceChildren();
      },
    };
  },
};
