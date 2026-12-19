#!/usr/bin/env node
/**
 * gas-v8-guard 確定性靜態架構守衛（gas-core ESM 版）
 * 檢查：單向分層依賴、GAS 執行期禁 Node 模組／全域物件／Web-only API／async、
 * Zero-GAS-IO-in-Core、純函式紅線、禁用 enum/namespace 與尾隨底線、
 * kebab-case 檔名、base* / core* 匯出前綴、模糊動詞、4 欄契約標頭與單檔行數警戒。
 */
const fs = require('node:fs');
const path = require('node:path');

const SRC_DIR = path.resolve(process.cwd(), process.argv[2] || 'src');
const ALLOWED_NON_TS = new Set(['appsscript.json']);
const KEBAB_TS_FILENAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.ts$/;
const CORE_FACTORY_EXPORT_ALLOWLIST = new Set(['createGasApp', 'exposeGasEntrypoints']);
const NODE_BUILTINS = new Set([
  'fs',
  'path',
  'crypto',
  'http',
  'https',
  'os',
  'url',
  'util',
  'vm',
  'stream',
  'buffer',
  'child_process',
  'events',
  'net',
  'tls',
  'zlib',
]);
const GAS_IO_SERVICES =
  /\b(DriveApp|CacheService|PropertiesService|LockService|SpreadsheetApp|MailApp|UrlFetchApp|ScriptApp|Session|Utilities)\b/;
const PURE_FORBIDDEN_SERVICES =
  /\b(DriveApp|CacheService|PropertiesService|LockService|SpreadsheetApp|MailApp|UrlFetchApp|ScriptApp|Session|Utilities|ContentService|Logger)\b/;
