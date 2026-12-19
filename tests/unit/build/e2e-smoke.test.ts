import { describe, expect, it } from 'vitest';
import { createGasApp } from '../../../src/core';
import { runGasWebAppSmokeTest } from '../../e2e/gas-webapp-smoke.mjs';
import { installGasMockEnv } from '../../helpers/gas-mock';

describe('tests/e2e/gas-webapp-smoke.mjs', () => {
  it('對接真實 createGasApp().doGet/doPost 應全數通過 5 項雲端協定煙霧檢查', async () => {
    installGasMockEnv();
    const app = createGasApp();

    const mockFetch = async (url: string, init?: { method?: string; body?: string }) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET') {
        const parsedUrl = new URL(url);
        const parameter: Record<string, string> = {};
        parsedUrl.searchParams.forEach((v, k) => {
          parameter[k] = v;
        });
        const out = app.doGet({ parameter } as unknown as GoogleAppsScript.Events.DoGet);
        return { status: 200, text: async () => out.getContent() };
      }

      const out = app.doPost({
        postData: { contents: String(init?.body || '') },
      } as unknown as GoogleAppsScript.Events.DoPost);
      return { status: 200, text: async () => out.getContent() };
    };

    const summary = await runGasWebAppSmokeTest({
      url: 'https://script.google.com/macros/s/test-deploy/exec',
      fetchImpl: mockFetch,
    });

    expect(summary.ok).toBe(true);
    expect(summary.passedCount).toBe(5);
    expect(summary.totalCount).toBe(5);
  });

  it('未傳入 URL 時應主動拋出明確使用錯誤', async () => {
    await expect(runGasWebAppSmokeTest({ url: '' })).rejects.toThrow(/GAS_WEB_APP_URL/);
  });
});
