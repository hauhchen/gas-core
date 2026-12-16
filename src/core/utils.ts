/**
 * @layer core
 * @responsibility Tier 2 核心引擎專用無狀態純函式工具（路徑正規化、結構化錯誤解析、操作者萃取）
 * @sideEffects 無（嚴格純函式，禁止呼叫任何 GAS I/O 服務）
 * @invariants 同時支援 GasAppError 與向下相容舊式 "ERR_*: message" 字串解析；不修改輸入物件
 */

import { baseFormatErrorMessage } from '../base/config';
import type { CoreRequestContext } from '../types/core';
import { isGasAppError } from '../types/error';
import { CORE_DEFAULTS } from './config';

/** 正規化站台路徑（移除前後斜線與非法字元，空值退回 'default'） */
export function coreNormalizeSitePath(rawSitePath?: string): string {
  const cleaned = String(rawSitePath || '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .toLowerCase()
    .trim();
  return cleaned || CORE_DEFAULTS.DEFAULT_SITE_PATH;
}

/** 解析 GasAppError 或舊式 "ERR_*: message" 例外，區分已知業務錯誤碼與未預期例外 */
export function coreParseErrorCodeAndMessage(
  err: unknown,
  fallbackCode: string
): { code: string; message: string; isKnownErrCode: boolean; rawMessage: string } {
  if (isGasAppError(err)) {
    const isKnown = err.code.startsWith('ERR_');
    return {
      code: isKnown ? err.code : fallbackCode,
      message: err.message,
      isKnownErrCode: isKnown,
      rawMessage: `${err.code}: ${err.message}`,
    };
  }

  const rawMessage = baseFormatErrorMessage(err);
  const colonIdx = rawMessage.indexOf(':');
  const candidateCode = colonIdx > 0 ? rawMessage.slice(0, colonIdx).trim() : '';
  const isKnownErrCode = candidateCode.startsWith('ERR_');

  return {
    code: isKnownErrCode ? candidateCode : fallbackCode,
    message: isKnownErrCode ? rawMessage.slice(colonIdx + 1).trim() : rawMessage,
    isKnownErrCode,
    rawMessage,
  };
}

/** 從請求上下文安全萃取操作者信箱與設備識別碼 */
export function coreGetActorInfo(
  ctx: CoreRequestContext,
  fallbackActor = ''
): { email: string; deviceId: string } {
  return {
    email: ctx.identity ? ctx.identity.email : fallbackActor,
    deviceId: ctx.identity ? ctx.identity.deviceId : '',
  };
}
