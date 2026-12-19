/**
 * @layer base
 * @responsibility 冷路徑（Cold Path）稽核日誌批次歸檔至按年 Google Sheet（按月分頁、單頁 50,000 列續頁）與冷熱合併查詢
 * @sideEffects SpreadsheetApp, DriveApp (via drive-fs), CacheService, Utilities, Logger
 * @invariants 歸檔必經 baseSanitizeSheetCell 防公式注入；單次 setValues 批次寫入成功後才刪除小檔；毀損行與連敗壞檔必隔離至 _audit-deadletter；遇 4 分鐘軟上限主動中止防逾時
 */

import type {
  BaseAuditArchiveSink,
  BaseAuditFlushOptions,
  BaseAuditFlushResult,
  BaseAuditLogRecord,
} from '../types/base';
import {
  baseGetAuditDeadletterFolder,
  baseParseAuditJsonlWithStats,
  baseReadPendingAuditLogs,
  baseSealPendingAuditChunks,
} from './audit-buffer';
import { BASE_DEFAULTS, baseBuildCacheKey, baseFormatErrorMessage } from './config';
import { baseFindFileInFolder, baseGetTenantZoneFolder } from './drive-fs';
import { baseSanitizeSheetCell } from './json-utils';
import { baseLogWarn } from './logger';

const AUDIT_SHEET_HEADERS = Object.freeze([
  'eventId',
  'ts',
  'orgType',
  'tenantId',
  'action',
  'actor',
  'resourceKey',
  'detailJson',
]);

/** 解析或建立指定年份之稽核試算表（位於 _vault/audit-log-YYYY，ID 快取 6 小時） */
function getOrCreateYearlyAuditSpreadsheet(
  orgType: string,
  tenantId: string,
  yearStr: string
): GoogleAppsScript.Spreadsheet.Spreadsheet {
  const cache = CacheService.getScriptCache();
  const cacheKey = baseBuildCacheKey('AUTH', orgType, tenantId, `audit_sheet_${yearStr}`);
  const cachedId = cache.get(cacheKey);
  if (cachedId) {
    try {
      const file = DriveApp.getFileById(cachedId);
      if (!file.isTrashed()) {
        return SpreadsheetApp.openById(cachedId);
      }
    } catch {
      // 快取失效則往下重查
    }
  }

  const vaultFolder = baseGetTenantZoneFolder(orgType, tenantId, '_vault');
  const fileName = `audit-log-${yearStr}`;
  const existing = baseFindFileInFolder(vaultFolder, fileName);

  let spreadsheet: GoogleAppsScript.Spreadsheet.Spreadsheet;
  if (existing) {
    spreadsheet = SpreadsheetApp.openById(existing.getId());
  } else {
    spreadsheet = SpreadsheetApp.create(fileName);
    const createdFile = DriveApp.getFileById(spreadsheet.getId());
    if (typeof createdFile.moveTo === 'function') {
      createdFile.moveTo(vaultFolder);
    }
  }

  cache.put(cacheKey, spreadsheet.getId(), BASE_DEFAULTS.FOLDER_CACHE_TTL_SEC);
  return spreadsheet;
}

/** 取得或建立指定月份之可寫入分頁（若超過 50,000 列自動切續頁 YYYY-MM-p2） */
function getWritableMonthlySheet(
  spreadsheet: GoogleAppsScript.Spreadsheet.Spreadsheet,
  monthKey: string,
  incomingRows: number
): GoogleAppsScript.Spreadsheet.Sheet {
  let part = 1;
  while (true) {
    const tabName = part === 1 ? monthKey : `${monthKey}-p${part}`;
    let sheet = spreadsheet.getSheetByName(tabName);
    if (!sheet) {
      sheet = spreadsheet.insertSheet(tabName);
      sheet.getRange(1, 1, 1, AUDIT_SHEET_HEADERS.length).setValues([Array.from(AUDIT_SHEET_HEADERS)]);
      sheet.setFrozenRows(1);
      return sheet;
    }

    const lastRow = sheet.getLastRow();
    if (lastRow === 0) {
      sheet.getRange(1, 1, 1, AUDIT_SHEET_HEADERS.length).setValues([Array.from(AUDIT_SHEET_HEADERS)]);
      sheet.setFrozenRows(1);
      return sheet;
    }

    if (lastRow + incomingRows <= BASE_DEFAULTS.AUDIT_SHEET_MAX_ROWS) {
      return sheet;
    }
    part += 1;
  }
}

