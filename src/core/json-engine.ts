/**
 * @layer core
 * @responsibility Template Method SSOT 寫入交易引擎、分區權限聚合讀取與整檔軟刪除治理外殼
 * @sideEffects base/storage, base/lock, base/system-health, base/audit-buffer, CoreLifecycleHooks
 * @invariants 所有寫入必依序通過 readOnlyMode、RBAC、熔斷、編輯鎖、onBeforeValidate、樂觀鎖寫入、稽核、onAfterWrite；零直接 GAS API 呼叫
 */

import { baseAppendAuditLog } from '../base/audit-buffer';
import { BASE_ERRORS, baseFormatErrorMessage } from '../base/config';
import { baseAssertSafeFileName, baseProjectJsonLang } from '../base/json-utils';
import { baseCheckWriteLockPermission } from '../base/lock';
import { baseLogWarn } from '../base/logger';
import { baseReadJson, baseSoftDeleteJson, baseWriteJson } from '../base/storage';
import { baseCheckAndIncrementWriteCircuit } from '../base/system-health';
import type {
  CoreBundleReadEntry,
  CoreBundleReadItem,
  CoreLifecycleHooks,
  CoreMutateOptions,
  CoreMutateResult,
  CoreRequestContext,
  CoreSchemaMigrationSpec,
  CoreSsotMigrateResult,
  CoreStorageZone,
} from '../types/core';
import { GasAppError } from '../types/error';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';
import { coreMarkBackupDirty, coreNotifyAlertHook } from './ops-service';
import { coreMigrateSsotData, coreNormalizeWritePayloadVersion } from './schema-migration';
import { coreGetActorInfo, coreParseErrorCodeAndMessage } from './utils';

const VALID_SSOT_ZONES: Readonly<Record<CoreStorageZone, boolean>> = Object.freeze({
  public: true,
  member: true,
  data: true,
  _vault: true,
});

/** 讀取單一 SSOT JSON 檔案並套用記憶體內惰性遷移與多語系投影 */
export function coreReadSsot<T = unknown>(
  ctx: CoreRequestContext,
  zone: CoreStorageZone,
  fileName: string,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): T | null {
  const safeName = baseAssertSafeFileName(fileName);
  const res = baseReadJson<T>(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, zone, safeName);
  if (!res.ok || res.data === null) {
    return null;
  }
  const migrated = coreMigrateSsotData<T>(`${zone}/${safeName}`, res.data, migrationRegistry).data;
  return baseProjectJsonLang(migrated, ctx.lang, CORE_DEFAULTS.DEFAULT_LANG) as T;
}

/** 單次多檔聚合讀取（Bundle Read，依角色逐項過濾越權分區並套用惰性遷移，不中斷其餘合法項目） */
export function coreReadBundle(
  ctx: CoreRequestContext,
  items: CoreBundleReadItem[],
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): Record<string, CoreBundleReadEntry> {
  const resultMap: Record<string, CoreBundleReadEntry> = {};

  (items || []).forEach((item) => {
    if (!item || !item.key || !item.zone || !item.fileName) {
      return;
    }
    let safeName: string;
    try {
      if (item.zone === 'member') {
        coreAssertMinRole(ctx, 'MEMBER');
      } else if (item.zone === 'data') {
        coreAssertMinRole(ctx, 'EDITOR');
      } else if (item.zone === '_vault') {
        coreAssertMinRole(ctx, 'ADMIN');
      }
      safeName = baseAssertSafeFileName(item.fileName);
    } catch (itemErr: unknown) {
      const parsed = coreParseErrorCodeAndMessage(itemErr, CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN);
      resultMap[item.key] = { ok: false, code: parsed.code, data: null };
      return;
    }

    const readRes = baseReadJson(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, item.zone, safeName);
    if (!readRes.ok) {
      resultMap[item.key] = {
        ok: false,
        code: readRes.code,
        data: null,
      };
      return;
    }

    try {
      const migrated = coreMigrateSsotData(`${item.zone}/${safeName}`, readRes.data, migrationRegistry).data;
      resultMap[item.key] = {
        ok: true,
        data: baseProjectJsonLang(migrated, ctx.lang, CORE_DEFAULTS.DEFAULT_LANG),
        lastUpdated: readRes.lastUpdated,
      };
    } catch (migErr: unknown) {
      const parsed = coreParseErrorCodeAndMessage(migErr, CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED);
      resultMap[item.key] = { ok: false, code: parsed.code, data: null };
    }
  });

  return resultMap;
}

