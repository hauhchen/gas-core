/**
 * @layer core
 * @responsibility Google Sheets 兩段式冪等匯入引擎（Preview 驗證與過濾 → Commit 寫入 SSOT 並登記 _vault 冪等帳本）
 * @sideEffects base/sheet-io, base/storage, base/audit-buffer, core/json-engine
 * @invariants 透過 baseReadSheetTable 讀取（零直接 SpreadsheetApp 呼叫）；冪等鍵寫入 _sheet-idempotency-ledger.json 防重複匯入
 */

import { baseAppendAuditLog } from '../base/audit-buffer';
import { BASE_ERRORS } from '../base/config';
import { baseAssertSafeFileName } from '../base/json-utils';
import { baseReadSheetTable } from '../base/sheet-io';
import { baseReadJson, baseWriteJson } from '../base/storage';
import type {
  CoreLifecycleHooks,
  CoreRequestContext,
  CoreSchemaMigrationSpec,
  CoreSheetSyncCommitResult,
  CoreSheetSyncPreviewResult,
  CoreStorageZone,
} from '../types/core';
import { GasAppError, isGasAppError } from '../types/error';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';
import { coreMutateSsot } from './json-engine';
import { coreMigrateSsotData } from './schema-migration';

interface SheetIdempotencyLedgerStore {
  keys?: Record<string, string>;
}

/** 讀取站台已匯入的冪等鍵帳本與版本時間 */
function loadSheetIdempotencyLedgerWithMeta(sitePath: string): {
  keys: Record<string, string>;
  lastUpdated: string | null;
} {
  const res = baseReadJson<SheetIdempotencyLedgerStore>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    sitePath,
    '_vault',
    CORE_DEFAULTS.SHEET_LEDGER_FILE
  );
  return {
    keys: res.ok && res.data && res.data.keys ? res.data.keys : {},
    lastUpdated: res.lastUpdated,
  };
}

/** 第一階段：讀取試算表列資料並執行兩段式預覽（檢查必填欄位並合併冪等帳本過濾重複鍵） */
export function corePreviewSheetSync(
  ctx: CoreRequestContext,
  opts: {
    spreadsheetId: string;
    sheetName: string;
    idempotencyField: string;
    requiredFields?: string[];
    existingKeys?: string[];
  }
): CoreSheetSyncPreviewResult & { validRecords: Array<Record<string, unknown>> } {
  coreAssertMinRole(ctx, 'ADMIN');

  const idempotencyField = String(opts.idempotencyField || '').trim();
  if (!idempotencyField) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'idempotencyField 為必填欄位');
  }

  let table;
  try {
    table = baseReadSheetTable(opts.spreadsheetId, opts.sheetName);
  } catch (err: unknown) {
    if (isGasAppError(err) && err.code === BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND) {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_NOT_FOUND, err.message);
    }
    throw err;
  }

  if (table.rows.length === 0) {
    return {
      sheetId: opts.spreadsheetId,
      sheetName: opts.sheetName,
      totalRows: 0,
      validRows: 0,
      skippedDuplicateRows: 0,
      invalidRows: [],
      previewSample: [],
      validRecords: [],
    };
  }

  const ledgerKeys = loadSheetIdempotencyLedgerWithMeta(ctx.sitePath).keys;
  const existingSet: Record<string, boolean> = {};
  Object.keys(ledgerKeys).forEach((k) => {
    existingSet[k] = true;
  });
  (opts.existingKeys || []).forEach((k) => {
    existingSet[String(k)] = true;
  });

  const requiredSet: Record<string, boolean> = { [idempotencyField]: true };
  (opts.requiredFields || []).forEach((field) => {
    const cleanField = String(field || '').trim();
    if (cleanField) {
      requiredSet[cleanField] = true;
    }
  });
  const required = Object.keys(requiredSet);
  const invalidRows: Array<{ rowNumber: number; reason: string }> = [];
  const validRecords: Array<Record<string, unknown>> = [];
  let skippedDuplicateRows = 0;

  for (const row of table.rows) {
    const missing = required.filter((reqField) => {
      const val = row.record[reqField];
      return val === undefined || val === null || String(val).trim() === '';
    });

    if (missing.length > 0) {
      invalidRows.push({ rowNumber: row.rowNumber, reason: `缺少必填欄位: ${missing.join(', ')}` });
      continue;
    }

    const idemKey = String(row.record[idempotencyField]).trim();
    if (existingSet[idemKey]) {
      skippedDuplicateRows += 1;
      continue;
    }

    existingSet[idemKey] = true;
    validRecords.push(row.record);
  }

  return {
    sheetId: opts.spreadsheetId,
    sheetName: opts.sheetName,
    totalRows: table.rows.length,
    validRows: validRecords.length,
    skippedDuplicateRows,
    invalidRows,
    previewSample: validRecords.slice(0, 10),
    validRecords,
  };
}

