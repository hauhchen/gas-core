/**
 * @layer core
 * @responsibility AI-Ready Context Bundle 策略渲染器（ai-md / ai-json）、CSV 公式消毒與零依賴 LLM Token 估算純函式
 * @sideEffects 無（純函式模組，零 GAS I/O）
 * @invariants 輸出均經過 CSV 公式注入與 Markdown 圍欄逃逸消毒；多塊輸出僅於第 1 塊附完整規則字典，第 2 塊起附 continuation_of 摘要錨點
 */

import { baseSanitizeSheetCell } from '../base/json-utils';
import type {
  CoreContextBundleFormat,
  CoreContextBundleSpec,
  CoreContextFieldDef,
  CoreRedactionMode,
} from '../types/schema';

export interface CorePreparedContextBundlePayload {
  spec: CoreContextBundleSpec;
  exportedAt: string;
  dataVersion: string;
  filterSummary: Record<string, unknown>;
  activeFields: CoreContextFieldDef[];
  appliedRedactions: Array<{ field: string; mode: CoreRedactionMode }>;
  columns: string[];
  chunkRows: string[][];
  chunkIndex: number;
  totalChunks: number;
  totalRecords: number;
  startRecordNum: number;
  endRecordNum: number;
  bundleDigest: string;
}

/** 零依賴字元級 LLM Token 估算器（中英文混排啟發式估算） */
export function coreEstimateContextTokens(text: string): number {
  const str = String(text || '');
  if (!str) return 0;
  let cjkChars = 0;
  let otherChars = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkChars += 1;
    } else {
      otherChars += 1;
    }
  }
  return Math.ceil(cjkChars * 1.6 + otherChars / 4);
}

function sanitizeSingleLineYamlValue(value: string): string {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function escapeMarkdownTableCell(value: string): string {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\|/g, '\\|');
}

function formatCellForCsv(value: string): string {
  const safe = baseSanitizeSheetCell(value);
  if (safe.includes('"') || safe.includes(',') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** 動態計算不與資料本體衝突之安全反引號圍欄長度（防範資料內含 ``` 逃逸注入 Prompt） */
function computeSafeBacktickFence(csvLines: string[]): string {
  let maxRun = 0;
  for (const line of csvLines) {
    const matches = line.match(/`+/g);
    if (matches) {
      for (const m of matches) {
        if (m.length > maxRun) {
          maxRun = m.length;
        }
      }
    }
  }
  return '`'.repeat(Math.max(3, maxRun + 1));
}

function renderAiMarkdown(p: CorePreparedContextBundlePayload): string {
  const lines: string[] = [];
  lines.push('---');
  lines.push(`bundle_id: ${sanitizeSingleLineYamlValue(p.spec.bundleId)}`);
  lines.push(`spec_version: ${sanitizeSingleLineYamlValue(p.spec.specVersion)}`);
  lines.push(`exported_at: ${sanitizeSingleLineYamlValue(p.exportedAt)}`);
  lines.push(`data_version: ${sanitizeSingleLineYamlValue(p.dataVersion)}`);
  lines.push(`filter: ${JSON.stringify(p.filterSummary)}`);
  lines.push(`chunk: ${p.chunkIndex}/${p.totalChunks} (records ${p.startRecordNum}-${p.endRecordNum} of ${p.totalRecords})`);
  lines.push(`bundle_digest: ${p.bundleDigest}`);
  if (p.chunkIndex > 1) {
    lines.push(`continuation_of: ${p.bundleDigest}`);
  }
  lines.push('redactions_applied:');
  for (const r of p.appliedRedactions) {
    lines.push(`  - ${sanitizeSingleLineYamlValue(r.field)}: ${r.mode}`);
  }
  lines.push('  - unlisted_fields: drop (allowlist-only)');
  lines.push('---');
  lines.push('');
  lines.push(`# ${sanitizeSingleLineYamlValue(p.spec.title)}`);

  if (p.chunkIndex === 1) {
    if (p.spec.businessRules.length > 0) {
      lines.push('');
      lines.push('## 1. 商業規則與分析紅線');
      p.spec.businessRules.forEach((rule, idx) => {
        lines.push(`${idx + 1}. ${sanitizeSingleLineYamlValue(rule)}`);
      });
    }

    lines.push('');
    lines.push('## 2. 欄位與 Enum 字典');
    lines.push('| 欄位 (`key`) | 類型 | 語意與 Enum 定義 | 脫敏處理 |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const f of p.activeFields) {
      const enumDesc = f.enumMeanings
        ? `（${Object.keys(f.enumMeanings)
            .map((k) => `\`${k}\`=${f.enumMeanings![k]}`)
            .join('；')}）`
        : '';
      const redText = f.redaction ? `\`${f.redaction.mode}\`` : '原值';
      const descCell = escapeMarkdownTableCell(`${f.description}${enumDesc}`);
      lines.push(`| \`${escapeMarkdownTableCell(f.key)}\` | ${f.type} | ${descCell} | ${redText} |`);
    }

    if (p.spec.suggestedPrompts && p.spec.suggestedPrompts.length > 0) {
      lines.push('');
      lines.push('## 3. 建議分析提示詞');
      for (const prompt of p.spec.suggestedPrompts) {
        lines.push(`- ${sanitizeSingleLineYamlValue(prompt)}`);
      }
    }
  }

  const csvLines: string[] = [p.columns.map(formatCellForCsv).join(',')];
  for (const row of p.chunkRows) {
    csvLines.push(row.map(formatCellForCsv).join(','));
  }
  const fence = computeSafeBacktickFence(csvLines);

  lines.push('');
  lines.push(`## 資料本體（Chunk ${p.chunkIndex}/${p.totalChunks}，精簡 CSV）`);
  lines.push(`${fence}csv`);
  for (const csvLine of csvLines) {
    lines.push(csvLine);
  }
  lines.push(fence);
  return lines.join('\n');
}

function renderAiJson(p: CorePreparedContextBundlePayload): string {
  const doc = {
    $schemaVersion: 'gas-core-context-bundle/v1',
    metadata: {
      bundleId: p.spec.bundleId,
      title: p.spec.title,
      specVersion: p.spec.specVersion,
      exportedAt: p.exportedAt,
      dataVersion: p.dataVersion,
      filter: p.filterSummary,
      chunkIndex: p.chunkIndex,
      totalChunks: p.totalChunks,
      totalRecords: p.totalRecords,
      bundleDigest: p.bundleDigest,
      redactionsApplied: p.appliedRedactions,
    },
    context:
      p.chunkIndex === 1
        ? {
            businessRules: p.spec.businessRules,
            fields: p.activeFields.map((f) => ({
              key: f.key,
              label: f.label,
              type: f.type,
              description: f.description,
              ...(f.enumMeanings ? { enumMeanings: f.enumMeanings } : {}),
              ...(f.redaction ? { redaction: f.redaction.mode } : {}),
            })),
            ...(p.spec.suggestedPrompts ? { suggestedPrompts: p.spec.suggestedPrompts } : {}),
          }
        : { continuationOf: p.bundleDigest },
    data: {
      encoding: 'columnar',
      columns: p.columns,
      rows: p.chunkRows,
    },
  };
  return JSON.stringify(doc, null, 2);
}

/** Strategy 模式：集中管理 AI-Ready Context Bundle 格式化策略（ai-md / ai-json） */
export const CORE_CONTEXT_BUNDLE_RENDERERS: Readonly<
  Record<CoreContextBundleFormat, (payload: CorePreparedContextBundlePayload) => string>
> = Object.freeze({
  'ai-md': renderAiMarkdown,
  'ai-json': renderAiJson,
});
