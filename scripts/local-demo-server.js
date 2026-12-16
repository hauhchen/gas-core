#!/usr/bin/env node
/**
 * gas-app 本機不聯網離線展示與模擬伺服器（直接驅動真實 src/10_base + 20_core + 30_* 業務引擎）
 * - 完全不連線 Google Drive / GAS 雲端，啟動即自動初始化並預載去識別化演講會展示假資料
 * - 100% 執行真實後端驗證鉤子（PII 攔截、在籍檢查、編輯鎖、樂觀鎖）與自動脫敏公開投影
 * - 支援 auth.demoRole 動態切換模擬角色（GUEST / MEMBER / EDITOR / ADMIN / OWNER）與 demo.reset 重置
 *
 * 使用方式：
 *   npm run ops:demo
 *   node scripts/local-demo-server.js --port=8787 --role=ADMIN
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const { createGasRuntimeMock } = require('../tests/helpers/gas-mock-env');

const DEMO_UI_PATH = path.resolve(process.cwd(), 'demo', 'index.html');

const args = process.argv.slice(2).reduce((acc, arg) => {
  const m = arg.match(/^--([^=]+)=(.*)$/);
  if (m) acc[m[1]] = m[2];
  return acc;
}, {});

const PORT = Number(args.port || process.env.PORT || 8787);
const DEFAULT_ROLE = String(args.role || 'ADMIN').toUpperCase();
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const DEMO_CLIENT_ID = 'offline-demo-client-id.apps.googleusercontent.com';

let runtime = null;
let roleAuthMap = {};

function bootstrapDemoRuntime() {
  const futureExp = Math.floor(Date.now() / 1000) + 86400 * 30;
  const users = {
    OWNER: { token: 'demo-tok-owner', email: 'owner@demo.local', sub: 'sub-owner' },
    ADMIN: { token: 'demo-tok-admin', email: 'admin@demo.local', sub: 'sub-admin' },
    EDITOR: { token: 'demo-tok-editor', email: 'editor@demo.local', sub: 'sub-editor' },
    MEMBER: { token: 'demo-tok-member', email: 'member@demo.local', sub: 'sub-member' }
  };

  const tokens = {};
  for (const u of Object.values(users)) {
    tokens[u.token] = {
      iss: 'https://accounts.google.com',
      aud: DEMO_CLIENT_ID,
      sub: u.sub,
      email: u.email,
      email_verified: true,
      exp: futureExp
    };
  }

  runtime = createGasRuntimeMock({
    includeCustom: true,
    effectiveUserEmail: users.OWNER.email,
    initialProps: {
      'GBASE:SYS:GOOGLE_CLIENT_ID': DEMO_CLIENT_ID,
      'GBASE:SYS:BACKUP_EMAIL': 'backup@demo.local'
    },
    tokens
  });

  runtime.sb.initOrVerifySystem();

  // 取得初始化產生的 12 碼救援碼並綁定 OWNER 模擬設備
  const recoveryLog = runtime.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
  const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop().trim() : '';

  const ownerUnlock = runtime.sb.coreHandleRequest_({
    action: 'auth.unlockRecovery',
    auth: { idToken: users.OWNER.token, deviceId: 'demo-dev-owner' },
    payload: { recoveryCode, stableFingerprintHash: 'demo-fp-owner', deviceLabel: 'Offline Demo Owner' }
  });

  const ownerAuth = {
    idToken: users.OWNER.token,
    deviceId: ownerUnlock.data.deviceId,
    deviceToken: ownerUnlock.data.deviceToken,
    stableFingerprintHash: 'demo-fp-owner'
  };

  // 建立 ADMIN / EDITOR / MEMBER 白名單並綁定設備，方便展示時隨時用 auth.demoRole 切換角色
  roleAuthMap = { GUEST: {}, OWNER: ownerAuth };
  for (const roleName of ['ADMIN', 'EDITOR', 'MEMBER']) {
    const u = users[roleName];
    runtime.sb.coreHandleRequest_({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: u.email, name: 'Demo ' + roleName, role: roleName, status: 'ACTIVE' }
    });
    if (roleName === 'ADMIN' || roleName === 'EDITOR') {
      const reg = runtime.sb.coreHandleRequest_({
        action: 'auth.approveDevice',
        auth: ownerAuth,
        payload: {
          targetEmail: u.email,
          deviceId: 'demo-dev-' + roleName.toLowerCase(),
          stableFingerprintHash: 'demo-fp-' + roleName.toLowerCase(),
          deviceLabel: 'Offline Demo ' + roleName
        }
      });
      roleAuthMap[roleName] = {
        idToken: u.token,
        deviceId: reg.data.deviceId,
        deviceToken: reg.data.deviceToken,
        stableFingerprintHash: 'demo-fp-' + roleName.toLowerCase()
      };
    } else {
      roleAuthMap[roleName] = { idToken: u.token };
    }
  }

  // 若下游已註冊 club.demo.seed，自動建立演講會去識別化展示假資料與公開／會員投影
  const seedRes = runtime.sb.coreHandleRequest_({
    action: 'club.demo.seed',
    auth: ownerAuth,
    payload: {}
  });
  return seedRes;
}

function handleDemoRequest(reqObj, method = 'POST') {
  const action = String((reqObj && reqObj.action) || '').trim();
  if (action === 'demo.reset') {
    const seedRes = bootstrapDemoRuntime();
    return {
      ok: true,
      requestId: String(reqObj.requestId || 'demo-reset-' + Date.now()),
      code: 'OK',
      message: '離線展示資料與演講會假資料已重置為初始狀態',
      data: seedRes && seedRes.ok ? seedRes.data : { reset: true },
      meta: { serverTime: new Date().toISOString(), role: 'OWNER', readOnlyMode: false, version: '1.0.0-offline-demo' }
    };
  }

  const requestedRole = String((reqObj.auth && reqObj.auth.demoRole) || DEFAULT_ROLE).toUpperCase();
  const resolvedAuth =
    reqObj.auth && reqObj.auth.idToken
      ? reqObj.auth
      : method === 'GET'
        ? {}
        : roleAuthMap[requestedRole] || roleAuthMap.GUEST;

  const forwardedReq = {
    requestId: reqObj.requestId,
    sitePath: reqObj.sitePath || 'default',
    action: action,
    lang: reqObj.lang || 'zh-TW',
    auth: resolvedAuth,
    payload: reqObj.payload || {}
  };

  return runtime.sb.coreHandleRequest_(forwardedReq, method);
}

const initialSeed = bootstrapDemoRuntime();

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET') {
    const parsed = url.parse(req.url || '/', true);
    const hasActionQuery = Boolean(parsed.query && parsed.query.action);
    if (!hasActionQuery && (parsed.pathname === '/' || parsed.pathname === '/demo') && fs.existsSync(DEMO_UI_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(DEMO_UI_PATH, 'utf8'));
      return;
    }
    const result = handleDemoRequest(
      {
        action: parsed.query.action || 'system.health',
        sitePath: parsed.query.sitePath || 'default',
        lang: parsed.query.lang || 'zh-TW',
        payload: parsed.query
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
        const result = handleDemoRequest(body, 'POST');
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

server.listen(PORT, '127.0.0.1', () => {
  console.log('==========================================================');
  console.log(`🚀 gas-app 本機離線展示伺服器已啟動: http://127.0.0.1:${PORT}`);
  console.log(`   👉 瀏覽器開啟後台與成品預覽頁面: http://127.0.0.1:${PORT}/`);
  console.log(`   👉 API 健康檢查 (JSON):          http://127.0.0.1:${PORT}/?action=system.health`);
  console.log(`   執行引擎: 真實 src/10_base + 20_core + 30_club（記憶體沙盒）`);
  console.log(`   預設模擬角色: ${DEFAULT_ROLE}（可在請求 auth.demoRole 切換 GUEST/MEMBER/EDITOR/ADMIN/OWNER）`);
  if (initialSeed && initialSeed.ok && initialSeed.data) {
    console.log(
      `   已預載演講會假資料: ${initialSeed.data.venueCount} 場地 / ${initialSeed.data.memberCount} 會員 / ${initialSeed.data.eventCount} 例會 / ${initialSeed.data.guestCount} 來賓`
    );
  }
  console.log('   快速測試: POST {"action":"club.public.overview"} 或 {"action":"club.event.getAgenda","payload":{"eventId":"2026-12-15_M142"}}');
  console.log('==========================================================');
});
