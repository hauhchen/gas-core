import { describe, expect, it, vi } from 'vitest';
import { BASE_ERRORS, BASE_SYS_KEYS } from '../../../src/base';
import {
  CORE_ERRORS,
  coreGetSystemMetrics,
  coreMutateSsot,
  corePurgeExpiredStorage,
  coreSetReadOnlyMode,
  createGasApp,
  exposeGasEntrypoints,
} from '../../../src/core';
import type { GasAppConfig } from '../../../src/types/app';
import { GasAppError } from '../../../src/types/error';
import { installGasMockEnv } from '../../helpers/gas-mock';

const TEST_CLIENT_ID = 'test-client.apps.googleusercontent.com';

function createBootstrappedApp(config?: GasAppConfig) {
  const env = installGasMockEnv();
  env.setEffectiveUserEmail('owner@example.com');
  env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = TEST_CLIENT_ID;
  env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'ops@example.com';

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const tokens: Record<string, Record<string, unknown>> = {
    'tok-owner': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-owner',
      email: 'owner@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-editor': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-editor',
      email: 'editor@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-editor2': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-editor2',
      email: 'editor2@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-admin': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-admin',
      email: 'admin@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-member': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-member',
      email: 'member@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-suspended': {
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-suspended',
      email: 'suspended@example.com',
      email_verified: true,
      exp: futureExp,
    },
    'tok-wrong-iss': {
      iss: 'https://evil.example.com',
      aud: TEST_CLIENT_ID,
      sub: 'sub-evil',
      email: 'owner@example.com',
      email_verified: true,
      exp: futureExp,
    },
  };

  env.setFetchHandler((url) => {
    const match = url.match(/id_token=([^&]+)/);
    const token = match ? decodeURIComponent(match[1]) : '';
    const claims = tokens[token];
    if (!claims) {
      return { code: 400, text: JSON.stringify({ error: 'invalid_token' }) };
    }
    return { code: 200, text: JSON.stringify(claims) };
  });

  const app = createGasApp(config);
  app.initOrVerifySystem();

  const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
  const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';

  const unlockRes = app.dispatch({
    action: 'auth.unlockRecovery',
    auth: { idToken: 'tok-owner', deviceId: 'dev-owner-1' },
    payload: { recoveryCode, stableFingerprintHash: 'fp-owner-1', deviceLabel: 'Owner Laptop' },
  });
  expect(unlockRes.ok).toBe(true);
  const unlockData = unlockRes.data as { deviceId: string; deviceToken: string };
  const ownerAuth = {
    idToken: 'tok-owner',
    deviceId: unlockData.deviceId,
    deviceToken: unlockData.deviceToken,
    stableFingerprintHash: 'fp-owner-1',
  };

  return { env, app, ownerAuth, recoveryCode };
}

