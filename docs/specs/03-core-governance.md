# 03 — Tier 2 核心治理引擎與擴充契約（`src/core/` / `gas-core/core`）

> **文件角色（契約與 API 速查 SSOT）**：本檔為 Tier 2 `gas-core/core` 公開契約、6 步 Middleware 執行順序、核心原語與 `CoreLifecycleHooks` 的唯一速查規格；設計鐵則、無環 DAG 與安全不變量脈絡請見 [03-core-design.md](./03-core-design.md)。

---

## 1. Facade + Factory 組裝入口（`src/core/app-factory.ts`）

```ts
export interface GasAppConfig {
  actions?: Record<string, CoreActionDefinition>;
  hooks?: CoreLifecycleHooks;
  middlewares?: CoreMiddleware[];
  contextBundles?: ReadonlyArray<CoreContextBundleSpec>;
  migrations?: ReadonlyArray<CoreSchemaMigrationSpec>;
}

export function createGasApp(config?: GasAppConfig): GasAppInstance;
export function exposeGasEntrypoints(app: GasAppInstance): void;
```

- **`createGasApp(config)`**：
  1. 建立內建 **34 個核心治理 Action** 的宣告式註冊表（`CoreActionRegistry`）。
  2. 合併下游傳入之 `config.actions`；若嘗試覆寫核心 **11 個保留命名空間**（`system.*`、`auth.*`、`authz.*`、`view.*`、`ssot.*`、`lock.*`、`audit.*`、`history.*`、`sheet.*`、`export.*`、`analytics.*`）立即於啟動期拋出 `GasAppError`。
  3. 綁定 `config.hooks`（`onBeforeValidate`、`onAfterWrite`、`onResolveUserRole`、`onDailyMaintenance`、`onWeeklyBackup`、`onAlert`）與 `config.middlewares`。
  4. 回傳具備 `dispatch(req)`、`doGet(e)`、`doPost(e)` 等方法的 `GasAppInstance`。
- **`exposeGasEntrypoints(app)`**：
  將 `doGet`、`doPost`、`initOrVerifySystem`、`runDailyMaintenanceJob`、`runWeeklyBackupJob` 掛載至 GAS 全域入口，供 `esbuild-gas-plugin` 自動生成頂層函式宣告。

---

## 2. Middleware Pipeline（責任鏈 6 步管線）

`coreDispatchRequest` 依序執行單職責 6 步管線（所有例外統一攔截並轉換為 `CoreApiResponse`）：

1. **`resolveAction`**：檢核 `action` 存在與 `GET` 白名單（非法請求在打外網驗 Token 前即快速拒絕，節省配額）。
2. **`authMiddleware`**：若有 `auth.idToken`，執行 `baseVerifyGoogleIdToken` 與 `coreResolveUserRoleAndStatus`（注入 `hooks.onResolveUserRole`）。
3. **`device2faMiddleware`**：當解析角色 ≥ `EDITOR` 且 `!actionDef.bypassDevice2fa` 時，強制執行 `baseVerifyBoundDevice` 2FA 設備綁定與環境指紋核驗。
4. **`guardMiddleware`**：依 Action Registry 的 `CoreActionDefinition` 統一檢查：
   - `isWriteAction === true` 且 `ctx.readOnlyMode === true` → 拋出 `ERR_CORE_READ_ONLY_MODE`
   - `minRole` 與 `requiresActiveAccount` → 呼叫 `coreAssertMinRole`（內含 `coreAssertAccountActive` 狀態檢核）
   - （可選）若為寫入型 Action 且請求攜帶 `CoreApiRequest.idempotencyKey`（≤ 128 字元），於權限通過後啟用短時冪等鍵保護（委派 `base/idempotency.ts`）：重複重試重放快取回應、併發重入拋出 `ERR_CORE_IDEMPOTENCY_IN_FLIGHT`、超大回應重試拋出 `ERR_CORE_IDEMPOTENCY_CONFLICT`、執行失敗自動釋放佔位。
