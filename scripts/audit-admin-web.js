#!/usr/bin/env node
/**
 * admin-web/ AI-First 確定性前端架構守衛（依 admin-web/AGENTS.md 硬規則）
 * 檢查：
 * 1. 所有前端原始碼檔名一律使用純小寫 kebab-case（含 *.spec.ts）
 * 2. 所有 .ts 檔頂部必含 4 欄契約標頭（@layer/@responsibility/@sideEffects/@invariants），單檔 > 420 行警告，禁用模糊匯出動詞
 * 3. 嚴格無環單向依賴：types.ts(0) <- pipeline/(1, 零 DOM) <- engine/(2, 禁 shell/) <- shell/(3)；pages/ 僅依賴 types.ts
 * 4. engine/、pipeline/、pages/ 禁止直接呼叫 google.script.run 或 fetch(
 * 5. engine/、pipeline/、shell/layouts/ 禁止操作 .style.；全目錄禁止 innerHTML
 * 6. themes/base.css 禁止硬編碼 #hex / rgb() / hsl() 色票；themes/theme-*.css 僅允許 --aw-* 變數覆寫
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TARGET_DIR = path.resolve(process.cwd(), process.argv[2] || 'admin-web');
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
const KEBAB_CODE_FILENAME = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.(?:spec|d))?\.(?:ts|tsx|js|mjs|cjs)$/;
const KEBAB_CSS_FILENAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.css$/;

const DIRECT_GAS_RUN = /\bgoogle\.script\.run\b/;
const DIRECT_FETCH = /(?<![.\w$])fetch\s*\(/;
const INLINE_STYLE = /\.style\./;
const RAW_INNER_HTML = /\.innerHTML\b/;
const PIPELINE_DOM_ACCESS = /\b(document\.|window\.|HTMLElement\b)/;
const FUZZY_EXPORT_FN = /^export\s+(?:async\s+)?function\s+(?:handle|process|do|manage|execute)[A-Z]/;
const HARDCODED_COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;

const errors = [];
const warnings = [];
let filesChecked = 0;

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath);
    } else {
      const ext = path.extname(entry.name).toLowerCase();
      if (CODE_EXTS.has(ext)) {
        inspectCodeFile(fullPath);
      } else if (ext === '.css') {
        inspectCssFile(fullPath);
      }
    }
  }
}

function getZone(relFromAdmin) {
  if (relFromAdmin === 'types.ts') return 'types';
  if (relFromAdmin.startsWith('engine/')) return 'engine';
  if (relFromAdmin.startsWith('pipeline/')) return 'pipeline';
  if (relFromAdmin.startsWith('pages/')) return 'pages';
  if (relFromAdmin.startsWith('shell/layouts/')) return 'shell/layouts';
  if (relFromAdmin.startsWith('shell/api/')) return 'shell/api';
  if (relFromAdmin.startsWith('shell/')) return 'shell';
  if (relFromAdmin.startsWith('themes/')) return 'themes';
  return 'root';
}

function inspectCssFile(fullPath) {
  filesChecked += 1;
  const relFromAdmin = path.relative(TARGET_DIR, fullPath).replace(/\\/g, '/');
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const baseName = path.basename(fullPath);

  if (!KEBAB_CSS_FILENAME.test(baseName)) {
    errors.push(`[檔名命名違規] ${relPath}: CSS 檔名必須使用純小寫 kebab-case`);
  }

  const raw = fs.readFileSync(fullPath, 'utf8');
  const cleaned = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const lines = cleaned.split(/\r?\n/);

  if (relFromAdmin === 'themes/base.css') {
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (HARDCODED_COLOR.test(trimmed)) {
        errors.push(`[CSS色票違規] ${relPath}:${idx + 1} -> themes/base.css 禁止硬編碼色票，請改用 var(--aw-*)`);
      }
    });
  } else if (relFromAdmin.startsWith('themes/theme-')) {
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.endsWith('{') || trimmed === '}') return;
      const declMatch = trimmed.match(/^([a-zA-Z0-9_-]+)\s*:/);
      if (declMatch && !declMatch[1].startsWith('--aw-')) {
        errors.push(
          `[主題樣式違規] ${relPath}:${idx + 1} -> theme-*.css 僅允許覆寫 --aw-* 變數，禁止宣告 "${declMatch[1]}"`
        );
      }
    });
  }
}

function inspectCodeFile(fullPath) {
  filesChecked += 1;
  const relFromAdmin = path.relative(TARGET_DIR, fullPath).replace(/\\/g, '/');
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const baseName = path.basename(fullPath);
  const zone = getZone(relFromAdmin);

  if (!KEBAB_CODE_FILENAME.test(baseName)) {
    errors.push(`[檔名命名違規] ${relPath}: admin-web/ 程式碼檔名必須使用純小寫 kebab-case`);
  }

  const content = fs.readFileSync(fullPath, 'utf8');
  const lines = content.split(/\r?\n/);

  if (lines.length > 420) {
    warnings.push(`[單檔過長] ${relPath}: 共 ${lines.length} 行（建議拆分至 350 行以內）`);
  }

  if (baseName.endsWith('.ts') && !baseName.endsWith('.d.ts')) {
    const headerBlock = lines.slice(0, 20).join('\n');
    for (const tag of ['@layer', '@responsibility', '@sideEffects', '@invariants']) {
      if (!headerBlock.includes(tag)) {
        errors.push(`[契約標頭缺漏] ${relPath}: 檔案頂部缺少必要的 ${tag} 欄位`);
      }
    }
  }

  const noDirectIo = zone === 'engine' || zone === 'pipeline' || zone === 'pages';
  const noInlineStyle = zone === 'engine' || zone === 'pipeline' || zone === 'shell/layouts';

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;

    const importMatch = trimmed.match(/from\s+['"]([^'"]+)['"]/);
    if (importMatch) {
      const spec = importMatch[1];
      if (zone === 'types' && spec.startsWith('.')) {
        errors.push(`[內部依賴違規] ${relPath}:${lineNo} -> types.ts 為第 0 層，不可引入內部模組 "${spec}"`);
      }
      if ((zone === 'engine' || zone === 'pipeline' || zone === 'pages') && /(?:^|\/)shell(?:\/|$)/.test(spec)) {
        errors.push(`[內部依賴違規] ${relPath}:${lineNo} -> ${zone}/ 不可反向引入 "${spec}"`);
      }
      if (zone === 'pipeline' && /(?:^|\/)(?:engine|pages)(?:\/|$)/.test(spec)) {
        errors.push(`[內部依賴違規] ${relPath}:${lineNo} -> pipeline/ 不可依賴 "${spec}"`);
      }
      if (zone === 'pages' && /(?:^|\/)(?:engine|pipeline)(?:\/|$)/.test(spec)) {
        errors.push(`[內部依賴違規] ${relPath}:${lineNo} -> pages/ 僅限純宣告（只可依賴 types.ts），不可引入 "${spec}"`);
      }
    }

    if (FUZZY_EXPORT_FN.test(trimmed)) {
      errors.push(`[AI-First命名違規] ${relPath}:${lineNo} -> 匯出函式禁止使用模糊動詞 (handle/process/do/manage/execute)`);
    }
    if (zone === 'pipeline' && PIPELINE_DOM_ACCESS.test(trimmed)) {
      errors.push(`[純管線違規] ${relPath}:${lineNo} -> pipeline/ 須維持零 DOM 依賴（禁止 document/window/HTMLElement）`);
    }
    if (noDirectIo && DIRECT_GAS_RUN.test(trimmed)) {
      errors.push(`[禁直接I/O] ${relPath}:${lineNo} -> ${zone}/ 禁止直接呼叫 google.script.run，一律走 apiClient.invoke()`);
    }
    if (noDirectIo && DIRECT_FETCH.test(trimmed)) {
      errors.push(`[禁直接I/O] ${relPath}:${lineNo} -> ${zone}/ 禁止直接呼叫 fetch()，一律走 apiClient.invoke()`);
    }
    if (noInlineStyle && INLINE_STYLE.test(trimmed)) {
      errors.push(`[禁視覺耦合] ${relPath}:${lineNo} -> ${zone}/ 禁止操作 .style.*，請改用 data-state / data-role / data-layout 交由 themes/*.css`);
    }
    if (RAW_INNER_HTML.test(trimmed)) {
      errors.push(`[安全紅線] ${relPath}:${lineNo} -> admin-web/ 禁止寫入 innerHTML，請改用安全 DOM API 或 textContent`);
    }
  });
}

walk(TARGET_DIR);
if (warnings.length > 0) warnings.forEach((w) => console.log('⚠️ ' + w));
if (errors.length > 0) {
  errors.forEach((e) => console.error('❌ ' + e));
  process.exit(1);
}
console.log(
  `✅ [audit-admin-web] 已檢查 ${filesChecked} 支前端檔案：0 命名／標頭違規、0 內部依賴／DOM 違規、0 直接 I/O、0 .style.／CSS Token 違規、0 innerHTML 違規！`
);
