/**
 * @layer types
 * @responsibility 定義 gas-core 套件工廠（createGasApp）、GAS 入口實例與建置工具（gas-core/build）型別契約
 * @sideEffects 無
 * @invariants 零執行期外部依賴；支援下游業務專案以強型別 ESM 組裝應用與建置 GAS bundle
 */

import type { BaseDailyHealthReport } from './base';
import type {
  CoreActionDefinition,
  CoreApiRequest,
  CoreApiResponse,
  CoreInitSystemResult,
  CoreLifecycleHooks,
  CoreMiddleware,
  CoreSchemaMigrationSpec,
  CoreWeeklyBackupJobResult,
} from './core';
import type { CoreContextBundleSpec } from './schema';

export interface GasAppConfig {
  actions?: Record<string, CoreActionDefinition>;
  hooks?: CoreLifecycleHooks;
  middlewares?: CoreMiddleware[];
  contextBundles?: ReadonlyArray<CoreContextBundleSpec>;
  migrations?: ReadonlyArray<CoreSchemaMigrationSpec>;
}

export interface GasAppInstance {
  readonly actionRegistry: Readonly<Record<string, CoreActionDefinition>>;
  readonly hooks: CoreLifecycleHooks;
  dispatch: (req: CoreApiRequest) => CoreApiResponse;
  doGet: (e: GoogleAppsScript.Events.DoGet) => GoogleAppsScript.Content.TextOutput;
  doPost: (e: GoogleAppsScript.Events.DoPost) => GoogleAppsScript.Content.TextOutput;
  initOrVerifySystem: () => CoreInitSystemResult;
  runDailyMaintenanceJob: () => BaseDailyHealthReport;
  runWeeklyBackupJob: (onlyIfDirty?: boolean) => CoreWeeklyBackupJobResult;
}

export interface GasBuildOptions {
  entry?: string;
  outDir?: string;
  outFileName?: string;
  appsscriptPath?: string;
  htmlGlobDir?: string;
  minify?: boolean;
  requiredEntries?: string[];
}

export interface GasBundleVerifyResult {
  ok: boolean;
  bundlePath: string;
  foundEntries: string[];
  missingEntries: string[];
}

export interface GasBuildResult {
  bundlePath: string;
  copiedFiles: string[];
  verifyResult: GasBundleVerifyResult;
}