/** 將 BaseAuditLogRecord 轉為已消毒的 8 欄試算表列 */
function formatRecordToSheetRow(record: BaseAuditLogRecord): string[] {
  return [
    baseSanitizeSheetCell(record.eventId),
    baseSanitizeSheetCell(record.ts),
    baseSanitizeSheetCell(record.orgType),
    baseSanitizeSheetCell(record.tenantId),
    baseSanitizeSheetCell(record.action),
    baseSanitizeSheetCell(record.actor),
    baseSanitizeSheetCell(record.resourceKey || ''),
    baseSanitizeSheetCell(record.detail ? JSON.stringify(record.detail) : ''),
  ];
}

/** 還原由 baseSanitizeSheetCell 補上的前導單引號 */
function unsanitizeCellText(value: unknown): string {
  const str = String(value ?? '');
  return str.startsWith("'") ? str.slice(1) : str;
}

/** 將試算表列還原為 BaseAuditLogRecord */
function parseSheetRowToRecord(row: unknown[]): BaseAuditLogRecord {
  const detailRaw = unsanitizeCellText(row[7]);
  let detail: Record<string, unknown> | undefined;
  if (detailRaw) {
    try {
      const parsed = JSON.parse(detailRaw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        detail = parsed as Record<string, unknown>;
      }
    } catch {
      detail = { raw: detailRaw };
    }
  }

  const resourceKey = unsanitizeCellText(row[6]);
  return {
    eventId: unsanitizeCellText(row[0]),
    ts: unsanitizeCellText(row[1]),
    orgType: unsanitizeCellText(row[2]),
    tenantId: unsanitizeCellText(row[3]),
    action: unsanitizeCellText(row[4]),
    actor: unsanitizeCellText(row[5]),
    resourceKey: resourceKey || undefined,
    detail,
  };
}

/** 建立預設之 Google Sheets 歸檔目標策略（Strategy） */
export function baseCreateGoogleSheetAuditSink(): BaseAuditArchiveSink {
  return {
    appendBatch: (orgType, tenantId, monthKey, records) => {
      if (records.length === 0) {
        return;
      }
      const yearStr = monthKey.slice(0, 4);
      const spreadsheet = getOrCreateYearlyAuditSpreadsheet(orgType, tenantId, yearStr);
      const sheet = getWritableMonthlySheet(spreadsheet, monthKey, records.length);
      const startRow = Math.max(2, sheet.getLastRow() + 1);
      const rows = records.map(formatRecordToSheetRow);
      sheet.getRange(startRow, 1, rows.length, AUDIT_SHEET_HEADERS.length).setValues(rows);
    },
    readRecent: (orgType, tenantId, monthKey, limit) => {
      const yearStr = monthKey.slice(0, 4);
      const vaultFolder = baseGetTenantZoneFolder(orgType, tenantId, '_vault');
      const existing = baseFindFileInFolder(vaultFolder, `audit-log-${yearStr}`);
      if (!existing) {
        return [];
      }

      const spreadsheet = SpreadsheetApp.openById(existing.getId());
      const allSheets = spreadsheet
        .getSheets()
        .filter((s) => s.getName() === monthKey || s.getName().startsWith(`${monthKey}-p`))
        .sort((a, b) => b.getName().localeCompare(a.getName()));

      const collected: BaseAuditLogRecord[] = [];
      for (const sheet of allSheets) {
        const lastRow = sheet.getLastRow();
        if (lastRow <= 1) {
          continue;
        }
        const need = limit - collected.length;
        const dataRowCount = lastRow - 1;
        const take = Math.min(need, dataRowCount);
        const startRow = lastRow - take + 1;
        const values = sheet.getRange(startRow, 1, take, AUDIT_SHEET_HEADERS.length).getValues();

        for (let i = values.length - 1; i >= 0; i--) {
          collected.push(parseSheetRowToRecord(values[i]));
        }
        if (collected.length >= limit) {
          break;
        }
      }
      return collected;
    },
  };
}

