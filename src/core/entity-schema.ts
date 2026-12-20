/**
 * @layer core
 * @responsibility 輕量單一實體 Schema 基礎驗證（Check / Assert）與 AI-Ready Context Bundle 零重複轉換器
 * @sideEffects 無（純函式，零 GAS I/O）
 * @invariants 僅處理 80% 單欄位基礎驗證（跨欄位商業規則交由下游 onBeforeValidate）；轉出 Context Bundle 僅可單向收緊脫敏、嚴禁放寬
 */

import type {
  CoreContextBundleBuildFromSchemaOptions,
  CoreContextBundleSpec,
  CoreContextFieldDef,
  CoreContextFieldRedaction,
  CoreContextFieldsBuildOptions,
  CoreEntityFieldDef,
  CoreEntitySchema,
  CoreRedactionMode,
  CoreSchemaCheckResult,
  CoreSchemaValidationIssue,
} from '../types/schema';
import { GasAppError } from '../types/error';
import { CORE_ERRORS } from './config';

export const CORE_ENTITY_SCHEMA_LIMITS = Object.freeze({
  MAX_PATTERN_CHARS_LIMIT: 160,
  MAX_ARRAY_ITEMS_LIMIT: 500,
  DEFAULT_TRUNCATE_CHARS_LIMIT: 120,
});

const REDACTION_STRENGTH: Readonly<Record<CoreRedactionMode, number>> = Object.freeze({
  truncate: 1,
  mask: 2,
  pseudonymize: 3,
  drop: 4,
});

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function readOwnNestedValue(record: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let cur: unknown = record;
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

function isValidIsoCalendarDate(raw: string): boolean {
  const match = ISO_DATE_PATTERN.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return false;
  }
  return !Number.isNaN(Date.parse(raw));
}

function checkFieldValue(field: CoreEntityFieldDef, value: unknown, issues: CoreSchemaValidationIssue[]): void {
  const isStringLikeType = field.type === 'string' || field.type === 'date' || field.type === 'enum';
  const isMissing =
    value === undefined ||
    value === null ||
    (isStringLikeType && typeof value === 'string' && value.trim() === '') ||
    (field.type === 'string[]' && Array.isArray(value) && value.length === 0);

  if (isMissing) {
    if (field.required) {
      issues.push({ field: field.key, code: 'REQUIRED', message: `欄位「${field.label}」(${field.key}) 為必填` });
    }
    return;
  }

  switch (field.type) {
    case 'string': {
      if (typeof value !== 'string') {
        issues.push({ field: field.key, code: 'TYPE', message: `欄位「${field.label}」必須為字串` });
        return;
      }
      if (field.maxLength !== undefined && value.length > field.maxLength) {
        issues.push({
          field: field.key,
          code: 'MAX_LENGTH',
          message: `欄位「${field.label}」長度不可超過 ${field.maxLength} 字元`,
        });
      }
      if (field.pattern) {
        if (field.pattern.length > CORE_ENTITY_SCHEMA_LIMITS.MAX_PATTERN_CHARS_LIMIT) {
          throw new GasAppError(
            CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
            `欄位 ${field.key} 之正則樣式長度超過安全上限 (${CORE_ENTITY_SCHEMA_LIMITS.MAX_PATTERN_CHARS_LIMIT})`
          );
        }
        let regex: RegExp;
        try {
          regex = new RegExp(field.pattern);
        } catch {
          throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, `欄位 ${field.key} 之正則樣式無效`);
        }
        if (!regex.test(value)) {
          issues.push({ field: field.key, code: 'PATTERN', message: `欄位「${field.label}」格式不符規範` });
        }
      }
      return;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ field: field.key, code: 'TYPE', message: `欄位「${field.label}」必須為有效數值` });
        return;
      }
      if (field.min !== undefined && value < field.min) {
        issues.push({ field: field.key, code: 'RANGE', message: `欄位「${field.label}」不可小於 ${field.min}` });
      }
      if (field.max !== undefined && value > field.max) {
        issues.push({ field: field.key, code: 'RANGE', message: `欄位「${field.label}」不可大於 ${field.max}` });
      }
      return;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        issues.push({ field: field.key, code: 'TYPE', message: `欄位「${field.label}」必須為布林值` });
      }
      return;
    }
    case 'date': {
      if (typeof value !== 'string' || !isValidIsoCalendarDate(value)) {
        issues.push({
          field: field.key,
          code: 'TYPE',
          message: `欄位「${field.label}」必須為合法 ISO 日期格式 (YYYY-MM-DD 或 ISO 8601)`,
        });
      }
      return;
    }
    case 'string[]': {
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        issues.push({ field: field.key, code: 'TYPE', message: `欄位「${field.label}」必須為字串陣列` });
        return;
      }
      if (value.length > CORE_ENTITY_SCHEMA_LIMITS.MAX_ARRAY_ITEMS_LIMIT) {
        issues.push({
          field: field.key,
          code: 'RANGE',
          message: `欄位「${field.label}」項目數不可超過 ${CORE_ENTITY_SCHEMA_LIMITS.MAX_ARRAY_ITEMS_LIMIT}`,
        });
      }
      if (field.maxLength !== undefined && value.some((item) => item.length > field.maxLength!)) {
        issues.push({
          field: field.key,
          code: 'MAX_LENGTH',
          message: `欄位「${field.label}」單項字串長度不可超過 ${field.maxLength} 字元`,
        });
      }
      return;
    }
    case 'enum': {
      if (typeof value !== 'string') {
        issues.push({ field: field.key, code: 'TYPE', message: `欄位「${field.label}」必須為字串列舉值` });
        return;
      }
      if (!field.enumMeanings || !Object.prototype.hasOwnProperty.call(field.enumMeanings, value)) {
        const allowed = field.enumMeanings ? Object.keys(field.enumMeanings).join(', ') : '';
        issues.push({
          field: field.key,
          code: 'ENUM',
          message: `欄位「${field.label}」包含未定義之列舉值 (${value})，允許值：${allowed}`,
        });
      }
      return;
    }
  }
}

