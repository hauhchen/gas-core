/**
 * @layer core
 * @responsibility 稽核日誌查詢與歷史快照版本還原之極薄治理外殼（全權委派 base WAL/Sheet 與快照原語）
 * @sideEffects base/audit-archive, base/audit-buffer, base/history-snapshot, core/json-engine
 * @invariants 查詢與還原必為 ADMIN 以上；還原快照必受 readOnlyMode 限制並由 base 層攔截跨檔還原；零直接 GAS API 呼叫
 */

import { baseReadAuditLogs } from '../base/audit-archive';
import { baseAppendAuditLog } from '../base/audit-buffer';
import { BASE_ERRORS } from '../base/config';
import { baseListHistorySnapshots, baseReadHistorySnapshot } from '../base/history-snapshot';
import { baseAssertSafeFileName } from '../base/json-utils';
import type { BaseAuditLogRecord, BaseHistorySnapshotInfo } from '../types/base';
import type {
  CoreLifecycleHooks,
  CoreMutateResult,
  CoreRequestContext,
  CoreSchemaMigrationSpec,
  CoreStorageZone,
} from '../types/core';
import { GasAppError, isGasAppError } from '../types/error';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';
import { coreMutateSsot } from './json-engine';
import { coreMigrateSsotData } from './schema-migration';

/** 查詢最近的操作稽核日誌（ADMIN 以上；自動合併熱緩衝小檔與冷歸檔 Google Sheet） */
export function coreListAuditLogs(ctx: CoreRequestContext, limit = 50): BaseAuditLogRecord[] {
  coreAssertMinRole(ctx, 'ADMIN');
  return baseReadAuditLogs(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, limit);
}

/** 列出指定檔案的 _history/ 快照清單（ADMIN 以上） */
export function coreListHistorySnapshots(
  ctx: CoreRequestContext,
  zone: CoreStorageZone,
  fileName: string
): BaseHistorySnapshotInfo[] {
  coreAssertMinRole(ctx, 'ADMIN');
  return baseListHistorySnapshots(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, zone, fileName);
}

/** 從指定歷史快照還原檔案內容（ADMIN 以上，受 readOnlyMode 保護；若已註冊遷移規則會自動升級舊快照至最新版） */
export function coreRestoreHistorySnapshot(
  ctx: CoreRequestContext,
  zone: CoreStorageZone,
  fileName: string,
  snapshotName: string,
  hooks?: CoreLifecycleHooks,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): CoreMutateResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，無法還原快照');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  const safeName = baseAssertSafeFileName(fileName);
  let restoredPayload: unknown;
  try {
    restoredPayload = baseReadHistorySnapshot(
      CORE_DEFAULTS.ORG_NAMESPACE,
      ctx.sitePath,
      zone,
      safeName,
      snapshotName
    );
  } catch (err: unknown) {
    if (isGasAppError(err)) {
      if (err.code === BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND) {
        throw new GasAppError(CORE_ERRORS.ERR_CORE_NOT_FOUND, err.message);
      }
      if (err.code === BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD) {
        throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, err.message);
      }
    }
    throw err;
  }

  const migratedPayload = coreMigrateSsotData(`${zone}/${safeName}`, restoredPayload, migrationRegistry).data;

  const result = coreMutateSsot(
    ctx,
    {
      zone,
      fileName: safeName,
      payload: migratedPayload,
      skipLockCheck: true,
    },
    hooks,
    migrationRegistry
  );

  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'HISTORY_RESTORE',
    actor: ctx.identity ? ctx.identity.email : 'admin',
    resourceKey: `${zone}/${safeName}`,
    snapshotName,
    lastUpdated: result.lastUpdated,
  });

  return result;
}
