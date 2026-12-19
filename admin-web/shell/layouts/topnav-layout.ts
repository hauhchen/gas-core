/**
 * @layer admin-shell
 * @responsibility 頂部導覽佈局（topnav），支援動態 RBAC + PermissionHook 選單過濾與 syncActivePage
 * @sideEffects 建立外殼 DOM 並綁定導覽事件（禁 .style.、禁 innerHTML）
 * @invariants 透過 data-layout="topnav" 與 data-role 輸出語意屬性；destroy() 完整清理節點
 */

import { canAccessPage } from '../../pipeline/permission';
import type { LayoutDefinition } from '../../types';

export const topnavLayout: LayoutDefinition = {
  id: 'topnav',
  init: (ctx) => {
    const shell = document.createElement('div');
    shell.setAttribute('data-layout', 'topnav');

    const header = document.createElement('header');
    header.setAttribute('data-role', 'topnav');

    const title = document.createElement('strong');
    title.setAttribute('data-role', 'brand-title');
    title.textContent = ctx.manifest.brandTitle;
    header.appendChild(title);

    const nav = document.createElement('nav');
    nav.setAttribute('data-role', 'nav-list');
    const navButtons = new Map<string, HTMLButtonElement>();

    const currentLoc = ctx.router.getCurrent();
    for (const item of ctx.manifest.menu) {
      if (!canAccessPage(ctx.auth, item.minRole, item.pageId, ctx.permissionHook)) continue;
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
    profileBtn.textContent = ctx.t('nav.profile', '個人設定');
    profileBtn.addEventListener('click', () => ctx.router.navigate('settings/profile'));
    navButtons.set('settings/profile', profileBtn);
    nav.appendChild(profileBtn);

    header.appendChild(nav);

    const contentSlot = document.createElement('main');
    contentSlot.setAttribute('data-role', 'content-slot');

    shell.appendChild(header);
    shell.appendChild(contentSlot);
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
