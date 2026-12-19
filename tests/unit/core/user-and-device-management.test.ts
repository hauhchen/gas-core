import { describe, expect, it } from 'vitest';
import { BASE_SYS_KEYS } from '../../../src/base';
import { CORE_ERRORS, createGasApp } from '../../../src/core';
import type { CoreAuthStatusResult, CoreDeviceListResult, CoreWhitelistListResult } from '../../../src/types';
import { installGasMockEnv } from '../../helpers/gas-mock';

const TEST_CLIENT_ID = 'user-mgmt-client.apps.googleusercontent.com';

function createUserMgmtEnv() {
  const env = installGasMockEnv();
  env.setEffectiveUserEmail('owner@example.com');
  env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = TEST_CLIENT_ID;

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const tokens: Record<string, string> = {
    'tok-owner': 'owner@example.com',
    'tok-admin': 'admin@example.com',
    'tok-editor': 'editor@example.com',
    'tok-member': 'member@example.com',
  };

  env.setFetchHandler((url) => {
    for (const [tok, email] of Object.entries(tokens)) {
      if (url.includes(`id_token=${tok}`)) {
        return {
          code: 200,
          text: JSON.stringify({
            iss: 'https://accounts.google.com',
            aud: TEST_CLIENT_ID,
            sub: `sub-${tok}`,
            email,
            email_verified: 'true',
            exp: String(futureExp),
          }),
        };
      }
    }
    return { code: 400, text: JSON.stringify({ error_description: 'Invalid token' }) };
  });

  const app = createGasApp();
  app.initOrVerifySystem();

  const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
  const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';
  const ownerUnlock = app.dispatch({
    action: 'auth.unlockRecovery',
    auth: { idToken: 'tok-owner', deviceId: 'dev-owner-1' },
    payload: { recoveryCode, stableFingerprintHash: 'fp-owner-1', deviceLabel: 'Owner MacBook' },
  }).data as { deviceId: string; deviceToken: string };

  const ownerAuth = {
    idToken: 'tok-owner',
    deviceId: ownerUnlock.deviceId,
    deviceToken: ownerUnlock.deviceToken,
    stableFingerprintHash: 'fp-owner-1',
  };

  return { env, app, ownerAuth };
}