/** 依 CoreEntitySchema 檢查單筆資料物件（回傳結構化驗證結果、不拋業務錯誤，適合批次預覽與前端檢查） */
export function coreCheckRecordBySchema(schema: CoreEntitySchema, record: unknown): CoreSchemaCheckResult {
  if (record === null || record === undefined || typeof record !== 'object' || Array.isArray(record)) {
    return {
      isValid: false,
      errors: [{ field: '$root', code: 'TYPE', message: '驗證目標必須為 JSON 物件' }],
    };
  }
  const errors: CoreSchemaValidationIssue[] = [];
  const obj = record as Record<string, unknown>;
  for (const field of schema.fields) {
    const val = readOwnNestedValue(obj, field.key);
    checkFieldValue(field, val, errors);
  }
  return {
    isValid: errors.length === 0,
    errors,
  };
}

/** 依 CoreEntitySchema 強制斷言單筆資料物件（不通過直接拋出 ERR_CORE_INVALID_REQUEST，適合寫入 onBeforeValidate） */
export function coreAssertRecordBySchema(schema: CoreEntitySchema, record: unknown): void {
  const res = coreCheckRecordBySchema(schema, record);
  if (!res.isValid) {
    const summary = res.errors
      .slice(0, 5)
      .map((e) => e.message)
      .join('；');
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `[${schema.entityId}] 資料驗證失敗：${summary}`,
      { entityId: schema.entityId, errors: res.errors }
    );
  }
}

function assertValidRedactionMode(fieldKey: string, redaction: CoreContextFieldRedaction): void {
  if (!redaction || !Object.prototype.hasOwnProperty.call(REDACTION_STRENGTH, redaction.mode)) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `欄位 ${fieldKey} 包含無效之脫敏模式 (${String(redaction && redaction.mode)})`
    );
  }
}

function resolveStrictRedaction(
  fieldKey: string,
  base?: CoreContextFieldRedaction,
  override?: CoreContextFieldRedaction
): CoreContextFieldRedaction | undefined {
  if (base) {
    assertValidRedactionMode(fieldKey, base);
  }
  if (!override) return base;
  assertValidRedactionMode(fieldKey, override);
  if (!base) return override;
  if (REDACTION_STRENGTH[override.mode] < REDACTION_STRENGTH[base.mode]) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `欄位 ${fieldKey} 不可將預設脫敏等級 (${base.mode}) 放寬為 (${override.mode})`
    );
  }
  if (base.mode === 'truncate' && override.mode === 'truncate') {
    const baseLimit = base.maxChars ?? CORE_ENTITY_SCHEMA_LIMITS.DEFAULT_TRUNCATE_CHARS_LIMIT;
    const overrideLimit = override.maxChars ?? CORE_ENTITY_SCHEMA_LIMITS.DEFAULT_TRUNCATE_CHARS_LIMIT;
    if (overrideLimit > baseLimit) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
        `欄位 ${fieldKey} 不可將 truncate 截斷上限 (${baseLimit}) 放寬為 (${overrideLimit})`
      );
    }
  }
  return override;
}

/** 由 CoreEntitySchema 無重複產出 AI-Ready Context Bundle 欄位定義（支援排除與單向收緊脫敏，嚴禁放寬） */
export function coreBuildContextFieldsFromSchema(
  schema: CoreEntitySchema,
  options?: CoreContextFieldsBuildOptions
): CoreContextFieldDef[] {
  const excludeSet = new Set((options?.excludeFields || []).map((k) => String(k || '').trim()));
  const extraRedactions = options?.extraRedactions || {};
  const result: CoreContextFieldDef[] = [];

  for (const f of schema.fields) {
    if (excludeSet.has(f.key)) {
      continue;
    }
    const override = Object.prototype.hasOwnProperty.call(extraRedactions, f.key)
      ? extraRedactions[f.key]
      : undefined;
    const redaction = resolveStrictRedaction(f.key, f.redaction, override);
    result.push({
      key: f.key,
      label: f.label,
      type: f.type,
      description: f.description,
      ...(f.enumMeanings ? { enumMeanings: { ...f.enumMeanings } } : {}),
      ...(redaction ? { redaction: { ...redaction } } : {}),
    });
  }
  return result;
}

/** 一行由 CoreEntitySchema 建構完整 CoreContextBundleSpec，直接接入 createGasApp({ contextBundles }) */
export function coreBuildContextBundleSpecFromSchema(
  schema: CoreEntitySchema,
  options: CoreContextBundleBuildFromSchemaOptions
): CoreContextBundleSpec {
  const fields = coreBuildContextFieldsFromSchema(schema, options);
  const businessRules = options.extraBusinessRules
    ? [...schema.businessRules, ...options.extraBusinessRules]
    : [...schema.businessRules];

  return {
    bundleId: options.bundleId,
    title: options.title || schema.title,
    specVersion: schema.specVersion,
    ...(options.minRole ? { minRole: options.minRole } : {}),
    ...(options.maxRecords !== undefined ? { maxRecords: options.maxRecords } : {}),
    businessRules,
    fields,
    ...(options.suggestedPrompts || schema.suggestedPrompts
      ? { suggestedPrompts: options.suggestedPrompts || schema.suggestedPrompts }
      : {}),
    loadRecords: options.loadRecords,
  };
}
