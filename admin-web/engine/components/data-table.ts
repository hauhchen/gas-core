/**
 * @layer admin-engine
 * @responsibility 固定接口資料表格元件（DataTable），支援排序、分頁、列動作與 FieldRendererRegistry 安全渲染
 * @sideEffects 更新傳入 container 子節點與事件綁定（禁 .style.、禁 innerHTML、禁直接改 StateStore）
 * @invariants 狀態統一輸出 data-state="idle|loading|empty|error"；未知欄位型別自動降級純文字
 */

import type { ComponentHandle, DataTableProps } from '../../types';
import { type FieldRendererRegistry, createFieldRendererRegistry } from '../field-renderers';

/** 渲染標準資料表格元件 */
export function renderDataTable<TRow extends Record<string, unknown> = Record<string, unknown>>(
  container: HTMLElement,
  props: DataTableProps<TRow>,
  rendererRegistry: FieldRendererRegistry = createFieldRendererRegistry()
): ComponentHandle {
  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-role', 'data-table-wrap');
  wrapper.setAttribute('data-state', props.state);

  if (props.state === 'loading') {
    const status = document.createElement('div');
    status.setAttribute('data-role', 'state-banner');
    status.setAttribute('data-state', 'loading');
    status.textContent = '資料載入中...';
    wrapper.appendChild(status);
    container.replaceChildren(wrapper);
    return { destroy: () => container.replaceChildren() };
  }

  if (props.state === 'error') {
    const status = document.createElement('div');
    status.setAttribute('data-role', 'state-banner');
    status.setAttribute('data-state', 'error');
    status.textContent = '資料讀取失敗，請稍後重試';
    wrapper.appendChild(status);
    container.replaceChildren(wrapper);
    return { destroy: () => container.replaceChildren() };
  }

  if (props.state === 'empty' || props.rows.length === 0) {
    const empty = document.createElement('div');
    empty.setAttribute('data-role', 'state-banner');
    empty.setAttribute('data-state', 'empty');
    empty.textContent = '目前沒有資料';
    wrapper.appendChild(empty);
    container.replaceChildren(wrapper);
    return { destroy: () => container.replaceChildren() };
  }

  const table = document.createElement('table');
  table.setAttribute('data-role', 'data-table');

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const col of props.columns) {
    const th = document.createElement('th');
    th.setAttribute('data-field', col.key);
    if (col.sortable) {
      const sortBtn = document.createElement('button');
      sortBtn.type = 'button';
      sortBtn.setAttribute('data-role', 'sort-trigger');
      sortBtn.setAttribute('data-field', col.key);
      const isCurrent = props.meta.sortBy === col.key;
      const nextDir = isCurrent && props.meta.sortDir === 'asc' ? 'desc' : 'asc';
      const arrow = isCurrent ? (props.meta.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      sortBtn.textContent = `${col.label}${arrow}`;
      sortBtn.addEventListener('click', () => props.onSort(col.key, nextDir));
      th.appendChild(sortBtn);
    } else {
      th.textContent = col.label;
    }
    headRow.appendChild(th);
  }

  const hasActions = Boolean(props.actions && props.actions.length > 0);
  if (hasActions) {
    const actionTh = document.createElement('th');
    actionTh.setAttribute('data-role', 'actions-col');
    actionTh.textContent = '操作';
    headRow.appendChild(actionTh);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const row of props.rows) {
    const tr = document.createElement('tr');
    tr.setAttribute('data-role', 'table-row');

    for (const col of props.columns) {
      const td = document.createElement('td');
      td.setAttribute('data-field', col.key);
      td.appendChild(rendererRegistry.renderCell(row[col.key], col, row));
      tr.appendChild(td);
    }

    if (hasActions && props.actions) {
      const actionTd = document.createElement('td');
      actionTd.setAttribute('data-role', 'row-actions');
      for (const act of props.actions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-role', act.danger ? 'btn-danger' : 'btn-secondary');
        btn.setAttribute('data-action-id', act.id);
        btn.textContent = act.label;
        btn.addEventListener('click', () => props.onAction(act.id, row));
        actionTd.appendChild(btn);
      }
      tr.appendChild(actionTd);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrapper.appendChild(table);

  // 分頁控制列
  const totalPages = Math.max(1, Math.ceil(props.meta.total / Math.max(1, props.meta.pageSize)));
  const pager = document.createElement('div');
  pager.setAttribute('data-role', 'pagination');

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.setAttribute('data-role', 'btn-secondary');
  prevBtn.disabled = props.meta.page <= 1;
  prevBtn.textContent = '上一頁';
  prevBtn.addEventListener('click', () => props.onPageChange(props.meta.page - 1));

  const info = document.createElement('span');
  info.setAttribute('data-role', 'page-info');
  info.textContent = `第 ${props.meta.page} / ${totalPages} 頁（共 ${props.meta.total} 筆）`;

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.setAttribute('data-role', 'btn-secondary');
  nextBtn.disabled = props.meta.page >= totalPages;
  nextBtn.textContent = '下一頁';
  nextBtn.addEventListener('click', () => props.onPageChange(props.meta.page + 1));

  pager.appendChild(prevBtn);
  pager.appendChild(info);
  pager.appendChild(nextBtn);
  wrapper.appendChild(pager);

  container.replaceChildren(wrapper);
  return {
    destroy: () => container.replaceChildren(),
  };
}
