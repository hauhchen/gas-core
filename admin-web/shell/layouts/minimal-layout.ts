/**
 * @layer admin-shell
 * @responsibility 精簡無側邊欄佈局（minimal），供專注表單或單頁工具使用並支援 0-API 抽換
 * @sideEffects 建立外殼 DOM 並綁定導覽事件（禁 .style.、禁 innerHTML）
 * @invariants 透過 data-layout="minimal" 與 data-role 輸出語意屬性；destroy() 完整清理節點
 */

import type { LayoutDefinition } from '../../types';

export const minimalLayout: LayoutDefinition = {
  id: 'minimal',
  init: (ctx) => {
    const shell = document.createElement('div');
    shell.setAttribute('data-layout', 'minimal');

    const topbar = document.createElement('header');
    topbar.setAttribute('data-role', 'topbar');

    const title = document.createElement('strong');
    title.setAttribute('data-role', 'brand-title');
    title.textContent = ctx.manifest.brandTitle;

    const homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.setAttribute('data-role', 'btn-secondary');
    homeBtn.setAttribute('data-action-id', 'nav.dashboard');
    homeBtn.textContent = ctx.t('nav.backHome', '返回首頁');
    homeBtn.addEventListener('click', () => ctx.router.navigate('dashboard'));

    topbar.appendChild(title);
    topbar.appendChild(homeBtn);

    const contentSlot = document.createElement('main');
    contentSlot.setAttribute('data-role', 'content-slot');

    shell.appendChild(topbar);
    shell.appendChild(contentSlot);
    ctx.root.replaceChildren(shell);

    return {
      contentSlot,
      destroy: () => ctx.root.replaceChildren(),
    };
  },
};