/** 從事件時間戳萃取 YYYY-MM 分組鍵 */
function resolveMonthKey(ts: string): string {
  if (typeof ts === 'string' && /^\d{4}-\d{2}/.test(ts)) {
    return ts.slice(0, 7);
  }
  return Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM');
}

/** 將無法歸檔之小檔移至 _vault/_audit-deadletter/ 死信目錄 */
function moveAuditFileToDeadletter(
  orgType: string,
  tenantId: string,
  file: GoogleAppsScript.Drive.File,
  reason: string
): void {
  const deadletterFolder = baseGetAuditDeadletterFolder(orgType, tenantId);
  if (typeof file.moveTo === 'function') {
    file.moveTo(deadletterFolder);
  }
  baseLogWarn('稽核小檔已移入死信隔離區', {
    layer: 'base',
    fileName: file.getName(),
    reason,
  });
}

/** 將單檔中毀損的 JSONL 行另存至 _vault/_audit-deadletter/ 供事後鑑識 */
function archiveMalformedAuditLines(
  orgType: string,
  tenantId: string,
  sourceFileName: string,
  malformedLines: string[]
): void {
  const deadletterFolder = baseGetAuditDeadletterFolder(orgType, tenantId);
  const stamp = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyyMMdd-HHmmss');
  deadletterFolder.createFile(
    `malformed-${stamp}-${sourceFileName}`,
    `${malformedLines.join('\n')}\n`,
    'text/plain'
  );
  baseLogWarn('稽核小檔含毀損 JSONL 行，已隔離至死信目錄', {
    layer: 'base',
    fileName: sourceFileName,
    malformedCount: malformedLines.length,
  });
}

