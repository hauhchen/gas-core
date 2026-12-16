/**
 * @layer base
 * @responsibility Google Sheets 唯讀表格讀取原語（封裝 SpreadsheetApp 並保留原始列號，讓 core 層免直接碰試算表 API）
 * @sideEffects SpreadsheetApp（僅唯讀）
 * @invariants 找不到指定工作表必拋出 GasAppError(ERR_BASE_STORAGE_NOT_FOUND)；回傳列保留自第 2 列起算之原始 rowNumber
 */

import type { BaseSheetTableResult, BaseSheetTableRow } from '../types/base';
import { GasAppError } from '../types/error';
import { BASE_ERRORS } from './config';

/** 讀取外部 Google Sheet 指定工作表並轉為結構化列陣列（第 1 列視為表頭） */
export function baseReadSheetTable(spreadsheetId: string, sheetName: string): BaseSheetTableResult {
  const cleanId = String(spreadsheetId || '').trim();
  const cleanSheetName = String(sheetName || '').trim();
  if (!cleanId || !cleanSheetName) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, 'spreadsheetId 與 sheetName 皆為必填');
  }

  const spreadsheet = SpreadsheetApp.openById(cleanId);
  const sheet = spreadsheet.getSheetByName(cleanSheetName);
  if (!sheet) {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND,
      `找不到指定工作表 (${cleanSheetName})`
    );
  }

  const values = sheet.getDataRange().getValues();
  if (values.length === 0) {
    return {
      spreadsheetId: cleanId,
      sheetName: cleanSheetName,
      headers: [],
      rows: [],
    };
  }

  const headers = values[0].map((cell) => String(cell ?? '').trim());
  const rows: BaseSheetTableRow[] = [];

  for (let r = 1; r < values.length; r++) {
    const record: Record<string, unknown> = {};
    headers.forEach((header, colIdx) => {
      if (header) {
        record[header] = values[r][colIdx];
      }
    });
    rows.push({
      rowNumber: r + 1,
      record,
    });
  }

  return {
    spreadsheetId: cleanId,
    sheetName: cleanSheetName,
    headers: headers.filter((h) => h.length > 0),
    rows,
  };
}
