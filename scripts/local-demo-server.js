#!/usr/bin/env node
/**
 * gas-core 本機不聯網離線展示與 Admin Web Framework 實機橋接伺服器
 * - 直接載入真實 ESM 建置產物（dist/lib/index.mjs ＋ dist/lib/testing/index.mjs）
 * - 100% 驅動真實 31 個核心內建 Action，並透過下游自訂 Action 橋接 admin-web/ 的 app.bootstrap / page.load / batch.commit
 * - 提供 dist/demo/（由 admin-web/ 建置）靜態服務，支援 auth.demoRole 動態切換模擬角色與 demo.reset
 *
 * 使用方式：
 *   npm run build:lib && npm run build:demo && npm run ops:demo
 *   node scripts/local-demo-server.js --port=8787 --role=OWNER
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const DEMO_CLIENT_ID = 'offline-demo-client-id.apps.googleusercontent.com';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const DEMO_PAGE_SCHEMAS = {
  users: {
    id: 'users',
    title: '使用者與 RBAC 白名單（真實 gas-core authz.whitelist.*）',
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
        key: 'effectiveStatus',
        label: '有效狀態',
        type: 'select',
        readOnly: true,
        searchable: false,
        options: [
          { value: 'ACTIVE', label: 'ACTIVE' },
          { value: 'EXPIRED', label: 'EXPIRED' },
          { value: 'SUSPENDED', label: 'SUSPENDED' },
        ],
      },
      {
        key: 'status',
        label: '設定狀態',
        type: 'select',
        required: true,
        searchable: true,
        options: [
          { value: 'ACTIVE', label: 'ACTIVE' },
          { value: 'EXPIRED', label: 'EXPIRED' },
          { value: 'SUSPENDED', label: 'SUSPENDED' },
        ],
      },
      { key: 'externalRef', label: '業務外部關聯鍵', type: 'text', searchable: true },
      { key: 'note', label: '備註', type: 'text', searchable: true },
    ],
    actions: [
      { id: 'create', label: '新增帳號', minRole: 'ADMIN', isWriteAction: true },
      { id: 'refresh', label: '強制重整', minRole: 'ADMIN', isWriteAction: false },
    ],
    rowActions: [
      { id: 'edit', label: '編輯', minRole: 'ADMIN', isWriteAction: true },
      { id: 'delete', label: '移除', minRole: 'ADMIN', isWriteAction: true, danger: true },
    ],
  },
  devices: {
    id: 'devices',
    title: '2FA 已綁定裝置（真實 gas-core auth.listDevices / revokeDevice）',
    mode: 'crud',
    layout: 'sidebar',
    minRole: 'EDITOR',
    keyField: 'deviceId',
    fields: [
      { key: 'deviceId', label: '裝置 ID', type: 'text', readOnly: true, searchable: true },
      { key: 'label', label: '裝置標籤', type: 'text', readOnly: true, searchable: true },
      { key: 'boundAt', label: '綁定時間', type: 'text', readOnly: true, searchable: false },
      { key: 'expiresAt', label: '到期時間', type: 'text', readOnly: true, searchable: false },
      { key: 'isCurrentDevice', label: '目前裝置', type: 'boolean', readOnly: true, searchable: false },
    ],
    actions: [{ id: 'refresh', label: '重新整理', minRole: 'EDITOR', isWriteAction: false }],
    rowActions: [{ id: 'delete', label: '撤銷授權', minRole: 'EDITOR', isWriteAction: true, danger: true }],
  },
  'audit-logs': {
    id: 'audit-logs',
    title: 'WAL 稽核日誌（真實 gas-core audit.list）',
    mode: 'crud',
    layout: 'topnav',
    minRole: 'ADMIN',
    keyField: 'eventId',
    fields: [
      { key: 'ts', label: '時間', type: 'text', readOnly: true, searchable: false, sortable: true },
      { key: 'action', label: '動作', type: 'text', readOnly: true, searchable: true, sortable: true },
      { key: 'actor', label: '操作者', type: 'text', readOnly: true, searchable: true },
      { key: 'resourceKey', label: '資源鍵', type: 'text', readOnly: true, searchable: true },
    ],
    actions: [{ id: 'refresh', label: '重新查詢', minRole: 'ADMIN', isWriteAction: false }],
    rowActions: [],
  },
  'system-ops': {
    id: 'system-ops',
    title: '系統維運與唯讀切換（custom 頁面示範）',
    mode: 'custom',
    componentKey: 'demo.systemOps',
    layout: 'sidebar',
    minRole: 'ADMIN',
    keyField: 'id',
    fields: [],
  },
};

function parseCliArgs(argv) {
  return argv.reduce((acc, arg) => {
    const m = arg.match(/^--([^=]+)=(.*)$/);
    if (m) acc[m[1]] = m[2];
    return acc;
  }, {});
}

async function createDemoEngine(options = {}) {
  const rootDir = options.rootDir || path.resolve(__dirname, '..');
  const defaultRole = String(options.defaultRole || 'OWNER').toUpperCase();

  let coreMod = options.coreMod;
  let testingMod = options.testingMod;
  if (!coreMod || !testingMod) {
    const coreEntry = path.resolve(rootDir, 'dist/lib/index.mjs');
    const testingEntry = path.resolve(rootDir, 'dist/lib/testing/index.mjs');
    if (!fs.existsSync(coreEntry) || !fs.existsSync(testingEntry)) {
      throw new Error('找不到 dist/lib 建置產物，請先執行 `npm run build:lib` 後再啟動 `npm run ops:demo`。');
    }
    coreMod = await import(pathToFileURL(coreEntry).href);
    testingMod = await import(pathToFileURL(testingEntry).href);
  }

  const { createGasApp, BASE_SYS_KEYS } = coreMod;
  const { installGasMockEnv } = testingMod;

  let env = null;
  let app = null;
  let roleAuthMap = {};
  let pageVersions = {};

  function bumpPageVersion(pageId) {
    pageVersions[pageId] = (pageVersions[pageId] || 1) + 1;
    return `v${pageVersions[pageId]}`;
  }

  function getPageVersionStr(pageId) {
    return `v${pageVersions[pageId] || 1}`;
  }

  function createAdminWebBridgeActions() {
    return {
      'app.bootstrap': {
        minRole: 'GUEST',
        isWriteAction: false,
        requiresActiveAccount: false,
        bypassDevice2fa: true,
        handler: (ctx, _payload, auth) => {
          const authStatusRes = app.dispatch({ action: 'auth.status', sitePath: ctx.sitePath, lang: ctx.lang, auth });
          const st = authStatusRes.data || {};
          const metricsRes =
            ctx.role === 'ADMIN' || ctx.role === 'OWNER'
              ? app.dispatch({ action: 'system.getMetrics', sitePath: ctx.sitePath, auth })
              : null;
          const usersRes =
            ctx.role === 'ADMIN' || ctx.role === 'OWNER'
              ? app.dispatch({ action: 'authz.whitelist.list', sitePath: ctx.sitePath, auth })
              : null;

          return {
            auth: {
              authenticated: Boolean(st.authenticated),
              email: st.email || null,
              name: st.name || null,
              externalRef: st.externalRef || null,
              role: st.role || 'GUEST',
              accountStatus: st.accountStatus || 'ACTIVE',
              deviceBound: Boolean(st.deviceBound),
              sitePath: ctx.sitePath,
              lang: ctx.lang,
            },
            readOnlyMode: Boolean(ctx.readOnlyMode),
            manifest: {
              brandTitle: 'gas-core Admin Web',
              brandSubtitle: 'admin-web/ ✕ 真實 gas-core (31 Actions)',
              defaultLayout: 'sidebar',
              defaultTheme: 'light',
              themes: ['light', 'dark'],
              menu: [
                { pageId: 'dashboard', label: '系統總覽', minRole: 'GUEST', layout: 'sidebar' },
                { pageId: 'users', label: '使用者白名單', minRole: 'ADMIN', layout: 'sidebar' },
                { pageId: 'devices', label: '2FA 裝置管理', minRole: 'EDITOR', layout: 'sidebar' },
                { pageId: 'audit-logs', label: '稽核日誌 (TopNav)', minRole: 'ADMIN', layout: 'topnav' },
                { pageId: 'system-ops', label: '系統維運 (Custom)', minRole: 'ADMIN', layout: 'sidebar' },
              ],
              widgets: [
                {
                  id: 'w-users',
                  title: '白名單成員數',
                  minRole: 'ADMIN',
                  value: usersRes && usersRes.ok ? `${usersRes.data.total} 人` : '—',
                  description: '直連真實 gas-core authz.whitelist.list（支援批次提交與 Raw JSON）',
                  targetPageId: 'users',
                },
                {
                  id: 'w-quota',
                  title: '今日剩餘寄信配額',
                  minRole: 'ADMIN',
                  value: metricsRes && metricsRes.ok ? `${metricsRes.data.remainingMailQuota} 封` : '—',
                  description: `唯讀模式：${ctx.readOnlyMode ? '啟用中' : '正常可寫入'}`,
                  targetPageId: 'system-ops',
                },
                {
                  id: 'w-devices',
                  title: '2FA 設備綁定',
                  minRole: 'EDITOR',
                  value: st.deviceBound ? '已綁定' : '未綁定',
                  description: '查詢與撤銷脫敏裝置憑證（auth.listDevices）',
                  targetPageId: 'devices',
                },
              ],
            },
          };
        },
      },
      'page.load': {
        minRole: 'GUEST',
        isWriteAction: false,
        handler: (ctx, payload, auth) => {
          const pageId = String(payload.pageId || '');
          const schema = DEMO_PAGE_SCHEMAS[pageId];
          if (!schema) {
            throw new coreMod.GasAppError('ERR_CORE_NOT_FOUND', `找不到頁面 (${pageId})`);
          }

          const verStr = getPageVersionStr(pageId);
          const params = payload.params && typeof payload.params === 'object' ? payload.params : {};
          const hasFilter = Object.keys(params).length > 0;
          if (!payload.bypassCache && !hasFilter && payload.cachedVersion === verStr) {
            return { pageId, version: verStr, notModified: true };
          }

          let rows = [];
          let allowedActions = ['refresh'];

          if (pageId === 'users') {
            const listRes = app.dispatch({
              action: 'authz.whitelist.list',
              sitePath: ctx.sitePath,
              auth,
              payload: {
                role: params.role || undefined,
                status: params.status || undefined,
                keyword: params.email || params.name || params.externalRef || params.note || undefined,
              },
            });
            if (!listRes.ok) throw new coreMod.GasAppError(listRes.code, listRes.message);
            rows = listRes.data.users || [];
            allowedActions = ['create', 'refresh', 'edit', 'delete'];
          } else if (pageId === 'devices') {
            const devRes = app.dispatch({ action: 'auth.listDevices', sitePath: ctx.sitePath, auth });
            if (!devRes.ok) throw new coreMod.GasAppError(devRes.code, devRes.message);
            rows = devRes.data.devices || [];
            allowedActions = ['refresh', 'delete'];
          } else if (pageId === 'audit-logs') {
            const auditRes = app.dispatch({
              action: 'audit.list',
              sitePath: ctx.sitePath,
              auth,
              payload: { limit: 50 },
            });
            if (!auditRes.ok) throw new coreMod.GasAppError(auditRes.code, auditRes.message);
            rows = auditRes.data || [];
            if (params.action) {
              const kw = String(params.action).toLowerCase();
              rows = rows.filter((r) => String(r.action || '').toLowerCase().includes(kw));
            }
            if (params.actor) {
              const kw = String(params.actor).toLowerCase();
              rows = rows.filter((r) => String(r.actor || '').toLowerCase().includes(kw));
            }
          } else if (pageId === 'system-ops') {
            const metricsRes = app.dispatch({ action: 'system.getMetrics', sitePath: ctx.sitePath, auth });
            if (!metricsRes.ok) throw new coreMod.GasAppError(metricsRes.code, metricsRes.message);
            rows = [metricsRes.data];
          }

          return {
            pageId,
            version: verStr,
            notModified: false,
            schema,
            rows,
            total: rows.length,
            allowedActions,
          };
        },
      },
      'batch.commit': {
        minRole: 'EDITOR',
        isWriteAction: true,
        handler: (ctx, payload, auth) => {
          const changes = Array.isArray(payload.changes) ? payload.changes : [];
          const results = [];
          const invalidated = new Set();
          const initialVersions = { ...pageVersions };
          const succeededPageIds = new Set();

          for (const ch of changes) {
            const baselineVer = `v${initialVersions[ch.pageId] || 1}`;
            if (ch.expectedVersion && ch.expectedVersion !== baselineVer) {
              results.push({
                clientChangeId: ch.clientChangeId,
                ok: false,
                error: {
                  code: 'LOCK_CONFLICT',
                  rawCode: 'ERR_BASE_VERSION_CONFLICT',
                  message: `版本衝突（預期 ${ch.expectedVersion}，目前為 ${baselineVer}）`,
                },
              });
              continue;
            }

            let opRes = { ok: false, code: 'ERR_CORE_INVALID_REQUEST', message: `不支援的變更 (${ch.pageId}/${ch.op})` };
            if (ch.pageId === 'users') {
              if (ch.op === 'delete') {
                opRes = app.dispatch({
                  action: 'authz.whitelist.remove',
                  sitePath: ctx.sitePath,
                  auth,
                  payload: { email: ch.recordKey },
                });
              } else {
                opRes = app.dispatch({
                  action: 'authz.whitelist.upsert',
                  sitePath: ctx.sitePath,
                  auth,
                  payload: ch.data || {},
                });
              }
            } else if (ch.pageId === 'devices' && ch.op === 'delete') {
              opRes = app.dispatch({
                action: 'auth.revokeDevice',
                sitePath: ctx.sitePath,
                auth,
                payload: { deviceId: ch.recordKey },
              });
            }

            if (opRes.ok) {
              succeededPageIds.add(ch.pageId);
              invalidated.add(ch.pageId);
              invalidated.add('audit-logs');
              invalidated.add('dashboard');
              results.push({ clientChangeId: ch.clientChangeId, ok: true, pageId: ch.pageId });
            } else {
              results.push({
                clientChangeId: ch.clientChangeId,
                ok: false,
                error: { code: opRes.code, rawCode: opRes.code, message: opRes.message },
              });
            }
          }

          const bumpedVersions = {};
          for (const pid of succeededPageIds) {
            bumpedVersions[pid] = bumpPageVersion(pid);
          }
          if (succeededPageIds.size > 0) {
            bumpPageVersion('audit-logs');
          }

          const finalResults = results.map((item) => {
            if (!item.ok) return item;
            return {
              clientChangeId: item.clientChangeId,
              ok: true,
              newVersion: bumpedVersions[item.pageId],
            };
          });

          return { results: finalResults, invalidatedPages: Array.from(invalidated) };
        },
      },
    };
  }

  function bootstrapDemoRuntime() {
    pageVersions = { users: 1, devices: 1, 'audit-logs': 1, 'system-ops': 1 };
    const futureExp = Math.floor(Date.now() / 1000) + 86400 * 30;
    const users = {
      OWNER: { token: 'demo-tok-owner', email: 'owner@demo.local', sub: 'sub-owner', name: 'Demo Owner', ref: 'SYS-001' },
      ADMIN: { token: 'demo-tok-admin', email: 'admin@demo.local', sub: 'sub-admin', name: 'Demo Admin', ref: 'EMP-001' },
      EDITOR: { token: 'demo-tok-editor', email: 'editor@demo.local', sub: 'sub-editor', name: 'Demo Editor', ref: 'EMP-002' },
      MEMBER: { token: 'demo-tok-member', email: 'member@demo.local', sub: 'sub-member', name: 'Demo Member', ref: 'MEM-101' },
    };

    const tokenMap = {};
    for (const u of Object.values(users)) {
      tokenMap[u.token] = {
        iss: 'https://accounts.google.com',
        aud: DEMO_CLIENT_ID,
        sub: u.sub,
        email: u.email,
        email_verified: 'true',
        exp: String(futureExp),
      };
    }

    env = installGasMockEnv({ effectiveUserEmail: users.OWNER.email, mailQuota: 100 });
    env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = DEMO_CLIENT_ID;
    env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'backup@demo.local';
    env.setFetchHandler((reqUrl) => {
      for (const [tok, info] of Object.entries(tokenMap)) {
        if (reqUrl.includes(`id_token=${tok}`)) {
          return { code: 200, text: JSON.stringify(info) };
        }
      }
      return { code: 400, text: JSON.stringify({ error_description: 'Invalid demo token' }) };
    });

    app = createGasApp({ actions: createAdminWebBridgeActions() });
    app.initOrVerifySystem();

    const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
    const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop().trim() : '';
    const ownerUnlock = app.dispatch({
      action: 'auth.unlockRecovery',
      auth: { idToken: users.OWNER.token, deviceId: 'demo-dev-owner' },
      payload: { recoveryCode, stableFingerprintHash: 'demo-fp-owner', deviceLabel: 'Demo Owner Desktop' },
    });

    const ownerAuth = {
      idToken: users.OWNER.token,
      deviceId: ownerUnlock.data.deviceId,
      deviceToken: ownerUnlock.data.deviceToken,
      stableFingerprintHash: 'demo-fp-owner',
    };

    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: {
        email: users.OWNER.email,
        name: users.OWNER.name,
        role: 'OWNER',
        status: 'ACTIVE',
        externalRef: users.OWNER.ref,
        note: '系統最高擁有者（離線 Demo）',
      },
    });

    roleAuthMap = { GUEST: {}, OWNER: ownerAuth };
    for (const roleName of ['ADMIN', 'EDITOR', 'MEMBER']) {
      const u = users[roleName];
      app.dispatch({
        action: 'authz.whitelist.upsert',
        auth: ownerAuth,
        payload: {
          email: u.email,
          name: u.name,
          role: roleName,
          status: 'ACTIVE',
          externalRef: u.ref,
          note: `預設 ${roleName} 示範帳號`,
        },
      });
      if (roleName === 'ADMIN' || roleName === 'EDITOR') {
        const reg = app.dispatch({
          action: 'auth.approveDevice',
          auth: ownerAuth,
          payload: {
            targetEmail: u.email,
            deviceId: `demo-dev-${roleName.toLowerCase()}`,
            stableFingerprintHash: `demo-fp-${roleName.toLowerCase()}`,
            deviceLabel: `Demo ${roleName} Browser`,
          },
        });
        roleAuthMap[roleName] = {
          idToken: u.token,
          deviceId: reg.data.deviceId,
          deviceToken: reg.data.deviceToken,
          stableFingerprintHash: `demo-fp-${roleName.toLowerCase()}`,
        };
      } else {
        roleAuthMap[roleName] = { idToken: u.token };
      }
    }

    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: {
        email: 'expired@demo.local',
        name: '已到期會友範例',
        role: 'MEMBER',
        status: 'ACTIVE',
        expiresAt: '2024-01-01T00:00:00.000Z',
        externalRef: 'MEM-099',
        note: '示範 effectiveStatus = EXPIRED 自動計算',
      },
    });

    return { seededUsers: 5 };
  }

  function handleDemoRequest(reqObj, method = 'POST') {
    const action = String((reqObj && reqObj.action) || '').trim();
    if (action === 'demo.reset') {
      const summary = bootstrapDemoRuntime();
      return {
        ok: true,
        requestId: String((reqObj && reqObj.requestId) || `demo-reset-${Date.now()}`),
        code: 'OK',
        message: '離線沙盒與示範資料已重置為初始狀態',
        data: summary,
        meta: { serverTime: new Date().toISOString(), role: 'OWNER', readOnlyMode: false, version: '1.1.0-demo' },
      };
    }

    const requestedRole = String((reqObj && reqObj.auth && reqObj.auth.demoRole) || defaultRole).toUpperCase();
    const hasExplicitToken = Boolean(reqObj && reqObj.auth && reqObj.auth.idToken);
    const resolvedAuth = hasExplicitToken
      ? reqObj.auth
      : method === 'GET'
        ? {}
        : roleAuthMap[requestedRole] || roleAuthMap.GUEST;

    return app.dispatch({
      requestId: reqObj && reqObj.requestId,
      idempotencyKey: reqObj && reqObj.idempotencyKey,
      sitePath: (reqObj && reqObj.sitePath) || 'default',
      action,
      lang: (reqObj && reqObj.lang) || 'zh-TW',
      httpMethod: method === 'GET' ? 'GET' : 'POST',
      auth: resolvedAuth,
      payload: (reqObj && reqObj.payload) || {},
    });
  }

  const initialSeed = bootstrapDemoRuntime();
  return { handleDemoRequest, bootstrapDemoRuntime, initialSeed };
}

function resolveStaticDemoFile(demoRoot, pathname) {
  const cleanPath = pathname === '/' || pathname === '/demo' || pathname === '/demo/' ? '/index.html' : pathname;
  const decoded = decodeURIComponent(cleanPath).replace(/^\/+/, '');
  const resolved = path.resolve(demoRoot, decoded);
  if (!resolved.startsWith(demoRoot + path.sep) && resolved !== demoRoot) {
    return null;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return null;
  }
  return resolved;
}

async function createDemoHttpServer(options = {}) {
  const rootDir = options.rootDir || path.resolve(__dirname, '..');
  const demoRoot = path.resolve(rootDir, options.demoDir || 'dist/demo');
  const engine = await createDemoEngine({
    rootDir,
    defaultRole: options.defaultRole,
    coreMod: options.coreMod,
    testingMod: options.testingMod,
  });

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET') {
      const hasActionQuery = parsedUrl.searchParams.has('action');
      if (!hasActionQuery) {
        const staticFile = resolveStaticDemoFile(demoRoot, parsedUrl.pathname);
        if (staticFile) {
          const ext = path.extname(staticFile).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          res.end(fs.readFileSync(staticFile));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found (提示：請先執行 npm run build:demo 建置 dist/demo)');
        return;
      }

      const queryObj = Object.fromEntries(parsedUrl.searchParams.entries());
      const result = engine.handleDemoRequest(
        {
          action: queryObj.action || 'system.health',
          sitePath: queryObj.sitePath || 'default',
          lang: queryObj.lang || 'zh-TW',
          payload: queryObj,
        },
        'GET'
      );
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result, null, 2));
      return;
    }

    if (req.method === 'POST') {
      let raw = '';
      let byteLen = 0;
      let aborted = false;
      req.on('data', (chunk) => {
        byteLen += chunk.length;
        if (byteLen > MAX_BODY_BYTES) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, code: 'ERR_CORE_INVALID_REQUEST', message: '請求負載超過 5MB 上限' }));
          req.destroy();
          return;
        }
        raw += chunk;
      });
      req.on('end', () => {
        if (aborted) return;
        try {
          const body = raw ? JSON.parse(raw) : {};
          const result = engine.handleDemoRequest(body, 'POST');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(result, null, 2));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, code: 'ERR_CORE_INVALID_REQUEST', message: err.message }));
        }
      });
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  });

  return { server, engine };
}

if (require.main === module) {
  const args = parseCliArgs(process.argv.slice(2));
  const port = Number(args.port || process.env.PORT || 8787);
  const defaultRole = String(args.role || 'OWNER').toUpperCase();

  createDemoHttpServer({ defaultRole })
    .then(({ server, engine }) => {
      server.listen(port, '127.0.0.1', () => {
        console.log('==========================================================');
        console.log(`🚀 gas-core + admin-web 離線整合展示伺服器已啟動: http://127.0.0.1:${port}`);
        console.log(`   👉 開啟 Admin Web 框架 (真實後端): http://127.0.0.1:${port}/`);
        console.log(`   👉 API 健康檢查 (JSON):          http://127.0.0.1:${port}/?action=system.health`);
        console.log('   架構：admin-web/ (HttpAdapter) -> app.bootstrap/page.load/batch.commit -> 真實 gas-core (31 Actions)');
        console.log(`   預設模擬角色: ${defaultRole} ｜ 預載帳號: ${engine.initialSeed.seededUsers} 筆`);
        console.log('==========================================================');
      });
    })
    .catch((err) => {
      console.error('❌ 啟動本機展示伺服器失敗:', err.message);
      process.exit(1);
    });
}

module.exports = { createDemoEngine, createDemoHttpServer };
