import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildGasBundle, DEFAULT_REQUIRED_GAS_ENTRIES, verifyGasBundle } from '../../../src/build';
import { installGasMockEnv } from '../../helpers/gas-mock';

describe('build/bundle & verify-entry', () => {
  it('verifyGasBundle 應準確辨識齊全入口與缺少入口', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-verify-test-'));
    try {
      const okFile = path.join(tmpDir, 'ok.js');
      fs.writeFileSync(
        okFile,
        DEFAULT_REQUIRED_GAS_ENTRIES.map((fn) => `function ${fn}() {}`).join('\n'),
        'utf8'
      );
      const okRes = verifyGasBundle(okFile);
      expect(okRes.ok).toBe(true);
      expect(okRes.missingEntries).toEqual([]);

      const badFile = path.join(tmpDir, 'bad.js');
      fs.writeFileSync(badFile, 'function doGet() {}\nfunction doPost() {}\n', 'utf8');
      const badRes = verifyGasBundle(badFile);
      expect(badRes.ok).toBe(false);
      expect(badRes.missingEntries).toEqual(['initOrVerifySystem', 'runDailyMaintenanceJob', 'runWeeklyBackupJob']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('buildGasBundle 應能打包 src/standalone.ts、產出 5 大 GAS 頂層入口並於模擬 V8 環境真實執行 doGet', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-bundle-test-'));
    try {
      const result = await buildGasBundle({
        entry: 'src/standalone.ts',
        outDir: tmpDir,
        appsscriptPath: 'src/appsscript.json',
      });

      expect(result.verifyResult.ok).toBe(true);
      expect(result.verifyResult.foundEntries).toEqual([...DEFAULT_REQUIRED_GAS_ENTRIES]);
      expect(fs.existsSync(result.bundlePath)).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'appsscript.json'))).toBe(true);

      // 於獨立 Node vm 沙盒真實載入打包後的 dist/Code.js，模擬 GAS V8 執行 doGet
      installGasMockEnv();
      const g = globalThis as Record<string, unknown>;
      const gasSandbox: Record<string, unknown> = {
        Object,
        Array,
        String,
        Number,
        Boolean,
        Math,
        Date,
        JSON,
        Error,
        RegExp,
        Set,
        Map,
        console,
        Logger: g.Logger,
        PropertiesService: g.PropertiesService,
        CacheService: g.CacheService,
        LockService: g.LockService,
        DriveApp: g.DriveApp,
        SpreadsheetApp: g.SpreadsheetApp,
        Utilities: g.Utilities,
        MailApp: g.MailApp,
        UrlFetchApp: g.UrlFetchApp,
        Session: g.Session,
        ScriptApp: g.ScriptApp,
        ContentService: g.ContentService,
      };
      vm.createContext(gasSandbox);
      const bundleCode = fs.readFileSync(result.bundlePath, 'utf8');
      vm.runInContext(bundleCode, gasSandbox, { filename: 'Code.js' });

      expect(typeof gasSandbox.doGet).toBe('function');
      expect(typeof gasSandbox.doPost).toBe('function');
      expect(typeof gasSandbox.initOrVerifySystem).toBe('function');
      expect(typeof gasSandbox.runDailyMaintenanceJob).toBe('function');
      expect(typeof gasSandbox.runWeeklyBackupJob).toBe('function');

      const out = (gasSandbox.doGet as (e: unknown) => { getContent: () => string })({
        parameter: { action: 'system.health' },
      });
      const parsed = JSON.parse(out.getContent());
      expect(parsed.ok).toBe(true);
      expect(parsed.data.service).toBe('gas-core');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('入口未呼叫 exposeGasEntrypoints 時 buildGasBundle 應攔截並拋出缺少入口錯誤', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-bad-entry-'));
    const badEntry = path.join(tmpDir, 'empty-entry.ts');
    fs.writeFileSync(badEntry, 'export const unused = 42;\n', 'utf8');
    try {
      await expect(
        buildGasBundle({
          entry: badEntry,
          outDir: path.join(tmpDir, 'out'),
        })
      ).rejects.toThrow(/缺少頂層函式宣告/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
