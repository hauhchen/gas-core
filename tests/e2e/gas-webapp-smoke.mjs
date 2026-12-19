#!/usr/bin/env node
/**
 * gas-core 雲端 GAS Web App 實機煙霧測試（零第三方依賴，Node 18+ 原生 fetch）
 *
 * 用法：
 *   npm run test:e2e -- --url=https://script.google.com/macros/s/<DEPLOY_ID>/exec
 *   GAS_WEB_APP_URL=https://script.google.com/macros/s/<DEPLOY_ID>/exec npm run test:e2e
 */
import { pathToFileURL } from 'node:url';

function parseCliArgs(argv) {
  const opts = {
    url: process.env.GAS_WEB_APP_URL || '',
    sitePath: process.env.GAS_SITE_PATH || 'default',
    timeoutMs: Number(process.env.GAS_E2E_TIMEOUT_MS || 15000),
  };
  for (const arg of argv) {
    if (arg.startsWith('--url=')) opts.url = arg.slice('--url='.length).trim();
    else if (arg.startsWith('--sitePath=')) opts.sitePath = arg.slice('--sitePath='.length).trim();
    else if (arg.startsWith('--timeoutMs=')) opts.timeoutMs = Number(arg.slice('--timeoutMs='.length));
  }
  return opts;
}

async function fetchJson(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, { ...init, redirect: 'follow', signal: controller.signal });
    const rawText = await resp.text();
    let json = null;
    try {
      json = JSON.parse(rawText);
    } catch {
      throw new Error(`HTTP ${resp.status} 回傳非 JSON 內容: ${rawText.slice(0, 160)}`);
    }
    return { status: resp.status, json };
  } finally {
    clearTimeout(timer);
  }
}

/** 對指定 GAS Web App 端點執行 5 項核心協定與安全煙霧測試 */
export async function runGasWebAppSmokeTest(options = {}) {
  const endpointUrl = String(options.url || '').trim();
  const sitePath = String(options.sitePath || 'default').trim();
  const timeoutMs = Number(options.timeoutMs || 15000);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (!endpointUrl) {
    throw new Error('缺少目標 URL，請傳入 --url=<GAS_WEB_APP_URL> 或設定環境變數 GAS_WEB_APP_URL');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('目前 Node 環境不支援原生 fetch（請升級至 Node 18+）');
  }

  const baseUrl = new URL(endpointUrl);
  const buildGetUrl = (params) => {
    const u = new URL(baseUrl.toString());
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, String(v)));
    return u.toString();
  };

  const cases = [
    {
      name: 'GET system.health 健康檢查應通過',
      run: async () => {
        const { json } = await fetchJson(
          fetchImpl,
          buildGetUrl({ action: 'system.health', sitePath }),
          { method: 'GET' },
          timeoutMs
        );
        if (!json || json.ok !== true || !json.data || json.data.service !== 'gas-core') {
          throw new Error(`預期 ok=true 且 service=gas-core，實際: ${JSON.stringify(json)}`);
        }
      },
    },
    {
      name: 'GET ssot.mutate 應遭白名單守衛拒絕 (ERR_CORE_METHOD_NOT_ALLOWED)',
      run: async () => {
        const { json } = await fetchJson(
          fetchImpl,
          buildGetUrl({ action: 'ssot.mutate', sitePath }),
          { method: 'GET' },
          timeoutMs
        );
        if (!json || json.ok !== false || json.code !== 'ERR_CORE_METHOD_NOT_ALLOWED') {
          throw new Error(`預期 ERR_CORE_METHOD_NOT_ALLOWED，實際: ${JSON.stringify(json)}`);
        }
      },
    },
    {
      name: 'POST text/plain 未知 Action 應回傳 ERR_CORE_UNKNOWN_ACTION',
      run: async () => {
        const { json } = await fetchJson(
          fetchImpl,
          baseUrl.toString(),
          {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ requestId: `e2e-unk-${Date.now()}`, sitePath, action: 'unknown.smoke.action' }),
          },
          timeoutMs
        );
        if (!json || json.ok !== false || json.code !== 'ERR_CORE_UNKNOWN_ACTION') {
          throw new Error(`預期 ERR_CORE_UNKNOWN_ACTION，實際: ${JSON.stringify(json)}`);
        }
      },
    },
    {
      name: 'POST text/plain 非物件 JSON 主體應回傳 ERR_CORE_INVALID_REQUEST',
      run: async () => {
        const { json } = await fetchJson(
          fetchImpl,
          baseUrl.toString(),
          {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: '[]',
          },
          timeoutMs
        );
        if (!json || json.ok !== false || json.code !== 'ERR_CORE_INVALID_REQUEST') {
          throw new Error(`預期 ERR_CORE_INVALID_REQUEST，實際: ${JSON.stringify(json)}`);
        }
      },
    },
    {
      name: 'POST 未登入訪客呼叫 ssot.mutate 應拒絕越權 (ERR_CORE_AUTHZ_FORBIDDEN)',
      run: async () => {
        const { json } = await fetchJson(
          fetchImpl,
          baseUrl.toString(),
          {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              requestId: `e2e-authz-${Date.now()}`,
              sitePath,
              action: 'ssot.mutate',
              payload: { zone: 'data', fileName: 'smoke.json', data: {} },
            }),
          },
          timeoutMs
        );
        if (!json || json.ok !== false || json.code !== 'ERR_CORE_AUTHZ_FORBIDDEN') {
          throw new Error(`預期 ERR_CORE_AUTHZ_FORBIDDEN，實際: ${JSON.stringify(json)}`);
        }
      },
    },
  ];

  const results = [];
  for (const tc of cases) {
    try {
      await tc.run();
      results.push({ name: tc.name, ok: true });
    } catch (err) {
      results.push({ name: tc.name, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  const failed = results.filter((r) => !r.ok);
  return {
    ok: failed.length === 0,
    endpointUrl,
    passedCount: results.length - failed.length,
    totalCount: results.length,
    results,
  };
}

const isMainModule =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  runGasWebAppSmokeTest(cliOpts)
    .then((summary) => {
      for (const r of summary.results) {
        if (r.ok) console.log(`✅ [E2E] ${r.name}`);
        else console.error(`❌ [E2E] ${r.name}\n   -> ${r.error}`);
      }
      if (!summary.ok) {
        process.exit(1);
      }
      console.log(`🎉 [E2E] 全部 ${summary.passedCount}/${summary.totalCount} 項 GAS Web App 煙霧測試通過！`);
    })
    .catch((err) => {
      console.error(`❌ [E2E] 執行失敗: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