/** 第二階段：將有效列寫入目標 SSOT 檔案，並把冪等鍵登記至 _vault 帳本防止重複匯入 */
export function coreCommitSheetSync(
  ctx: CoreRequestContext,
  opts: {
    spreadsheetId: string;
    sheetName: string;
    idempotencyField: string;
    requiredFields?: string[];
    targetZone?: CoreStorageZone;
    targetFileName: string;
    mergeArrayField?: string;
  },
  hooks?: CoreLifecycleHooks,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): CoreSheetSyncCommitResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，無法執行試算表匯入');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  const preview = corePreviewSheetSync(ctx, {
    spreadsheetId: opts.spreadsheetId,
    sheetName: opts.sheetName,
    idempotencyField: opts.idempotencyField,
    requiredFields: opts.requiredFields,
  });

  const targetZone: CoreStorageZone = opts.targetZone || 'data';
  const safeTargetFile = baseAssertSafeFileName(opts.targetFileName);
  const ledgerMeta = loadSheetIdempotencyLedgerWithMeta(ctx.sitePath);
  const ledger = { ...ledgerMeta.keys };
  const nowIso = new Date().toISOString();

  if (preview.validRecords.length === 0) {
    return {
      sheetId: opts.spreadsheetId,
      sheetName: opts.sheetName,
      committedCount: 0,
      skippedDuplicateCount: preview.skippedDuplicateRows,
      totalProcessedKeys: Object.keys(ledger).length,
      lastUpdated: nowIso,
    };
  }

  const existingRes = baseReadJson<Record<string, unknown>>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    targetZone,
    safeTargetFile
  );
  let currentDoc: Record<string, unknown> = {};
  if (existingRes.ok && existingRes.data !== null) {
    const migratedExisting = coreMigrateSsotData<Record<string, unknown>>(
      `${targetZone}/${safeTargetFile}`,
      existingRes.data,
      migrationRegistry
    ).data;
    if (migratedExisting && typeof migratedExisting === 'object' && !Array.isArray(migratedExisting)) {
      currentDoc = { ...migratedExisting };
    }
  }
  const arrayField = opts.mergeArrayField || 'items';
  const currentList = Array.isArray(currentDoc[arrayField]) ? (currentDoc[arrayField] as unknown[]) : [];

  currentDoc[arrayField] = currentList.concat(preview.validRecords);
  currentDoc.updatedAt = nowIso;

  const mutateRes = coreMutateSsot(
    ctx,
    {
      zone: targetZone,
      fileName: safeTargetFile,
      payload: currentDoc,
      expectedLastUpdated: existingRes.lastUpdated,
      skipLockCheck: true,
    },
    hooks,
    migrationRegistry
  );

  preview.validRecords.forEach((rec) => {
    const key = String(rec[opts.idempotencyField]).trim();
    ledger[key] = nowIso;
  });

  const ledgerWriteRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.SHEET_LEDGER_FILE,
    { keys: ledger, updatedAt: nowIso },
    ledgerMeta.lastUpdated,
    ctx.identity ? ctx.identity.email : 'admin'
  );
  if (!ledgerWriteRes.ok) {
    const mappedCode =
      ledgerWriteRes.code === BASE_ERRORS.ERR_BASE_VERSION_CONFLICT
        ? CORE_ERRORS.ERR_CORE_SHEET_IDEMPOTENCY_CONFLICT
        : ledgerWriteRes.code;
    throw new GasAppError(mappedCode, `更新冪等鍵帳本失敗 - ${ledgerWriteRes.message}`);
  }

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'SHEET_SYNC_COMMIT',
    actor: ctx.identity ? ctx.identity.email : 'admin',
    resourceKey: `${targetZone}/${safeTargetFile}`,
    detail: {
      spreadsheetId: opts.spreadsheetId,
      sheetName: opts.sheetName,
      committedCount: preview.validRecords.length,
    },
  });

  return {
    sheetId: opts.spreadsheetId,
    sheetName: opts.sheetName,
    committedCount: preview.validRecords.length,
    skippedDuplicateCount: preview.skippedDuplicateRows,
    totalProcessedKeys: Object.keys(ledger).length,
    lastUpdated: mutateRes.lastUpdated,
  };
}
