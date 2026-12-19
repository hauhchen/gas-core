/**
 * @layer types
 * @responsibility 定義 Tier 1 (base) 基礎底座所有資料結構、回傳封包與依賴反轉回呼契約
 * @sideEffects 無
 * @invariants 零執行期外部依賴；所有公開型別禁用 enum 與 namespace，嚴格相容 Drive JSON 與加密信封結構
 */

export type BaseStorageZone = 'public' | 'member' | 'data' | '_vault';

export type BaseTenantStatus = 'ACTIVE' | 'READ_ONLY' | 'MIGRATED' | 'SUSPENDED';

export type BaseRole = 'VIEWER' | 'EDITOR' | 'ADMIN' | 'OWNER';

export interface BaseZonePolicy {
  readonly usePublicCache: boolean;
  readonly encrypted: boolean;
}

export interface BaseResolvedRoot {
  folderId: string;
  folderName: string;
  rootNs: string;
}

export interface BaseStandardResponse<T = unknown> {
  ok: boolean;
  code: string;
  data: T | null;
  message: string;
  ts: string;
}

export interface BaseCryptoEnvelope {
  v: number;
  kid: string;
  alg: string;
  iv: string;
  mac: string;
  ciphertext: string;
  encryptedAt: string;
}

export interface BaseMasterKeyInfo {
  kid: string;
  keyBytes: number[];
}

export interface BaseDerivedDomainKeys {
  encKey: number[];
  macKey: number[];
}

export interface BaseStorageReadResult<T = unknown> {
  ok: boolean;
  code: string;
  data: T | null;
  lastUpdated: string | null;
  fromCache: boolean;
}

export interface BaseStorageWriteResult {
  ok: boolean;
  code: string;
  lastUpdated: string | null;
  message: string;
}

export interface BaseEditLockRecord {
  resourceKey: string;
  holderEmail: string;
  deviceId: string;
  acquiredAt: number;
  expiresAt: number;
  overriddenFrom?: string;
}

export interface BaseLockResult {
  ok: boolean;
  code: string;
  lock?: BaseEditLockRecord | null;
  message: string;
}

export interface BaseLockCheckResult {
  allowed: boolean;
  holder: BaseEditLockRecord | null;
}

export interface BaseIdTokenVerifyResult {
  ok: boolean;
  code: string;
  email: string;
  sub: string;
  name: string;
  message: string;
}

export interface BaseTenantRecord {
  orgType: string;
  tenantId: string;
  displayName: string;
  status: BaseTenantStatus;
  createdAt: string;
  statusUpdatedAt?: string;
  members: Record<string, string>;
}

export interface BaseTenantAccessResult {
  ok: boolean;
  code: string;
  role: string;
  tenant: BaseTenantRecord | null;
  message: string;
}

export interface BaseApprovedDeviceRecord {
  email: string;
  deviceId: string;
  tokenHash: string;
  fingerprintHash: string;
  label: string;
  boundAt: number;
  expiresAt: number;
}

export interface BaseApprovedDevicesStore {
  devices: BaseApprovedDeviceRecord[];
}

export interface BaseDeviceVerifyResult {
  ok: boolean;
  code: string;
  requiresAdminApproval: boolean;
  message: string;
}

export interface BaseDeviceRegistrationResult {
  deviceId: string;
  deviceToken: string;
  expiresAt: number;
}

export interface BaseOtpChallengeRecord {
  codeHash: string;
  attempts: number;
  expiresAt: number;
}

export interface BaseActionResult<T = unknown> {
  ok: boolean;
  code: string;
  data?: T | null;
  message: string;
}

export interface BaseCircuitCheckResult {
  allowed: boolean;
  currentCount: number;
  limit: number;
}

export interface BaseDailyHealthReport {
  checkedAt: string;
  rootFolderId: string;
  rootFolderName: string;
  remainingMailQuota: number;
  tenantsChecked: number;
  cleanedSnapshots: number;
  flushedAuditRows: number;
  purgedTrashFiles: number;
  issues: string[];
}

export interface BaseHeartbeatFreshnessResult {
  healthy: boolean;
  hoursSinceLastBeat: number;
}

export interface BaseManagedTenantRef {
  orgType: string;
  tenantId: string;
}

