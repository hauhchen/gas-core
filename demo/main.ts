import {
  type ApiClient,
  type CustomPageRenderContext,
  type MountedAdminWebApp,
  createHttpAdapter,
  mountAdminWebApp,
} from '../admin-web';

const DEMO_ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'MEMBER', 'GUEST'] as const;
type DemoRole = (typeof DEMO_ROLES)[number];

let activeDemoRole: DemoRole = 'OWNER';
let mountedApp: MountedAdminWebApp | null = null;

/** 建立包裝 HttpAdapter 的 Demo API Client（於 JSON Body 注入 auth.demoRole，不修改 admin-web/ 原始碼） */
function createDemoHttpClient(): ApiClient {
  return createHttpAdapter({
    endpointUrl: './',
    fetchImpl: async (input, init) => {
      if (init && typeof init.body === 'string') {
        try {
          const parsed = JSON.parse(init.body) as Record<string, unknown>;
          const nextAuth =
            parsed.auth && typeof parsed.auth === 'object'
              ? { ...(parsed.auth as Record<string, unknown>), demoRole: activeDemoRole }
              : { demoRole: activeDemoRole };
          return fetch(input, { ...init, body: JSON.stringify({ ...parsed, auth: nextAuth }) });
        } catch {
          return fetch(input, init);
        }
      }
      return fetch(input, init);
    },
  });
}

const apiClient = createDemoHttpClient();

/** Custom 頁面示範：直連真實 gas-core system.getMetrics / system.setReadOnlyMode / system.purgeStorage */
function renderDemoSystemOpsPage(container: HTMLElement, ctx: CustomPageRenderContext): { destroy: () => void } {
  const card = document.createElement('section');
  card.setAttribute('data-role', 'profile-card');

  const head = document.createElement('div');
  head.setAttribute('data-role', 'card-head');
  const title = document.createElement('h2');
  title.textContent = ctx.schema.title;
  const badge = document.createElement('span');
  badge.setAttribute('data-role', 'badge');
  badge.setAttribute('data-state', ctx.readOnlyMode ? 'dirty' : 'active');
  badge.textContent = ctx.readOnlyMode ? '目前為唯讀維護模式' : '正常可寫入';
  head.append(title, badge);

  const metricsPre = document.createElement('pre');
  metricsPre.setAttribute('data-role', 'md-preview');
  metricsPre.textContent = JSON.stringify(ctx.rows[0] ?? {}, null, 2);

  const actions = document.createElement('div');
  actions.setAttribute('data-role', 'action-buttons');

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('data-role', ctx.readOnlyMode ? 'btn-primary' : 'btn-danger');
  toggleBtn.textContent = ctx.readOnlyMode ? '解除唯讀模式 (system.setReadOnlyMode)' : '啟用唯讀模式 (system.setReadOnlyMode)';

  const purgeBtn = document.createElement('button');
  purgeBtn.type = 'button';
  purgeBtn.setAttribute('data-role', 'btn-secondary');
  purgeBtn.textContent = '演練垃圾桶清理 (system.purgeStorage dryRun)';

  const outputPre = document.createElement('pre');
  outputPre.setAttribute('data-role', 'md-preview');
  outputPre.textContent = '點擊上方按鈕呼叫真實 gas-core 維運 Action...';

  toggleBtn.addEventListener('click', () => {
    void apiClient
      .invoke({
        action: 'system.setReadOnlyMode',
        payload: { enabled: !ctx.readOnlyMode, reason: 'Admin Web Demo 手動切換' },
      })
      .then((res) => {
        outputPre.textContent = JSON.stringify(res, null, 2);
        if (res.ok) {
          void bootDemoApp();
        }
      });
  });

  purgeBtn.addEventListener('click', () => {
    void apiClient
      .invoke({
        action: 'system.purgeStorage',
        payload: { dryRun: true },
      })
      .then((res) => {
        outputPre.textContent = JSON.stringify(res, null, 2);
      });
  });

  actions.append(toggleBtn, purgeBtn);
  card.append(head, metricsPre, actions, outputPre);
  container.replaceChildren(card);

  return {
    destroy: () => {
      container.replaceChildren();
    },
  };
}

/** 掛載或重啟 admin-web SPA 實例 */
async function bootDemoApp(): Promise<void> {
  const rootEl = document.getElementById('app');
  if (!rootEl) return;

  if (mountedApp) {
    mountedApp.destroy();
    mountedApp = null;
  }

  mountedApp = await mountAdminWebApp({
    root: rootEl,
    apiClient,
    customPages: {
      'demo.systemOps': renderDemoSystemOpsPage,
    },
  });
}

/** 繪製頂部離線沙盒控制列（角色切換 ＋ demo.reset） */
function mountDemoControlBar(): void {
  const bar = document.getElementById('demo-bar');
  if (!bar) return;

  bar.setAttribute('data-role', 'topbar');

  const label = document.createElement('span');
  label.setAttribute('data-role', 'badge');
  label.setAttribute('data-state', 'active');
  label.textContent = '離線整合沙盒：admin-web/ (HttpAdapter) ✕ 真實 gas-core (31 Actions)';

  const controls = document.createElement('div');
  controls.setAttribute('data-role', 'action-buttons');

  const roleLabel = document.createElement('label');
  roleLabel.setAttribute('data-role', 'field-label');
  roleLabel.textContent = '模擬角色';

  const roleSelect = document.createElement('select');
  roleSelect.setAttribute('data-role', 'input');
  roleSelect.setAttribute('aria-label', '模擬角色');
  for (const r of DEMO_ROLES) {
    const opt = document.createElement('option');
    opt.value = r;
    opt.textContent = r;
    if (r === activeDemoRole) opt.selected = true;
    roleSelect.append(opt);
  }
  roleSelect.addEventListener('change', () => {
    activeDemoRole = roleSelect.value as DemoRole;
    void bootDemoApp();
  });

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.setAttribute('data-role', 'btn-secondary');
  resetBtn.textContent = '重置沙盒 (demo.reset)';
  resetBtn.addEventListener('click', () => {
    void apiClient.invoke({ action: 'demo.reset' }).then(() => bootDemoApp());
  });

  controls.append(roleLabel, roleSelect, resetBtn);
  bar.replaceChildren(label, controls);
}

mountDemoControlBar();
void bootDemoApp();
