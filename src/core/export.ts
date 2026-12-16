/**
 * @layer core
 * @responsibility Strategy 模式脫敏資料匯出引擎（CSV / JSON，複用 baseMaskSensitiveString 與 baseSanitizeSheetCell）
 * @sideEffects 無（純計算與權限斷言）
 * @invariants 匯出必為 ADMIN 以上；CSV 單元格必經公式注入消毒；指定 maskFields 必先脫敏
 */

import { baseMaskSensitiveString, baseSanitizeSheetCell } from '../base/json-utils';
import type {
  CoreExportFormat,
  CoreExportResult,
  CoreExportStrategy,
  CoreRequestContext,
} from '../types/core';
import { coreAssertMinRole } from './authz';

/** 轉義單一 CSV 單元格（含公式注入防呆與雙引號／逗號／換行跳脫） */
function formatCsvCell(value: unknown): string {
  const safe = baseSanitizeSheetCell(value);
  if (safe.includes('"') || safe.includes(',') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** Strategy 模式：集中宣告支援之匯出格式化策略 */
export const CORE_EXPORT_STRATEGIES: Readonly<Record<CoreExportFormat, CoreExportStrategy>> = Object.freeze({
  json: (records) => JSON.stringify(records, null, 2),
  csv: (records) => {
    if (records.length === 0) {
      return '';
    }
    const headerSet: Record<string, boolean> = {};
    const headers: string[] = [];
    records.forEach((row) => {
      Object.keys(row).forEach((k) => {
        if (!headerSet[k]) {
          headerSet[k] = true;
          headers.push(k);
        }
      });
    });

    const lines = [headers.map(formatCsvCell).join(',')];
    records.forEach((row) => {
      lines.push(headers.map((h) => formatCsvCell(row[h])).join(','));
    });
    return lines.join('\n');
  },
});

/** 將陣列資料依指定策略匯出為脫敏 CSV 或 JSON 字串 */
export function coreExportRecords(
  ctx: CoreRequestContext,
  opts: {
    records: Array<Record<string, unknown>>;
    format?: CoreExportFormat;
    maskFields?: string[];
  }
): CoreExportResult {
  coreAssertMinRole(ctx, 'ADMIN');

  const records = Array.isArray(opts.records) ? opts.records : [];
  const maskSet: Record<string, boolean> = {};
  (opts.maskFields || []).forEach((field) => {
    maskSet[field] = true;
  });

  const sanitized = records.map((row) => {
    const copy: Record<string, unknown> = {};
    Object.keys(row || {}).forEach((k) => {
      copy[k] = maskSet[k] ? baseMaskSensitiveString(row[k]) : row[k];
    });
    return copy;
  });

  const format: CoreExportFormat = opts.format === 'csv' ? 'csv' : 'json';
  const strategy = CORE_EXPORT_STRATEGIES[format];

  return {
    format,
    content: strategy(sanitized),
    recordCount: sanitized.length,
  };
}
