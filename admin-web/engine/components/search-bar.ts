/**
 * @layer admin-engine
 * @responsibility 固定接口搜尋列元件（SearchBar），純 DOM 渲染並以 data-role / data-field 輸出語意屬性
 * @sideEffects 更新傳入 container 子節點與掛載表單提交事件（禁 .style.、禁 innerHTML、禁直接改 StateStore）
 * @invariants 僅渲染 searchable !== false 之欄位；透過 props.onSearch / onReset 回報意圖
 */

import type { ComponentHandle, SearchBarProps } from '../../types';

/** 渲染標準搜尋列元件 */
export function renderSearchBar(container: HTMLElement, props: SearchBarProps): ComponentHandle {
  const form = document.createElement('form');
  form.setAttribute('data-role', 'search-bar');
  form.setAttribute('data-state', props.loading ? 'loading' : 'idle');

  const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
  const searchableFields = props.fields.filter((f) => f.searchable !== false);

  for (const field of searchableFields) {
    const group = document.createElement('label');
    group.setAttribute('data-role', 'search-field');
    group.setAttribute('data-field', field.key);

    const caption = document.createElement('span');
    caption.setAttribute('data-role', 'field-label');
    caption.textContent = field.label;
    group.appendChild(caption);

    const initialVal = props.values[field.key];

    if (field.type === 'select' && field.options) {
      const select = document.createElement('select');
      select.setAttribute('data-role', 'input');
      select.setAttribute('data-field', field.key);

      const allOpt = document.createElement('option');
      allOpt.value = '';
      allOpt.textContent = '全部';
      select.appendChild(allOpt);

      for (const opt of field.options) {
        const optEl = document.createElement('option');
        optEl.value = opt.value;
        optEl.textContent = opt.label;
        if (String(initialVal ?? '') === opt.value) {
          optEl.selected = true;
        }
        select.appendChild(optEl);
      }
      inputs.set(field.key, select);
      group.appendChild(select);
    } else {
      const input = document.createElement('input');
      input.type = field.type === 'number' ? 'number' : 'text';
      input.setAttribute('data-role', 'input');
      input.setAttribute('data-field', field.key);
      input.value = String(initialVal ?? '');
      inputs.set(field.key, input);
      group.appendChild(input);
    }

    form.appendChild(group);
  }

  const actionsWrap = document.createElement('div');
  actionsWrap.setAttribute('data-role', 'search-actions');

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.setAttribute('data-role', 'btn-primary');
  submitBtn.setAttribute('data-action-id', 'search.submit');
  submitBtn.disabled = Boolean(props.loading);
  submitBtn.textContent = '搜尋';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.setAttribute('data-role', 'btn-secondary');
  resetBtn.setAttribute('data-action-id', 'search.reset');
  resetBtn.disabled = Boolean(props.loading);
  resetBtn.textContent = '重置';

  resetBtn.addEventListener('click', () => {
    inputs.forEach((el) => {
      el.value = '';
    });
    props.onReset();
  });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const query: Record<string, unknown> = {};
    inputs.forEach((el, key) => {
      const v = el.value.trim();
      if (v !== '') {
        query[key] = v;
      }
    });
    props.onSearch(query);
  });

  actionsWrap.appendChild(submitBtn);
  actionsWrap.appendChild(resetBtn);
  form.appendChild(actionsWrap);

  container.replaceChildren(form);
  return {
    destroy: () => {
      container.replaceChildren();
    },
  };
}
