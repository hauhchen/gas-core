/**
 * @layer base
 * @responsibility 純記憶體 JSON 資料處理、檔名安全檢核、脫敏遮罩、多語系投影與 Sheet 防公式注入工具
 * @sideEffects 無（嚴格純函式，禁止呼叫任何 GAS 外部服務或 I/O）
 * @invariants 絕不修改輸入物件；任何含路徑穿越之檔名必拋出 GasAppError；Sheet 單元格消毒必攔截公式前導字元
 */

import type { BaseCryptoEnvelope } from '../types/base';
import { GasAppError } from '../types/error';
import { BASE_ERRORS } from './config';

const SHEET_FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

/** 驗證相對檔名安全性（禁止空值、路徑穿越與斜線） */
export function baseAssertSafeFileName(fileName: string): string {
  const clean = String(fileName || '').trim();
  if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, `檔名不合法 (${clean})`);
  }
  return clean;
}

/** 純 JSON 深拷貝（避免就地修改快取或外部輸入物件） */
export function baseDeepCloneJson<T>(obj: T): T {
  if (obj === null || obj === undefined || typeof obj !== 'object') {
    return obj;
  }
  return JSON.parse(JSON.stringify(obj)) as T;
}

/** 計算兩個 JSON 物件的頂層欄位級差異（Diff） */
export function baseComputeJsonDiff(
  oldObj: Record<string, unknown> | null | undefined,
  newObj: Record<string, unknown> | null | undefined
): Record<string, { before: unknown; after: unknown }> {
  const diff: Record<string, { before: unknown; after: unknown }> = {};
  const left = oldObj || {};
  const right = newObj || {};
  const allKeys = Object.keys({ ...left, ...right });

  allKeys.forEach((key) => {
    const oldVal = left[key];
    const newVal = right[key];
    if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
      diff[key] = { before: oldVal, after: newVal };
    }
  });

  return diff;
}

/** 遞迴處理多語系欄位投影（支援 key--zh-TW / key--en 變體自動扁平化覆寫） */
export function baseProjectJsonLang(data: unknown, lang: string, defaultLang = 'zh-TW'): unknown {
  if (!data || typeof data !== 'object') {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map((item) => baseProjectJsonLang(item, lang, defaultLang));
  }

  const record = data as Record<string, unknown>;
  const targetSuffix = `--${lang || defaultLang}`;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(record);

  keys.forEach((k) => {
    if (!k.includes('--')) {
      out[k] = baseProjectJsonLang(record[k], lang, defaultLang);
    }
  });

  keys.forEach((k) => {
    if (k.endsWith(targetSuffix)) {
      const baseKey = k.slice(0, -targetSuffix.length);
      out[baseKey] = baseProjectJsonLang(record[k], lang, defaultLang);
    }
  });

  return out;
}

/** 敏感字串脫敏遮罩（保留前 2 碼與末 1 碼，供稽核與匯出共用） */
export function baseMaskSensitiveString(rawValue: unknown): string {
  const raw = String(rawValue ?? '');
  if (!raw) {
    return '';
  }
  if (raw.length <= 2) {
    return '***';
  }
  return `${raw.slice(0, 2)}***${raw.slice(-1)}`;
}

/** 消毒寫入 Google Sheets 之單元格值（防止 = + - @ 等公式注入攻擊） */
export function baseSanitizeSheetCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  if (SHEET_FORMULA_PREFIX_REGEX.test(str)) {
    return `'${str}`;
  }
  return str;
}

/** 型別守衛：辨識未知物件是否為標準自我描述加密信封 */
export function baseIsCryptoEnvelope(value: unknown): value is BaseCryptoEnvelope {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.ciphertext === 'string' &&
    typeof candidate.iv === 'string' &&
    typeof candidate.mac === 'string'
  );
}
