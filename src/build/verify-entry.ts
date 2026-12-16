/**
 * @layer build
 * @responsibility 靜態驗證打包後之 GAS bundle 頂層是否具備所有必要 GAS 入口函式宣告（供 Web App 與 Trigger 掃描）
 * @sideEffects node:fs（僅 Node 建置期執行）
 * @invariants 缺少任何預設 5 大入口宣告（doGet, doPost, initOrVerifySystem, runDailyMaintenanceJob, runWeeklyBackupJob）即判定失敗
 */

import fs from 'node:fs';
import type { GasBundleVerifyResult } from '../types/app';

export const DEFAULT_REQUIRED_GAS_ENTRIES = Object.freeze([
  'doGet',
  'doPost',
  'initOrVerifySystem',
  'runDailyMaintenanceJob',
  'runWeeklyBackupJob',
] as readonly string[]);

/** 靜態檢查 GAS bundle 檔案是否包含所有必要的頂層 function 宣告 */
export function verifyGasBundle(
  bundlePath: string,
  requiredEntries: readonly string[] = DEFAULT_REQUIRED_GAS_ENTRIES
): GasBundleVerifyResult {
  if (!fs.existsSync(bundlePath)) {
    return {
      ok: false,
      bundlePath,
      foundEntries: [],
      missingEntries: [...requiredEntries],
    };
  }

  const source = fs.readFileSync(bundlePath, 'utf8');
  const foundEntries: string[] = [];
  const missingEntries: string[] = [];

  for (const entryName of requiredEntries) {
    const fnDeclRegex = new RegExp(`(^|\\r?\\n)\\s*function\\s+${entryName}\\s*\\(`, 'm');
    if (fnDeclRegex.test(source)) {
      foundEntries.push(entryName);
    } else {
      missingEntries.push(entryName);
    }
  }

  return {
    ok: missingEntries.length === 0,
    bundlePath,
    foundEntries,
    missingEntries,
  };
}
