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
  CoreAlertEvent,
  CoreLifecycleHooks,
  CoreOpsSettings,
  CorePurgeStorageResult,
  CoreRequestContext,
  CoreSystemMetricsResult,
} from '../types/core';
import { GasAppError } from '../types/error';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';

/** 讀取站台營運治理設定與樂觀鎖版本（_vault/ops-settings.json） */
function loadOpsSettingsWithMeta(sitePath: string): { settings: CoreOpsSettings; lastUpdated: string | null } {
  const res = baseReadJson<CoreOpsSettings>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    sitePath,
    '_vault',
    CORE_DEFAULTS.OPS_SETTINGS_FILE
  );
  if (res.ok && res.data) {
    return { settings: res.data, lastUpdated: res.lastUpdated };
  }
  return {
    settings: {
      readOnlyMode: false,
      dirtyFlag: false,
      lastBackupAt: null,
      backupCursor: null,
      updatedAt: new Date().toISOString(),
    },
    lastUpdated: null,
  };
}

/** 讀取站台營運治理設定（_vault/ops-settings.json） */
export function coreGetOpsSettings(sitePath: string): CoreOpsSettings {
  return loadOpsSettingsWithMeta(sitePath).settings;
}

/** 檢查站台是否已標記資料異動（供髒標記智慧週備份判斷） */
export function coreIsBackupDirty(sitePath: string): boolean {
  return Boolean(coreGetOpsSettings(sitePath).dirtyFlag);
}

/** 標記站台資料已異動（Best-Effort ＋ 樂觀鎖防覆寫 readOnlyMode，不中斷主流程） */
export function coreMarkBackupDirty(sitePath: string): void {
  try {
    const loaded = loadOpsSettingsWithMeta(sitePath);
    if (!loaded.settings.dirtyFlag) {
      loaded.settings.dirtyFlag = true;
      loaded.settings.updatedAt = new Date().toISOString();
      baseWriteJson(
        CORE_DEFAULTS.ORG_NAMESPACE,
        sitePath,
        '_vault',
        CORE_DEFAULTS.OPS_SETTINGS_FILE,
        loaded.settings,
        loaded.lastUpdated,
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

/** 備份完成後重置髒標記並更新 lastBackupAt（含樂觀鎖防覆寫 readOnlyMode） */
export function coreMarkBackupCompleted(sitePath: string): void {
  try {
    const loaded = loadOpsSettingsWithMeta(sitePath);
    const nowIso = new Date().toISOString();
    loaded.settings.dirtyFlag = false;
    loaded.settings.lastBackupAt = nowIso;
    loaded.settings.updatedAt = nowIso;
    baseWriteJson(
      CORE_DEFAULTS.ORG_NAMESPACE,
      sitePath,
      '_vault',
      CORE_DEFAULTS.OPS_SETTINGS_FILE,
      loaded.settings,
      loaded.lastUpdated,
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

/** OWNER 專屬：切換全站 READ_ONLY_MODE 唯讀維護模式（含獨立 OWNER 斷言與樂觀鎖） */
export function coreSetReadOnlyMode(ctx: CoreRequestContext, enabled: boolean): CoreOpsSettings {
  coreAssertMinRole(ctx, 'OWNER');

  const loaded = loadOpsSettingsWithMeta(ctx.sitePath);
  loaded.settings.readOnlyMode = Boolean(enabled);
  loaded.settings.updatedAt = new Date().toISOString();
  loaded.settings.updatedBy = ctx.identity ? ctx.identity.email : 'owner';

  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.OPS_SETTINGS_FILE,
    loaded.settings,
    loaded.lastUpdated,
    loaded.settings.updatedBy
  );
  if (!writeRes.ok) {
    throw new GasAppError(writeRes.code, writeRes.message);
  }

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'SET_READ_ONLY_MODE',
    actor: loaded.settings.updatedBy,
    readOnlyMode: loaded.settings.readOnlyMode,
  });

  return loaded.settings;
}

/** 查詢站台客觀健康指標與配額狀態（ADMIN 以上，system.getMetrics） */
export function coreGetSystemMetrics(ctx: CoreRequestContext): CoreSystemMetricsResult {
  coreAssertMinRole(ctx, 'ADMIN');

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

/** 安全觸發下游 onAlert 告警鉤子（告警失敗絕不中斷主流程） */
export function coreNotifyAlertHook(
  hooks: CoreLifecycleHooks | undefined,
  event: Omit<CoreAlertEvent, 'ts'>
): void {
  if (!hooks?.onAlert) {
    return;
  }
  try {
    hooks.onAlert({
      ...event,
      ts: new Date().toISOString(),
    });
  } catch (err: unknown) {
    baseLogWarn('下游 onAlert 告警鉤子執行異常', {
      layer: 'core',
      code: event.code,
      source: event.source,
      errorMessage: baseFormatErrorMessage(err),
    });
  }
}

/** 空間瘦身工具：清理超量快照、超過 30 天軟刪除垃圾桶並即時歸檔待處理日誌（ADMIN 以上，受 readOnlyMode 保護） */
export function corePurgeExpiredStorage(ctx: CoreRequestContext): CorePurgeStorageResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，無法執行空間清理');
  }
  coreAssertMinRole(ctx, 'ADMIN');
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
