/**
 * @layer core
 * @responsibility 系統初始化、每日離峰巡檢與每週異地備份排程編排器（組裝 base 純原語並觸發下游業務排程鉤子）
 * @sideEffects base/ops-tools, base/trigger-ops, base/system-health, base/backup, base/audit-archive, base/history-snapshot, base/storage
 * @invariants 所有 GAS 排程與維運操作皆委派 base 原語（Zero-GAS-IO-in-Core）；單一站台維運異常不中斷其餘站台巡檢
 */

import { baseFlushAuditLogsToSheet } from '../base/audit-archive';
import { baseListManagedTenants, baseSendBackupArchiveForTenants } from '../base/backup';
import { BASE_DEFAULTS, baseFormatErrorMessage, baseResolveActiveRoot } from '../base/config';
import { basePurgeHistorySnapshots } from '../base/history-snapshot';
import { baseLogWarn } from '../base/logger';
import { baseEnsureSystemBootstrap } from '../base/ops-tools';
import { basePurgeExpiredTrashFiles } from '../base/storage';
import {
  baseGetRemainingMailQuota,
  basePruneExpiredDevices,
  baseRecordSystemHeartbeat,
  baseVerifyMasterKeyAvailable,
} from '../base/system-health';
import { baseEnsureDailyTrigger, baseEnsureWeeklyTrigger } from '../base/trigger-ops';
import type { BaseDailyHealthReport } from '../types/base';
import type {
  CoreInitSystemResult,
  CoreLifecycleHooks,
  CoreWeeklyBackupJobResult,
} from '../types/core';
import { coreFlushSiteMetrics } from './analytics';
import { CORE_DEFAULTS } from './config';
import { coreIsBackupDirty, coreMarkBackupCompleted, coreNotifyAlertHook } from './ops-service';

/** 每日離峰健康巡檢編排（金鑰、寄信配額、過期設備、快照、垃圾桶、WAL 歸檔至 Sheet、指標持久化與下游鉤子） */
export function coreRunDailyMaintenanceJob(hooks?: CoreLifecycleHooks): BaseDailyHealthReport {
  const root = baseResolveActiveRoot();
  const now = new Date();
  const remainingMailQuota = baseGetRemainingMailQuota();
  const report: BaseDailyHealthReport = {
    checkedAt: now.toISOString(),
    rootFolderId: root.folderId,
    rootFolderName: root.folderName,
    remainingMailQuota,
    tenantsChecked: 0,
    cleanedSnapshots: 0,
    flushedAuditRows: 0,
    purgedTrashFiles: 0,
    issues: [],
  };

  if (!baseVerifyMasterKeyAvailable()) {
    report.issues.push('無法讀取有效的主金鑰');
  }
  if (remainingMailQuota <= BASE_DEFAULTS.MAIL_EMERGENCY_RESERVE) {
    report.issues.push(`今日寄信剩餘配額偏低 (${remainingMailQuota})，已進入保留水位`);
  }

  basePruneExpiredDevices(now.getTime());

  const managedTenants = baseListManagedTenants();
  managedTenants.forEach((tenant) => {
    report.tenantsChecked += 1;
    report.cleanedSnapshots += basePurgeHistorySnapshots(tenant.orgType, tenant.tenantId);
    report.purgedTrashFiles += basePurgeExpiredTrashFiles(tenant.orgType, tenant.tenantId);

    try {
      const flushRes = baseFlushAuditLogsToSheet(tenant.orgType, tenant.tenantId);
      report.flushedAuditRows += flushRes.rowsArchived;

      if (
        flushRes.skippedFiles > 0 ||
        flushRes.deadLetteredFiles > 0 ||
        flushRes.malformedLines > 0 ||
        flushRes.stoppedByTimeLimit
      ) {
        const walMsg = `租戶 ${tenant.orgType}:${tenant.tenantId} WAL 歸檔異常 (skipped=${flushRes.skippedFiles}, deadLetter=${flushRes.deadLetteredFiles}, malformed=${flushRes.malformedLines}, timeout=${flushRes.stoppedByTimeLimit})`;
        report.issues.push(walMsg);
        coreNotifyAlertHook(hooks, {
          severity: flushRes.deadLetteredFiles > 0 ? 'ERROR' : 'WARN',
          code: 'ALERT_CORE_WAL_FLUSH_DEGRADED',
          source: 'scheduler.daily',
          sitePath: tenant.tenantId,
          message: walMsg,
          detail: {
            orgType: tenant.orgType,
            skippedFiles: flushRes.skippedFiles,
            deadLetteredFiles: flushRes.deadLetteredFiles,
            malformedLines: flushRes.malformedLines,
            stoppedByTimeLimit: flushRes.stoppedByTimeLimit,
          },
        });
      }
    } catch (err: unknown) {
      report.issues.push(
        `租戶 ${tenant.orgType}:${tenant.tenantId} 稽核日誌歸檔失敗: ${baseFormatErrorMessage(err)}`
      );
    }

    if (tenant.orgType === CORE_DEFAULTS.ORG_NAMESPACE) {
      try {
        coreFlushSiteMetrics(tenant.tenantId);
      } catch (err: unknown) {
        report.issues.push(`站台 ${tenant.tenantId} 統計指標持久化失敗: ${baseFormatErrorMessage(err)}`);
      }

      if (hooks?.onDailyMaintenance) {
        try {
          hooks.onDailyMaintenance(tenant.tenantId);
        } catch (err: unknown) {
          report.issues.push(`站台 ${tenant.tenantId} 下游每日維運失敗: ${baseFormatErrorMessage(err)}`);
        }
      }
    }
  });

  baseRecordSystemHeartbeat({
    tenantsChecked: report.tenantsChecked,
    remainingMailQuota: report.remainingMailQuota,
    issues: report.issues,
    now,
  });

  if (report.issues.length > 0) {
    coreNotifyAlertHook(hooks, {
      severity: report.issues.some((i) => i.includes('主金鑰')) ? 'CRITICAL' : 'WARN',
      code: 'ALERT_CORE_DAILY_HEALTH_DEGRADED',
      source: 'scheduler.daily',
      message: `每日系統巡檢發現 ${report.issues.length} 項異常`,
      detail: {
        remainingMailQuota: report.remainingMailQuota,
        tenantsChecked: report.tenantsChecked,
        issues: report.issues,
      },
    });
  }

  return report;
}

