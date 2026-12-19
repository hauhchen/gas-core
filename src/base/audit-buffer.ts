/**
 * @layer base
 * @responsibility 熱路徑（Hot Path）稽核日誌小檔緩衝引擎：64KB 輪轉小檔寫入、鎖忙 overflow 優雅降級與兩段式封口
 * @sideEffects DriveApp (via drive-fs), LockService, Utilities, Logger
 * @invariants 平時寫入嚴禁觸碰 SpreadsheetApp；單一緩衝檔不超過 64KB；鎖忙時降級獨立微檔確保零阻塞零遺失
 */

import type { BaseAuditJsonlParseResult, BaseAuditLogRecord } from '../types/base';
import { BASE_DEFAULTS, baseFormatErrorMessage } from './config';
import { baseGetVaultSubfolder } from './drive-fs';
import { baseLogWarn } from './logger';

const PENDING_FILE_PREFIX = 'audit-pending-';
const OVERFLOW_FILE_PREFIX = 'audit-overflow-';
const FLUSHING_SUFFIX = '.flushing.jsonl';

/** 取得 _vault/_audit-pending/ 緩衝目錄 */
export function baseGetAuditPendingFolder(orgType: string, tenantId: string): GoogleAppsScript.Drive.Folder {
  return baseGetVaultSubfolder(orgType, tenantId, BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR);
}

/** 取得 _vault/_audit-deadletter/ 死信隔離目錄 */
export function baseGetAuditDeadletterFolder(orgType: string, tenantId: string): GoogleAppsScript.Drive.Folder {
  return baseGetVaultSubfolder(orgType, tenantId, BASE_DEFAULTS.VAULT_AUDIT_DEADLETTER_DIR);
}

/** 將任意事件物件正規化為結構化 BaseAuditLogRecord */
function buildAuditRecord(
  orgType: string,
  tenantId: string,
  eventObj: Record<string, unknown>
): BaseAuditLogRecord {
  const { action, actor, resourceKey, detail, eventId, ts, ...extra } = eventObj;
  const mergedDetail: Record<string, unknown> = {
    ...(detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : {}),
    ...extra,
  };

  return {
    eventId: typeof eventId === 'string' && eventId ? eventId : Utilities.getUuid(),
    ts: typeof ts === 'string' && ts ? ts : new Date().toISOString(),
    orgType,
    tenantId,
    action: String(action || 'UNKNOWN_ACTION'),
    actor: String(actor || 'system'),
    resourceKey: resourceKey !== undefined && resourceKey !== null ? String(resourceKey) : undefined,
    detail: Object.keys(mergedDetail).length > 0 ? mergedDetail : undefined,
  };
}

/** 於緩衝目錄中尋找當前小時內尚未達 64KB 上限之可追加小檔 */
function findWritableChunkFile(
  pendingFolder: GoogleAppsScript.Drive.Folder,
  hourPrefix: string
): { writable: GoogleAppsScript.Drive.File | null; nextSeq: number } {
  const iter = pendingFolder.getFiles();
  const candidates: Array<{ file: GoogleAppsScript.Drive.File; seq: number }> = [];

  while (iter.hasNext()) {
    const file = iter.next();
    if (file.isTrashed()) {
      continue;
    }
    const name = file.getName();
    if (!name.startsWith(hourPrefix) || name.endsWith(FLUSHING_SUFFIX) || !name.endsWith('.jsonl')) {
      continue;
    }
    const seqStr = name.slice(hourPrefix.length, -'.jsonl'.length);
    const seq = Number.parseInt(seqStr, 10);
    if (!Number.isNaN(seq)) {
      candidates.push({ file, seq });
    }
  }

  if (candidates.length === 0) {
    return { writable: null, nextSeq: 1 };
  }

  candidates.sort((a, b) => b.seq - a.seq);
  const latest = candidates[0];
  if (latest.file.getSize() < BASE_DEFAULTS.AUDIT_CHUNK_MAX_BYTES) {
    return { writable: latest.file, nextSeq: latest.seq };
  }
  return { writable: null, nextSeq: latest.seq + 1 };
}