5. **`metricsMiddleware`**：遞增 `api.requests` 計數指標。
6. **（可選）下游 `config.middlewares`** → **`action.handler`**：呼叫目標 Action `handler(ctx, payload, auth)` 並封裝 `CoreApiResponse`。

---

## 3. 宣告式 Action 契約（Command + Registry）

```ts
export interface CoreActionDefinition<TPayload = Record<string, unknown>, TResult = unknown> {
  minRole: CoreUserRole;
  isWriteAction: boolean;
  requiresActiveAccount?: boolean;
  allowGet?: boolean;
  bypassDevice2fa?: boolean;
  handler: (ctx: CoreRequestContext, payload: TPayload, auth: BaseAuthContext) => TResult;
}
```
- 34 個核心內建 Action 皆以 `CoreActionDefinition` 顯式宣告（`allowGet: true` 僅限 `system.health` 與 `view.public`；`bypassDevice2fa: true` 僅限 `auth.status`、`auth.sendOtp`、`auth.verifyOtp`、`auth.unlockRecovery`；白名單 CRUD 涵蓋 `authz.whitelist.list` / `authz.whitelist.upsert` / `authz.whitelist.remove`，裝置管理涵蓋 `auth.listDevices` / `auth.approveDevice` / `auth.revokeDevice`，SSOT 治理含 `ssot.readBundle` / `ssot.mutate` / `ssot.migrate` / `ssot.softDelete`，脫敏匯出涵蓋 `export.records` / `export.listBundles` / `export.contextBundle`）。

---

## 4. Template Method 寫入引擎與核心原語

| 函式簽章 | 所在模組 | 說明與不變量 |
| :--- | :--- | :--- |
| `coreNormalizeSitePath` / `coreParseErrorCodeAndMessage` / `coreGetActorInfo` | `src/core/utils.ts` | 無狀態純函式（Linter 強制禁止任何 GAS I/O；檔名安全、Diff、多語系投影與脫敏等純 JSON 原語歸於 `src/base/json-utils.ts`）。 |
| `coreAssertMinRole` / `coreAssertAccountActive` / `coreResolveUserRoleAndStatus` / `coreListWhitelistUsers` / `coreUpsertWhitelistUser` / `coreRemoveWhitelistUser` | `src/core/authz.ts` | 5 級 RBAC（`GUEST` < `MEMBER` < `EDITOR` < `ADMIN` < `OWNER`）、白名單完整 CRUD（含 `externalRef` / `note` 外部關聯鍵）與最後一位 `OWNER` 保護。 |
| `coreGetAuthStatus` / `coreListBoundDevices` / `coreApproveDevice` / `coreRevokeDevice` | `src/core/auth-devices.ts` | 登入狀態（含 `name` / `externalRef`）、分級 2FA 設備綁定閉環與嚴格脫敏已綁定裝置清單。 |
| `coreReadSsot` / `coreReadBundle` | `src/core/json-engine.ts` | 單檔與多檔聚合讀取（按分區獨立過濾越權項，並透過 `baseProjectJsonLang` 套用 `--lang` 多語系投影）。 |
| `coreMutateSsot(ctx, opts, hooks?)` | `src/core/json-engine.ts` | **Template Method 標準寫入交易**：① 唯讀與熔斷 → ② 90s 編輯鎖 → ③ `hooks.onBeforeValidate` → ④ 樂觀鎖與寫前快照 → ⑤ 稽核日誌 → ⑥ Best-Effort `hooks.onAfterWrite`。 |
| `coreSoftDeleteFile` / `coreMigrateSsotFile` | `src/core/json-engine.ts` | 整檔軟刪除搬移至 `_vault/_trash/`（保留 30 天）；`coreMigrateSsotFile`（`ssot.migrate`）手動落盤升級舊版 Schema 檔案並維持冪等免寫。 |
| `coreCreateMigrationRegistry` / `coreMigrateSsotData` / `coreNormalizeWritePayloadVersion` | `src/core/schema-migration.ts` | 純函式 Schema 遷移註冊表與記憶體內惰性升級引擎（支援 `_schemaVersion` 與自訂 `detectVersion`、高版本 Fail-Closed 拋出 `ERR_CORE_SCHEMA_VERSION_UNSUPPORTED`）。 |
| `coreCheckRecordBySchema` / `coreAssertRecordBySchema` / `coreBuildContextBundleSpecFromSchema` | `src/core/entity-schema.ts` | 輕量單一實體 Schema 基礎驗證（80% 單欄位型別／Enum／區間／正則）與 AI Context Bundle 零重複轉換器（單向收緊脫敏、零 GAS I/O）。 |
| `corePreviewSheetSync` / `coreCommitSheetSync` | `src/core/sheet-sync.ts` | 試算表兩段式預覽與寫入（搭配 `_vault/_sheet-idempotency-ledger.json` 冪等帳本）。 |
| `coreExportRecords` | `src/core/export.ts` | 透過 **`CORE_EXPORT_STRATEGIES`**（`csv` / `json`）執行脫敏與格式化匯出。 |
| `coreListContextBundles` / `coreExportContextBundle` / `coreEstimateContextTokens` | `src/core/context-bundle.ts` / `src/core/context-bundle-renderers.ts` | AI-Ready Context Bundle（白名單投影、4 種不可放寬脫敏、`CORE_CONTEXT_BUNDLE_RENDERERS` `ai-md`/`ai-json` 策略渲染、無狀態確定性分塊、WAL `EXPORT_CONTEXT_BUNDLE` 稽核）。 |

