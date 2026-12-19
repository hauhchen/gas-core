import { describe, expect, it } from 'vitest';
import { usersPageSpec } from '../../../admin-web/pages';
import { assertPureJsonSerializable, createGasAdapter } from '../../../admin-web/shell/api/gas-adapter';
import { createHttpAdapter } from '../../../admin-web/shell/api/http-adapter';
import { createMockAdapter } from '../../../admin-web/shell/api/mock-adapter';
import { formatHashLocation, parseHashLocation } from '../../../admin-web/shell/router';
import type { AuthContext, PageLoadResponse } from '../../../admin-web/types';

const TEST_AUTH: AuthContext = {
  authenticated: true,
  email: 'owner@demo.local',
  name: 'Owner',
  role: 'OWNER',
  accountStatus: 'ACTIVE',
  deviceBound: true,
  sitePath: 'default',
  lang: 'zh-TW',
};

describe('admin-web/shell API Adapters 與 Hash Router 驗證', () => {
  it('MockAdapter 應支援 app.bootstrap、page.load (cachedVersion -> notModified / bypassCache) 與 batch.commit', async () => {
    const mock = createMockAdapter({
      auth: TEST_AUTH,
      manifest: { brandTitle: 'Demo', defaultLayout: 'sidebar', menu: [] },
      pages: {
        users: {
          schema: usersPageSpec,
          rows: [{ email: 'u1@x.com', name: 'U1', role: 'MEMBER', status: 'ACTIVE' }],
        },
      },
    });

    const boot = await mock.invoke({ action: 'app.bootstrap' });
    expect(boot.ok).toBe(true);

    const load1 = await mock.invoke<unknown, PageLoadResponse>({
      action: 'page.load',
      payload: { pageId: 'users' },
    });
    expect(load1.ok).toBe(true);
    expect(load1.data?.version).toBe('v1');
    expect(load1.data?.notModified).toBe(false);
    expect(load1.data?.rows?.length).toBe(1);

    // 帶相同 cachedVersion 應回傳 notModified: true
    const loadCached = await mock.invoke<unknown, PageLoadResponse>({
      action: 'page.load',
      payload: { pageId: 'users', cachedVersion: 'v1' },
    });
    expect(loadCached.ok).toBe(true);
    expect(loadCached.data?.notModified).toBe(true);
    expect(loadCached.data?.rows).toBeUndefined();

    // bypassCache: true 應直讀完整資料
    const loadBypass = await mock.invoke<unknown, PageLoadResponse>({
      action: 'page.load',
      payload: { pageId: 'users', cachedVersion: 'v1', bypassCache: true },
    });
    expect(loadBypass.data?.notModified).toBe(false);
    expect(loadBypass.data?.rows?.length).toBe(1);
  });

  it('GasAdapter 應攔截 Date 與 Function 非純 JSON 負載，並可透過 runner 正常傳輸純 JSON', async () => {
    expect(() => assertPureJsonSerializable({ createdAt: new Date() })).toThrowError(/ISO 8601/);
    expect(() => assertPureJsonSerializable({ fn: () => {} })).toThrowError(/function/);

    const badDateRes = await createGasAdapter().invoke({
      action: 'page.load',
      payload: { ts: new Date() },
    });
    expect(badDateRes.ok).toBe(false);
    expect(badDateRes.error?.code).toBe('INVALID_REQUEST');

    let capturedArg: unknown = null;
    const fakeRunner = {
      withSuccessHandler(cb: (res: unknown) => void) {
        return {
          ...fakeRunner,
          withFailureHandler() {
            return {
              ...fakeRunner,
              adminWebDispatch: (arg: unknown) => {
                capturedArg = arg;
                cb({ ok: true, code: 'OK', data: { pong: true } });
              },
            };
          },
        };
      },
      withFailureHandler() {
        return fakeRunner;
      },
    };

    const okRes = await createGasAdapter({ runner: fakeRunner }).invoke({
      action: 'app.bootstrap',
      payload: { sitePath: 'default' },
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.data).toEqual({ pong: true });
    expect(capturedArg).toEqual({ action: 'app.bootstrap', payload: { sitePath: 'default' } });
  });

  it('HttpAdapter 應使用 POST text/plain、攜帶 idempotencyKey，並於斷網時回傳 OFFLINE', async () => {
    let seenHeaders: Record<string, string> | undefined;
    let seenBody = '';
    const http = createHttpAdapter({
      endpointUrl: 'https://script.google.com/macros/s/demo/exec',
      fetchImpl: (async (_url, init) => {
        seenHeaders = init?.headers as Record<string, string>;
        seenBody = String(init?.body || '');
        return new Response(JSON.stringify({ ok: true, code: 'OK', data: { saved: true } }), { status: 200 });
      }) as typeof fetch,
      isOnline: () => true,
    });

    const res = await http.invoke({
      action: 'batch.commit',
      idempotencyKey: 'idem-http-1',
      payload: { changes: [] },
    });
    expect(res.ok).toBe(true);
    expect(seenHeaders?.['Content-Type']).toBe('text/plain;charset=utf-8');
    expect(JSON.parse(seenBody).idempotencyKey).toBe('idem-http-1');

    const offlineHttp = createHttpAdapter({
      endpointUrl: 'https://script.google.com/macros/s/demo/exec',
      isOnline: () => false,
    });
    const offRes = await offlineHttp.invoke({ action: 'page.load' });
    expect(offRes.ok).toBe(false);
    expect(offRes.error?.code).toBe('OFFLINE');
  });

  it('Hash Router 應正確解析與組裝 #/<pageId>?<query> 參數', () => {
    const parsed = parseHashLocation('#/users?role=ADMIN&kw=wang');
    expect(parsed).toEqual({ pageId: 'users', params: { role: 'ADMIN', kw: 'wang' } });
    expect(formatHashLocation('users', { role: 'ADMIN', kw: 'wang' })).toBe('#/users?role=ADMIN&kw=wang');
    expect(parseHashLocation('')).toEqual({ pageId: 'dashboard', params: {} });
  });
});
