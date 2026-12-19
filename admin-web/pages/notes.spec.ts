/**
 * @layer admin-page
 * @responsibility 公告與知識筆記頁純 Schema 宣告（示範 Markdown 雙模式與未知欄位型別安全降級）
 * @sideEffects 無（純宣告）
 * @invariants 僅依賴 ../types；未知欄位型別於 engine 端安全降級純文字不拋錯
 */

import type { PageSchema } from '../types';

export const notesPageSpec: PageSchema = {
  id: 'notes',
  title: '公告與知識庫（Markdown / JSON 雙模式）',
  mode: 'crud',
  layout: 'topnav',
  minRole: 'EDITOR',
  keyField: 'id',
  allowRawToggle: true,
  fields: [
    { key: 'id', label: '編號', type: 'text', required: true, searchable: true, sortable: true },
    { key: 'title', label: '標題', type: 'text', required: true, searchable: true, sortable: true },
    { key: 'published', label: '已發佈', type: 'boolean', searchable: false },
    { key: 'customBadge', label: '未知型別降級測試', type: 'x-unknown-widget', searchable: false },
    { key: 'content', label: 'Markdown 內容', type: 'markdown', searchable: false },
  ],
  actions: [
    { id: 'create', label: '新增公告', minRole: 'EDITOR', isWriteAction: true },
    { id: 'refresh', label: '強制重整', minRole: 'EDITOR', isWriteAction: false },
  ],
  rowActions: [
    { id: 'edit', label: '編輯', minRole: 'EDITOR', isWriteAction: true },
    { id: 'delete', label: '刪除', minRole: 'ADMIN', isWriteAction: true, danger: true },
  ],
};
