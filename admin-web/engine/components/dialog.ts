/**
 * @layer admin-engine
 * @responsibility 固定接口確認對話框元件（Dialog），以 data-state 控制開關，零 .style. 與零 innerHTML
 * @sideEffects 更新傳入 container 子節點與確認／取消事件
 * @invariants 透過 data-state="open|closed" 交由 themes/base.css 呈現，不寫入 inline style
 */

import type { ComponentHandle, DialogProps } from '../../types';

/** 渲染標準確認對話框元件 */
export function renderDialog(container: HTMLElement, props: DialogProps): ComponentHandle {
  const backdrop = document.createElement('div');
  backdrop.setAttribute('data-role', 'dialog-backdrop');
  backdrop.setAttribute('data-state', props.open ? 'open' : 'closed');

  if (props.open) {
    const panel = document.createElement('div');
    panel.setAttribute('data-role', 'dialog-panel');

    const titleEl = document.createElement('h3');
    titleEl.setAttribute('data-role', 'dialog-title');
    titleEl.textContent = props.title;

    const msgEl = document.createElement('p');
    msgEl.setAttribute('data-role', 'dialog-message');
    msgEl.textContent = props.message;

    const footer = document.createElement('div');
    footer.setAttribute('data-role', 'dialog-actions');

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-role', 'btn-secondary');
    cancelBtn.setAttribute('data-action-id', 'dialog.cancel');
    cancelBtn.textContent = props.cancelLabel || '取消';
    cancelBtn.addEventListener('click', () => props.onCancel());

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.setAttribute('data-role', props.danger ? 'btn-danger' : 'btn-primary');
    confirmBtn.setAttribute('data-action-id', 'dialog.confirm');
    confirmBtn.textContent = props.confirmLabel || '確認';
    confirmBtn.addEventListener('click', () => props.onConfirm());

    footer.appendChild(cancelBtn);
    footer.appendChild(confirmBtn);
    panel.appendChild(titleEl);
    panel.appendChild(msgEl);
    panel.appendChild(footer);
    backdrop.appendChild(panel);
  }

  container.replaceChildren(backdrop);
  return {
    destroy: () => container.replaceChildren(),
  };
}
