/**
 * @layer admin-engine
 * @responsibility 固定接口動態表單元件（DynamicForm），支援 visibleWhen、本地驗證與 form <-> raw-json / raw-md 雙模式逃生門
 * @sideEffects 更新傳入 container 子節點與表單事件（禁 .style.、禁 innerHTML、禁直接改 StateStore）
 * @invariants JSON 語法錯時輸出 data-role="field-error"、禁用儲存且禁止切回 form 覆蓋草稿；Markdown 預覽純 DOM textContent 零 innerHTML
 */

import type { ComponentHandle, DynamicFormProps, FieldSpec, FormEditMode } from '../../types';

/** 安全的純 DOM Markdown 預覽渲染器（絕不使用 innerHTML，防 XSS） */
function renderSafeMarkdownPreview(target: HTMLElement, mdText: string): void {
  target.replaceChildren();
  const lines = mdText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('### ')) {
      const h = document.createElement('h4');
      h.textContent = trimmed.slice(4);
      target.appendChild(h);
    } else if (trimmed.startsWith('## ')) {
      const h = document.createElement('h3');
      h.textContent = trimmed.slice(3);
      target.appendChild(h);
    } else if (trimmed.startsWith('# ')) {
      const h = document.createElement('h2');
      h.textContent = trimmed.slice(2);
      target.appendChild(h);
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      const item = document.createElement('div');
      item.setAttribute('data-role', 'md-list-item');
      item.textContent = `• ${trimmed.slice(2)}`;
      target.appendChild(item);
    } else {
      const p = document.createElement('p');
      p.textContent = line;
      target.appendChild(p);
    }
  }
}

/** 建立單一表單欄位 DOM 節點（未知 field.type 安全降級純文字輸入框） */
function createFieldControl(
  field: FieldSpec,
  value: unknown,
  disabled: boolean,
  onFieldChange: (nextVal: unknown) => void
): HTMLElement {
  if (field.type === 'select' && field.options) {
    const select = document.createElement('select');
    select.setAttribute('data-role', 'input');
    select.setAttribute('data-field', field.key);
    select.disabled = disabled;
    for (const opt of field.options) {
      const optEl = document.createElement('option');
      optEl.value = opt.value;
      optEl.textContent = opt.label;
      if (String(value ?? '') === opt.value) {
        optEl.selected = true;
      }
      select.appendChild(optEl);
    }
    select.addEventListener('change', () => onFieldChange(select.value));
    return select;
  }

  if (field.type === 'boolean') {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('data-role', 'checkbox');
    checkbox.setAttribute('data-field', field.key);
    checkbox.checked = Boolean(value);
    checkbox.disabled = disabled;
    checkbox.addEventListener('change', () => onFieldChange(checkbox.checked));
    return checkbox;
  }

  if (field.type === 'json' || field.type === 'markdown') {
    const ta = document.createElement('textarea');
    ta.setAttribute('data-role', field.type === 'json' ? 'code-editor' : 'md-editor');
    ta.setAttribute('data-field', field.key);
    ta.disabled = disabled;
    ta.value = typeof value === 'string' ? value : value !== undefined ? JSON.stringify(value, null, 2) : '';
    ta.addEventListener('input', () => onFieldChange(ta.value));
    return ta;
  }

  const input = document.createElement('input');
  input.type =
    field.type === 'email' || field.type === 'number' || field.type === 'date' ? field.type : 'text';
  input.setAttribute('data-role', 'input');
  input.setAttribute('data-field', field.key);
  input.value = String(value ?? '');
  input.disabled = disabled;
  input.addEventListener('input', () => {
    const nextVal = field.type === 'number' && input.value !== '' ? Number(input.value) : input.value;
    onFieldChange(nextVal);
  });
  return input;
}

