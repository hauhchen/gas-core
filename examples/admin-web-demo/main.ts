import { createMockAdapter, mountAdminWebApp, notesPageSpec, usersPageSpec } from '../../admin-web';

const mockClient = createMockAdapter({
  auth: {
    authenticated: true,
    email: 'owner@demo.local',
    name: 'Demo Owner',
    externalRef: 'SYS-001',
    role: 'OWNER',
    accountStatus: 'ACTIVE',
    deviceBound: true,
    sitePath: 'default',
    lang: 'zh-TW',
  },
  manifest: {
    brandTitle: 'gas-core Admin Web',
    brandSubtitle: 'SDUI + Theme CSS + MockAdapter Demo',
    defaultLayout: 'sidebar',
    defaultTheme: 'light',
    themes: ['light', 'dark'],
    menu: [
      { pageId: 'dashboard', label: '營運主頁', minRole: 'GUEST', layout: 'sidebar' },
      { pageId: 'users', label: '使用者白名單', minRole: 'ADMIN', layout: 'sidebar' },
      { pageId: 'notes', label: '公告知識庫 (TopNav)', minRole: 'EDITOR', layout: 'topnav' },
    ],
    widgets: [
      {
        id: 'w-users',
        title: '白名單帳號數',
        minRole: 'ADMIN',
        value: '3 筆',
        description: '支援 Cache-First、Raw JSON 編輯與批次提交',
        targetPageId: 'users',
      },
      {
        id: 'w-notes',
        title: '公告與筆記',
        minRole: 'EDITOR',
        value: '2 篇',
        description: '示範 TopNav Layout 0-API 切換與安全 Markdown 預覽',
        targetPageId: 'notes',
      },
    ],
  },
  pages: {
    users: {
      schema: usersPageSpec,
      allowedActions: ['create', 'refresh', 'edit', 'delete'],
      rows: [
        { email: 'owner@demo.local', name: 'Demo Owner', role: 'OWNER', status: 'ACTIVE', externalRef: 'SYS-001' },
        { email: 'admin@demo.local', name: 'Demo Admin', role: 'ADMIN', status: 'ACTIVE', externalRef: 'TM-001' },
        { email: 'editor@demo.local', name: 'Demo Editor', role: 'EDITOR', status: 'ACTIVE', externalRef: 'TM-002' },
      ],
    },
    notes: {
      schema: notesPageSpec,
      allowedActions: ['create', 'refresh', 'edit', 'delete'],
      rows: [
        {
          id: 'NOTE-01',
          title: '歡迎使用 Admin Web Framework',
          published: true,
          customBadge: 'fallback-plain-text',
          content: '# 歡迎\n- 零執行期依賴\n- Theme CSS 變數換膚\n- 批次提交與草稿保護',
        },
        {
          id: 'NOTE-02',
          title: 'GAS 配額保護守則',
          published: false,
          customBadge: 'safe-text',
          content: '## 配額節流\n透過 cachedVersion 與 notModified 減少重複讀檔。',
        },
      ],
    },
  },
  invalidationMap: {
    users: ['dashboard'],
    notes: ['dashboard'],
  },
});

const rootEl = document.getElementById('app');
if (rootEl) {
  void mountAdminWebApp({
    root: rootEl,
    apiClient: mockClient,
  });
}