describe('core/router & security pipeline', () => {
  it('AuthN Fail-Closed：缺 GOOGLE_CLIENT_ID 與非法 iss 必拒絕驗證', () => {
    const envNoClient = installGasMockEnv();
    envNoClient.setFetchHandler(() => ({
      code: 200,
      text: JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: 'any',
        exp: Math.floor(Date.now() / 1000) + 3600,
        email_verified: true,
        email: 'owner@example.com',
      }),
    }));
    const appNoClient = createGasApp();
    const res1 = appNoClient.dispatch({ action: 'auth.status', auth: { idToken: 'tok-any' } });
    expect(res1.ok).toBe(false);
    expect(res1.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_CONFIG_MISSING);

    const { app } = createBootstrappedApp();
    const resBadIss = app.dispatch({ action: 'auth.status', auth: { idToken: 'tok-wrong-iss' } });
    expect(resBadIss.ok).toBe(false);
    expect(resBadIss.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_UNAUTHORIZED);
  });

  it('2FA 完整閉環：EDITOR 未綁定不可寫入，但可透過 bypassDevice2fa 呼叫 sendOtp/verifyOtp 解鎖後寫入', () => {
    const { env, app, ownerAuth } = createBootstrappedApp();

    const upsert = app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'editor@example.com', role: 'EDITOR', status: 'ACTIVE' },
    });
    expect(upsert.ok).toBe(true);

    const blockedWrite = app.dispatch({
      action: 'ssot.mutate',
      auth: { idToken: 'tok-editor', deviceId: 'dev-ed-1' },
      payload: { zone: 'data', fileName: 'items.json', data: { items: [] } },
    });
    expect(blockedWrite.ok).toBe(false);
    expect(blockedWrite.code).toBe(BASE_ERRORS.ERR_BASE_AUTH_DEVICE_UNBOUND);

    const sendOtp = app.dispatch({
      action: 'auth.sendOtp',
      auth: { idToken: 'tok-editor', deviceId: 'dev-ed-1' },
      payload: {},
    });
    expect(sendOtp.ok).toBe(true);

    const otpMail = env.sentEmails.find((m) => m.to === 'editor@example.com' && m.subject.includes('驗證碼'));
    const otpCode = otpMail?.subject.match(/(\d{6})/)?.[1] || '';

    const verifyOtp = app.dispatch({
      action: 'auth.verifyOtp',
      auth: { idToken: 'tok-editor', deviceId: 'dev-ed-1' },
      payload: { otpCode, stableFingerprintHash: 'fp-ed-1', deviceLabel: 'Editor PC' },
    });
    expect(verifyOtp.ok).toBe(true);
    const reg = verifyOtp.data as { deviceId: string; deviceToken: string };

    const editorAuth = {
      idToken: 'tok-editor',
      deviceId: reg.deviceId,
      deviceToken: reg.deviceToken,
      stableFingerprintHash: 'fp-ed-1',
    };
    const writeOk = app.dispatch({
      action: 'ssot.mutate',
      auth: editorAuth,
      payload: { zone: 'data', fileName: 'items.json', data: { items: ['A'] } },
    });
    expect(writeOk.ok).toBe(true);

    // 撤銷自己設備後應立即失效
    const revoked = app.dispatch({
      action: 'auth.revokeDevice',
      auth: editorAuth,
      payload: { deviceId: reg.deviceId },
    });
    expect(revoked.ok).toBe(true);
    expect(
      app.dispatch({
        action: 'ssot.mutate',
        auth: editorAuth,
        payload: { zone: 'data', fileName: 'items.json', data: { items: ['B'] } },
      }).ok
    ).toBe(false);
  });

  it('安全防線：停權帳號攔截、GET 白名單、唯讀模式可開關防死鎖、最後 OWNER 保護與防 skipLockCheck 繞過', () => {
    const { app, ownerAuth } = createBootstrappedApp();

    // 1. 停權帳號攔截寫入，但允許查詢 auth.status
    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'suspended@example.com', role: 'ADMIN', status: 'SUSPENDED' },
    });
    const approved = app.dispatch({
      action: 'auth.approveDevice',
      auth: ownerAuth,
      payload: { targetEmail: 'suspended@example.com', deviceId: 'dev-sus', stableFingerprintHash: 'fp-sus' },
    });
    const susData = approved.data as { deviceId: string; deviceToken: string };
    const susAuth = {
      idToken: 'tok-suspended',
      deviceId: susData.deviceId,
      deviceToken: susData.deviceToken,
      stableFingerprintHash: 'fp-sus',
    };
    const susWrite = app.dispatch({
      action: 'ssot.mutate',
      auth: susAuth,
      payload: { zone: 'data', fileName: 'hacked.json', data: { pwned: true } },
    });
    expect(susWrite.ok).toBe(false);
    expect(susWrite.code).toBe(CORE_ERRORS.ERR_CORE_ACCOUNT_SUSPENDED);
    expect(app.dispatch({ action: 'auth.status', auth: susAuth }).ok).toBe(true);

    // 2. GET 白名單守衛（system.health 允許；ssot.mutate 拒絕）
    expect(app.dispatch({ action: 'system.health', httpMethod: 'GET' }).ok).toBe(true);
    const badGet = app.dispatch({ action: 'ssot.mutate', httpMethod: 'GET', auth: ownerAuth });
    expect(badGet.ok).toBe(false);
    expect(badGet.code).toBe(CORE_ERRORS.ERR_CORE_METHOD_NOT_ALLOWED);

    // 3. 唯讀模式攔截寫入，且 OWNER 本人仍可解除唯讀（不會自我死鎖）
    expect(app.dispatch({ action: 'system.setReadOnlyMode', auth: ownerAuth, payload: { readOnlyMode: true } }).ok).toBe(
      true
    );
    const roWrite = app.dispatch({
      action: 'ssot.mutate',
      auth: ownerAuth,
      payload: { zone: 'data', fileName: 'x.json', data: {} },
    });
    expect(roWrite.ok).toBe(false);
    expect(roWrite.code).toBe(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE);
    expect(app.dispatch({ action: 'system.setReadOnlyMode', auth: ownerAuth, payload: { readOnlyMode: false } }).ok).toBe(
      true
    );

    // 4. 最後一位 ACTIVE OWNER 防呆保護
    const demoteOwner = app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'owner@example.com', role: 'ADMIN', status: 'ACTIVE' },
    });
    expect(demoteOwner.ok).toBe(false);
    expect(demoteOwner.code).toBe(CORE_ERRORS.ERR_CORE_LAST_OWNER_PROTECTED);

    // 5. 前端無法用 skipLockCheck 繞過編輯鎖
    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'editor2@example.com', role: 'EDITOR', status: 'ACTIVE' },
    });
    const ed2Reg = app.dispatch({
      action: 'auth.approveDevice',
      auth: ownerAuth,
      payload: { targetEmail: 'editor2@example.com', deviceId: 'dev-ed2', stableFingerprintHash: 'fp-ed2' },
    }).data as { deviceId: string; deviceToken: string };
    const ed2Auth = {
      idToken: 'tok-editor2',
      deviceId: ed2Reg.deviceId,
      deviceToken: ed2Reg.deviceToken,
      stableFingerprintHash: 'fp-ed2',
    };

    expect(app.dispatch({ action: 'lock.acquire', auth: ownerAuth, payload: { resourceKey: 'data/shared.json' } }).ok).toBe(
      true
    );
    const bypassAttempt = app.dispatch({
      action: 'ssot.mutate',
      auth: ed2Auth,
      payload: { zone: 'data', fileName: 'shared.json', data: { steal: true }, skipLockCheck: true },
    });
    expect(bypassAttempt.ok).toBe(false);
    expect(bypassAttempt.code).toBe(BASE_ERRORS.ERR_BASE_LOCK_CONFLICT);
  });

  it('保留命名空間禁止下游覆寫，且自訂 Action / Middleware / Hooks 與未知例外遮罩皆正常運作', () => {
    expect(() =>
      createGasApp({
        actions: {
          'system.hack': { minRole: 'GUEST', isWriteAction: false, handler: () => 'bad' },
        },
      })
    ).toThrowError(GasAppError);

    const mwTrace: string[] = [];
    const onBeforeValidate = vi.fn();
    const onAfterWrite = vi.fn();

    const { app, ownerAuth } = createBootstrappedApp({
      hooks: {
        onBeforeValidate,
        onAfterWrite,
        onResolveUserRole: (email) => (email === 'member@example.com' ? 'EDITOR' : null),
      },
      middlewares: [
        (mCtx, next) => {
          mwTrace.push(`before:${mCtx.actionName}`);
          const res = next();
          mwTrace.push(`after:${mCtx.actionName}`);
          return res;
        },
      ],
      actions: {
        'app.order.create': {
          minRole: 'EDITOR',
          isWriteAction: true,
          handler: (ctx, payload) =>
            coreMutateSsot(ctx, { zone: 'data', fileName: 'orders.json', payload }, app.hooks),
        },
        'app.boom': {
          minRole: 'GUEST',
          isWriteAction: false,
          handler: () => {
            throw new Error('secret database password leaked!');
          },
        },
      },
    });

    const createRes = app.dispatch({
      action: 'app.order.create',
      auth: ownerAuth,
      payload: { orderId: 'ORD-1' },
    });
    expect(createRes.ok).toBe(true);
    expect(mwTrace).toContain('before:app.order.create');
    expect(mwTrace).toContain('after:app.order.create');
    expect(onBeforeValidate).toHaveBeenCalledTimes(1);
    expect(onAfterWrite).toHaveBeenCalledTimes(1);

    // 未預期例外必須遮罩內部訊息，只回傳安全通用訊息與 requestId
    const boomRes = app.dispatch({ requestId: 'req-boom-1', action: 'app.boom' });
    expect(boomRes.ok).toBe(false);
    expect(boomRes.code).toBe(CORE_ERRORS.ERR_CORE_INTERNAL_ERROR);
    expect(boomRes.message).not.toContain('secret database password');
    expect(boomRes.message).toContain('req-boom-1');

    // 驗證 exposeGasEntrypoints 與 doPost/doGet 掛載
    const fakeGlobal: Record<string, unknown> = {};
    exposeGasEntrypoints(app, fakeGlobal);
    expect(typeof fakeGlobal.doGet).toBe('function');
    expect(typeof fakeGlobal.doPost).toBe('function');
    expect(typeof fakeGlobal.initOrVerifySystem).toBe('function');
    expect(typeof fakeGlobal.runDailyMaintenanceJob).toBe('function');
    expect(typeof fakeGlobal.runWeeklyBackupJob).toBe('function');

    const getOut = app.doGet({ parameter: { action: 'system.health' } } as unknown as GoogleAppsScript.Events.DoGet);
    expect(JSON.parse(getOut.getContent()).ok).toBe(true);
  });

  it('跨階層設備保護：ADMIN 不可核准或撤銷 OWNER 設備，且 ops-service 獨立呼叫必受 RBAC 與唯讀保護', () => {
    const { app, ownerAuth } = createBootstrappedApp();

    // 建立已綁定的 ADMIN 帳號
    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'admin@example.com', role: 'ADMIN', status: 'ACTIVE' },
    });
    const adminReg = app.dispatch({
      action: 'auth.approveDevice',
      auth: ownerAuth,
      payload: { targetEmail: 'admin@example.com', deviceId: 'dev-adm-1', stableFingerprintHash: 'fp-adm-1' },
    }).data as { deviceId: string; deviceToken: string };
    const adminAuth = {
      idToken: 'tok-admin',
      deviceId: adminReg.deviceId,
      deviceToken: adminReg.deviceToken,
      stableFingerprintHash: 'fp-adm-1',
    };

    // ADMIN 試圖替 OWNER 綁定或撤銷設備必須攔截
    const approveOwner = app.dispatch({
      action: 'auth.approveDevice',
      auth: adminAuth,
      payload: { targetEmail: 'owner@example.com', deviceId: 'evil-dev', stableFingerprintHash: 'fp-evil' },
    });
    expect(approveOwner.ok).toBe(false);
    expect(approveOwner.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    const revokeOwner = app.dispatch({
      action: 'auth.revokeDevice',
      auth: adminAuth,
      payload: { targetEmail: 'owner@example.com', deviceId: ownerAuth.deviceId },
    });
    expect(revokeOwner.ok).toBe(false);
    expect(revokeOwner.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    // 直接呼叫 ops-service 原語的獨立防禦深度
    const editorCtx = {
      requestId: 'req-direct',
      sitePath: 'default',
      lang: 'zh-TW',
      httpMethod: 'POST' as const,
      identity: { email: 'editor@example.com', sub: 'sub-ed', deviceId: 'dev-1' },
      role: 'EDITOR' as const,
      accountStatus: 'ACTIVE' as const,
      readOnlyMode: false,
    };
    const adminReadOnlyCtx = { ...editorCtx, role: 'ADMIN' as const, readOnlyMode: true };

    expect(() => coreSetReadOnlyMode(adminReadOnlyCtx, true)).toThrowError(GasAppError);
    expect(() => coreGetSystemMetrics(editorCtx)).toThrowError(GasAppError);
    expect(() => corePurgeExpiredStorage(editorCtx)).toThrowError(GasAppError);
    expect(() => corePurgeExpiredStorage(adminReadOnlyCtx)).toThrowError(GasAppError);
  });

  it('Fail-Fast 與 doPost 邊界防呆：非法請求零 Drive RPC 拒絕，非物件 JSON 主體回傳 ERR_CORE_INVALID_REQUEST', () => {
    const { env, app } = createBootstrappedApp();

    const beforeRpc = env.rpcCounts.getFolderById;
    const unknownRes = app.dispatch({ action: 'unknown.action' });
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.code).toBe(CORE_ERRORS.ERR_CORE_UNKNOWN_ACTION);

    const badGet = app.dispatch({ action: 'ssot.mutate', httpMethod: 'GET' });
    expect(badGet.ok).toBe(false);
    expect(badGet.code).toBe(CORE_ERRORS.ERR_CORE_METHOD_NOT_ALLOWED);
    expect(env.rpcCounts.getFolderById).toBe(beforeRpc);

    for (const rawBody of ['[]', 'null', '"plain-string"']) {
      const postOut = app.doPost({ postData: { contents: rawBody } } as unknown as GoogleAppsScript.Events.DoPost);
      const parsed = JSON.parse(postOut.getContent()) as { ok: boolean; code: string };
      expect(parsed.ok).toBe(false);
      expect(parsed.code).toBe(CORE_ERRORS.ERR_CORE_INVALID_REQUEST);
    }
  });

  it('選用冪等鍵中介層：寫入重試重放不重複執行、失敗自動釋放、未授權不污染快取、超長鍵與超大回應皆安全防呆', () => {
    let createCalls = 0;
    let shouldFail = true;

    const { env, app, ownerAuth } = createBootstrappedApp({
      actions: {
        'app.ticket.create': {
          minRole: 'EDITOR',
          isWriteAction: true,
          handler: (_ctx, payload) => {
            createCalls += 1;
            if (payload.failOnce && shouldFail) {
              shouldFail = false;
              throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '暫時驗證失敗');
            }
            if (payload.huge) {
              return { blob: 'H'.repeat(95000) };
            }
            return { ticketNo: `TK-${createCalls}`, title: payload.title };
          },
        },
      },
    });

    // 1. 未授權請求帶相同 idempotencyKey 必在 guard 階段被拒，絕不污染快取
    const unauthRes = app.dispatch({
      action: 'app.ticket.create',
      idempotencyKey: 'tk-idem-1',
      payload: { title: '偷渡' },
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    // 2. 首次呼叫執行並快取，第二次帶相同 idempotencyKey 直接重放而不重跑 handler
    const first = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-1',
      payload: { title: '第一張單' },
    });
    expect(first.ok).toBe(true);
    expect(first.data).toEqual({ ticketNo: 'TK-1', title: '第一張單' });

    const second = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-1',
      payload: { title: '重試不應覆蓋' },
    });
    expect(second.ok).toBe(true);
    expect(second.data).toEqual({ ticketNo: 'TK-1', title: '第一張單' });
    expect(createCalls).toBe(1);

    // 3. 寫入中途失敗必須釋放佔位，重試應可正常成功
    const failedTry = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-retry',
      payload: { title: '重試單', failOnce: true },
    });
    expect(failedTry.ok).toBe(false);
    expect(failedTry.code).toBe(CORE_ERRORS.ERR_CORE_INVALID_REQUEST);

    const recoveredTry = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-retry',
      payload: { title: '重試單', failOnce: true },
    });
    expect(recoveredTry.ok).toBe(true);
    expect(createCalls).toBe(3);

    // 4. 超長 idempotencyKey（> 128 字元）應回 ERR_CORE_INVALID_REQUEST
    const tooLong = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'k'.repeat(129),
      payload: { title: '過長鍵' },
    });
    expect(tooLong.ok).toBe(false);
    expect(tooLong.code).toBe(CORE_ERRORS.ERR_CORE_INVALID_REQUEST);

    // 5. 鎖忙（模擬併發處理中）應回 ERR_CORE_IDEMPOTENCY_IN_FLIGHT
    env.setLockBusy(true);
    const inFlightRes = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-busy',
      payload: { title: '併發中' },
    });
    env.setLockBusy(false);
    expect(inFlightRes.ok).toBe(false);
    expect(inFlightRes.code).toBe(CORE_ERRORS.ERR_CORE_IDEMPOTENCY_IN_FLIGHT);

    // 6. 回應超過 90KB 時降級僅存已完成標記，重試回傳 ERR_CORE_IDEMPOTENCY_CONFLICT 防重複寫入
    const hugeFirst = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-huge',
      payload: { huge: true },
    });
    expect(hugeFirst.ok).toBe(true);

    const hugeReplay = app.dispatch({
      action: 'app.ticket.create',
      auth: ownerAuth,
      idempotencyKey: 'tk-idem-huge',
      payload: { huge: true },
    });
    expect(hugeReplay.ok).toBe(false);
    expect(hugeReplay.code).toBe(CORE_ERRORS.ERR_CORE_IDEMPOTENCY_CONFLICT);
  });
});
