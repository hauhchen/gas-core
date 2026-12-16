/**
 * @layer core
 * @responsibility 站台營運治理設定（readOnlyMode、dirtyFlag）、健康指標彙整與過期空間瘦身
 * @sideEffects base/storage, base/audit-buffer, base/audit-archive, base/history-snapshot, base/system-health
 * @invariants 切換 readOnlyMode 必須為 OWNER；零直接 GAS API 呼叫（Zero-GAS-IO-in-Core）
 */

import { baseFlushAuditLogsToSheet } from '../base/audit-archive';
import { baseAppendAuditLog } from '../base/audit-buffer';
import { baseFormatErrorMessage, baseResolveActiveRoot } from '../base/config';
import { basePurgeHistorySnapshots } from '../base/history-snapshot';
import { baseLogWarn } from '../base/logger';
import { basePurgeExpiredTrashFiles, baseReadJson, baseWriteJson } from '../base/storage';
import { baseCheckHeartbeatFreshness, baseGetRemainingMailQuota } from '../base/system-health';
import type {
  CoreOpsSettings,
  CorePurgeStorageResult,
  CoreRequestContext,
  CoreSystemMetricsResult,
} from '../types/core';
import { GasAppError } from '../types/error';
import { CORE_DEFAULTS } from './config';

/** 讀取站台營運治理設定（_vault/ops-settings.json） */
export function coreGetOpsSettings(sitePath: string): CoreOpsSettings {
  const res = baseReadJson<CoreOpsSettings>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    sitePath,
    '_vault',
    CORE_DEFAULTS.OPS_SETTINGS_FILE
  );
  if (res.ok && res.data) {
    return res.data;
  }
  return {
    readOnlyMode: false,
    dirtyFlag: false,
    lastBackupAt: null,
    backupCursor: null,
    updatedAt: new Date().toISOString(),
  };
}

/** 檢查站台是否已標記資料異動（供髒標記智慧週備份判斷） */
export function coreIsBackupDirty(sitePath: string): boolean {
  return Boolean(coreGetOpsSettings(sitePath).dirtyFlag);
}

/** 標記站台資料已異動（Best-Effort，不中斷主流程） */
export function coreMarkBackupDirty(sitePath: string): void {
  try {
    const current = coreGetOpsSettings(sitePath);
    if (!current.dirtyFlag) {
      current.dirtyFlag = true;
      current.updatedAt = new Date().toISOString();
      baseWriteJson(
        CORE_DEFAULTS.ORG_NAMESPACE,
        sitePath,
        '_vault',
        CORE_DEFAULTS.OPS_SETTINGS_FILE,
        current,
        null,
        'system'
      );
    }
  } catch (err: unknown) {
    baseLogWarn('標記 dirtyFlag 失敗', {
      layer: 'core',
      sitePath,
      errorMessage: baseFormatErrorMessage(err),
    });
  }
}

/** 備份完成後重置髒標記並更新 lastBackupAt */
export function coreMarkBackupCompleted(sitePath: string): void {
  try {
    const current = coreGetOpsSettings(sitePath);
    const nowIso = new Date().toISOString();
    current.dirtyFlag = false;
    current.lastBackupAt = nowIso;
    current.updatedAt = nowIso;
    baseWriteJson(
      CORE_DEFAULTS.ORG_NAMESPACE,
      sitePath,
      '_vault',
      CORE_DEFAULTS.OPS_SETTINGS_FILE,
      current,
      null,
      'system-backup'
    );
  } catch (err: unknown) {
    baseLogWarn('更新備份完成狀態失敗', {
      layer: 'core',
      sitePath,
      errorMessage: baseFormatErrorMessage(err),
    });
  }
}

/** OWNER 專屬：切換全站 READ_ONLY_MODE 唯讀維護模式（權限由 Router 守衛與呼叫端共同保障） */
export function coreSetReadOnlyMode(ctx: CoreRequestContext, enabled: boolean): CoreOpsSettings {
  const current = coreGetOpsSettings(ctx.sitePath);
  current.readOnlyMode = Boolean(enabled);
  current.updatedAt = new Date().toISOString();
  current.updatedBy = ctx.identity ? ctx.identity.email : 'owner';

  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.OPS_SETTINGS_FILE,
    current,
    null,
    current.updatedBy
  );
  if (!writeRes.ok) {
    throw new GasAppError(writeRes.code, writeRes.message);
  }

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'SET_READ_ONLY_MODE',
    actor: current.updatedBy,
    readOnlyMode: current.readOnlyMode,
  });

  return current;
}

/** 查詢站台客觀健康指標與配額狀態（system.getMetrics） */
export function coreGetSystemMetrics(ctx: CoreRequestContext): CoreSystemMetricsResult {
  const root = baseResolveActiveRoot();
  const hb = baseCheckHeartbeatFreshness();
  const ops = coreGetOpsSettings(ctx.sitePath);

  return {
    sitePath: ctx.sitePath,
    version: CORE_DEFAULTS.VERSION,
    rootFolderName: root.folderName,
    heartbeatHealthy: hb.healthy,
    hoursSinceLastBeat: Math.round(hb.hoursSinceLastBeat * 10) / 10,
    remainingMailQuota: baseGetRemainingMailQuota(),
    readOnlyMode: ops.readOnlyMode,
    dirtyFlag: ops.dirtyFlag,
    lastBackupAt: ops.lastBackupAt || null,
  };
}

/** 空間瘦身工具：清理超量快照、超過 30 天軟刪除垃圾桶並即時歸檔待處理日誌（system.purgeStorage） */
export function corePurgeExpiredStorage(ctx: CoreRequestContext): CorePurgeStorageResult {
  const cleanedSnapshots = basePurgeHistorySnapshots(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath);
  const purgedTrashCount = basePurgeExpiredTrashFiles(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath);
  const flushRes = baseFlushAuditLogsToSheet(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath);

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'PURGE_EXPIRED_STORAGE',
    actor: ctx.identity ? ctx.identity.email : 'admin',
    cleanedSnapshots,
    purgedTrashCount,
    flushedAuditRows: flushRes.rowsArchived,
  });

  return {
    cleanedSnapshots,
    purgedTrashCount,
    flushedAuditRows: flushRes.rowsArchived,
  };
}
