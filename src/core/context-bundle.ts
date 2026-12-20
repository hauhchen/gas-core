/**
 * @layer core
 * @responsibility AI-Ready Context Bundle（脫敏自帶語境包）註冊表、白名單投影、單向收緊脫敏、無狀態確定性分塊與 WAL 稽核編排
 * @sideEffects base/audit-buffer（寫入 EXPORT_CONTEXT_BUNDLE 稽核紀錄），零直接 GAS I/O
 * @invariants 採白名單投影（未宣告欄位一律丟棄）；前端僅可收緊不可放寬脫敏規則；單次必寫入 WAL 稽核
 */

import { baseAppendAuditLog } from '../base/audit-buffer';
import { baseHashSha256Hex } from '../base/crypto';
import { baseMaskSensitiveString } from '../base/json-utils';
import type { CoreRequestContext } from '../types/core';
import type {
  CoreContextBundleFormat,
  CoreContextBundleRequest,
  CoreContextBundleResult,
  CoreContextBundleSpec,
  CoreContextBundleSummary,
  CoreContextFieldDef,
  CoreContextFieldRedaction,
  CoreRedactionMode,
} from '../types/schema';
import { GasAppError } from '../types/error';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS, CORE_ROLE_LEVELS } from './config';
import {
  CORE_CONTEXT_BUNDLE_RENDERERS,
  coreEstimateContextTokens,
} from './context-bundle-renderers';

export { CORE_CONTEXT_BUNDLE_RENDERERS, coreEstimateContextTokens };

export const CORE_CONTEXT_BUNDLE_LIMITS = Object.freeze({
  DEFAULT_MAX_RECORDS_LIMIT: 500,
  HARD_MAX_RECORDS_LIMIT: 2000,
  DEFAULT_CHUNK_CHARS_LIMIT: 60000,
  MIN_CHUNK_CHARS_LIMIT: 2000,
  HARD_MAX_CHUNK_CHARS_LIMIT: 300000,
  DEFAULT_TRUNCATE_CHARS_LIMIT: 120,
});

/** 建立唯讀 Context Bundle 註冊表（檢核 bundleId 非空與唯一性） */
export function coreCreateContextBundleRegistry(
  specs?: ReadonlyArray<CoreContextBundleSpec>
): Readonly<Record<string, CoreContextBundleSpec>> {
  const registry: Record<string, CoreContextBundleSpec> = {};
  (specs || []).forEach((spec) => {
    const id = String(spec && spec.bundleId ? spec.bundleId : '').trim();
    if (!id || Object.prototype.hasOwnProperty.call(registry, id)) {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, `重複或無效之 Context Bundle 識別碼 (${id})`);
    }
    registry[id] = spec;
  });
  return Object.freeze(registry);
}

function readNestedValue(obj: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(cur, part)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function formatRawScalar(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value.map((v) => String(v ?? '')).join('|');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

function assertValidRequestInputs(req: CoreContextBundleRequest): {
  format: CoreContextBundleFormat;
  filter: Record<string, unknown>;
  extraDropSet: Set<string>;
  extraMaskSet: Set<string>;
  maxChunkChars: number;
} {
  if (req.format !== undefined && req.format !== 'ai-md' && req.format !== 'ai-json') {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `不支援的 Context Bundle 格式 (${String(req.format)})，僅支援 ai-md 或 ai-json`
    );
  }
  const format: CoreContextBundleFormat = req.format || 'ai-md';

  let filter: Record<string, unknown> = {};
  if (req.filter !== undefined) {
    if (req.filter === null || typeof req.filter !== 'object' || Array.isArray(req.filter)) {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'filter 參數必須為物件格式');
    }
    filter = req.filter;
  }

  if (req.extraDropFields !== undefined && !Array.isArray(req.extraDropFields)) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'extraDropFields 必須為字串陣列');
  }
  if (req.extraMaskFields !== undefined && !Array.isArray(req.extraMaskFields)) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'extraMaskFields 必須為字串陣列');
  }

  let maxChunkChars: number = CORE_CONTEXT_BUNDLE_LIMITS.DEFAULT_CHUNK_CHARS_LIMIT;
  if (req.maxCharsPerChunk !== undefined) {
    const raw = req.maxCharsPerChunk as unknown;
    const parsed = typeof raw === 'boolean' || raw === null || String(raw).trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
        `無效的 maxCharsPerChunk (${String(req.maxCharsPerChunk)})，必須為正數`
      );
    }
    maxChunkChars = Math.min(
      Math.max(Math.floor(parsed), CORE_CONTEXT_BUNDLE_LIMITS.MIN_CHUNK_CHARS_LIMIT),
      CORE_CONTEXT_BUNDLE_LIMITS.HARD_MAX_CHUNK_CHARS_LIMIT
    );
  }

  return {
    format,
    filter,
    extraDropSet: new Set((req.extraDropFields || []).map((f) => String(f || '').trim())),
    extraMaskSet: new Set((req.extraMaskFields || []).map((f) => String(f || '').trim())),
    maxChunkChars,
  };
}

