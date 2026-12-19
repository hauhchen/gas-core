/**
 * @layer base
 * @responsibility 彙整納管租戶與 site/ 站台清單，並針對呼叫端指定目標執行異地 ZIP 打包備份寄信（不含 dirtyFlag 業務篩選）
 * @sideEffects DriveApp (via drive-fs), PropertiesService, Session, MailApp, Utilities
 * @invariants 備份 ZIP 絕不含主金鑰；自動略過 Google Sheet 原生 getBlob() 轉 PDF 雷區；寄信前必檢核 MAIL_EMERGENCY_RESERVE 水位
 */

import type { BaseManagedTenantRef, BaseTenantRecord, BaseWeeklyBackupResult } from '../types/base';
import { baseSendAlertOnce } from './alert';
import { baseGetAuditPendingFolder } from './audit-buffer';
import { BASE_DEFAULTS, BASE_SYS_KEYS, baseFormatErrorMessage, baseResolveActiveRoot } from './config';
import { baseGetSystemFolder, baseGetTenantZoneFolder } from './drive-fs';
import { baseLogWarn } from './logger';

/** 彙整所有受納管租戶與 site/ 站台清單（避免遺漏核心站台） */
export function baseListManagedTenants(): BaseManagedTenantRef[] {
  const seen: Record<string, boolean> = {};
  const list: BaseManagedTenantRef[] = [];

  const addUnique = (orgType: string, tenantId: string): void => {
    const safeOrg = String(orgType || '').toLowerCase().trim();
    const safeTenant = String(tenantId || '').toLowerCase().trim();
    if (!safeOrg || !safeTenant) {
      return;
    }
    const key = `${safeOrg}:${safeTenant}`;
    if (!seen[key]) {
      seen[key] = true;
      list.push({ orgType: safeOrg, tenantId: safeTenant });
    }
  };

  const props = PropertiesService.getScriptProperties();
  const rawTenants = props.getProperty(BASE_SYS_KEYS.TENANTS);
  const tenantsMap: Record<string, BaseTenantRecord> = rawTenants
    ? (JSON.parse(rawTenants) as Record<string, BaseTenantRecord>)
    : {};
  Object.keys(tenantsMap).forEach((tenantKey) => {
    const tenant = tenantsMap[tenantKey];
    if (tenant && tenant.orgType && tenant.tenantId) {
      addUnique(tenant.orgType, tenant.tenantId);
    }
  });

  try {
    const root = baseResolveActiveRoot();
    const rootFolder = DriveApp.getFolderById(root.folderId);
    const siteOrgIter = rootFolder.getFoldersByName('site');
    while (siteOrgIter.hasNext()) {
      const siteOrgFolder = siteOrgIter.next();
      if (siteOrgFolder.isTrashed()) {
        continue;
      }
      const siteIter = siteOrgFolder.getFolders();
      while (siteIter.hasNext()) {
        const siteFolder = siteIter.next();
        if (!siteFolder.isTrashed()) {
          addUnique('site', siteFolder.getName());
        }
      }
      break;
    }
  } catch (err: unknown) {
    baseLogWarn('掃描 site/ 站台目錄略過', { layer: 'base', errorMessage: baseFormatErrorMessage(err) });
  }

  return list;
}

