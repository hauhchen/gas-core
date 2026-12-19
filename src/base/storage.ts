/**
 * @layer base
 * @responsibility Drive 四分區 JSON 讀寫原語（依 BASE_ZONE_POLICIES 執行公開 50KB 快取、_vault 自動加解密、樂觀鎖與寫前快照）
 * @sideEffects DriveApp (via drive-fs), CacheService, LockService, Utilities, Logger
 * @invariants 所有寫入必經 ScriptLock、樂觀鎖比對與快取失效；公開快取嚴格遵守 50KB UTF-8 上限與隨機 TTL 抖動；_vault 強制加密
 */

import type {
  BaseSoftDeleteResult,
  BaseStorageReadResult,
  BaseStorageWriteResult,
  BaseStorageZone,
} from '../types/base';
import { GasAppError } from '../types/error';
import { baseAppendAuditLog } from './audit-buffer';
import {
  BASE_DEFAULTS,
  BASE_ERRORS,
  BASE_ZONE_POLICIES,
  baseBuildCacheKey,
  baseFormatErrorMessage,
  baseIsValidStorageZone,
} from './config';
import { baseDecryptJson, baseEncryptJson } from './crypto';
import {
  baseFindFileInFolder,
  baseGetSystemFolder,
  baseGetTenantZoneFolder,
  baseGetVaultSubfolder,
} from './drive-fs';
import { baseSaveHistorySnapshot } from './history-snapshot';
import { baseAssertSafeFileName } from './json-utils';
import { baseLogWarn } from './logger';

/** 計算帶隨機抖動之公開快取 TTL（秒） */
function computeJitteredCacheTtlSec(): number {
  return BASE_DEFAULTS.CACHE_BASE_TTL_SEC + Math.floor(Math.random() * (BASE_DEFAULTS.CACHE_JITTER_SEC + 1));
}

/** 依分區策略與檔名判斷是否需加密存取 */
function shouldEncryptFile(zone: BaseStorageZone, fileName: string): boolean {
  return BASE_ZONE_POLICIES[zone].encrypted || fileName.endsWith('.enc.json');
}

/** 依分區策略讀取 JSON（public 區支援 50KB UTF-8 快取與 60s 負快取；_vault 區自動解密） */
export function baseReadJson<T = unknown>(
  orgType: string,
  tenantId: string,
  zone: BaseStorageZone,
  fileName: string
): BaseStorageReadResult<T> {
  if (!baseIsValidStorageZone(zone)) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, `不合法的儲存分區: ${zone}`);
  }
  const safeName = baseAssertSafeFileName(fileName);

  const policy = BASE_ZONE_POLICIES[zone];
  const cache = CacheService.getScriptCache();
  const dataCacheKey = baseBuildCacheKey('DATA', orgType, tenantId, `${zone}/${safeName}`);
  const negCacheKey = baseBuildCacheKey('NEG', orgType, tenantId, `${zone}/${safeName}`);

  if (policy.usePublicCache) {
    if (cache.get(negCacheKey)) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND,
        data: null,
        lastUpdated: null,
        fromCache: true,
      };
    }

    const cachedRaw = cache.get(dataCacheKey);
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as { data: T; lastUpdated: string };
        return {
          ok: true,
          code: BASE_ERRORS.OK,
          data: parsed.data,
          lastUpdated: parsed.lastUpdated,
          fromCache: true,
        };
      } catch {
        cache.remove(dataCacheKey);
      }
    }
  }

  const folder = baseGetTenantZoneFolder(orgType, tenantId, zone);
  const file = baseFindFileInFolder(folder, safeName);

  if (!file) {
    if (policy.usePublicCache) {
      cache.put(negCacheKey, '1', BASE_DEFAULTS.NEGATIVE_CACHE_TTL_SEC);
    }
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND,
      data: null,
      lastUpdated: null,
      fromCache: false,
    };
  }

  const rawText = file.getBlob().getDataAsString('UTF-8');
  const parsedJson = JSON.parse(rawText);
  const lastUpdated = file.getLastUpdated().toISOString();

  const finalData: T = shouldEncryptFile(zone, safeName)
    ? baseDecryptJson<T>(parsedJson)
    : (parsedJson as T);

  if (policy.usePublicCache) {
    const cachePayload = JSON.stringify({ data: finalData, lastUpdated });
    const payloadByteLen = Utilities.newBlob(cachePayload, 'application/json').getBytes().length;
    if (payloadByteLen <= BASE_DEFAULTS.CACHE_MAX_BYTES) {
      try {
        cache.put(dataCacheKey, cachePayload, computeJitteredCacheTtlSec());
      } catch (cacheErr: unknown) {
        baseLogWarn('寫入公開快取略過', { layer: 'base', errorMessage: baseFormatErrorMessage(cacheErr) });
      }
    }
  }

  return {
    ok: true,
    code: BASE_ERRORS.OK,
    data: finalData,
    lastUpdated,
    fromCache: false,
  };
}