/** 列出呼叫者角色有權存取之 Context Bundle 摘要清單 */
export function coreListContextBundles(
  ctx: CoreRequestContext,
  registry: Readonly<Record<string, CoreContextBundleSpec>>
): CoreContextBundleSummary[] {
  coreAssertMinRole(ctx, 'EDITOR');
  const callerLevel = CORE_ROLE_LEVELS[ctx.role];

  return Object.keys(registry)
    .map((id) => registry[id])
    .filter((spec) => {
      const minRole = spec.minRole || 'ADMIN';
      return callerLevel >= CORE_ROLE_LEVELS[minRole];
    })
    .map((spec) => ({
      bundleId: spec.bundleId,
      title: spec.title,
      specVersion: spec.specVersion,
      minRole: spec.minRole || 'ADMIN',
      fieldCount: spec.fields.length,
      maxRecords: Math.min(
        spec.maxRecords || CORE_CONTEXT_BUNDLE_LIMITS.DEFAULT_MAX_RECORDS_LIMIT,
        CORE_CONTEXT_BUNDLE_LIMITS.HARD_MAX_RECORDS_LIMIT
      ),
      defaultRedactions: spec.fields
        .filter((f) => Boolean(f.redaction))
        .map((f) => ({ field: f.key, mode: f.redaction!.mode })),
    }));
}