/** 針對指定租戶／站台清單打包四分法與 _audit-pending 檔案並寄送異地備份（逾 20MB 自動降級存 Drive 寄連結） */
export function baseSendBackupArchiveForTenants(
  targets: BaseManagedTenantRef[]
): BaseWeeklyBackupResult {
  const root = baseResolveActiveRoot();
  const props = PropertiesService.getScriptProperties();
  const backupEmail = (
    props.getProperty(BASE_SYS_KEYS.BACKUP_EMAIL) ||
    Session.getEffectiveUser().getEmail() ||
    ''
  ).trim();

  if (!backupEmail) {
    return { ok: false, message: '未設定異地備份信箱 (GBASE:SYS:BACKUP_EMAIL)' };
  }

  if (!targets || targets.length === 0) {
    return { ok: true, skippedClean: true, message: '目前無需備份的目標站台' };
  }

  const blobs: GoogleAppsScript.Base.Blob[] = [];
  let totalSourceBytes = 0;
  let exceededSourceLimit = false;

  const tryCollectBlob = (file: GoogleAppsScript.Drive.File, archiveName: string): void => {
    if (exceededSourceLimit) {
      return;
    }
    const blob = file.getBlob().copyBlob();
    const blobBytes = blob.getBytes().length;
    if (totalSourceBytes + blobBytes > BASE_DEFAULTS.BACKUP_MAX_ZIP_SOURCE_BYTES) {
      exceededSourceLimit = true;
      return;
    }
    totalSourceBytes += blobBytes;
    blob.setName(archiveName);
    blobs.push(blob);
  };

  targets.forEach((t) => {
    if (exceededSourceLimit) {
      return;
    }
    BASE_DEFAULTS.TENANT_SUBDIRS.forEach((zone) => {
      if (exceededSourceLimit) {
        return;
      }
      const zoneFolder = baseGetTenantZoneFolder(t.orgType, t.tenantId, zone);
      const iter = zoneFolder.getFiles();
      while (iter.hasNext() && !exceededSourceLimit) {
        const file = iter.next();
        if (file.isTrashed()) {
          continue;
        }
        if (typeof file.getMimeType === 'function' && file.getMimeType() === BASE_DEFAULTS.GOOGLE_SHEET_MIME_TYPE) {
          continue;
        }
        tryCollectBlob(file, `${t.orgType}/${t.tenantId}/${zone}/${file.getName()}`);
      }
    });

    if (exceededSourceLimit) {
      return;
    }
    const pendingFolder = baseGetAuditPendingFolder(t.orgType, t.tenantId);
    const pendingIter = pendingFolder.getFiles();
    while (pendingIter.hasNext() && !exceededSourceLimit) {
      const file = pendingIter.next();
      if (!file.isTrashed() && file.getName().endsWith('.jsonl')) {
        tryCollectBlob(
          file,
          `${t.orgType}/${t.tenantId}/_vault/${BASE_DEFAULTS.VAULT_AUDIT_PENDING_DIR}/${file.getName()}`
        );
      }
    }
  });

  if (exceededSourceLimit) {
    baseSendAlertOnce(
      'BACKUP_SOURCE_SIZE_EXCEEDED',
      '每週備份原始容量超標警告',
      `備份原始檔案總量超過 ${Math.round(BASE_DEFAULTS.BACKUP_MAX_ZIP_SOURCE_BYTES / (1024 * 1024))}MB 保護上限，已中止 Utilities.zip 以避免 GAS 記憶體逾限，請拆分或歸檔大型檔案。`
    );
    return {
      ok: false,
      tenantCount: targets.length,
      fileCount: blobs.length,
      sizeBytes: totalSourceBytes,
      message: '備份原始檔案總量超過 45MB 保護上限，已中止壓縮並發送告警',
    };
  }

  if (blobs.length === 0) {
    return { ok: true, message: '目前無業務檔案需備份' };
  }

  const dateTag = Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM-dd');
  const zipName = `${root.folderName}-backup-${dateTag}.zip`;
  const zipBlob = Utilities.zip(blobs, zipName);
  const zipBytes = zipBlob.getBytes().length;

  if (MailApp.getRemainingDailyQuota() <= BASE_DEFAULTS.MAIL_EMERGENCY_RESERVE) {
    return { ok: false, message: '今日寄信配額已進入緊急保留水位，略過本次寄送' };
  }

  let mode: 'EMAIL_ATTACHMENT' | 'DRIVE_ARCHIVE_LINK' = 'EMAIL_ATTACHMENT';
  if (zipBytes > BASE_DEFAULTS.BACKUP_MAX_ATTACHMENT_BYTES) {
    mode = 'DRIVE_ARCHIVE_LINK';
    const sysFolder = baseGetSystemFolder();
    const archiveFile = sysFolder.createFile(zipBlob);
    MailApp.sendEmail({
      to: backupEmail,
      subject: `[gas-core 週備份通知] ${root.folderName} (${dateTag}) [Drive 連結模式]`,
      body:
        `因備份壓縮檔超過 20MB，已自動儲存於系統資料夾並提供存取連結：\n${archiveFile.getUrl()}` +
        '\n\n※ 本備份包含已加密之 .enc.json 密文，不包含主金鑰。',
    });
  } else {
    MailApp.sendEmail({
      to: backupEmail,
      subject: `[gas-core 週備份歸檔] ${root.folderName} (${dateTag})`,
      body:
        `隨信附上 ${root.folderName} 定期完整備份壓縮檔（共 ${blobs.length} 個檔案）。\n` +
        '※ 安全提醒：_vault/ 內高敏資料皆維持加密狀態，主金鑰獨立保管於系統屬性中。',
      attachments: [zipBlob],
    });
  }

  return { ok: true, mode, tenantCount: targets.length, fileCount: blobs.length, sizeBytes: zipBytes };
}