/** 渲染標準動態表單元件（含 Raw JSON / Raw Markdown 逃生門） */
export function renderDynamicForm(container: HTMLElement, props: DynamicFormProps): ComponentHandle {
  const draft: Record<string, unknown> = { ...props.initialValues };
  let currentMode: FormEditMode = props.editMode || 'form';
  let rawBuffer = JSON.stringify(draft, null, 2);
  let rawJsonError = '';
  let localErrors: Record<string, string> = { ...(props.errors || {}) };

  function renderCurrent(): void {
    const form = document.createElement('form');
    form.setAttribute('data-role', 'dynamic-form');
    form.setAttribute('data-state', props.readOnly ? 'readonly' : props.dirty ? 'dirty' : 'idle');

    // 模式切換列（allowRawToggle 啟用時顯示）
    if (props.allowRawToggle) {
      const modeBar = document.createElement('div');
      modeBar.setAttribute('data-role', 'mode-switcher');
      const modes: Array<{ id: FormEditMode; label: string }> = [
        { id: 'form', label: '表單模式' },
        { id: 'raw-json', label: 'Raw JSON' },
        { id: 'raw-md', label: 'Raw Markdown' },
      ];
      for (const m of modes) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-role', 'mode-tab');
        btn.setAttribute('data-action-id', `form.mode.${m.id}`);
        btn.setAttribute('data-state', currentMode === m.id ? 'active' : 'idle');
        btn.textContent = m.label;
        btn.addEventListener('click', () => {
          if (currentMode === 'raw-json' && m.id === 'form' && rawJsonError) {
            return; // JSON 語法錯誤時禁止切回 form 覆蓋草稿
          }
          if (m.id === 'raw-json') {
            rawBuffer = JSON.stringify(draft, null, 2);
            rawJsonError = '';
          }
          currentMode = m.id;
          props.onModeChange?.(m.id);
          renderCurrent();
        });
        modeBar.appendChild(btn);
      }
      form.appendChild(modeBar);
    }

    if (currentMode === 'raw-json') {
      const editor = document.createElement('textarea');
      editor.setAttribute('data-role', 'code-editor');
      editor.disabled = Boolean(props.readOnly);
      editor.value = rawBuffer;

      const errEl = document.createElement('div');
      errEl.setAttribute('data-role', 'field-error');
      errEl.textContent = rawJsonError;

      const prettyBtn = document.createElement('button');
      prettyBtn.type = 'button';
      prettyBtn.setAttribute('data-role', 'btn-secondary');
      prettyBtn.setAttribute('data-action-id', 'form.pretty-json');
      prettyBtn.textContent = '格式化 JSON';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.setAttribute('data-role', 'btn-primary');
      saveBtn.setAttribute('data-action-id', 'form.submit');
      saveBtn.disabled = Boolean(props.readOnly || rawJsonError);
      saveBtn.textContent = '儲存至草稿';

      editor.addEventListener('input', () => {
        rawBuffer = editor.value;
        try {
          const parsed = JSON.parse(rawBuffer) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            rawJsonError = 'JSON 根節點必須為物件 ({ ... })';
          } else {
            rawJsonError = '';
            const safeObj = parsed as Record<string, unknown>;
            Object.keys(draft).forEach((k) => delete draft[k]);
            for (const key of Object.keys(safeObj)) {
              if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
                continue;
              }
              draft[key] = safeObj[key];
            }
          }
        } catch (err: unknown) {
          rawJsonError = `JSON 語法錯誤：${err instanceof Error ? err.message : String(err)}`;
        }
        errEl.textContent = rawJsonError;
        saveBtn.disabled = Boolean(props.readOnly || rawJsonError);
      });

      prettyBtn.addEventListener('click', () => {
        if (rawJsonError) return;
        rawBuffer = JSON.stringify(draft, null, 2);
        editor.value = rawBuffer;
      });

      const actionsRow = document.createElement('div');
      actionsRow.setAttribute('data-role', 'form-actions');
      actionsRow.appendChild(prettyBtn);
      actionsRow.appendChild(saveBtn);

      form.appendChild(editor);
      form.appendChild(errEl);
      form.appendChild(actionsRow);
    } else if (currentMode === 'raw-md') {
      const mdField = props.fields.find((f) => f.type === 'markdown') || props.fields[0];
      const fieldKey = mdField ? mdField.key : 'content';
      const editor = document.createElement('textarea');
      editor.setAttribute('data-role', 'md-editor');
      editor.setAttribute('data-field', fieldKey);
      editor.disabled = Boolean(props.readOnly);
      editor.value = String(draft[fieldKey] ?? '');

      const preview = document.createElement('div');
      preview.setAttribute('data-role', 'md-preview');
      renderSafeMarkdownPreview(preview, editor.value);

      editor.addEventListener('input', () => {
        draft[fieldKey] = editor.value;
        props.onChange(fieldKey, editor.value);
        renderSafeMarkdownPreview(preview, editor.value);
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.setAttribute('data-role', 'btn-primary');
      saveBtn.setAttribute('data-action-id', 'form.submit');
      saveBtn.disabled = Boolean(props.readOnly);
      saveBtn.textContent = '儲存至草稿';

      const actionsRow = document.createElement('div');
      actionsRow.setAttribute('data-role', 'form-actions');
      actionsRow.appendChild(saveBtn);

      form.appendChild(editor);
      form.appendChild(preview);
      form.appendChild(actionsRow);
    } else {
      const grid = document.createElement('div');
      grid.setAttribute('data-role', 'form-grid');

      for (const field of props.fields) {
        if (field.visibleWhen && !field.visibleWhen(draft)) {
          continue;
        }
        const wrap = document.createElement('div');
        wrap.setAttribute('data-role', 'form-field');
        wrap.setAttribute('data-field', field.key);

        const label = document.createElement('label');
        label.setAttribute('data-role', 'field-label');
        label.textContent = field.required ? `${field.label} *` : field.label;

        const control = createFieldControl(
          field,
          draft[field.key],
          Boolean(props.readOnly || field.readOnly),
          (nextVal) => {
            draft[field.key] = nextVal;
            props.onChange(field.key, nextVal);
            if (props.fields.some((f) => Boolean(f.visibleWhen))) {
              renderCurrent();
            }
          }
        );

        wrap.appendChild(label);
        wrap.appendChild(control);

        if (localErrors[field.key]) {
          const errEl = document.createElement('div');
          errEl.setAttribute('data-role', 'field-error');
          errEl.textContent = localErrors[field.key];
          wrap.appendChild(errEl);
        }
        grid.appendChild(wrap);
      }

      const actionsRow = document.createElement('div');
      actionsRow.setAttribute('data-role', 'form-actions');

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.setAttribute('data-role', 'btn-primary');
      saveBtn.setAttribute('data-action-id', 'form.submit');
      saveBtn.disabled = Boolean(props.readOnly);
      saveBtn.textContent = '加入變更草稿';
      actionsRow.appendChild(saveBtn);

      form.appendChild(grid);
      form.appendChild(actionsRow);
    }

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (props.readOnly || (currentMode === 'raw-json' && rawJsonError)) {
        return;
      }
      const nextErrors: Record<string, string> = {};
      for (const field of props.fields) {
        if (field.visibleWhen && !field.visibleWhen(draft)) continue;
        if (field.required) {
          const val = draft[field.key];
          if (val === undefined || val === null || String(val).trim() === '') {
            nextErrors[field.key] = `${field.label} 為必填欄位`;
          }
        }
      }
      if (props.validate) {
        Object.assign(nextErrors, props.validate(draft));
      }
      localErrors = nextErrors;
      if (Object.keys(localErrors).length > 0) {
        renderCurrent();
        return;
      }
      props.onSubmit({ ...draft });
    });

    container.replaceChildren(form);
  }

  renderCurrent();
  return {
    destroy: () => container.replaceChildren(),
  };
}
