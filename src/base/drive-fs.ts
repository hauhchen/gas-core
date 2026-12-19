/**
 * @layer base
 * @responsibility Google Drive 目錄樹解析（6 小時 ID 快取）與未刪除最新檔案查找原語
 * @sideEffects DriveApp, CacheService
 * @invariants 所有目錄與檔案存取皆必須忽略 isTrashed() 項目；非法儲存分區立即拋出 GasAppError
 */

import { GasAppError } from '../types/error';
import {
  BASE_DEFAULTS,
  BASE_ERRORS,
  baseBuildCacheKey,
  baseIsValidStorageZone,
  baseResolveActiveRoot,
} from './config';

/** 嘗試直接由 CacheService 解析未刪除的 Drive 資料夾（命中即短路，避免逐層串聯 RPC） */
function resolveCachedFolder(cacheKey: string): GoogleAppsScript.Drive.Folder | null {
  const cache = CacheService.getScriptCache();
  const cachedId = cache.get(cacheKey);
  if (!cachedId) {
    return null;
  }
  try {
    const folder = DriveApp.getFolderById(cachedId);
    if (!folder.isTrashed()) {
      return folder;
    }
  } catch {
    // 快取 ID 失效時自動移除並往下重查
  }
  cache.remove(cacheKey);
  return null;
}

/** 取得或建立子資料夾（附帶 6 小時 ID 快取與垃圾桶失效回查） */
export function baseGetOrCreateSubfolder(
  parentFolder: GoogleAppsScript.Drive.Folder,
  childName: string,
  cacheKey: string
): GoogleAppsScript.Drive.Folder {
  const cached = resolveCachedFolder(cacheKey);
  if (cached) {
    return cached;
  }

  let target: GoogleAppsScript.Drive.Folder | null = null;
  const iter = parentFolder.getFoldersByName(childName);
  while (iter.hasNext()) {
    const candidate = iter.next();
    if (!candidate.isTrashed()) {
      target = candidate;
      break;
    }
  }

  if (!target) {
    target = parentFolder.createFolder(childName);
  }

  CacheService.getScriptCache().put(cacheKey, target.getId(), BASE_DEFAULTS.FOLDER_CACHE_TTL_SEC);
  return target;
}

/** 取得系統根層 _base-system 資料夾（優先命中葉節點快取短路） */
export function baseGetSystemFolder(): GoogleAppsScript.Drive.Folder {
  const cacheKey = baseBuildCacheKey('AUTH', 'sys', 'root', 'sys_folder_id');
  const cached = resolveCachedFolder(cacheKey);
  if (cached) {
    return cached;
  }

  const root = baseResolveActiveRoot();
  const rootFolder = DriveApp.getFolderById(root.folderId);
  return baseGetOrCreateSubfolder(rootFolder, BASE_DEFAULTS.SYSTEM_DIR_NAME, cacheKey);
}

/** 取得指定租戶與分區（public / member / data / _vault）之 Drive 資料夾（優先命中葉節點快取短路） */
export function baseGetTenantZoneFolder(
  orgType: string,
  tenantId: string,
  zone: string
): GoogleAppsScript.Drive.Folder {
  if (!baseIsValidStorageZone(zone)) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, `不合法的儲存分區: ${zone}`);
  }

  const safeOrg = orgType.toLowerCase().trim();
  const safeTenant = tenantId.toLowerCase().trim();
  const zoneCacheKey = baseBuildCacheKey('AUTH', safeOrg, safeTenant, `zone_${zone}`);
  const cachedZone = resolveCachedFolder(zoneCacheKey);
  if (cachedZone) {
    return cachedZone;
  }

  const root = baseResolveActiveRoot();
  const rootFolder = DriveApp.getFolderById(root.folderId);

  const orgCacheKey = baseBuildCacheKey('AUTH', safeOrg, 'org', 'folder_id');
  const orgFolder = baseGetOrCreateSubfolder(rootFolder, safeOrg, orgCacheKey);

  const tenantCacheKey = baseBuildCacheKey('AUTH', safeOrg, safeTenant, 'folder_id');
  const tenantFolder = baseGetOrCreateSubfolder(orgFolder, safeTenant, tenantCacheKey);

  return baseGetOrCreateSubfolder(tenantFolder, zone, zoneCacheKey);
}

/** 取得 _vault 下之治理子目錄（如 _history / _trash / _audit-pending，優先命中葉節點快取短路） */
export function baseGetVaultSubfolder(
  orgType: string,
  tenantId: string,
  subName: string
): GoogleAppsScript.Drive.Folder {
  const safeOrg = orgType.toLowerCase().trim();
  const safeTenant = tenantId.toLowerCase().trim();
  const cacheKey = baseBuildCacheKey('AUTH', safeOrg, safeTenant, `zone_vault_${subName}`);
  const cachedSub = resolveCachedFolder(cacheKey);
  if (cachedSub) {
    return cachedSub;
  }

  const vaultFolder = baseGetTenantZoneFolder(safeOrg, safeTenant, '_vault');
  return baseGetOrCreateSubfolder(vaultFolder, subName, cacheKey);
}

/** 取得 _vault/_history 快照目錄 */
export function baseGetVaultHistoryFolder(orgType: string, tenantId: string): GoogleAppsScript.Drive.Folder {
  return baseGetVaultSubfolder(orgType, tenantId, BASE_DEFAULTS.VAULT_HISTORY_DIR);
}

/** 於資料夾中查找最新修改時間之未刪除同名檔案 */
export function baseFindFileInFolder(
  folder: GoogleAppsScript.Drive.Folder,
  fileName: string
): GoogleAppsScript.Drive.File | null {
  const iter = folder.getFilesByName(fileName);
  let latestFile: GoogleAppsScript.Drive.File | null = null;
  let latestTime = 0;

  while (iter.hasNext()) {
    const file = iter.next();
    if (file.isTrashed()) {
      continue;
    }
    const modTime = file.getLastUpdated().getTime();
    if (!latestFile || modTime >= latestTime) {
      latestFile = file;
      latestTime = modTime;
    }
  }
  return latestFile;
}
