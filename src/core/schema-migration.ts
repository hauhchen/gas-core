/**
 * @layer core
 * @responsibility SSOT Schema 版本偵測、純函式遷移註冊表與記憶體內惰性遷移引擎（支援正向版本保護與寫入版本標記）
 * @sideEffects 無（純函式，零 GAS I/O）
 * @invariants 遷移絕不就地修改原輸入物件；實際版本高於 currentVersion 必採 Fail-Closed 拋出 ERR_CORE_SCHEMA_VERSION_UNSUPPORTED；純陣列不強塞 _schemaVersion
 */

import { baseAssertSafeFileName } from '../base/json-utils';
import type {
  CoreSchemaMigrationApplyResult,
  CoreSchemaMigrationSpec,
  CoreStorageZone,
} from '../types/core';
import { GasAppError } from '../types/error';
import { CORE_ERRORS } from './config';

export const CORE_SCHEMA_VERSION_FIELD = '_schemaVersion';

export const CORE_SCHEMA_MIGRATION_LIMITS = Object.freeze({
  MAX_MIGRATION_STEPS_LIMIT: 50,
});

const VALID_STORAGE_ZONES: Readonly<Record<CoreStorageZone, boolean>> = Object.freeze({
  public: true,
  member: true,
  data: true,
  _vault: true,
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneJsonValue<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function assertValidResourceKey(rawKey: string): string {
  const key = String(rawKey || '').trim();
  const slashIdx = key.indexOf('/');
  if (slashIdx <= 0 || slashIdx === key.length - 1) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `無效之遷移 resourceKey (${key})，格式必須為 <zone>/<fileName>`
    );
  }
  const zone = key.slice(0, slashIdx) as CoreStorageZone;
  const fileName = key.slice(slashIdx + 1);
  if (!Object.prototype.hasOwnProperty.call(VALID_STORAGE_ZONES, zone)) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
      `不支援之遷移儲存分區 (${zone})，僅允許 public / member / data / _vault`
    );
  }
  const safeFile = baseAssertSafeFileName(fileName);
  return `${zone}/${safeFile}`;
}

/** 建立唯讀 Schema 遷移註冊表（啟動期嚴格驗證 resourceKey 唯一性、版本號與純函式步驟表） */
export function coreCreateMigrationRegistry(
  specs?: ReadonlyArray<CoreSchemaMigrationSpec>
): Readonly<Record<string, CoreSchemaMigrationSpec>> {
  const registry: Record<string, CoreSchemaMigrationSpec> = {};
  (specs || []).forEach((spec) => {
    if (!spec || typeof spec !== 'object') {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '無效之 Schema 遷移定義');
    }
    const resourceKey = assertValidResourceKey(spec.resourceKey);
    if (Object.prototype.hasOwnProperty.call(registry, resourceKey)) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
        `重複註冊 Schema 遷移資源 (${resourceKey})`
      );
    }
    if (typeof spec.currentVersion !== 'number' || !Number.isInteger(spec.currentVersion) || spec.currentVersion < 1) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
        `遷移目標版本 (${String(spec.currentVersion)}) 必須為大於等於 1 的正整數`
      );
    }
    if (!spec.steps || typeof spec.steps !== 'object' || Array.isArray(spec.steps)) {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, `遷移定義 (${resourceKey}) 缺少有效 steps 對應表`);
    }
    Object.keys(spec.steps).forEach((stepKey) => {
      if (!/^(0|[1-9]\d*)$/.test(stepKey)) {
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
          `遷移步驟鍵值 (${stepKey}) 必須為非負整數字串`
        );
      }
      const ver = Number(stepKey);
      if (ver >= spec.currentVersion) {
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
          `遷移步驟鍵值 (${stepKey}) 超出有效範圍 (0 ~ ${spec.currentVersion - 1})`
        );
      }
      if (typeof spec.steps[ver] !== 'function') {
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
          `遷移步驟 (${resourceKey} v${stepKey}) 必須為純函式`
        );
      }
    });
    registry[resourceKey] = {
      ...spec,
      resourceKey,
    };
  });
  return Object.freeze(registry);
}

/** 偵測資料本體目前所屬之 Schema 版本號（預設讀取 plain object 的 _schemaVersion，無則回傳 0） */
export function coreResolveSchemaVersion(raw: unknown, spec: CoreSchemaMigrationSpec): number {
  if (spec.detectVersion) {
    const detected = spec.detectVersion(raw);
    if (typeof detected !== 'number' || !Number.isInteger(detected) || detected < 0) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
        `自訂版本偵測回傳無效版本號 (${String(detected)})`
      );
    }
    return detected;
  }
  const versionField = CORE_SCHEMA_VERSION_FIELD;
  if (isPlainRecord(raw) && Object.prototype.hasOwnProperty.call(raw, versionField) && raw[versionField] !== undefined) {
    const ver = raw[versionField];
    if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 0) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
        `資料之 ${versionField} 欄位格式無效 (${String(ver)})`
      );
    }
    return ver;
  }
  return 0;
}