/** 寫入 JSON（含 ScriptLock、樂觀鎖、寫前快照、_vault 自動加密與快取失效） */
export function baseWriteJson(
  orgType: string,
  tenantId: string,
  zone: BaseStorageZone,
  fileName: string,
  payloadObj: unknown,
  expectedLastUpdated?: string | null,
  actorEmail?: string
): BaseStorageWriteResult {
  if (!baseIsValidStorageZone(zone)) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, `不合法的儲存分區: ${zone}`);
  }
  const safeName = baseAssertSafeFileName(fileName);

  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      lastUpdated: null,
      message: '系統目前寫入忙碌中，請稍後重試',
    };
  }

  try {
    const folder = baseGetTenantZoneFolder(orgType, tenantId, zone);
    const existingFile = baseFindFileInFolder(folder, safeName);

    if (existingFile) {
      const currentVersion = existingFile.getLastUpdated().toISOString();
      if (expectedLastUpdated && expectedLastUpdated !== currentVersion) {
        return {
          ok: false,
          code: BASE_ERRORS.ERR_BASE_VERSION_CONFLICT,
          lastUpdated: currentVersion,
          message: '雲端檔案已被其他管理員更新，請重新載入最新版本後再儲存',
        };
      }

      baseSaveHistorySnapshot(orgType, tenantId, zone, existingFile, actorEmail || 'system');
    }

    const contentToSave = shouldEncryptFile(zone, safeName)
      ? JSON.stringify(baseEncryptJson(payloadObj), null, 2)
      : JSON.stringify(payloadObj, null, 2);

    let savedFile: GoogleAppsScript.Drive.File;
    if (existingFile) {
      existingFile.setContent(contentToSave);
      savedFile = existingFile;
    } else {
      savedFile = folder.createFile(safeName, contentToSave, 'application/json');
    }

    const cache = CacheService.getScriptCache();
    const dataCacheKey = baseBuildCacheKey('DATA', orgType, tenantId, `${zone}/${safeName}`);
    const negCacheKey = baseBuildCacheKey('NEG', orgType, tenantId, `${zone}/${safeName}`);
    cache.removeAll([dataCacheKey, negCacheKey]);

    return {
      ok: true,
      code: BASE_ERRORS.OK,
      lastUpdated: savedFile.getLastUpdated().toISOString(),
      message: '儲存成功',
    };
  } finally {
    scriptLock.releaseLock();
  }
}

