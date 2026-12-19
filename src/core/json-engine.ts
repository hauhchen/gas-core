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
  CoreStorageZone,
} from '../types/core';
import { GasAppError } from '../types/error';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';
import { coreMarkBackupDirty, coreNotifyAlertHook } from './ops-service';
import { coreGetActorInfo, coreParseErrorCodeAndMessage } from './utils';

/** 讀取單一 SSOT JSON 檔案並套用多語系投影 */
export function coreReadSsot<T = unknown>(
  ctx: CoreRequestContext,
  zone: CoreStorageZone,
  fileName: string
): T | null {
  const safeName = baseAssertSafeFileName(fileName);
  const res = baseReadJson<T>(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, zone, safeName);
  if (!res.ok || res.data === null) {
    return null;
  }
  return baseProjectJsonLang(res.data, ctx.lang, CORE_DEFAULTS.DEFAULT_LANG) as T;
}

/** 單次多檔聚合讀取（Bundle Read，依角色逐項過濾越權分區，不中斷其餘合法項目） */
export function coreReadBundle(
  ctx: CoreRequestContext,
  items: CoreBundleReadItem[]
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
    resultMap[item.key] = readRes.ok
      ? {
          ok: true,
          data: baseProjectJsonLang(readRes.data, ctx.lang, CORE_DEFAULTS.DEFAULT_LANG),
          lastUpdated: readRes.lastUpdated,
        }
      : {
          ok: false,
          code: readRes.code,
          data: null,
        };
  });

  return resultMap;
}

/** Template Method 標準 SSOT 寫入交易原語（唯讀 -> RBAC -> 熔斷 -> 90s 鎖 -> onBeforeValidate -> 寫入快照 -> 稽核 -> onAfterWrite） */
export function coreMutateSsot(
  ctx: CoreRequestContext,
  opts: CoreMutateOptions,
  hooks?: CoreLifecycleHooks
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

  // 1. 強型別寫前驗證鉤子（不通過直接拋出 ERR_APP_* 中止寫入）
  if (hooks?.onBeforeValidate) {
    hooks.onBeforeValidate(ctx, resourceKey, opts.payload);
  }

  // 2. 樂觀鎖寫入與寫前快照
  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    opts.zone,
    safeName,
    opts.payload,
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
      hooks.onAfterWrite(ctx, resourceKey, opts.payload);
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
