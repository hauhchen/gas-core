import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const AUDIT_SCRIPT = path.resolve(process.cwd(), 'scripts/audit-gas-rules.js');

function runAuditOnDir(srcDir: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [AUDIT_SCRIPT, srcDir], { encoding: 'utf8' });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

describe('scripts/audit-gas-rules.js 靜態守衛規則驗證', () => {
  it('應準確攔截非 kebab-case 檔名、缺少前綴、Web-only API 與 GAS 執行期 async 宣告', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-guard-test-'));
    try {
      const baseDir = path.join(tmpDir, 'base');
      const buildDir = path.join(tmpDir, 'build');
      fs.mkdirSync(baseDir, { recursive: true });
      fs.mkdirSync(buildDir, { recursive: true });

      const header = [
        '/**',
        ' * @layer base',
        ' * @responsibility test',
        ' * @sideEffects none',
        ' * @invariants test',
        ' */',
      ].join('\n');

      // 1. 故意塞入多項違規於 base/
      fs.writeFileSync(
        path.join(baseDir, 'BadName.ts'),
        `${header}\nexport const BAD_CONST = 1;\nexport async function wrongPrefix() {\n  setTimeout(() => {}, 10);\n  return fetch('https://example.com');\n}\n`,
        'utf8'
      );

      // 2. base/ 合法呼叫 UrlFetchApp.fetch() 與 build/ 層 async 皆不應誤報
      fs.writeFileSync(
        path.join(baseDir, 'ok-fetch.ts'),
        `${header}\nexport function basePing() { return UrlFetchApp.fetch('https://example.com'); }\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(buildDir, 'ok-build.ts'),
        `${header.replace('@layer base', '@layer build')}\nimport fs from 'node:fs';\nexport async function runBuild() { return fs.existsSync('.'); }\n`,
        'utf8'
      );

      const res = runAuditOnDir(tmpDir);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('[檔名命名違規]');
      expect(res.stderr).toContain('[AI-First前綴違規]');
      expect(res.stderr).toContain('[禁用Web-only API]');
      expect(res.stderr).toContain('[GAS同步模型違規]');
      expect(res.stderr).not.toContain('ok-fetch.ts');
      expect(res.stderr).not.toContain('ok-build.ts');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
