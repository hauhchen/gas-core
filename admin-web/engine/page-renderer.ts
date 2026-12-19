/**
 * @layer admin-engine
 * @responsibility SDUI 頁面渲染引擎（page-renderer）與 custom 頁面元件註冊表，組裝 4 大基本元件
 * @sideEffects 更新傳入 container 子節點（禁 .style.、禁 innerHTML、禁直接 I/O、禁直接修改 StateStore）
 * @invariants 優先依 PageSchema 渲染標準 CRUD；mode="custom" 查無註冊鍵時安全降級提示不拋例外
 */

import type {
  ActionSpec,
  ComponentHandle,
  DataTableMeta,
  PageSchema,
  PageViewState,
} from '../types';
import { renderActionBar } from './components/action-bar';
import { renderDataTable } from './components/data-table';
import { renderDialog } from './components/dialog';
import { renderDynamicForm } from './components/dynamic-form';
import { renderSearchBar } from './components/search-bar';
import { type FieldRendererRegistry, createFieldRendererRegistry } from './field-renderers';

export type CustomPageRenderer = (container: HTMLElement, ctx: CustomPageRenderContext) => ComponentHandle | void;

export interface CustomPageRenderContext {
  schema: PageSchema;
  rows: Array<Record<string, unknown>>;
  params: Record<string, string>;
  readOnlyMode: boolean;
  onAction: (actionId: string, payload?: Record<string, unknown>) => void;
}

export interface CrudPageRenderProps {
  schema: PageSchema;
  rows: Array<Record<string, unknown>>;
  meta: DataTableMeta;
  state: PageViewState;
  readOnlyMode: boolean;
  pendingCount: number;
  searchValues: Record<string, unknown>;
  editingRecord: Record<string, unknown> | null;
  confirmDialog: { open: boolean; title: string; message: string; danger?: boolean; onConfirm: () => void } | null;
  visibleActions: ActionSpec[];
  visibleRowActions: ActionSpec[];
  onSearch: (query: Record<string, unknown>) => void;
  onResetSearch: () => void;
  onSort: (field: string, dir: 'asc' | 'desc') => void;
  onPageChange: (page: number) => void;
  onInvokeAction: (actionId: string) => void;
  onRowAction: (actionId: string, row: Record<string, unknown>) => void;
  onFormSubmit: (values: Record<string, unknown>) => void;
  onFormCancel: () => void;
  onCloseDialog: () => void;
}

export interface PageRendererEngine {
  registerCustomPage: (componentKey: string, renderer: CustomPageRenderer) => void;
  fieldRenderers: FieldRendererRegistry;
  renderCrudPage: (container: HTMLElement, props: CrudPageRenderProps) => ComponentHandle;
  renderCustomPage: (container: HTMLElement, ctx: CustomPageRenderContext) => ComponentHandle;
}

/** 建立 SDUI 頁面渲染引擎 */
export function createPageRenderer(): PageRendererEngine {
  const customRegistry = new Map<string, CustomPageRenderer>();
  const fieldRenderers = createFieldRendererRegistry();

  return {
    registerCustomPage: (componentKey, renderer) => {
      customRegistry.set(componentKey, renderer);
    },
    fieldRenderers,
    renderCustomPage: (container, ctx) => {
      const key = ctx.schema.componentKey || '';
      const renderer = customRegistry.get(key);
      if (!renderer) {
        const box = document.createElement('div');
        box.setAttribute('data-role', 'state-banner');
        box.setAttribute('data-state', 'error');
        box.textContent = `找不到已註冊的自訂頁面元件 (${key || ctx.schema.id})`;
        container.replaceChildren(box);
        return { destroy: () => container.replaceChildren() };
      }
      const handle = renderer(container, ctx);
      return handle || { destroy: () => container.replaceChildren() };
    },
    renderCrudPage: (container, props) => {
      const pageWrap = document.createElement('section');
      pageWrap.setAttribute('data-role', 'crud-page');
      pageWrap.setAttribute('data-state', props.readOnlyMode ? 'readonly' : props.state);

      const actionSlot = document.createElement('div');
      const searchSlot = document.createElement('div');
      const formSlot = document.createElement('div');
      const tableSlot = document.createElement('div');
      const dialogSlot = document.createElement('div');

      pageWrap.appendChild(actionSlot);
      pageWrap.appendChild(searchSlot);
      pageWrap.appendChild(formSlot);
      pageWrap.appendChild(tableSlot);
      pageWrap.appendChild(dialogSlot);

      const handles: ComponentHandle[] = [];

      handles.push(
        renderActionBar(actionSlot, {
          actions: props.visibleActions,
          readOnlyMode: props.readOnlyMode,
          pendingCount: props.pendingCount,
          onInvoke: props.onInvokeAction,
        })
      );

      if (props.schema.fields.some((f) => f.searchable !== false)) {
        handles.push(
          renderSearchBar(searchSlot, {
            fields: props.schema.fields,
            values: props.searchValues,
            loading: props.state === 'loading',
            onSearch: props.onSearch,
            onReset: props.onResetSearch,
          })
        );
      }

      if (props.editingRecord) {
        const card = document.createElement('div');
        card.setAttribute('data-role', 'editor-card');

        const head = document.createElement('div');
        head.setAttribute('data-role', 'card-head');
        const heading = document.createElement('h3');
        heading.textContent = `編輯 ${props.schema.title}`;
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.setAttribute('data-role', 'btn-secondary');
        closeBtn.textContent = '關閉編輯';
        closeBtn.addEventListener('click', () => props.onFormCancel());
        head.appendChild(heading);
        head.appendChild(closeBtn);

        const body = document.createElement('div');
        card.appendChild(head);
        card.appendChild(body);
        formSlot.replaceChildren(card);

        handles.push(
          renderDynamicForm(body, {
            fields: props.schema.fields,
            initialValues: props.editingRecord,
            readOnly: props.readOnlyMode,
            dirty: props.pendingCount > 0,
            allowRawToggle: props.schema.allowRawToggle,
            validate: props.schema.validate,
            onChange: () => {},
            onSubmit: props.onFormSubmit,
          })
        );
      }

      handles.push(
        renderDataTable(
          tableSlot,
          {
            keyField: props.schema.keyField,
            columns: props.schema.fields,
            rows: props.rows,
            meta: props.meta,
            actions: props.visibleRowActions,
            state: props.state,
            onSort: props.onSort,
            onPageChange: props.onPageChange,
            onAction: props.onRowAction,
          },
          fieldRenderers
        )
      );

      if (props.confirmDialog) {
        handles.push(
          renderDialog(dialogSlot, {
            open: props.confirmDialog.open,
            title: props.confirmDialog.title,
            message: props.confirmDialog.message,
            danger: props.confirmDialog.danger,
            onConfirm: props.confirmDialog.onConfirm,
            onCancel: props.onCloseDialog,
          })
        );
      }

      container.replaceChildren(pageWrap);
      return {
        destroy: () => {
          handles.forEach((h) => h.destroy?.());
          container.replaceChildren();
        },
      };
    },
  };
}