/** Template Method 標準 SSOT 寫入交易原語（唯讀 -> RBAC -> 熔斷 -> 90s 鎖 -> 版本正規化 -> onBeforeValidate -> 寫入快照 -> 稽核 -> onAfterWrite） */
export function coreMutateSsot(
  ctx: CoreRequestContext,
  opts: CoreMutateOptions,
  hooks?: CoreLifecycleHooks,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): CoreMutateResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，已暫停寫入');
  }

  const safeName = baseAssertSafeFileName(opts.fileName);
  if (opts.zone === '_vault') {
    coreAssertMinRole(ctx, 'ADMIN');
  } else {
    coreAssertMinRole(ctx, 'EDITOR');
  }

  const circuit = baseCheckAndIncrementWriteCircuit();
  if (!circuit.allowed) {
    coreNotifyAlertHook(hooks, {
      severity: 'CRITICAL',
      code: BASE_ERRORS.ERR_BASE_CIRCUIT_OPEN,
      source: 'ssot.mutate',
      sitePath: ctx.sitePath,
      message: '系統寫入頻率過高，已觸發寫入熔斷保護',
      detail: { zone: opts.zone, fileName: safeName, currentCount: circuit.currentCount, limit: circuit.limit },
    });
    throw new GasAppError(BASE_ERRORS.ERR_BASE_CIRCUIT_OPEN, '系統寫入頻率過高，已觸發熔斷保護');
  }

  const actor = coreGetActorInfo(ctx, 'system');
  const resourceKey = `${opts.zone}/${safeName}`;

  if (!opts.skipLockCheck) {
    const lockPerm = baseCheckWriteLockPermission(
      CORE_DEFAULTS.ORG_NAMESPACE,
      ctx.sitePath,
      resourceKey,
      actor.email,
      actor.deviceId
    );
    if (!lockPerm.allowed && lockPerm.holder) {
      throw new GasAppError(
        BASE_ERRORS.ERR_BASE_LOCK_CONFLICT,
        `資源目前由 ${lockPerm.holder.holderEmail} 鎖定編輯中`
      );
    }
  }

  const normalizedPayload = coreNormalizeWritePayloadVersion(resourceKey, opts.payload, migrationRegistry);

  // 1. 強型別寫前驗證鉤子（不通過直接拋出 ERR_APP_* 中止寫入）
  if (hooks?.onBeforeValidate) {
    hooks.onBeforeValidate(ctx, resourceKey, normalizedPayload);
  }

  // 2. 樂觀鎖寫入與寫前快照
  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    opts.zone,
    safeName,
    normalizedPayload,
    opts.expectedLastUpdated ?? null,
    actor.email
  );
  if (!writeRes.ok || !writeRes.lastUpdated) {
    throw new GasAppError(writeRes.code, writeRes.message);
  }

  // 3. 寫入熱緩衝稽核日誌並標記 Dirty Flag
  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'SSOT_MUTATE',
    actor: actor.email,
    deviceId: actor.deviceId,
    resourceKey,
    lastUpdated: writeRes.lastUpdated,
  });
  coreMarkBackupDirty(ctx.sitePath);

  // 4. Best-Effort 觸發視圖投影鉤子（投影失敗不回滾已成功的 SSOT 寫入）
  let projectionOk = true;
  let projectionWarning: string | undefined;
  if (hooks?.onAfterWrite) {
    try {
      hooks.onAfterWrite(ctx, resourceKey, normalizedPayload);
    } catch (err: unknown) {
      projectionOk = false;
      projectionWarning = baseFormatErrorMessage(err);
      baseLogWarn('onAfterWrite 視圖投影警告', {
        layer: 'core',
        requestId: ctx.requestId,
        sitePath: ctx.sitePath,
        resourceKey,
        errorMessage: projectionWarning,
      });
    }
  }

  return {
    lastUpdated: writeRes.lastUpdated,
    projectionOk,
    projectionWarning,
  };
}

