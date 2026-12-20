/**
 * @layer types
 * @responsibility 定義 Tier 2 (core) 核心治理引擎之角色、請求信封、宣告式 Action、Middleware 與生命週期鉤子契約
 * @sideEffects 無
 * @invariants 零執行期外部依賴；完全相容 CoreApiRequest / CoreApiResponse 外部 HTTP 協定
 */

import type {
  BaseAuthContext,
  BaseDailyHealthReport,
  BaseStorageZone,
  BaseVerifiedIdentity,
  BaseWeeklyBackupResult,
} from './base';

export type CoreUserRole = 'GUEST' | 'MEMBER' | 'EDITOR' | 'ADMIN' | 'OWNER';

export type CoreAccountStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';

export type CoreStorageZone = BaseStorageZone;

export type CoreHttpMethod = 'GET' | 'POST';

export interface CoreWhitelistEntry {
  email: string;
  name?: string;
  role: CoreUserRole;
  status: CoreAccountStatus;
  expiresAt?: string | null;
  externalRef?: string;
  note?: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface CoreWhitelistUserView extends CoreWhitelistEntry {
  effectiveStatus: CoreAccountStatus;
}

export interface CoreWhitelistListFilter {
  role?: CoreUserRole;
  status?: CoreAccountStatus;
  keyword?: string;
}

export interface CoreWhitelistListResult {
  users: CoreWhitelistUserView[];
  total: number;
  updatedAt: string;
}

export interface CoreWhitelistRemoveResult {
  removed: boolean;
  email: string;
}

export interface CoreWhitelistStore {
  users: Record<string, CoreWhitelistEntry>;
  updatedAt: string;
}

export interface CoreOpsSettings {
  readOnlyMode: boolean;
  dirtyFlag: boolean;
  lastBackupAt?: string | null;
  backupCursor?: string | null;
  updatedAt: string;
  updatedBy?: string;
}

export interface CoreResolvedUserAccess {
  role: CoreUserRole;
  status: CoreAccountStatus;
  entry: CoreWhitelistEntry | null;
}

export interface CoreAuthStatusResult {
  authenticated: boolean;
  email: string | null;
  name: string | null;
  externalRef: string | null;
  role: CoreUserRole;
  accountStatus: CoreAccountStatus;
  deviceBound: boolean;
  requiresAdminApproval: boolean;
}

export interface CoreDeviceSummary {
  email: string;
  deviceId: string;
  label: string;
  boundAt: string;
  expiresAt: string;
  isCurrentDevice: boolean;
}

export interface CoreDeviceListResult {
  email: string;
  devices: CoreDeviceSummary[];
}

export interface CoreApiRequest {
  requestId?: string;
  idempotencyKey?: string;
  sitePath?: string;
  action: string;
  lang?: string;
  httpMethod?: CoreHttpMethod;
  auth?: BaseAuthContext;
  payload?: Record<string, unknown>;
}

export interface CoreApiResponseMeta {
  serverTime: string;
  role: CoreUserRole;
  readOnlyMode: boolean;
  version: string;
}

export interface CoreApiResponse<T = unknown> {
  ok: boolean;
  requestId: string;
  code: string;
  message: string;
  data: T | null;
  meta: CoreApiResponseMeta;
}

export interface CoreRequestContext {
  requestId: string;
  sitePath: string;
  lang: string;
  httpMethod: CoreHttpMethod;
  identity: BaseVerifiedIdentity | null;
  role: CoreUserRole;
  accountStatus: CoreAccountStatus;
  readOnlyMode: boolean;
}

export interface CoreActionDefinition<TPayload = Record<string, unknown>, TResult = unknown> {
  minRole: CoreUserRole;
  isWriteAction: boolean;
  requiresActiveAccount?: boolean;
  allowGet?: boolean;
  bypassDevice2fa?: boolean;
  handler: (ctx: CoreRequestContext, payload: TPayload, auth: BaseAuthContext) => TResult;
}

export interface CoreMiddlewareContext {
  request: CoreApiRequest;
  ctx: CoreRequestContext;
  actionName: string;
  actionDef: CoreActionDefinition;
  auth: BaseAuthContext;
  payload: Record<string, unknown>;
}

export type CoreMiddleware = (mCtx: CoreMiddlewareContext, next: () => unknown) => unknown;

export type CoreAlertSeverity = 'WARN' | 'ERROR' | 'CRITICAL';

export interface CoreAlertEvent {
  severity: CoreAlertSeverity;
  code: string;
  source: 'scheduler.daily' | 'scheduler.weekly' | 'ssot.mutate';
  sitePath?: string;
  message: string;
  detail?: Record<string, unknown>;
  ts: string;
}

export interface CoreLifecycleHooks {
  onBeforeValidate?: (ctx: CoreRequestContext, targetPath: string, payload: unknown) => void;
  onAfterWrite?: (ctx: CoreRequestContext, targetPath: string, writtenData: unknown) => void;
  onResolveUserRole?: (email: string, sitePath: string) => CoreUserRole | null;
  onDailyMaintenance?: (sitePath: string) => void;
  onWeeklyBackup?: () => void;
  onAlert?: (event: CoreAlertEvent) => void;
}

export interface CoreBundleReadItem {
  key: string;
  zone: CoreStorageZone;
  fileName: string;
}

export interface CoreBundleReadEntry {
  ok: boolean;
  code?: string;
  data: unknown;
  lastUpdated?: string | null;
}

export interface CoreMutateOptions {
  zone: CoreStorageZone;
  fileName: string;
  payload: unknown;
  expectedLastUpdated?: string | null;
  skipLockCheck?: boolean;
}

export interface CoreMutateResult {
  lastUpdated: string;
  projectionOk: boolean;
  projectionWarning?: string;
}

export interface CoreSchemaMigrationSpec {
  /** 嚴格對應 `${zone}/${fileName}`（例如 `'data/club-members.json'`），防範跨區誤匹配 */
  resourceKey: string;
  /** 最新目標 Schema 版本號（正整數 ≥ 1） */
  currentVersion: number;
  /** 選填：自訂版本偵測函式（供純 JSON 陣列檔使用）；預設讀取 plain object 的 `_schemaVersion`（無則視為 0） */
  detectVersion?: (raw: unknown) => number;
  /** 逐步升級純函式映射表：key 為來源版本號（例：0 -> 1、1 -> 2），嚴禁就地修改傳入物件 */
  steps: Readonly<Record<number, (data: unknown) => unknown>>;
}

export interface CoreSchemaMigrationApplyResult<T = unknown> {
  data: T;
  fromVersion: number;
  toVersion: number;
  isMigrated: boolean;
  stepsApplied: number;
}

export interface CoreSsotMigrateResult {
  zone: CoreStorageZone;
  fileName: string;
  resourceKey: string;
  fromVersion: number;
  toVersion: number;
  isMigrated: boolean;
  stepsApplied: number;
  lastUpdated: string | null;
}

export interface CoreGuestPassRecord {
  passId: string;
  codeHash: string;
  targetFile: string;
  label: string;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
}

export interface CoreGuestPassCreateResult {
  passId: string;
  passCode: string;
  targetFile: string;
  expiresAt: string;
}

export interface CoreGuestPassRedeemResult {
  passId: string;
  label: string;
  expiresAt: string;
  content: unknown;
}

export interface CoreSystemMetricsResult {
  sitePath: string;
  version: string;
  rootFolderName: string;
  heartbeatHealthy: boolean;
  hoursSinceLastBeat: number;
  remainingMailQuota: number;
  readOnlyMode: boolean;
  dirtyFlag: boolean;
  lastBackupAt: string | null;
}

export interface CorePurgeStorageResult {
  cleanedSnapshots: number;
  purgedTrashCount: number;
  flushedAuditRows: number;
}

export interface CoreSheetSyncPreviewResult {
  sheetId: string;
  sheetName: string;
  totalRows: number;
  validRows: number;
  skippedDuplicateRows: number;
  invalidRows: Array<{ rowNumber: number; reason: string }>;
  previewSample: Array<Record<string, unknown>>;
}

export interface CoreSheetSyncCommitResult {
  sheetId: string;
  sheetName: string;
  committedCount: number;
  skippedDuplicateCount: number;
  totalProcessedKeys: number;
  lastUpdated: string;
}

export type CoreExportFormat = 'json' | 'csv';

export interface CoreExportResult {
  format: CoreExportFormat;
  content: string;
  recordCount: number;
}

export type CoreExportStrategy = (sanitizedRecords: Array<Record<string, unknown>>) => string;

export type CoreContextBundleFormat = 'ai-md' | 'ai-json';

export type CoreRedactionMode = 'drop' | 'mask' | 'pseudonymize' | 'truncate';

export interface CoreContextFieldRedaction {
  mode: CoreRedactionMode;
  prefix?: string;
  maxChars?: number;
}

export interface CoreContextFieldDef {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'string[]' | 'enum';
  description: string;
  enumMeanings?: Record<string, string>;
  redaction?: CoreContextFieldRedaction;
}

export interface CoreContextBundleLoadResult {
  dataVersion: string;
  appliedFilterSummary?: Record<string, unknown>;
  records: Array<Record<string, unknown>>;
}

export interface CoreContextBundleSpec {
  bundleId: string;
  title: string;
  specVersion: string;
  minRole?: 'EDITOR' | 'ADMIN' | 'OWNER';
  businessRules: ReadonlyArray<string>;
  fields: ReadonlyArray<CoreContextFieldDef>;
  suggestedPrompts?: ReadonlyArray<string>;
  maxRecords?: number;
  loadRecords: (ctx: CoreRequestContext, filter: Record<string, unknown>) => CoreContextBundleLoadResult;
}

export interface CoreContextBundleRequest {
  bundleId: string;
  format?: CoreContextBundleFormat;
  filter?: Record<string, unknown>;
  extraDropFields?: string[];
  extraMaskFields?: string[];
  chunkIndex?: number;
  maxCharsPerChunk?: number;
}

export interface CoreContextBundleSummary {
  bundleId: string;
  title: string;
  specVersion: string;
  minRole: 'EDITOR' | 'ADMIN' | 'OWNER';
  fieldCount: number;
  maxRecords: number;
  defaultRedactions: Array<{ field: string; mode: CoreRedactionMode }>;
}

export interface CoreContextBundleResult {
  bundleId: string;
  format: CoreContextBundleFormat;
  bundleDigest: string;
  chunkIndex: number;
  totalChunks: number;
  hasMore: boolean;
  totalRecords: number;
  chunkRecordCount: number;
  estimatedTokens: number;
  appliedRedactions: Array<{ field: string; mode: CoreRedactionMode }>;
  content: string;
}

export interface CoreAnalyticsSummary {
  date: string;
  counters: Record<string, number>;
  updatedAt: string;
}

export interface CoreInitSystemResult {
  ok: boolean;
  rootFolderName: string;
  rootFolderId: string;
  masterKid: string;
  recoveryCodeGenerated: boolean;
  triggersRegistered: string[];
  healthReport: BaseDailyHealthReport;
}

export interface CoreWeeklyBackupJobResult extends BaseWeeklyBackupResult {
  clearedDirtySites?: string[];
}