/** 冷路徑批次歸檔：將 _audit-pending/ 小檔封口並批次寫入 Google Sheet，成功後刪除小檔，連敗或全損壞檔移入死信隔離區 */
export function baseFlushAuditLogsToSheet(
  orgType: string,
  tenantId: string,
  options?: BaseAuditFlushOptions
): BaseAuditFlushResult {
  const startTimeMs = Date.now();
  const maxDurationMs = options?.maxDurationMs ?? BASE_DEFAULTS.AUDIT_FLUSH_SOFT_LIMIT_MS;
  const maxRetries = Math.max(1, Number(options?.maxRetries ?? BASE_DEFAULTS.AUDIT_FLUSH_MAX_RETRIES));
  const sink = options?.sink ?? baseCreateGoogleSheetAuditSink();
  const cache = CacheService.getScriptCache();

  const { sealedFiles, newlySealedCount } = baseSealPendingAuditChunks(orgType, tenantId);
  let filesFlushed = 0;
  let rowsArchived = 0;
  let skippedFiles = 0;
  let malformedLines = 0;
  let deadLetteredFiles = 0;
  let stoppedByTimeLimit = false;

  for (const file of sealedFiles) {
    if (Date.now() - startTimeMs >= maxDurationMs) {
      stoppedByTimeLimit = true;
      break;
    }

    const retryKey = baseBuildCacheKey('AUTH', orgType, tenantId, `audit_retry_${file.getId()}`);
    try {
      const rawText = file.getBlob().getDataAsString('UTF-8');
      const parsed = baseParseAuditJsonlWithStats(rawText);
      const badCount = parsed.malformedLines.length;
      malformedLines += badCount;

      if (parsed.records.length === 0 && badCount > 0) {
        moveAuditFileToDeadletter(orgType, tenantId, file, `整檔無有效 JSONL 紀錄 (${badCount} 毀損行)`);
        cache.remove(retryKey);
        deadLetteredFiles += 1;
        continue;
      }

      if (parsed.records.length > 0) {
        const groupedByMonth: Record<string, BaseAuditLogRecord[]> = {};
        parsed.records.forEach((rec) => {
          const monthKey = resolveMonthKey(rec.ts);
          if (!groupedByMonth[monthKey]) {
            groupedByMonth[monthKey] = [];
          }
          groupedByMonth[monthKey].push(rec);
        });

        Object.keys(groupedByMonth)
          .sort()
          .forEach((monthKey) => {
            sink.appendBatch(orgType, tenantId, monthKey, groupedByMonth[monthKey]);
            rowsArchived += groupedByMonth[monthKey].length;
          });
      }

      if (badCount > 0) {
        archiveMalformedAuditLines(orgType, tenantId, file.getName(), parsed.malformedLines);
        deadLetteredFiles += 1;
      }

      file.setTrashed(true);
      cache.remove(retryKey);
      filesFlushed += 1;
    } catch (err: unknown) {
      skippedFiles += 1;
      const errMsg = baseFormatErrorMessage(err);
      const nextRetry = Number.parseInt(cache.get(retryKey) || '0', 10) + 1;
      if (nextRetry >= maxRetries) {
        try {
          moveAuditFileToDeadletter(orgType, tenantId, file, `連續歸檔失敗 ${nextRetry} 次: ${errMsg}`);
          cache.remove(retryKey);
          deadLetteredFiles += 1;
        } catch (dlErr: unknown) {
          baseLogWarn('移入稽核死信目錄失敗', {
            layer: 'base',
            fileName: file.getName(),
            errorMessage: baseFormatErrorMessage(dlErr),
          });
        }
      } else {
        cache.put(retryKey, String(nextRetry), BASE_DEFAULTS.CACHE_MAX_TTL_SEC);
        baseLogWarn('歸檔稽核小檔失敗', {
          layer: 'base',
          fileName: file.getName(),
          retryCount: nextRetry,
          errorMessage: errMsg,
        });
      }
    }
  }

  return {
    filesSealed: newlySealedCount,
    filesFlushed,
    rowsArchived,
    stoppedByTimeLimit,
    skippedFiles,
    malformedLines,
    deadLetteredFiles,
  };
}

/** 讀取已歸檔於 Google Sheet 之指定月份日誌（依時間倒序） */
export function baseReadArchivedAuditLogs(
  orgType: string,
  tenantId: string,
  limit = 50,
  monthKey?: string,
  sink?: BaseAuditArchiveSink
): BaseAuditLogRecord[] {
  const maxRows = Math.max(1, Math.min(200, Number(limit || 50)));
  const resolvedMonth = monthKey || Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM');
  const activeSink = sink ?? baseCreateGoogleSheetAuditSink();
  return activeSink.readRecent(orgType, tenantId, resolvedMonth, maxRows);
}

/** 統一冷熱查詢外觀（Facade）：合併 _audit-pending 熱小檔＋當月 Sheet 冷歸檔，依 eventId 去重倒序回傳 */
export function baseReadAuditLogs(
  orgType: string,
  tenantId: string,
  limit = 50,
  sink?: BaseAuditArchiveSink
): BaseAuditLogRecord[] {
  const maxRows = Math.max(1, Math.min(200, Number(limit || 50)));
  const pending = baseReadPendingAuditLogs(orgType, tenantId, maxRows);
  const seen = new Set<string>();
  const merged: BaseAuditLogRecord[] = [];

  const pushUnique = (rec: BaseAuditLogRecord): void => {
    const key = rec.eventId || `${rec.ts}|${rec.action}|${rec.actor}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(rec);
    }
  };

  pending.forEach(pushUnique);

  if (merged.length < maxRows) {
    const archived = baseReadArchivedAuditLogs(orgType, tenantId, maxRows, undefined, sink);
    archived.forEach(pushUnique);
  }

  merged.sort((a, b) => b.ts.localeCompare(a.ts));
  return merged.slice(0, maxRows);
}
