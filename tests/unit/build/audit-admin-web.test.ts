import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const AUDIT_SCRIPT = path.resolve(process.cwd(), 'scripts/audit-admin-web.js');

function runAdminAudit(dir: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [AUDIT_SCRIPT, dir], { encoding: 'utf8' });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

describe('scripts/audit-admin-web.js AI-First 前端架構守衛驗證', () => {
  it('應攔截命名、標頭、模糊動詞、內部依賴、pipeline DOM、I/O、.style.、innerHTML 與 CSS Token 違規，但放行合規模組', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-core-admin-guard-'));
    try {
      for (const sub of ['engine', 'pipeline', 'pages', 'shell/layouts', 'shell/api', 'themes']) {
        fs.mkdirSync(path.join(tmpDir, sub), { recursive: true });
      }

      const makeHeader = (layer: string) =>
        [
          '/**',
          ` * @layer ${layer}`,
          ' * @responsibility test',
          ' * @sideEffects none',
          ' * @invariants test',
          ' */',
        ].join('\n');

      // 1. 違規 TS 與 CSS 檔案
      fs.writeFileSync(
        path.join(tmpDir, 'engine/BadComp.ts'),
        'import { invoke } from "../shell/api/http-adapter";\nexport function handleClick(el: HTMLElement) { el.style.color = "red"; el.innerHTML = "<b>x</b>"; return invoke && fetch("/api"); }\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'pipeline/bad-pipe.ts'),
        `${makeHeader('admin-pipeline')}\nexport function load() { document.title = "x"; return google.script.run; }\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'shell/layouts/bad-layout.ts'),
        `${makeHeader('admin-shell')}\nexport function init(el: HTMLElement) { el.style.display = "flex"; }\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'themes/base.css'),
        '[data-role="panel"] { color: #112233; }\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'themes/theme-bad.css'),
        '[data-theme="bad"] {\n  --aw-color-bg: #fff;\n  display: flex;\n}\n',
        'utf8'
      );

      // 2. 合規模組（不應誤報）
      fs.writeFileSync(
        path.join(tmpDir, 'types.ts'),
        `${makeHeader('admin-types')}\nexport interface AdminSpec { id: string; }\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'shell/api/http-adapter.ts'),
        `${makeHeader('admin-shell')}\nexport async function invokeHttp(url: string) { return fetch(url); }\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'shell/api/gas-adapter.ts'),
        `${makeHeader('admin-shell')}\nexport function invokeGas() { return google.script.run; }\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'pages/users.spec.ts'),
        `${makeHeader('admin-page')}\nimport type { AdminSpec } from "../types";\nexport const usersPageSpec: AdminSpec = { id: "users" };\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'themes/theme-light.css'),
        '[data-theme="light"] {\n  --aw-color-bg: #f8fafc;\n  --aw-color-primary: #0f2b46;\n}\n',
        'utf8'
      );

      const res = runAdminAudit(tmpDir);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('[檔名命名違規]');
      expect(res.stderr).toContain('[契約標頭缺漏]');
      expect(res.stderr).toContain('[AI-First命名違規]');
      expect(res.stderr).toContain('[內部依賴違規]');
      expect(res.stderr).toContain('[純管線違規]');
      expect(res.stderr).toContain('[禁直接I/O]');
      expect(res.stderr).toContain('[禁視覺耦合]');
      expect(res.stderr).toContain('[安全紅線]');
      expect(res.stderr).toContain('[CSS色票違規]');
      expect(res.stderr).toContain('[主題樣式違規]');

      expect(res.stderr).not.toContain('types.ts');
      expect(res.stderr).not.toContain('http-adapter.ts');
      expect(res.stderr).not.toContain('gas-adapter.ts');
      expect(res.stderr).not.toContain('users.spec.ts');
      expect(res.stderr).not.toContain('theme-light.css');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