/** 熱路徑追加稽核日誌至 _vault/_audit-pending/ 64KB 輪轉小檔（鎖忙自動降級獨立微檔） */
export function baseAppendAuditLog(
  orgType: string,
  tenantId: string,
  eventObj: Record<string, unknown>
): BaseAuditLogRecord | null {
  const record = buildAuditRecord(orgType, tenantId, eventObj);
  const line = `${JSON.stringify(record)}\n`;
  const scriptLock = LockService.getScriptLock();
  const hasLock = scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS);

  try {
    const pendingFolder = baseGetAuditPendingFolder(orgType, tenantId);
    const stamp = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyyMMdd-HH');

    if (!hasLock) {
      // 優雅降級：高併發鎖忙時直接建立獨立微檔，零阻塞且不遺失事件
      const overflowName = `${OVERFLOW_FILE_PREFIX}${stamp}-${Utilities.getUuid().slice(0, 8)}.jsonl`;
      pendingFolder.createFile(overflowName, line, 'text/plain');
      return record;
    }

    const hourPrefix = `${PENDING_FILE_PREFIX}${stamp}-`;
    const { writable, nextSeq } = findWritableChunkFile(pendingFolder, hourPrefix);

    if (writable) {
      const oldText = writable.getBlob().getDataAsString('UTF-8');
      writable.setContent(oldText + line);
    } else {
      const paddedSeq = String(nextSeq).padStart(3, '0');
      pendingFolder.createFile(`${hourPrefix}${paddedSeq}.jsonl`, line, 'text/plain');
    }
    return record;
  } catch (err: unknown) {
    baseLogWarn('寫入熱緩衝稽核日誌失敗', { layer: 'base', errorMessage: baseFormatErrorMessage(err) });
    return null;
  } finally {
    if (hasLock) {
      scriptLock.releaseLock();
    }
  }
}

/** 兩段式封口：於短 ScriptLock 內將所有待歸檔小檔改名為 *.flushing.jsonl，並連同先前殘留的 flushing 檔一併回傳 */
export function baseSealPendingAuditChunks(
  orgType: string,
  tenantId: string
): { sealedFiles: GoogleAppsScript.Drive.File[]; newlySealedCount: number } {
  const pendingFolder = baseGetAuditPendingFolder(orgType, tenantId);
  const scriptLock = LockService.getScriptLock();
  const hasLock = scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_SHORT_MS);
  const sealedFiles: GoogleAppsScript.Drive.File[] = [];
  let newlySealedCount = 0;

  try {
    const iter = pendingFolder.getFiles();
    while (iter.hasNext()) {
      const file = iter.next();
      if (file.isTrashed()) {
        continue;
      }
      const name = file.getName();
      if (!name.endsWith('.jsonl')) {
        continue;
      }

      if (name.endsWith(FLUSHING_SUFFIX)) {
        sealedFiles.push(file);
        continue;
      }

      if (hasLock && (name.startsWith(PENDING_FILE_PREFIX) || name.startsWith(OVERFLOW_FILE_PREFIX))) {
        const nextName = `${name.slice(0, -'.jsonl'.length)}${FLUSHING_SUFFIX}`;
        file.setName(nextName);
        sealedFiles.push(file);
        newlySealedCount += 1;
      }
    }
  } finally {
    if (hasLock) {
      scriptLock.releaseLock();
    }
  }

  sealedFiles.sort((a, b) => a.getLastUpdated().getTime() - b.getLastUpdated().getTime());
  return { sealedFiles, newlySealedCount };
}

/** 解析單一 JSONL 文字並同時回報毀損行清單（供冷歸檔死信隔離與告警使用） */
export function baseParseAuditJsonlWithStats(rawText: string): BaseAuditJsonlParseResult {
  const records: BaseAuditLogRecord[] = [];
  const malformedLines: string[] = [];
  const lines = String(rawText || '').split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        records.push(parsed as BaseAuditLogRecord);
      } else {
        malformedLines.push(trimmed);
      }
    } catch {
      malformedLines.push(trimmed);
    }
  }
  return { records, malformedLines };
}

/** 解析單一 JSONL 文字為 BaseAuditLogRecord 陣列 */
export function baseParseAuditJsonlLines(rawText: string): BaseAuditLogRecord[] {
  return baseParseAuditJsonlWithStats(rawText).records;
}

/** 讀取 _audit-pending/ 內尚未歸檔的最新日誌（依時間倒序） */
export function baseReadPendingAuditLogs(
  orgType: string,
  tenantId: string,
  limit = 50
): BaseAuditLogRecord[] {
  const maxRows = Math.max(1, Math.min(200, Number(limit || 50)));
  const pendingFolder = baseGetAuditPendingFolder(orgType, tenantId);
  const iter = pendingFolder.getFiles();
  const files: GoogleAppsScript.Drive.File[] = [];

  while (iter.hasNext()) {
    const file = iter.next();
    if (!file.isTrashed() && file.getName().endsWith('.jsonl')) {
      files.push(file);
    }
  }

  files.sort((a, b) => b.getLastUpdated().getTime() - a.getLastUpdated().getTime());

  const collected: BaseAuditLogRecord[] = [];
  for (const file of files) {
    const rows = baseParseAuditJsonlLines(file.getBlob().getDataAsString('UTF-8')).reverse();
    for (const row of rows) {
      collected.push(row);
      if (collected.length >= maxRows) {
        return collected;
      }
    }
  }
  return collected;
}