/** 整檔軟刪除：於 ScriptLock 內將檔案歸檔至 _vault/_trash/（保留 30 天）、刪除原檔、清除快取並寫入稽核 */
export function baseSoftDeleteJson(
  orgType: string,
  tenantId: string,
  zone: BaseStorageZone,
  fileName: string,
  actorEmail = 'system'
): BaseSoftDeleteResult {
  if (!baseIsValidStorageZone(zone)) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, `不合法的儲存分區: ${zone}`);
  }
  const safeName = baseAssertSafeFileName(fileName);

  const scriptLock = LockService.getScriptLock();
  if (!scriptLock.tryLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS)) {
    return {
      ok: false,
      code: BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
      archivedName: null,
      deletedAt: null,
      message: '系統目前寫入忙碌中，請稍後重試',
    };
  }

  let archivedName = '';
  let deletedAt = '';
  try {
    const folder = baseGetTenantZoneFolder(orgType, tenantId, zone);
    const file = baseFindFileInFolder(folder, safeName);
    if (!file) {
      return {
        ok: false,
        code: BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND,
        archivedName: null,
        deletedAt: null,
        message: `找不到要刪除的檔案 (${zone}/${safeName})`,
      };
    }

    const trashFolder = baseGetVaultSubfolder(orgType, tenantId, BASE_DEFAULTS.VAULT_TRASH_DIR);
    const stamp = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyyMMdd-HHmmss');
    archivedName = `${zone}__${safeName}__deleted-${stamp}.json`;
    const copied = file.makeCopy(archivedName, trashFolder);
    copied.setDescription(`DeletedBy: ${actorEmail}`);
    file.setTrashed(true);
    deletedAt = new Date().toISOString();

    const cache = CacheService.getScriptCache();
    cache.removeAll([
      baseBuildCacheKey('DATA', orgType, tenantId, `${zone}/${safeName}`),
      baseBuildCacheKey('NEG', orgType, tenantId, `${zone}/${safeName}`),
    ]);
  } finally {
    scriptLock.releaseLock();
  }

  baseAppendAuditLog(orgType, tenantId, {
    action: 'SOFT_DELETE',
    actor: actorEmail,
    resourceKey: `${zone}/${safeName}`,
    archivedName,
  });

  return {
    ok: true,
    code: BASE_ERRORS.OK,
    archivedName,
    deletedAt,
    message: '已軟刪除並移至垃圾桶',
  };
}

/** 清理 _vault/_trash/ 中超過保留天數之軟刪除檔案 */
export function basePurgeExpiredTrashFiles(
  orgType: string,
  tenantId: string,
  retentionDays = BASE_DEFAULTS.TRASH_RETENTION_DAYS
): number {
  const trashFolder = baseGetVaultSubfolder(orgType, tenantId, BASE_DEFAULTS.VAULT_TRASH_DIR);
  const cutoffMs = Date.now() - retentionDays * BASE_DEFAULTS.DAY_TTL_SEC * 1000;
  const iter = trashFolder.getFiles();
  let purgedCount = 0;

  while (iter.hasNext()) {
    const file = iter.next();
    if (!file.isTrashed() && file.getLastUpdated().getTime() < cutoffMs) {
      file.setTrashed(true);
      purgedCount += 1;
    }
  }
  return purgedCount;
}

/** 讀取 _base-system/ 系統設定 JSON */
export function baseReadSystemJson<T = unknown>(fileName: string): T | null {
  const sysFolder = baseGetSystemFolder();
  const file = baseFindFileInFolder(sysFolder, fileName);
  if (!file) {
    return null;
  }
  return JSON.parse(file.getBlob().getDataAsString('UTF-8')) as T;
}

/** 無鎖寫入 _base-system/ 系統設定 JSON（僅供呼叫端已持有 ScriptLock 時使用） */
export function baseWriteSystemJsonNoLock(fileName: string, dataObj: unknown): void {
  const sysFolder = baseGetSystemFolder();
  const file = baseFindFileInFolder(sysFolder, fileName);
  const text = JSON.stringify(dataObj, null, 2);
  if (file) {
    file.setContent(text);
  } else {
    sysFolder.createFile(fileName, text, 'application/json');
  }
}

/** 鎖內寫入 _base-system/ 系統設定 JSON */
export function baseWriteSystemJson(fileName: string, dataObj: unknown): void {
  const scriptLock = LockService.getScriptLock();
  scriptLock.waitLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS);
  try {
    baseWriteSystemJsonNoLock(fileName, dataObj);
  } finally {
    scriptLock.releaseLock();
  }
}
