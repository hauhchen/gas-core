#!/usr/bin/env node
/**
 * gas-core 文件與 .agents 同步自檢腳本（零外部依賴）
 * 檢查：Markdown 斷鏈、反引號專案路徑、ERR_BASE_/ERR_CORE_ 錯誤碼、
 * 28 個內建 Action 名稱、src/ 實際匯出符號一致性、以及 SKILL.md frontmatter 規範。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.cwd();
const errors = [];

function walkMd(dir, out = []) {
  const absDir = path.resolve(ROOT, dir);
  if (!fs.existsSync(absDir)) return out;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const absPath = path.join(absDir, entry.name);
    const relPath = path.relative(ROOT, absPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (relPath === 'docs/custom') continue;
      walkMd(relPath, out);
    } else if (entry.name.endsWith('.md')) {
      out.push(relPath);
    }
  }
  return out;
}

const mdFiles = ['AGENTS.md', 'README.md', 'CHANGELOG.md', ...walkMd('docs'), ...walkMd('.agents')].filter((f) =>
  fs.existsSync(path.resolve(ROOT, f))
);

// 收集 src/ 實際匯出符號與錯誤碼
const exportedSymbols = new Set();
const definedErrors = new Set();
for (const dir of ['src/base', 'src/core', 'src/types', 'src/build']) {
  const absDir = path.resolve(ROOT, dir);
  if (!fs.existsSync(absDir)) continue;
  for (const name of fs.readdirSync(absDir)) {
    if (!name.endsWith('.ts')) continue;
    const text = fs.readFileSync(path.join(absDir, name), 'utf8');
    for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function|const|class|interface|type)\s+([A-Za-z0-9_]+)/gm)) {
      exportedSymbols.add(m[1]);
    }
    if (dir === 'src/base' || dir === 'src/core') {
      for (const m of text.matchAll(/\bERR_(?:BASE|CORE)_[A-Z0-9_]+\b/g)) {
        definedErrors.add(m[0]);
      }
    }
  }
}

// 收集內建 Action 清單
const builtInActionsPath = path.resolve(ROOT, 'src/core/built-in-actions.ts');
const validActions = new Set();
if (fs.existsSync(builtInActionsPath)) {
  const actText = fs.readFileSync(builtInActionsPath, 'utf8');
  for (const m of actText.matchAll(/'([a-z]+\.[a-zA-Z0-9.]+)':\s*\{/g)) {
    validActions.add(m[1]);
  }
}

const downstreamExamplePaths = new Set([
  'src/index.ts',
  'src/types.ts',
  'src/utils.ts',
  'src/actions/order.ts',
  'src/hooks/index.ts',
]);
const nonActionPropertyAllowlist = new Set(['auth.idToken', 'auth.deviceId', 'auth.deviceToken', 'lock.ts']);
const actionNsPattern =
  /`((?:system|auth|authz|view|ssot|lock|audit|history|sheet|export|analytics)\.[a-zA-Z0-9.]+)`/g;

for (const relFile of mdFiles) {
  const absFile = path.resolve(ROOT, relFile);
  const content = fs.readFileSync(absFile, 'utf8');
  const fileDir = path.dirname(absFile);

  // 1. Markdown 相對連結檢查
  for (const m of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = m[1].trim();
    if (/^(https?:|mailto:|#)/i.test(rawTarget)) continue;
    const cleanTarget = rawTarget.split('#')[0];
    if (!cleanTarget) continue;
    if (!fs.existsSync(path.resolve(fileDir, cleanTarget))) {
      errors.push(`[斷鏈] ${relFile} -> (${rawTarget})`);
    }
  }

  // 2. 反引號專案路徑檢查
  for (const m of content.matchAll(/`((?:src|docs|\.agents|scripts|tests|examples)\/[A-Za-z0-9_./-]+\.(?:ts|js|mjs|md|json))`/g)) {
    const refPath = m[1];
    if (refPath.includes('*') || refPath.includes('<') || refPath.startsWith('docs/custom/') || downstreamExamplePaths.has(refPath)) {
      continue;
    }
    if (!fs.existsSync(path.resolve(ROOT, refPath))) {
      errors.push(`[路徑不存在] ${relFile} -> \`${refPath}\``);
    }
  }

  // 3. 錯誤碼一致性檢查
  for (const m of content.matchAll(/\bERR_(?:BASE|CORE)_[A-Z0-9_]+\b/g)) {
    const code = m[0];
    if (!code.endsWith('_') && !definedErrors.has(code)) {
      errors.push(`[未知錯誤碼] ${relFile} -> ${code}`);
    }
  }

  // 4. 內建 Action 一致性檢查
  for (const m of content.matchAll(actionNsPattern)) {
    const candidate = m[1];
    if (/\.(?:ts|js|mjs|json|md)$/i.test(candidate) || nonActionPropertyAllowlist.has(candidate)) continue;
    if (!validActions.has(candidate)) {
      errors.push(`[未知內建 Action] ${relFile} -> \`${candidate}\``);
    }
  }

  // 5. 匯出符號一致性檢查（全文單字邊界，涵蓋帶括號函式呼叫）
  for (const m of content.matchAll(/\b((?:base|core)[A-Z][A-Za-z0-9_]*|(?:BASE|CORE)_[A-Z0-9_]+)\b/g)) {
    const sym = m[1];
    if (!exportedSymbols.has(sym)) {
      errors.push(`[不存在符號] ${relFile} -> ${sym}`);
    }
  }
}

// 6. .agents/skills/*/SKILL.md YAML frontmatter 檢查
const skillsRoot = path.resolve(ROOT, '.agents/skills');
let skillCount = 0;
if (fs.existsSync(skillsRoot)) {
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    skillCount += 1;
    const skillFile = path.join(skillsRoot, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) {
      errors.push(`[Skill 缺檔] .agents/skills/${entry.name} 缺少 SKILL.md`);
      continue;
    }
    const text = fs.readFileSync(skillFile, 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) {
      errors.push(`[Skill 格式] .agents/skills/${entry.name}/SKILL.md 缺少 YAML frontmatter`);
      continue;
    }
    const nameMatch = fm[1].match(/^name:\s*(.+)$/m);
    const descMatch = fm[1].match(/^description:\s*(.+)$/m);
    if (!nameMatch || nameMatch[1].trim() !== entry.name) {
      errors.push(`[Skill 名稱不符] .agents/skills/${entry.name}/SKILL.md -> name 應為 ${entry.name}`);
    }
    if (!descMatch || !descMatch[1].trim()) {
      errors.push(`[Skill 缺描述] .agents/skills/${entry.name}/SKILL.md 缺少 description`);
    }
  }
}

const uniqueErrors = [...new Set(errors)];
if (uniqueErrors.length > 0) {
  uniqueErrors.forEach((e) => console.error('❌ ' + e));
  process.exit(1);
}

console.log(
  `✅ [audit-docs-sync] 已驗證 ${mdFiles.length} 份文件與 ${skillCount} 支 Skills：0 斷鏈、0 失效路徑、0 符號／錯誤碼／Action 漂移！`
);
