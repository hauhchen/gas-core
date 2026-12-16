/**
 * @layer base
 * @responsibility 專職 _vault/_history/ 寫前歷史快照（建立、保留最新 5 份、清單查詢與防跨檔自動解密還原）
 * @sideEffects DriveApp (via drive-fs), Utilities, Logger
 * @invariants 寫前快照為 Best-Effort 不得阻擋主寫入；讀取快照必驗證 zone__fileName__ 前綴防跨檔還原；密文快照自動解密
 */

import type { BaseHistorySnapshotInfo, BaseStorageZone } from '../types/base';
import { GasAppError } from '../types/error';
import { BASE_DEFAULTS, BASE_ERRORS, baseFormatErrorMessage } from './config';
import { baseDecryptJson } from './crypto';
import { baseFindFileInFolder, baseGetVaultHistoryFolder } from './drive-fs';
import { baseAssertSafeFileName, baseIsCryptoEnvelope } from './json-utils';
import { baseLogWarn } from './logger';

/** 寫入覆蓋前自動保存舊檔快照至 _vault/_history/（失敗不阻擋主寫入） */
export function baseSaveHistorySnapshot(
  orgType: string,
  tenantId: string,
  zone: string,
  existingFile: GoogleAppsScript.Drive.File,
  actorEmail: string
): void {
  try {
    const historyFolder = baseGetVaultHistoryFolder(orgType, tenantId);
    const ts = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyyMMdd-HHmmss');
    const shortId = Utilities.getUuid().slice(0, 6);
    const originalName = existingFile.getName();
    const snapshotName = `${zone}__${originalName}__${ts}_${shortId}.json`;
    const content = existingFile.getBlob().getDataAsString('UTF-8');

    const snapFile = historyFolder.createFile(snapshotName, content, 'application/json');
    snapFile.setDescription(`Actor: ${actorEmail} | SourceZone: ${zone}`);

    pruneSinglePrefixSnapshots(historyFolder, `${zone}__${originalName}__`);
  } catch (err: unknown) {
    baseLogWarn('快照備份失敗 (不阻擋主寫入)', { layer: 'base', errorMessage: baseFormatErrorMessage(err) });
  }
}

/** 清理單一檔案前綴超量之歷史快照（僅保留最新 HISTORY_MAX_VERSIONS 份） */
function pruneSinglePrefixSnapshots(historyFolder: GoogleAppsScript.Drive.Folder, prefix: string): number {
  const filesIter = historyFolder.getFiles();
  const matched: Array<{ file: GoogleAppsScript.Drive.File; time: number }> = [];
  while (filesIter.hasNext()) {
    const file = filesIter.next();
    if (!file.isTrashed() && file.getName().startsWith(prefix)) {
      matched.push({ file, time: file.getLastUpdated().getTime() });
    }
  }

  if (matched.length <= BASE_DEFAULTS.HISTORY_MAX_VERSIONS) {
    return 0;
  }

  matched.sort((a, b) => b.time - a.time);

  let trashedCount = 0;
  for (let i = BASE_DEFAULTS.HISTORY_MAX_VERSIONS; i < matched.length; i++) {
    matched[i].file.setTrashed(true);
    trashedCount += 1;
  }
  return trashedCount;
}

/** 批次清理指定租戶所有檔案之超量歷史快照 */
export function basePurgeHistorySnapshots(orgType: string, tenantId: string): number {
  const historyFolder = baseGetVaultHistoryFolder(orgType, tenantId);
  const filesIter = historyFolder.getFiles();
  const groups: Record<string, Array<{ file: GoogleAppsScript.Drive.File; time: number }>> = {};

  while (filesIter.hasNext()) {
    const file = filesIter.next();
    if (file.isTrashed()) {
      continue;
    }
    const name = file.getName();
    const lastSep = name.lastIndexOf('__');
    const prefix = lastSep > 0 ? name.slice(0, lastSep + 2) : name;
    if (!groups[prefix]) {
      groups[prefix] = [];
    }
    groups[prefix].push({ file, time: file.getLastUpdated().getTime() });
  }

  let totalTrashed = 0;
  Object.keys(groups).forEach((prefix) => {
    const list = groups[prefix];
    if (list.length > BASE_DEFAULTS.HISTORY_MAX_VERSIONS) {
      list.sort((a, b) => b.time - a.time);
      for (let i = BASE_DEFAULTS.HISTORY_MAX_VERSIONS; i < list.length; i++) {
        list[i].file.setTrashed(true);
        totalTrashed += 1;
      }
    }
  });
  return totalTrashed;
}

/** 列出指定檔案的 _history/ 快照清單（依更新時間倒序） */
export function baseListHistorySnapshots(
  orgType: string,
  tenantId: string,
  zone: BaseStorageZone,
  fileName: string
): BaseHistorySnapshotInfo[] {
  const safeName = baseAssertSafeFileName(fileName);
  const prefix = `${zone}__${safeName}__`;
  const historyFolder = baseGetVaultHistoryFolder(orgType, tenantId);
  const iter = historyFolder.getFiles();
  const list: BaseHistorySnapshotInfo[] = [];

  while (iter.hasNext()) {
    const file = iter.next();
    if (!file.isTrashed() && file.getName().startsWith(prefix)) {
      list.push({
        snapshotName: file.getName(),
        updatedAt: file.getLastUpdated().toISOString(),
        sizeBytes: file.getSize(),
      });
    }
  }

  return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** 驗證前綴並讀取指定歷史快照（若為加密信封自動解密） */
export function baseReadHistorySnapshot<T = unknown>(
  orgType: string,
  tenantId: string,
  zone: BaseStorageZone,
  fileName: string,
  snapshotName: string
): T {
  const safeName = baseAssertSafeFileName(fileName);
  const safeSnap = baseAssertSafeFileName(snapshotName);
  const expectedPrefix = `${zone}__${safeName}__`;

  if (!safeSnap.startsWith(expectedPrefix)) {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD,
      `快照檔名與目標分區／檔名不符，已攔截跨檔還原 (${safeSnap})`
    );
  }

  const historyFolder = baseGetVaultHistoryFolder(orgType, tenantId);
  const snapFile = baseFindFileInFolder(historyFolder, safeSnap);
  if (!snapFile) {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND,
      `找不到指定的歷史快照 (${safeSnap})`
    );
  }

  const parsed = JSON.parse(snapFile.getBlob().getDataAsString('UTF-8')) as unknown;
  if (baseIsCryptoEnvelope(parsed)) {
    return baseDecryptJson<T>(parsed);
  }
  return parsed as T;
}