/** 整檔軟刪除治理外殼（驗唯讀與 ADMIN 權限後委派 baseSoftDeleteJson） */
export function coreSoftDeleteFile(
  ctx: CoreRequestContext,
  zone: CoreStorageZone,
  fileName: string
): CoreMutateResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  const actor = coreGetActorInfo(ctx, 'system');
  const delRes = baseSoftDeleteJson(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, zone, fileName, actor.email);
  if (!delRes.ok) {
    const mappedCode =
      delRes.code === BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND ? CORE_ERRORS.ERR_CORE_NOT_FOUND : delRes.code;
    throw new GasAppError(mappedCode, delRes.message);
  }

  coreMarkBackupDirty(ctx.sitePath);
  return {
    lastUpdated: delRes.deletedAt || new Date().toISOString(),
    projectionOk: true,
  };
}

/** 手動將指定 SSOT 舊檔落盤升級至最新 Schema 版本（ADMIN 以上，受唯讀、編輯鎖、樂觀鎖、寫前快照與 WAL 稽核保護；已為新版時冪等免寫） */
export function coreMigrateSsotFile(
  ctx: CoreRequestContext,
  zone: CoreStorageZone,
  fileName: string,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>,
  hooks?: CoreLifecycleHooks
): CoreSsotMigrateResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，無法執行 Schema 遷移');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  if (!Object.prototype.hasOwnProperty.call(VALID_SSOT_ZONES, zone)) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, `無效之儲存分區 (${String(zone)})`);
  }
  const safeName = baseAssertSafeFileName(fileName);
  const resourceKey = `${zone}/${safeName}`;

  if (!migrationRegistry || !Object.prototype.hasOwnProperty.call(migrationRegistry, resourceKey)) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `找不到已註冊之 Schema 遷移規格 (${resourceKey})`
    );
  }

  const readRes = baseReadJson(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, zone, safeName);
  if (!readRes.ok || readRes.data === null) {
    const mappedCode =
      readRes.code === BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND ? CORE_ERRORS.ERR_CORE_NOT_FOUND : readRes.code;
    throw new GasAppError(mappedCode, `找不到目標 SSOT 檔案 (${resourceKey})`);
  }

  const migrated = coreMigrateSsotData(resourceKey, readRes.data, migrationRegistry);
  if (!migrated.isMigrated) {
    return {
      zone,
      fileName: safeName,
      resourceKey,
      fromVersion: migrated.fromVersion,
      toVersion: migrated.toVersion,
      isMigrated: false,
      stepsApplied: 0,
      lastUpdated: readRes.lastUpdated,
    };
  }

  const mutateRes = coreMutateSsot(
    ctx,
    {
      zone,
      fileName: safeName,
      payload: migrated.data,
      expectedLastUpdated: readRes.lastUpdated,
      skipLockCheck: false,
    },
    hooks,
    migrationRegistry
  );

  const actor = coreGetActorInfo(ctx, 'admin');
  baseAppendAuditLog(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, {
    action: 'SSOT_MIGRATE',
    actor: actor.email,
    deviceId: actor.deviceId,
    resourceKey,
    fromVersion: migrated.fromVersion,
    toVersion: migrated.toVersion,
    stepsApplied: migrated.stepsApplied,
    lastUpdated: mutateRes.lastUpdated,
  });

  return {
    zone,
    fileName: safeName,
    resourceKey,
    fromVersion: migrated.fromVersion,
    toVersion: migrated.toVersion,
    isMigrated: true,
    stepsApplied: migrated.stepsApplied,
    lastUpdated: mutateRes.lastUpdated,
  };
}
