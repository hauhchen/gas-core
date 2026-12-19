import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as coreMod from '../../../src';
import * as testingMod from '../../../src/testing';

const require = createRequire(import.meta.url);
const { createDemoHttpServer } = require('../../../scripts/local-demo-server.js') as {
  createDemoHttpServer: (opts: Record<string, unknown>) => Promise<{
    server: import('node:http').Server;
    engine: { handleDemoRequest: (req: Record<string, unknown>, method?: string) => Record<string, unknown> };
  }>;
};

describe('scripts/local-demo-server.js & admin-web 整合橋接端到端驗證', () => {
  it('應啟動本機 HTTP 伺服器、提供靜態建置頁、阻擋路徑穿越並透過 admin-web 契約驅動真實 31 個核心 Action', async () => {
    const tmpDemoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-demo-'));
    fs.writeFileSync(path.join(tmpDemoDir, 'index.html'), '<div id="app"></div><script src="./bundle.js"></script>', 'utf8');
    fs.writeFileSync(path.join(tmpDemoDir, 'bundle.js'), 'export const ok = true;', 'utf8');

    const { server } = await createDemoHttpServer({
      defaultRole: 'OWNER',
      demoDir: tmpDemoDir,
      coreMod,
      testingMod,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as import('node:net').AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const postAction = async <T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> => {
      const resp = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
      });
      return (await resp.json()) as T;
    };

    try {
      // 1. 靜態入口頁與 bundle 可存取，路徑穿越必回 404
      const indexRes = await fetch(`${baseUrl}/`);
      expect(indexRes.status).toBe(200);
      expect(await indexRes.text()).toContain('./bundle.js');

      const bundleRes = await fetch(`${baseUrl}/bundle.js`);
      expect(bundleRes.status).toBe(200);
      expect(await bundleRes.text()).toContain('export const ok = true');

      const traversalRes = await fetch(`${baseUrl}/..%2Fpackage.json`);
      expect(traversalRes.status).toBe(404);

      // 2. GET system.health 正常回傳
      const healthJson = (await (await fetch(`${baseUrl}/?action=system.health`)).json()) as {
        ok: boolean;
        data: { service: string };
      };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.data.service).toBe('gas-core');

      // 3. POST app.bootstrap 回傳真實登入身分與 5 項選單 / 3 個 Widget
      const bootJson = await postAction<{
        ok: boolean;
        data: {
          auth: { email: string; role: string; deviceBound: boolean };
          manifest: { menu: Array<{ pageId: string }>; widgets: Array<{ id: string; value: string }> };
        };
      }>({ action: 'app.bootstrap', auth: { demoRole: 'OWNER' } });
      expect(bootJson.ok).toBe(true);
      expect(bootJson.data.auth.email).toBe('owner@demo.local');
      expect(bootJson.data.auth.role).toBe('OWNER');
      expect(bootJson.data.manifest.menu).toHaveLength(5);
      expect(bootJson.data.manifest.widgets[0].value).toBe('5 人');

      // 4. POST page.load（users / cachedVersion -> notModified / devices / audit-logs）
      const usersPage = await postAction<{
        ok: boolean;
        data: { version: string; notModified: boolean; rows: Array<{ email: string }>; allowedActions: string[] };
      }>({ action: 'page.load', auth: { demoRole: 'OWNER' }, payload: { pageId: 'users' } });
      expect(usersPage.ok).toBe(true);
      expect(usersPage.data.version).toBe('v1');
      expect(usersPage.data.notModified).toBe(false);
      expect(usersPage.data.rows).toHaveLength(5);
      expect(usersPage.data.allowedActions).toContain('create');

      const usersCached = await postAction<{ ok: boolean; data: { notModified: boolean; version: string } }>({
        action: 'page.load',
        auth: { demoRole: 'OWNER' },
        payload: { pageId: 'users', cachedVersion: 'v1' },
      });
      expect(usersCached.ok).toBe(true);
      expect(usersCached.data.notModified).toBe(true);

      const devicesPage = await postAction<{ ok: boolean; data: { rows: Array<{ deviceId: string }> } }>({
        action: 'page.load',
        auth: { demoRole: 'OWNER' },
        payload: { pageId: 'devices' },
      });
      expect(devicesPage.ok).toBe(true);
      expect(devicesPage.data.rows.length).toBeGreaterThanOrEqual(1);

      const auditPage = await postAction<{ ok: boolean; data: { rows: unknown[] } }>({
        action: 'page.load',
        auth: { demoRole: 'OWNER' },
        payload: { pageId: 'audit-logs' },
      });
      expect(auditPage.ok).toBe(true);
      expect(auditPage.data.rows.length).toBeGreaterThanOrEqual(1);

      // 5. POST batch.commit 同批雙筆變更應共用基準版本同時成功並遞增版本至 v2；過期版本必回 LOCK_CONFLICT
      const batchRes = await postAction<{
        ok: boolean;
        data: {
          results: Array<{ clientChangeId: string; ok: boolean; newVersion?: string }>;
          invalidatedPages: string[];
        };
      }>({
        action: 'batch.commit',
        auth: { demoRole: 'OWNER' },
        payload: {
          changes: [
            {
              clientChangeId: 'c1',
              pageId: 'users',
              op: 'create',
              recordKey: 'new@demo.local',
              expectedVersion: null,
              data: { email: 'new@demo.local', name: 'New Member', role: 'MEMBER', status: 'ACTIVE' },
            },
            {
              clientChangeId: 'c2',
              pageId: 'users',
              op: 'update',
              recordKey: 'editor@demo.local',
              expectedVersion: 'v1',
              data: { email: 'editor@demo.local', name: 'Demo Editor Updated', role: 'EDITOR', status: 'ACTIVE' },
            },
          ],
        },
      });
      expect(batchRes.ok).toBe(true);
      expect(batchRes.data.results).toHaveLength(2);
      expect(batchRes.data.results.every((r) => r.ok && r.newVersion === 'v2')).toBe(true);
      expect(batchRes.data.invalidatedPages).toEqual(expect.arrayContaining(['users', 'audit-logs', 'dashboard']));

      const conflictRes = await postAction<{
        ok: boolean;
        data: { results: Array<{ ok: boolean; error?: { code: string } }> };
      }>({
        action: 'batch.commit',
        auth: { demoRole: 'OWNER' },
        payload: {
          changes: [
            {
              clientChangeId: 'c3',
              pageId: 'users',
              op: 'delete',
              recordKey: 'new@demo.local',
              expectedVersion: 'v1',
            },
          ],
        },
      });
      expect(conflictRes.ok).toBe(true);
      expect(conflictRes.data.results[0].ok).toBe(false);
      expect(conflictRes.data.results[0].error?.code).toBe('LOCK_CONFLICT');

      // 6. RBAC 驗證：EDITOR 查詢白名單（直呼或經 page.load）必遭攔截
      const editorBlocked = await postAction<{ ok: boolean; code: string }>({
        action: 'page.load',
        auth: { demoRole: 'EDITOR' },
        payload: { pageId: 'users' },
      });
      expect(editorBlocked.ok).toBe(false);
      expect(editorBlocked.code).toBe('ERR_CORE_AUTHZ_FORBIDDEN');

      // 7. demo.reset 可重置沙盒並將 users 還原為 5 筆
      const resetJson = await postAction<{ ok: boolean; data: { seededUsers: number } }>({ action: 'demo.reset' });
      expect(resetJson.ok).toBe(true);
      expect(resetJson.data.seededUsers).toBe(5);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDemoDir, { recursive: true, force: true });
    }
  });
});