export interface BaseWeeklyBackupResult {
  ok: boolean;
  mode?: 'EMAIL_ATTACHMENT' | 'DRIVE_ARCHIVE_LINK';
  skippedClean?: boolean;
  tenantCount?: number;
  fileCount?: number;
  sizeBytes?: number;
  message?: string;
}

export type BaseLogLevel = 'INFO' | 'WARN' | 'ERROR';

export interface BaseLogMeta {
  requestId?: string;
  sitePath?: string;
  layer?: string;
  code?: string;
  [key: string]: unknown;
}

export type BaseRateLimitWindow = 'fixed' | 'hour' | 'day';

export interface BaseRateLimitOptions {
  scope: string;
  orgType: string;
  tenantId: string;
  actorKey: string;
  window: BaseRateLimitWindow;
  maxCount: number;
  windowSec?: number;
  useLock?: boolean;
}

export interface BaseRateLimitResult {
  allowed: boolean;
  currentCount: number;
  limit: number;
  remaining: number;
}

export interface BaseDailyMetricsRecord {
  date: string;
  counters: Record<string, number>;
  flushedAt: string;
}

export interface BaseDailyMetricsStore {
  days: Record<string, BaseDailyMetricsRecord>;
  updatedAt: string;
}

export type BaseWeekDay =
  | 'SUNDAY'
  | 'MONDAY'
  | 'TUESDAY'
  | 'WEDNESDAY'
  | 'THURSDAY'
  | 'FRIDAY'
  | 'SATURDAY';

export interface BaseSheetTableRow {
  rowNumber: number;
  record: Record<string, unknown>;
}

export interface BaseSheetTableResult {
  spreadsheetId: string;
  sheetName: string;
  headers: string[];
  rows: BaseSheetTableRow[];
}

export interface BaseHeartbeatRecord {
  lastHeartbeatAt: string;
  lastHeartbeatMs: number;
  rootFolderName: string;
  tenantsChecked: number;
  remainingMailQuota: number;
  status: 'HEALTHY' | 'DEGRADED';
}

export interface BaseSystemBootstrapResult {
  ok: boolean;
  rootFolderName: string;
  rootFolderId: string;
  systemFolderName: string;
  masterKid: string;
  hasGoogleClientId: boolean;
  recoveryCodeGenerated: boolean;
}

export interface BaseTenantProvisionResult {
  ok: boolean;
  tenantKey: string;
  status: BaseTenantStatus;
  owner?: string;
}

export interface BaseAuthContext {
  idToken?: string;
  deviceId?: string;
  deviceToken?: string;
  stableFingerprintHash?: string;
}

export interface BaseVerifiedIdentity {
  email: string;
  sub: string;
  deviceId: string;
}

export interface BaseHistorySnapshotInfo {
  snapshotName: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface BaseSoftDeleteResult {
  ok: boolean;
  code: string;
  archivedName: string | null;
  deletedAt: string | null;
  message: string;
}

export interface BaseAuditLogRecord {
  eventId: string;
  ts: string;
  orgType: string;
  tenantId: string;
  action: string;
  actor: string;
  resourceKey?: string;
  detail?: Record<string, unknown>;
}

export interface BaseAuditJsonlParseResult {
  records: BaseAuditLogRecord[];
  malformedLines: string[];
}

export interface BaseAuditArchiveSink {
  appendBatch: (orgType: string, tenantId: string, monthKey: string, records: BaseAuditLogRecord[]) => void;
  readRecent: (orgType: string, tenantId: string, monthKey: string, limit: number) => BaseAuditLogRecord[];
}

export interface BaseAuditFlushOptions {
  maxDurationMs?: number;
  maxRetries?: number;
  sink?: BaseAuditArchiveSink;
}

export interface BaseAuditFlushResult {
  filesSealed: number;
  filesFlushed: number;
  rowsArchived: number;
  stoppedByTimeLimit: boolean;
  skippedFiles: number;
  malformedLines: number;
  deadLetteredFiles: number;
}

export type BaseIdempotencyStatus = 'CLAIMED' | 'IN_FLIGHT' | 'COMPLETED';

export interface BaseIdempotencyCheckResult<T = unknown> {
  status: BaseIdempotencyStatus;
  responseCached: boolean;
  cachedResult?: T;
}
