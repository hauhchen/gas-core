/**
 * @layer admin-pipeline
 * @responsibility 依標準化 ApiResponse.error.code 決定統一前端錯誤處置指令（登入導向、2FA 引導、唯讀切換、離線草稿保留）
 * @sideEffects 無（純函式，零 DOM、零 I/O）
 * @invariants 發生 LOCK_CONFLICT 或 OFFLINE 時必設 preserveDraft=true，絕不清空未儲存草稿
 */

import type { ApiResponse, ToastLevel } from '../types';

export type ErrorDirectiveAction =
  | 'NONE'
  | 'REDIRECT_LOGIN'
  | 'PROMPT_2FA'
  | 'SHOW_FORBIDDEN'
  | 'ENTER_READ_ONLY'
  | 'KEEP_CONFLICT_DRAFT'
  | 'NOTIFY_OFFLINE'
  | 'NOTIFY_ERROR';

export interface ErrorDirective {
  action: ErrorDirectiveAction;
  code: string;
  message: string;
  toastLevel: ToastLevel;
  preserveDraft: boolean;
}

/** 依標準化回應產出確定性錯誤處置指令 */
export function resolveErrorDirective(response: ApiResponse): ErrorDirective {
  if (response.ok) {
    return {
      action: 'NONE',
      code: 'OK',
      message: '',
      toastLevel: 'ok',
      preserveDraft: false,
    };
  }

  const code = response.error?.code || 'INTERNAL_ERROR';
  const message = response.error?.message || '操作發生未預期錯誤';

  switch (code) {
    case 'UNAUTHENTICATED':
      return {
        action: 'REDIRECT_LOGIN',
        code,
        message,
        toastLevel: 'warn',
        preserveDraft: true,
      };
    case 'DEVICE_2FA_REQUIRED':
      return {
        action: 'PROMPT_2FA',
        code,
        message,
        toastLevel: 'warn',
        preserveDraft: true,
      };
    case 'FORBIDDEN':
      return {
        action: 'SHOW_FORBIDDEN',
        code,
        message,
        toastLevel: 'error',
        preserveDraft: true,
      };
    case 'READ_ONLY':
      return {
        action: 'ENTER_READ_ONLY',
        code,
        message,
        toastLevel: 'warn',
        preserveDraft: true,
      };
    case 'LOCK_CONFLICT':
      return {
        action: 'KEEP_CONFLICT_DRAFT',
        code,
        message,
        toastLevel: 'warn',
        preserveDraft: true,
      };
    case 'OFFLINE':
      return {
        action: 'NOTIFY_OFFLINE',
        code,
        message: message || '目前處於離線狀態，草稿已保留於本機',
        toastLevel: 'warn',
        preserveDraft: true,
      };
    case 'RATE_LIMITED':
      return {
        action: 'NOTIFY_ERROR',
        code,
        message,
        toastLevel: 'warn',
        preserveDraft: true,
      };
    default:
      return {
        action: 'NOTIFY_ERROR',
        code,
        message,
        toastLevel: 'error',
        preserveDraft: true,
      };
  }
}
