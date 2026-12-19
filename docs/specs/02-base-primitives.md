# 02 — Tier 1 基礎底座原語速查表（`src/base/` / `gas-core/base`）

> **文件角色（API 速查 SSOT）**：本檔為 Tier 1 `gas-core/base` 公開匯出原語的唯一速查清單；上層 `src/core/` 與業務專案須遵守 **`Zero-GAS-IO-in-Core`**，一律透過下列原語操作 GAS 與 Drive。設計理念、WAL 流程與無環 DAG 請見 [02-base-design.md](./02-base-design.md)。

---

## 1. 設定、策略表、純 JSON 工具與結構化日誌
- **`config.ts`**：`BASE_DEFAULTS`、`BASE_SYS_KEYS`、`BASE_TENANT_STATUS`、`BASE_ROLES`、`BASE_ERRORS`、`BASE_ZONE_POLICIES`、`baseResolveActiveRoot`、`baseResetRuntimeCache`、`baseIsValidStorageZone`、`baseGetRootScopedPropKey`、`baseBuildCacheKey`、`baseFormatErrorMessage`、`baseBuildStandardResponse`。
- **`json-utils.ts`（純函式零 I/O）**：`baseAssertSafeFileName`、`baseDeepCloneJson`、`baseComputeJsonDiff`、`baseProjectJsonLang`、`baseMaskSensitiveString`、`baseSanitizeSheetCell`、`baseIsCryptoEnvelope`。
- **`logger.ts`（結構化運行日誌，自動 `[REDACTED]` 脫敏）**：`baseLogInfo`、`baseLogWarn`、`baseLogError`、`baseRedactSensitiveObject`。

---

## 2. 密碼學、告警、共用限流與指標緩衝
- **`crypto.ts`**：`baseEncryptJson`、`baseDecryptJson`、`baseGetMasterKey`、`baseRotateMasterKey`、`baseGenerateUuid`、`baseHashSha256Hex`、`baseIsConstantTimeEqualBytes`、`baseIsConstantTimeEqualStr`。
- **`alert.ts`**：`baseSendAlertOnce(alertCode, subject, body): boolean`（2 小時節流＋最低寄信配額底線保護）。
- **`rate-limit.ts`**：`baseCheckRateLimit`、`baseConsumeRateLimit`、`baseIncrementRateCounter`、`baseResetRateCounter`（支援 `fixed` / `hour` / `day` 三種視窗與可選 `ScriptLock`）。
- **`metrics.ts`**：`baseIncrementMetric`、`baseFlushDailyMetrics`（90 天自動裁切至 `_vault/_analytics-daily.json`）、`baseReadDailyMetrics`。

---

## 3. Drive 儲存、軟刪除、歷史快照與雙階段稽核日誌
- **`drive-fs.ts`**：`baseGetOrCreateSubfolder`、`baseGetSystemFolder`、`baseGetTenantZoneFolder`、`baseGetVaultSubfolder`、`baseGetVaultHistoryFolder`、`baseFindFileInFolder`。
- **`storage.ts`**：`baseReadJson`、`baseWriteJson`、`baseSoftDeleteJson`、`basePurgeExpiredTrashFiles`、`baseReadSystemJson`、`baseWriteSystemJson`、`baseWriteSystemJsonNoLock`。
- **`history-snapshot.ts`**：`baseSaveHistorySnapshot`、`basePurgeHistorySnapshots`、`baseListHistorySnapshots`、`baseReadHistorySnapshot`（防跨檔還原＋自動密文解密）。
- **`audit-buffer.ts`（Hot Path）**：`baseGetAuditPendingFolder`、`baseGetAuditDeadletterFolder`、`baseAppendAuditLog`（64KB 輪轉＋鎖忙 overflow 微檔降級）、`baseSealPendingAuditChunks`、`baseParseAuditJsonlWithStats`、`baseParseAuditJsonlLines`、`baseReadPendingAuditLogs`。
- **`audit-archive.ts`（Cold Path）**：`baseCreateGoogleSheetAuditSink`、`baseFlushAuditLogsToSheet`（單次 `setValues` 批次歸檔＋4 分鐘軟上限＋連續失敗／毀損行移入 `_audit-deadletter/`）、`baseReadArchivedAuditLogs`、`baseReadAuditLogs`（冷熱合併去重查詢）。

---

## 4. 試算表讀取、觸發器原語、編輯鎖、Auth/2FA、備份與健康原子原語
- **`sheet-io.ts`**：`baseReadSheetTable(spreadsheetId, sheetName)`（唯讀轉結構化列陣列並保留原始 `rowNumber`）。
- **`trigger-ops.ts`**：`baseListTriggerHandlers`、`baseEnsureDailyTrigger(handlerName, atHour)`、`baseEnsureWeeklyTrigger(handlerName, weekDay, atHour)`。
- **`lock.ts`**：`baseAcquireEditLock`、`baseRenewEditLock`、`baseReleaseEditLock`、`baseCheckWriteLockPermission`、`baseForceOverrideLock`。
- **`idempotency.ts`**：`baseClaimIdempotencyKey`、`baseCompleteIdempotencyKey`、`baseReleaseIdempotencyKey`（`ScriptLock` + `CacheService` 短時冪等鍵狀態機，跨操作者 SHA-256 隔離與 90KB 安全降級）。
- **`auth-token.ts`**：`baseVerifyGoogleIdToken`（Fail-Closed）、`baseCheckTenantAccess`。
- **`auth-device-2fa.ts`**：`BASE_APPROVED_DEVICES_FILE`、`baseGetApprovedDevicesStore`、`baseVerifyBoundDevice`、`baseRegisterApprovedDevice`、`baseSendEditorEmailOtp`、`baseVerifyEditorEmailOtp`、`baseUnlockAdminWithRecoveryCode`、`baseRevokeDevice`。
- **`backup.ts`**：`baseListManagedTenants`、`baseSendBackupArchiveForTenants(targets)`（避開 Sheet 轉 PDF 雷區＋納入 `_audit-pending/`）。
- **`system-health.ts`**：`BASE_HEARTBEAT_FILE`、`baseCheckAndIncrementWriteCircuit`、`baseGetRemainingMailQuota`、`baseVerifyMasterKeyAvailable`、`basePruneExpiredDevices`、`baseRecordSystemHeartbeat`、`baseCheckHeartbeatFreshness`。
- **`ops-tools.ts`**：`baseGetEffectiveUserEmail`、`baseEnsureSystemBootstrap`、`baseCreateOrUpdateTenant`、`baseUpdateTenantStatus`。
