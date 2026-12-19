/**
 * @layer admin-page
 * @responsibility 使用者與 RBAC 白名單管理頁純 Schema 宣告（示範 visibleWhen、本地跨欄驗證與 allowRawToggle）
 * @sideEffects 無（純宣告與純驗證函式）
 * @invariants 僅依賴 ../types；嚴禁直接 I/O 或 DOM 操作
 */

import type { PageSchema } from '../types';

export const usersPageSpec: PageSchema = {
  id: 'users',
  title: '使用者與權限白名單',
  mode: 'crud',
  layout: 'sidebar',
  minRole: 'ADMIN',
  keyField: 'email',
  allowRawToggle: true,
  fields: [
    { key: 'email', label: 'Email', type: 'email', required: true, searchable: true, sortable: true },
    { key: 'name', label: '顯示名稱', type: 'text', required: true, searchable: true, sortable: true },
    {
      key: 'role',
      label: '角色',
      type: 'select',
      required: true,
      searchable: true,
      sortable: true,
      options: [
        { value: 'MEMBER', label: 'MEMBER' },
        { value: 'EDITOR', label: 'EDITOR' },
        { value: 'ADMIN', label: 'ADMIN' },
        { value: 'OWNER', label: 'OWNER' },
      ],
    },
    {
      key: 'status',
      label: '帳號狀態',
      type: 'select',
      required: true,
      searchable: true,
      options: [
        { value: 'ACTIVE', label: 'ACTIVE' },
        { value: 'EXPIRED', label: 'EXPIRED' },
        { value: 'SUSPENDED', label: 'SUSPENDED' },
      ],
    },
    { key: 'externalRef', label: '業務關聯鍵', type: 'text', searchable: true },
    {
      key: 'suspendReason',
      label: '停權原因',
      type: 'text',
      searchable: false,
      visibleWhen: (values) => values.status === 'SUSPENDED',
    },
  ],
  actions: [
    { id: 'create', label: '新增帳號', minRole: 'ADMIN', isWriteAction: true },
    { id: 'refresh', label: '強制重整', minRole: 'ADMIN', isWriteAction: false },
  ],
  rowActions: [
    { id: 'edit', label: '編輯', minRole: 'ADMIN', isWriteAction: true },
    { id: 'delete', label: '刪除', minRole: 'ADMIN', isWriteAction: true, danger: true },
  ],
  validate: (values) => {
    const errs: Record<string, string> = {};
    if (values.status === 'SUSPENDED' && !String(values.suspendReason || '').trim()) {
      errs.suspendReason = '停權帳號必須填寫停權原因';
    }
    return errs;
  },
};
