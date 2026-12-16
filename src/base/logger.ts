/**
 * @layer base
 * @responsibility 結構化 JSON 運行與除錯日誌（輸出至 GAS Cloud Logging / Logger，自動遞迴遮罩敏感鍵名）
 * @sideEffects console / Logger（零 Drive 與 Cache 寫入）
 * @invariants 任何鍵名含 token/password/secret/otp/recovery/masterkey/authorization 之欄位必須輸出為 [REDACTED]
 */

import type { BaseLogLevel, BaseLogMeta } from '../types/base';
import { isGasAppError } from '../types/error';
import { baseFormatErrorMessage } from './config';

const SENSITIVE_KEY_PATTERN = /(token|password|passwd|secret|otp|recovery|masterkey|authorization|privatekey|apikey)/i;
const MAX_REDACT_DEPTH = 6;

/** 遞迴遮罩物件中任何敏感鍵名的值（防除錯日誌誤洩憑證） */
export function baseRedactSensitiveObject(value: unknown, depth = 0): unknown {
  if (depth > MAX_REDACT_DEPTH) {
    return '[MAX_DEPTH]';
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => baseRedactSensitiveObject(item, depth + 1));
  }

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  Object.keys(record).forEach((key) => {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = baseRedactSensitiveObject(record[key], depth + 1);
    }
  });
  return out;
}

/** 寫出單行結構化 JSON 日誌 */
function writeStructuredLog(level: BaseLogLevel, message: string, meta?: BaseLogMeta): void {
  const safeMeta = meta ? (baseRedactSensitiveObject(meta) as BaseLogMeta) : undefined;
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    message,
  };
  if (safeMeta && Object.keys(safeMeta).length > 0) {
    entry.meta = safeMeta;
  }
  const line = JSON.stringify(entry);

  if (typeof Logger !== 'undefined' && typeof Logger.log === 'function') {
    Logger.log(line);
    return;
  }
  if (level === 'ERROR' && typeof console !== 'undefined' && typeof console.error === 'function') {
    console.error(line);
  } else if (level === 'WARN' && typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn(line);
  } else if (typeof console !== 'undefined' && typeof console.log === 'function') {
    console.log(line);
  }
}

/** 輸出 INFO 級別結構化運行日誌 */
export function baseLogInfo(message: string, meta?: BaseLogMeta): void {
  writeStructuredLog('INFO', message, meta);
}

/** 輸出 WARN 級別結構化運行日誌 */
export function baseLogWarn(message: string, meta?: BaseLogMeta): void {
  writeStructuredLog('WARN', message, meta);
}

/** 輸出 ERROR 級別結構化運行日誌（自動萃取 GasAppError 錯誤碼與例外訊息） */
export function baseLogError(message: string, err?: unknown, meta?: BaseLogMeta): void {
  const errMeta: BaseLogMeta = {
    ...(meta || {}),
  };
  if (err !== undefined) {
    if (isGasAppError(err)) {
      errMeta.code = err.code;
    }
    errMeta.errorMessage = baseFormatErrorMessage(err);
  }
  writeStructuredLog('ERROR', message, errMeta);
}
