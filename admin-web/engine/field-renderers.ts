/**
 * @layer admin-engine
 * @responsibility 欄位級渲染器註冊表（FieldRendererRegistry），支援表格單元格與表單輸入之漸進客製，未知型別安全降級純文字
 * @sideEffects 建立回傳之 DOM 節點（絕不寫入 innerHTML 或操作 .style.）
 * @invariants 任何自訂渲染器拋出例外或查無對應時必降級純文字節點；嚴禁引入 shell/
 */

import type { FieldSpec } from '../types';

export type CellRenderer = (value: unknown, field: FieldSpec, row: Record<string, unknown>) => HTMLElement;

export interface FieldRendererRegistry {
  registerCell: (key: string, renderer: CellRenderer) => void;
  renderCell: (value: unknown, field: FieldSpec, row: Record<string, unknown>) => HTMLElement;
}

/** 預設安全純文字單元格渲染（所有未知 field.type 皆降級至此） */
function renderPlainTextCell(value: unknown): HTMLElement {
  const span = document.createElement('span');
  span.setAttribute('data-role', 'cell-text');
  if (value === null || value === undefined) {
    span.textContent = '—';
  } else if (typeof value === 'object') {
    try {
      span.textContent = JSON.stringify(value);
    } catch {
      span.textContent = String(value);
    }
  } else {
    span.textContent = String(value);
  }
  return span;
}

/** 建立欄位級渲染器註冊表（內建 boolean 徽章，其餘未註冊型別安全降級純文字） */
export function createFieldRendererRegistry(): FieldRendererRegistry {
  const cellMap = new Map<string, CellRenderer>();

  cellMap.set('boolean', (value) => {
    const badge = document.createElement('span');
    badge.setAttribute('data-role', 'badge');
    badge.setAttribute('data-state', value ? 'active' : 'idle');
    badge.textContent = value ? 'YES' : 'NO';
    return badge;
  });

  return {
    registerCell: (key, renderer) => {
      cellMap.set(key, renderer);
    },
    renderCell: (value, field, row) => {
      const lookupKey = field.rendererKey || field.type;
      const custom = cellMap.get(lookupKey);
      if (custom) {
        try {
          return custom(value, field, row);
        } catch {
          return renderPlainTextCell(value);
        }
      }
      return renderPlainTextCell(value);
    },
  };
}
