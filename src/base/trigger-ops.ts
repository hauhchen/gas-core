/**
 * @layer base
 * @responsibility ScriptApp 觸發器冪等查詢與註冊原語（不硬編碼任何上層排程函式名或流程編排）
 * @sideEffects ScriptApp
 * @invariants 註冊前必先檢查現有觸發器清單，若同 handlerName 已存在則冪等略過回傳 false
 */

import type { BaseWeekDay } from '../types/base';
import { GasAppError } from '../types/error';
import { BASE_ERRORS } from './config';

/** 列出目前專案所有已註冊之觸發器處理函式名稱 */
export function baseListTriggerHandlers(): string[] {
  return ScriptApp.getProjectTriggers().map((trigger) => trigger.getHandlerFunction());
}

/** 冪等確保每日定時觸發器已註冊（新建立回傳 true；已存在回傳 false） */
export function baseEnsureDailyTrigger(handlerName: string, atHour: number): boolean {
  const cleanName = String(handlerName || '').trim();
  if (!cleanName) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, '觸發器 handlerName 不可為空');
  }
  const existing = baseListTriggerHandlers();
  if (existing.includes(cleanName)) {
    return false;
  }
  ScriptApp.newTrigger(cleanName).timeBased().everyDays(1).atHour(atHour).create();
  return true;
}

/** 冪等確保每週定時觸發器已註冊（新建立回傳 true；已存在回傳 false） */
export function baseEnsureWeeklyTrigger(handlerName: string, weekDay: BaseWeekDay, atHour: number): boolean {
  const cleanName = String(handlerName || '').trim();
  if (!cleanName) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, '觸發器 handlerName 不可為空');
  }
  const existing = baseListTriggerHandlers();
  if (existing.includes(cleanName)) {
    return false;
  }
  const gasWeekDay = ScriptApp.WeekDay[weekDay];
  ScriptApp.newTrigger(cleanName).timeBased().onWeekDay(gasWeekDay).atHour(atHour).create();
  return true;
}