/** 每週異地打包備份編排（支援 onlyIfDirty 依站台 dirtyFlag 篩選，寄送完成後清除旗標並呼叫下游鉤子） */
export function coreRunWeeklyBackupJob(
  onlyIfDirty = false,
  hooks?: CoreLifecycleHooks
): CoreWeeklyBackupJobResult {
  const managedTenants = baseListManagedTenants();
  const targets = onlyIfDirty
    ? managedTenants.filter((t) => {
        if (t.orgType !== CORE_DEFAULTS.ORG_NAMESPACE) {
          return true;
        }
        return coreIsBackupDirty(t.tenantId);
      })
    : managedTenants;

  let backupRes: ReturnType<typeof baseSendBackupArchiveForTenants>;
  try {
    backupRes = baseSendBackupArchiveForTenants(targets);
  } catch (err: unknown) {
    const errMsg = baseFormatErrorMessage(err);
    baseLogWarn('每週異地備份執行異常', { layer: 'core', errorMessage: errMsg });
    backupRes = { ok: false, message: `每週異地備份執行異常: ${errMsg}` };
  }
  const clearedDirtySites: string[] = [];

  if (!backupRes.ok) {
    coreNotifyAlertHook(hooks, {
      severity: 'ERROR',
      code: 'ALERT_CORE_WEEKLY_BACKUP_FAILED',
      source: 'scheduler.weekly',
      message: backupRes.message || '每週異地備份失敗',
      detail: {
        targetCount: targets.length,
        sizeBytes: backupRes.sizeBytes,
      },
    });
  }

  if (backupRes.ok && !backupRes.skippedClean) {
    targets.forEach((t) => {
      if (t.orgType === CORE_DEFAULTS.ORG_NAMESPACE) {
        coreMarkBackupCompleted(t.tenantId);
        clearedDirtySites.push(t.tenantId);
      }
    });
  }

  if (hooks?.onWeeklyBackup) {
    try {
      hooks.onWeeklyBackup();
    } catch (err: unknown) {
      baseLogWarn('下游 onWeeklyBackup 鉤子執行異常', {
        layer: 'core',
        errorMessage: baseFormatErrorMessage(err),
      });
    }
  }

  return {
    ...backupRes,
    clearedDirtySites,
  };
}

/** 新實例部署後完整初始化編排：引導基礎環境、冪等註冊每日／每週觸發器並執行首次健康巡檢 */
export function coreInitOrVerifySystem(hooks?: CoreLifecycleHooks): CoreInitSystemResult {
  const boot = baseEnsureSystemBootstrap();
  const triggersRegistered: string[] = [];

  if (baseEnsureDailyTrigger(CORE_DEFAULTS.DAILY_TRIGGER_HANDLER, CORE_DEFAULTS.DAILY_TRIGGER_HOUR)) {
    triggersRegistered.push(CORE_DEFAULTS.DAILY_TRIGGER_HANDLER);
  }
  if (baseEnsureWeeklyTrigger(CORE_DEFAULTS.WEEKLY_TRIGGER_HANDLER, 'SUNDAY', CORE_DEFAULTS.WEEKLY_TRIGGER_HOUR)) {
    triggersRegistered.push(CORE_DEFAULTS.WEEKLY_TRIGGER_HANDLER);
  }

  const healthReport = coreRunDailyMaintenanceJob(hooks);

  return {
    ok: true,
    rootFolderName: boot.rootFolderName,
    rootFolderId: boot.rootFolderId,
    masterKid: boot.masterKid,
    recoveryCodeGenerated: boot.recoveryCodeGenerated,
    triggersRegistered,
    healthReport,
  };
}