/** 於記憶體內執行不可變之惰性遷移（支援 v0 -> v1 -> ... -> currentVersion，高版本 Fail-Closed 拒絕） */
export function coreMigrateSsotData<T = unknown>(
  resourceKey: string,
  raw: unknown,
  registry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): CoreSchemaMigrationApplyResult<T> {
  if (!registry || !Object.prototype.hasOwnProperty.call(registry, resourceKey)) {
    return {
      data: raw as T,
      fromVersion: 0,
      toVersion: 0,
      isMigrated: false,
      stepsApplied: 0,
    };
  }

  const spec = registry[resourceKey];
  const fromVersion = coreResolveSchemaVersion(raw, spec);

  if (fromVersion > spec.currentVersion) {
    throw new GasAppError(
      CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
      `資源 ${resourceKey} 之資料版本 (v${fromVersion}) 高於系統支援版本 (v${spec.currentVersion})，已拒絕讀寫以防止欄位遺失`
    );
  }

  if (fromVersion === spec.currentVersion) {
    return {
      data: raw as T,
      fromVersion,
      toVersion: fromVersion,
      isMigrated: false,
      stepsApplied: 0,
    };
  }

  let curVersion = fromVersion;
  let curData: unknown = raw;
  let stepsApplied = 0;
  const versionField = CORE_SCHEMA_VERSION_FIELD;

  while (curVersion < spec.currentVersion) {
    if (stepsApplied >= CORE_SCHEMA_MIGRATION_LIMITS.MAX_MIGRATION_STEPS_LIMIT) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
        `資源 ${resourceKey} 遷移步數超過安全上限 (${CORE_SCHEMA_MIGRATION_LIMITS.MAX_MIGRATION_STEPS_LIMIT})`
      );
    }
    if (!Object.prototype.hasOwnProperty.call(spec.steps, curVersion)) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
        `資源 ${resourceKey} 缺少由 v${curVersion} 升至 v${curVersion + 1} 之遷移步驟`
      );
    }
    const nextData = spec.steps[curVersion](cloneJsonValue(curData));
    if (nextData === undefined) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
        `資源 ${resourceKey} 由 v${curVersion} 升至 v${curVersion + 1} 之遷移結果不可為 undefined`
      );
    }
    curVersion += 1;
    stepsApplied += 1;
    curData = isPlainRecord(nextData) ? { ...nextData, [versionField]: curVersion } : nextData;
  }

  return {
    data: curData as T,
    fromVersion,
    toVersion: curVersion,
    isMigrated: stepsApplied > 0,
    stepsApplied,
  };
}

/** 寫入前正規化資料之 Schema 版本：顯式帶舊版本者自動升級；無版本號之新 plain object 自動標記最新 _schemaVersion */
export function coreNormalizeWritePayloadVersion(
  resourceKey: string,
  payload: unknown,
  registry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): unknown {
  if (!registry || !Object.prototype.hasOwnProperty.call(registry, resourceKey)) {
    return payload;
  }

  const spec = registry[resourceKey];
  const versionField = CORE_SCHEMA_VERSION_FIELD;

  if (isPlainRecord(payload)) {
    const hasExplicitVersion =
      Object.prototype.hasOwnProperty.call(payload, versionField) && payload[versionField] !== undefined;
    if (hasExplicitVersion) {
      return coreMigrateSsotData(resourceKey, payload, registry).data;
    }
    if (spec.detectVersion) {
      const detected = coreResolveSchemaVersion(payload, spec);
      if (detected > spec.currentVersion) {
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
          `資源 ${resourceKey} 之寫入資料版本 (v${detected}) 高於系統支援版本 (v${spec.currentVersion})`
        );
      }
    }
    return { ...payload, [versionField]: spec.currentVersion };
  }

  if (spec.detectVersion) {
    const detected = coreResolveSchemaVersion(payload, spec);
    if (detected > spec.currentVersion) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_SCHEMA_VERSION_UNSUPPORTED,
        `資源 ${resourceKey} 之寫入資料版本 (v${detected}) 高於系統支援版本 (v${spec.currentVersion})`
      );
    }
  }
  return payload;
}