const NODE_GLOBALS = /\b(process\.|Buffer\.|__dirname\b|__filename\b)/;
const WEB_ONLY_APIS =
  /(?<![.\w$])(?:fetch\s*\(|setTimeout\s*\(|setInterval\s*\(|new\s+URL\s*\(|new\s+URLSearchParams\s*\(|new\s+TextEncoder\b|new\s+TextDecoder\b|crypto\.randomUUID\b|crypto\.getRandomValues\b)/;
const ASYNC_SYNTAX = /^(?:export\s+)?async\s+function\b|=\s*async\s*(?:\(|[A-Za-z0-9_$]+\s*=>)/;
const FUZZY_EXPORT_FN = /^export\s+function\s+(?:base|core)(Handle|Process|Do|Manage|Execute)[A-Z]/;

const errors = [];
const warnings = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(fullPath);
    else inspectFile(fullPath);
  }
}

function getLayer(relFromSrc) {
  if (relFromSrc.startsWith('types/')) return 'types';
  if (relFromSrc.startsWith('base/')) return 'base';
  if (relFromSrc.startsWith('core/')) return 'core';
  if (relFromSrc.startsWith('build/')) return 'build';
  if (relFromSrc.startsWith('testing/')) return 'testing';
  return 'entry';
}

function inspectFile(fullPath) {
  const relFromSrc = path.relative(SRC_DIR, fullPath).replace(/\\/g, '/');
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const baseName = path.basename(fullPath);
  if (baseName === '.gitkeep' || baseName.endsWith('.example')) return;

  if (!baseName.endsWith('.ts') && !baseName.endsWith('.html') && !ALLOWED_NON_TS.has(baseName)) {
    errors.push(`[檔案純淨度] ${relPath}: src/ 內禁止放置非 .ts / .html / appsscript.json 檔案`);
    return;
  }
  if (!baseName.endsWith('.ts')) return;

  if (!baseName.endsWith('.d.ts') && !KEBAB_TS_FILENAME.test(baseName)) {
    errors.push(`[檔名命名違規] ${relPath}: TypeScript 檔名必須使用純小寫 kebab-case`);
  }

  const content = fs.readFileSync(fullPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const layer = getLayer(relFromSrc);

  if (lines.length > 420) {
    warnings.push(`[單檔過長] ${relPath}: 共 ${lines.length} 行（建議拆分至 350 行以內）`);
  }

  // 檢查頂部 20 行是否包含 4 欄機器可讀契約標頭
  const headerBlock = lines.slice(0, 20).join('\n');
  for (const tag of ['@layer', '@responsibility', '@sideEffects', '@invariants']) {
    if (!headerBlock.includes(tag)) {
      errors.push(`[契約標頭缺漏] ${relPath}: 檔案頂部缺少必要的 ${tag} 欄位`);
    }
  }

  const isPureUtil = relFromSrc === 'base/json-utils.ts' || relFromSrc === 'core/utils.ts';

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;

    // 1. 檢查 import 依賴方向與禁用 Node 內建模組
    const isNodeOnlyLayer = layer === 'build' || layer === 'testing';
    const importMatch = trimmed.match(/from\s+['"]([^'"]+)['"]/);
    if (importMatch) {
      const spec = importMatch[1];
      if (!isNodeOnlyLayer && (spec.startsWith('node:') || NODE_BUILTINS.has(spec))) {
        errors.push(`[禁用Node模組] ${relPath}:${lineNo} -> GAS 執行期禁止引入 Node 內建模組 "${spec}"`);
      }
      if (layer === 'types' && /\.\.\/(base|core|build|testing)\b/.test(spec)) {
        errors.push(`[單向依賴違規] ${relPath}:${lineNo} -> types/ 不可依賴 "${spec}"`);
      }
      if (layer === 'base' && /\.\.\/(core|build|testing)\b/.test(spec)) {
        errors.push(`[單向依賴違規] ${relPath}:${lineNo} -> base/ 不可反向依賴 "${spec}"`);
      }
      if (layer === 'core' && /\.\.\/(build|testing)\b/.test(spec)) {
        errors.push(`[單向依賴違規] ${relPath}:${lineNo} -> core/ 不可依賴 "${spec}"`);
      }
    }

    // 2. 禁用 enum / namespace
    if (/^(export\s+)?(declare\s+)?(const\s+)?enum\s+/.test(trimmed) || /^(export\s+)?namespace\s+/.test(trimmed)) {
      errors.push(`[禁用TS語法] ${relPath}:${lineNo} -> 禁止使用 enum 或 namespace`);
    }

    // 3. 禁用尾隨底線函式名與檢核匯出層級前綴
    const fnMatch = trimmed.match(/^(export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*[<(]/);
    if (fnMatch) {
      const isExported = Boolean(fnMatch[1]);
      const fnName = fnMatch[2];
      if (fnName.endsWith('_')) {
        errors.push(`[舊命名殘留] ${relPath}:${lineNo} -> ESM 模式下函式 "${fnName}" 不可保留尾隨底線 "_"`);
      }
      if (isExported && baseName !== 'index.ts') {
        if (layer === 'base' && !fnName.startsWith('base')) {
          errors.push(`[AI-First前綴違規] ${relPath}:${lineNo} -> base/ 匯出函式 "${fnName}" 必須以 base 開頭`);
        }
        if (layer === 'core' && !fnName.startsWith('core') && !CORE_FACTORY_EXPORT_ALLOWLIST.has(fnName)) {
          errors.push(`[AI-First前綴違規] ${relPath}:${lineNo} -> core/ 匯出函式 "${fnName}" 必須以 core 開頭`);
        }
      }
    }

    const constMatch = trimmed.match(/^export\s+const\s+([A-Za-z0-9_$]+)\b/);
    if (constMatch && baseName !== 'index.ts') {
      const constName = constMatch[1];
      if (layer === 'base' && !constName.startsWith('BASE_')) {
        errors.push(`[AI-First前綴違規] ${relPath}:${lineNo} -> base/ 匯出常數 "${constName}" 必須以 BASE_ 開頭`);
      }
      if (layer === 'core' && !constName.startsWith('CORE_')) {
        errors.push(`[AI-First前綴違規] ${relPath}:${lineNo} -> core/ 匯出常數 "${constName}" 必須以 CORE_ 開頭`);
      }
    }

    // 4. 禁用模糊動詞
    if (FUZZY_EXPORT_FN.test(trimmed)) {
      errors.push(
        `[AI-First命名違規] ${relPath}:${lineNo} -> 匯出函式禁止使用模糊動詞 (Handle/Process/Do/Manage/Execute)`
      );
    }

    // 5. 純函式紅線
    if (isPureUtil && PURE_FORBIDDEN_SERVICES.test(trimmed)) {
      errors.push(`[純函式違規] ${relPath}:${lineNo} -> 純函式工具檔禁止呼叫 GAS 外部服務`);
    }

    // 6. Zero-GAS-IO-in-Core 與 GAS 執行期禁 Node 全域物件 / Web-only API / async
    if (layer === 'core' && GAS_IO_SERVICES.test(trimmed)) {
      errors.push(`[Zero-GAS-IO-in-Core] ${relPath}:${lineNo} -> core/ 層禁止直接呼叫底層 GAS 服務，請改用 base 原語`);
    }
    if (!isNodeOnlyLayer && NODE_GLOBALS.test(trimmed)) {
      errors.push(`[禁用Node全域物件] ${relPath}:${lineNo} -> GAS 執行期禁止使用 process / Buffer / __dirname / __filename`);
    }
    if (!isNodeOnlyLayer && WEB_ONLY_APIS.test(trimmed)) {
      errors.push(
        `[禁用Web-only API] ${relPath}:${lineNo} -> GAS V8 執行期不支援 fetch / setTimeout / setInterval / URL / TextEncoder / crypto.randomUUID`
      );
    }
    if (!isNodeOnlyLayer && ASYNC_SYNTAX.test(trimmed)) {
      errors.push(`[GAS同步模型違規] ${relPath}:${lineNo} -> GAS 執行期層禁止使用 async 函式（僅 src/build/ 與 src/testing/ 允許）`);
    }
  });
}

walk(SRC_DIR);
if (warnings.length > 0) warnings.forEach((w) => console.log('⚠️ ' + w));
if (errors.length > 0) {
  errors.forEach((e) => console.error('❌ ' + e));
  process.exit(1);
}
console.log(
  '✅ [gas-v8-guard] 所有 src/ 檔案皆通過 ESM 單向依賴、GAS 執行期純淨度、Zero-GAS-IO-in-Core、AI-First 命名與契約標頭檢查！'
);
