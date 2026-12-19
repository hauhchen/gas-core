/**
 * @layer admin-shell
 * @responsibility 非阻斷全域通知列（Toast），純 DOM textContent 與 data-state 輸出
 * @sideEffects 更新掛載節點 textContent 與計時自動隱藏（禁 .style.、禁 innerHTML）
 * @invariants 所有狀態僅透過 data-role="toast" 與 data-state="idle|info|ok|warn|error" 交由 Theme CSS 控制
 */

import type { ToastLevel } from '../types';

export interface ToastController {
  element: HTMLElement;
  show: (message: string, level?: ToastLevel) => void;
  clear: () => void;
}

/** 建立非阻斷全域 Toast 控制器 */
export function createToastController(): ToastController {
  const el = document.createElement('div');
  el.setAttribute('data-role', 'toast');
  el.setAttribute('data-state', 'idle');
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clear(): void {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    el.setAttribute('data-state', 'idle');
    el.textContent = '';
  }

  function show(message: string, level: ToastLevel = 'info'): void {
    if (timer) clearTimeout(timer);
    el.setAttribute('data-state', level);
    el.textContent = message;
    timer = setTimeout(clear, 4500);
  }

  return { element: el, show, clear };
}