---

## 5. 排程與系統初始化編排器（`src/core/scheduler.ts`）

排程流程編排統一歸屬 Tier 2 `core`，由 `base` 提供純粹的原子原語與 `ScriptApp` Trigger 原語（`core` 嚴守 `Zero-GAS-IO-in-Core` 不變量）：
- **`coreInitOrVerifySystem(hooks?)`**：呼叫 `baseEnsureSystemBootstrap` → 透過 `baseEnsureDailyTrigger('runDailyMaintenanceJob', 3)` 與 `baseEnsureWeeklyTrigger('runWeeklyBackupJob', 'SUNDAY', 4)` 冪等註冊觸發器 → 執行首次每日巡檢。
- **`coreRunDailyMaintenanceJob(hooks?)`**：檢核主金鑰與寄信配額 → 清理過期設備 → 逐站台執行快照清理、過期垃圾桶清理、WAL 日誌批次歸檔至 Sheet、每日指標持久化與 `hooks?.onDailyMaintenance?.(sitePath)` → 記錄系統心跳。
- **`coreRunWeeklyBackupJob(hooks?)`**：依站台 `ops-settings.dirtyFlag` 篩選目標 → 呼叫 `baseSendBackupArchiveForTenants` 打包寄信 → 清除 `dirtyFlag` → 呼叫 `hooks?.onWeeklyBackup?.()`。

---

## 6. 強型別生命週期鉤子（`CoreLifecycleHooks`）

透過強型別介面注入業務擴充點，全部具備完整 TypeScript 編譯期型別檢查：

```ts
export interface CoreLifecycleHooks {
  onBeforeValidate?: (ctx: CoreRequestContext, targetPath: string, payload: unknown) => void;
  onAfterWrite?: (ctx: CoreRequestContext, targetPath: string, writtenData: unknown) => void;
  onResolveUserRole?: (email: string, sitePath: string) => CoreUserRole | null;
  onDailyMaintenance?: (sitePath: string) => void;
  onWeeklyBackup?: () => void;
  onAlert?: (event: CoreAlertEvent) => void;
}
```