/** 產出脫敏且自帶 Schema／規則語境之 AI-Ready Context Bundle（支援無狀態確定性分塊與 WAL 稽核） */
export function coreExportContextBundle(
  ctx: CoreRequestContext,
  registry: Readonly<Record<string, CoreContextBundleSpec>>,
  req: CoreContextBundleRequest
): CoreContextBundleResult {
  const bundleId = String(req.bundleId || '').trim();
  const spec = registry[bundleId];
  if (!spec) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, `找不到已註冊之 Context Bundle (${bundleId})`);
  }
  const requiredRole = spec.minRole || 'ADMIN';
  coreAssertMinRole(ctx, requiredRole);

  const { format, filter, extraDropSet, extraMaskSet, maxChunkChars } = assertValidRequestInputs(req);

  const loaded = spec.loadRecords(ctx, filter);
  const rawRecords = Array.isArray(loaded.records) ? loaded.records : [];
  const maxRecords = Math.min(
    spec.maxRecords || CORE_CONTEXT_BUNDLE_LIMITS.DEFAULT_MAX_RECORDS_LIMIT,
    CORE_CONTEXT_BUNDLE_LIMITS.HARD_MAX_RECORDS_LIMIT
  );
  if (rawRecords.length > maxRecords) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `匯出筆數 (${rawRecords.length}) 超過上限 (${maxRecords})，請縮小 filter 查詢區間`
    );
  }

  // 單向收緊脫敏策略：前端只可額外 drop / mask，絕不可解除後端既有脫敏規則
  const appliedRedactions: Array<{ field: string; mode: CoreRedactionMode }> = [];
  const effectiveFields: Array<{ def: CoreContextFieldDef; redaction?: CoreContextFieldRedaction }> = [];

  for (const def of spec.fields) {
    const baseMode = def.redaction?.mode;
    if (baseMode === 'drop' || extraDropSet.has(def.key)) {
      appliedRedactions.push({ field: def.key, mode: 'drop' });
      continue;
    }
    let effRedaction = def.redaction;
    if (!effRedaction && extraMaskSet.has(def.key)) {
      effRedaction = { mode: 'mask' };
    } else if (effRedaction?.mode === 'truncate' && extraMaskSet.has(def.key)) {
      effRedaction = { mode: 'mask' };
    }
    if (effRedaction) {
      appliedRedactions.push({ field: def.key, mode: effRedaction.mode });
    }
    effectiveFields.push({ def: { ...def, ...(effRedaction ? { redaction: effRedaction } : {}) }, redaction: effRedaction });
  }

  // 執行白名單投影與同批次穩定假名化（使用 Map 避免 Object.prototype 鍵名碰撞）
  const pseudoMaps = new Map<string, Map<string, string>>();
  const columns = effectiveFields.map((e) => e.def.key);

  const allRows: string[][] = rawRecords.map((rec) =>
    effectiveFields.map(({ def, redaction }) => {
      const rawVal = readNestedValue(rec || {}, def.key);
      const rawStr = formatRawScalar(rawVal);
      if (!rawStr) return '';
      if (!redaction) return rawStr;
      if (redaction.mode === 'mask') {
        return baseMaskSensitiveString(rawStr);
      }
      if (redaction.mode === 'truncate') {
        const limit = redaction.maxChars || CORE_CONTEXT_BUNDLE_LIMITS.DEFAULT_TRUNCATE_CHARS_LIMIT;
        return rawStr.length > limit ? `${rawStr.slice(0, limit)}…` : rawStr;
      }
      if (redaction.mode === 'pseudonymize') {
        const prefix = (redaction.prefix || 'P').trim();
        let fieldMap = pseudoMaps.get(def.key);
        if (!fieldMap) {
          fieldMap = new Map<string, string>();
          pseudoMaps.set(def.key, fieldMap);
        }
        let alias = fieldMap.get(rawStr);
        if (!alias) {
          alias = `${prefix}-${String(fieldMap.size + 1).padStart(2, '0')}`;
          fieldMap.set(rawStr, alias);
        }
        return alias;
      }
      return '';
    })
  );

  // 無狀態確定性分塊：依每列字元估算切塊，確保單塊絕不超出 maxChunkChars 預算
  const dataBudgetChars = Math.max(500, Math.floor(maxChunkChars * 0.8));
  const chunks: Array<{ startIdx: number; rows: string[][] }> = [];
  let curRows: string[][] = [];
  let curStart = 0;
  let curChars = 0;

  for (let i = 0; i < allRows.length; i += 1) {
    const rowLen = allRows[i].reduce((sum, cell) => sum + cell.length + 3, 2);
    if (curRows.length > 0 && curChars + rowLen > dataBudgetChars) {
      chunks.push({ startIdx: curStart, rows: curRows });
      curStart = i;
      curRows = [];
      curChars = 0;
    }
    curRows.push(allRows[i]);
    curChars += rowLen;
  }
  if (curRows.length > 0 || chunks.length === 0) {
    chunks.push({ startIdx: curStart, rows: curRows });
  }

  const totalChunks = chunks.length;
  const chunkIndex = req.chunkIndex !== undefined ? Number(req.chunkIndex) : 1;
  if (!Number.isInteger(chunkIndex) || chunkIndex < 1 || chunkIndex > totalChunks) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `無效的 chunkIndex (${String(req.chunkIndex)})，有效範圍為 1~${totalChunks}`
    );
  }

  const chosen = chunks[chunkIndex - 1];
  const filterSummary = loaded.appliedFilterSummary || filter;
  const digestSeed = JSON.stringify({
    bundleId,
    specVersion: spec.specVersion,
    dataVersion: loaded.dataVersion || 'unknown',
    filterSummary,
    columns,
    appliedRedactions,
    allRows,
  });
  const bundleDigest = `sha256:${baseHashSha256Hex(digestSeed).slice(0, 16)}`;

  const content = CORE_CONTEXT_BUNDLE_RENDERERS[format]({
    spec,
    exportedAt: new Date().toISOString(),
    dataVersion: loaded.dataVersion || 'unknown',
    filterSummary,
    activeFields: effectiveFields.map((e) => e.def),
    appliedRedactions,
    columns,
    chunkRows: chosen.rows,
    chunkIndex,
    totalChunks,
    totalRecords: allRows.length,
    startRecordNum: chosen.rows.length > 0 ? chosen.startIdx + 1 : 0,
    endRecordNum: chosen.startIdx + chosen.rows.length,
    bundleDigest,
  });

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'EXPORT_CONTEXT_BUNDLE',
    actor: ctx.identity ? ctx.identity.email : 'system',
    resourceKey: `export/${bundleId}`,
    format,
    chunkIndex,
    totalChunks,
    recordCount: chosen.rows.length,
    bundleDigest,
  });

  return {
    bundleId,
    format,
    bundleDigest,
    chunkIndex,
    totalChunks,
    hasMore: chunkIndex < totalChunks,
    totalRecords: allRows.length,
    chunkRecordCount: chosen.rows.length,
    estimatedTokens: coreEstimateContextTokens(content),
    appliedRedactions,
    content,
  };
}