describe('core user & device management (authz.whitelist.* & auth.listDevices)', () => {
  it('支援完整白名單 CRUD、externalRef/note 外部關聯鍵、auth.status 識別欄位與篩選查詢', () => {
    const { app, ownerAuth } = createUserMgmtEnv();

    // 1. 新增帶 externalRef 與 note 的成員（含一名已過期與一名一般會員）
    const upsertEditor = app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: {
        email: 'editor@example.com',
        name: '王教育副社長',
        role: 'EDITOR',
        status: 'ACTIVE',
        externalRef: 'TM-001',
        note: '2026 年度 VPE',
      },
    });
    expect(upsertEditor.ok).toBe(true);

    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: {
        email: 'expired@example.com',
        name: '過期會友',
        role: 'MEMBER',
        status: 'ACTIVE',
        expiresAt: '2020-01-01T00:00:00.000Z',
        externalRef: 'TM-099',
      },
    });

    // 2. auth.status 應帶回 name 與 externalRef，前端免多打一次 API
    const statusRes = app.dispatch({
      action: 'auth.status',
      auth: { idToken: 'tok-editor' },
    });
    expect(statusRes.ok).toBe(true);
    const statusData = statusRes.data as CoreAuthStatusResult;
    expect(statusData.name).toBe('王教育副社長');
    expect(statusData.externalRef).toBe('TM-001');
    expect(statusData.role).toBe('EDITOR');

    // 3. authz.whitelist.list 應回傳完整清單並即時計算 effectiveStatus
    const listAll = app.dispatch({
      action: 'authz.whitelist.list',
      auth: ownerAuth,
    });
    expect(listAll.ok).toBe(true);
    const allData = listAll.data as CoreWhitelistListResult;
    expect(allData.total).toBe(3); // owner + editor + expired
    expect(allData.users[0].role).toBe('OWNER');

    // 依 status=EXPIRED 篩選
    const listExpired = app.dispatch({
      action: 'authz.whitelist.list',
      auth: ownerAuth,
      payload: { status: 'EXPIRED' },
    }).data as CoreWhitelistListResult;
    expect(listExpired.total).toBe(1);
    expect(listExpired.users[0].email).toBe('expired@example.com');
    expect(listExpired.users[0].effectiveStatus).toBe('EXPIRED');

    // 依 keyword 搜尋 externalRef / note
    const listByRef = app.dispatch({
      action: 'authz.whitelist.list',
      auth: ownerAuth,
      payload: { keyword: 'TM-001' },
    }).data as CoreWhitelistListResult;
    expect(listByRef.total).toBe(1);
    expect(listByRef.users[0].email).toBe('editor@example.com');

    // 4. authz.whitelist.remove 可移除成員，且保護最後一位 ACTIVE OWNER 與不存在帳號
    const removeOk = app.dispatch({
      action: 'authz.whitelist.remove',
      auth: ownerAuth,
      payload: { email: 'expired@example.com' },
    });
    expect(removeOk.ok).toBe(true);
    expect(removeOk.data).toEqual({ removed: true, email: 'expired@example.com' });

    const removeMissing = app.dispatch({
      action: 'authz.whitelist.remove',
      auth: ownerAuth,
      payload: { email: 'nobody@example.com' },
    });
    expect(removeMissing.ok).toBe(false);
    expect(removeMissing.code).toBe(CORE_ERRORS.ERR_CORE_NOT_FOUND);

    const removeLastOwner = app.dispatch({
      action: 'authz.whitelist.remove',
      auth: ownerAuth,
      payload: { email: 'owner@example.com' },
    });
    expect(removeLastOwner.ok).toBe(false);
    expect(removeLastOwner.code).toBe(CORE_ERRORS.ERR_CORE_LAST_OWNER_PROTECTED);
  });

  it('權限隔離與 auth.listDevices：嚴格脫敏絕不回傳雜湊憑證、跨階層 OWNER 防護與唯讀守衛', () => {
    const { app, ownerAuth } = createUserMgmtEnv();

    // 建立 ADMIN 與 EDITOR 並核准設備
    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'admin@example.com', name: '管理員', role: 'ADMIN', status: 'ACTIVE' },
    });
    app.dispatch({
      action: 'authz.whitelist.upsert',
      auth: ownerAuth,
      payload: { email: 'editor@example.com', name: '編輯者', role: 'EDITOR', status: 'ACTIVE' },
    });

    const adminReg = app.dispatch({
      action: 'auth.approveDevice',
      auth: ownerAuth,
      payload: { targetEmail: 'admin@example.com', deviceId: 'dev-adm-1', stableFingerprintHash: 'fp-adm', deviceLabel: 'Admin PC' },
    }).data as { deviceId: string; deviceToken: string };
    const adminAuth = {
      idToken: 'tok-admin',
      deviceId: adminReg.deviceId,
      deviceToken: adminReg.deviceToken,
      stableFingerprintHash: 'fp-adm',
    };

    const editorReg = app.dispatch({
      action: 'auth.approveDevice',
      auth: adminAuth,
      payload: { targetEmail: 'editor@example.com', deviceId: 'dev-ed-1', stableFingerprintHash: 'fp-ed', deviceLabel: 'Editor iPad' },
    }).data as { deviceId: string; deviceToken: string };
    const editorAuth = {
      idToken: 'tok-editor',
      deviceId: editorReg.deviceId,
      deviceToken: editorReg.deviceToken,
      stableFingerprintHash: 'fp-ed',
    };

    // 1. EDITOR 不可呼叫 authz.whitelist.list
    const edListUsers = app.dispatch({ action: 'authz.whitelist.list', auth: editorAuth });
    expect(edListUsers.ok).toBe(false);
    expect(edListUsers.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    // 2. ADMIN 不可移除 OWNER 帳號，也不可查詢 OWNER 的已綁定裝置
    const admRemoveOwner = app.dispatch({
      action: 'authz.whitelist.remove',
      auth: adminAuth,
      payload: { email: 'owner@example.com' },
    });
    expect(admRemoveOwner.ok).toBe(false);
    expect(admRemoveOwner.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    const admListOwnerDevs = app.dispatch({
      action: 'auth.listDevices',
      auth: adminAuth,
      payload: { targetEmail: 'owner@example.com' },
    });
    expect(admListOwnerDevs.ok).toBe(false);
    expect(admListOwnerDevs.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    // 3. EDITOR 可查詢自己的裝置（標記 isCurrentDevice 且嚴禁含 tokenHash / fingerprintHash），不可查他人
    const edOwnDevs = app.dispatch({ action: 'auth.listDevices', auth: editorAuth });
    expect(edOwnDevs.ok).toBe(true);
    const edDevData = edOwnDevs.data as CoreDeviceListResult;
    expect(edDevData.email).toBe('editor@example.com');
    expect(edDevData.devices.length).toBe(1);
    expect(edDevData.devices[0].deviceId).toBe('dev-ed-1');
    expect(edDevData.devices[0].label).toBe('Editor iPad');
    expect(edDevData.devices[0].isCurrentDevice).toBe(true);
    expect('tokenHash' in edDevData.devices[0]).toBe(false);
    expect('fingerprintHash' in edDevData.devices[0]).toBe(false);

    const edOtherDevs = app.dispatch({
      action: 'auth.listDevices',
      auth: editorAuth,
      payload: { targetEmail: 'admin@example.com' },
    });
    expect(edOtherDevs.ok).toBe(false);
    expect(edOtherDevs.code).toBe(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);

    // 4. ADMIN 可查 EDITOR 的裝置並撤銷，撤銷後列表歸零
    const admListEd = app.dispatch({
      action: 'auth.listDevices',
      auth: adminAuth,
      payload: { targetEmail: 'editor@example.com' },
    });
    expect(admListEd.ok).toBe(true);
    expect((admListEd.data as CoreDeviceListResult).devices.length).toBe(1);

    app.dispatch({
      action: 'auth.revokeDevice',
      auth: adminAuth,
      payload: { targetEmail: 'editor@example.com', deviceId: 'dev-ed-1' },
    });
    const afterRevoke = app.dispatch({
      action: 'auth.listDevices',
      auth: adminAuth,
      payload: { targetEmail: 'editor@example.com' },
    }).data as CoreDeviceListResult;
    expect(afterRevoke.devices.length).toBe(0);

    // 5. 唯讀模式下禁止 authz.whitelist.remove
    app.dispatch({ action: 'system.setReadOnlyMode', auth: ownerAuth, payload: { readOnlyMode: true } });
    const roRemove = app.dispatch({
      action: 'authz.whitelist.remove',
      auth: ownerAuth,
      payload: { email: 'editor@example.com' },
    });
    expect(roRemove.ok).toBe(false);
    expect(roRemove.code).toBe(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE);
  });
});
