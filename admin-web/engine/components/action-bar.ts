/**
 * @layer admin-engine
 * @responsibility 固定接口動作列元件（ActionBar），顯示未儲存草稿筆數、唯讀保護並派發 data-action-id 意圖
 * @sideEffects 更新傳入 container 子節點與按鈕事件（禁 .style.、禁 innerHTML）
 * @invariants readOnlyMode 為 true 時強制禁用所有 isWriteAction 按鈕並輸出 data-state="readonly"
 */

import type { ActionBarProps, ComponentHandle } from '../../types';

/** 渲染頁面頂部動作列元件 */
export function renderActionBar(container: HTMLElement, props: ActionBarProps): ComponentHandle {
  const bar = document.createElement('div');
  bar.setAttribute('data-role', 'action-bar');
  bar.setAttribute('data-state', props.readOnlyMode ? 'readonly' : props.pendingCount ? 'dirty' : 'idle');

  const btnGroup = document.createElement('div');
  btnGroup.setAttribute('data-role', 'action-buttons');

  for (const act of props.actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-role', act.danger ? 'btn-danger' : act.isWriteAction ? 'btn-primary' : 'btn-secondary');
    btn.setAttribute('data-action-id', act.id);
    btn.disabled = Boolean(props.readOnlyMode && act.isWriteAction);
    btn.textContent = act.label;
    btn.addEventListener('click', () => props.onInvoke(act.id));
    btnGroup.appendChild(btn);
  }
  bar.appendChild(btnGroup);

  if (typeof props.pendingCount === 'number' && props.pendingCount > 0) {
    const draftGroup = document.createElement('div');
    draftGroup.setAttribute('data-role', 'pending-summary');
    draftGroup.setAttribute('data-state', 'dirty');

    const countBadge = document.createElement('span');
    countBadge.setAttribute('data-role', 'badge');
    countBadge.setAttribute('data-state', 'dirty');
    countBadge.textContent = `未儲存變更：${props.pendingCount} 筆`;

    const commitBtn = document.createElement('button');
    commitBtn.type = 'button';
    commitBtn.setAttribute('data-role', 'btn-primary');
    commitBtn.setAttribute('data-action-id', 'batch.commit');
    commitBtn.disabled = Boolean(props.readOnlyMode);
    commitBtn.textContent = '批次送出變更';
    commitBtn.addEventListener('click', () => props.onInvoke('batch.commit'));

    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.setAttribute('data-role', 'btn-secondary');
    discardBtn.setAttribute('data-action-id', 'batch.discard');
    discardBtn.textContent = '捨棄全部草稿';
    discardBtn.addEventListener('click', () => props.onInvoke('batch.discard'));

    draftGroup.appendChild(countBadge);
    draftGroup.appendChild(commitBtn);
    draftGroup.appendChild(discardBtn);
    bar.appendChild(draftGroup);
  }

  container.replaceChildren(bar);
  return {
    destroy: () => container.replaceChildren(),
  };
}
