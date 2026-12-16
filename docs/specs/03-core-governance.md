# 03 — Tier 2 核心治理引擎與擴充契約（`src/core/` / `gas-core/core`）

> **AI 開發指引**：業務寫入一律走 `coreMutateSsot`，業務 Action 一律以宣告式 `CoreActionDefinition` 透過 `createGasApp()` 註冊，以自動享有 Middleware 守衛、寫前快照、稽核日誌與視圖投影。

---

## 1. Facade + Factory 組裝入口（`src/core/router.ts`）

```ts
export interface GasAppConfig {
  actions?: Record<string, CoreActionDefinition>;
  hooks?: CoreLifecycleHooks;
  middlewares?: CoreMiddleware[];
}

export function createGasApp(config?: GasAppConfig): GasAppInstance;
export function exposeGasEntrypoints(app: GasAppInstance): void;
```

- **`createGasApp(config)`**：
  1. 建立內建 **28 個核心治理 Action** 的宣告式註冊表（`CoreActionRegistry`）。
  2. 合併下游傳入之 `config.actions`；若嘗試覆寫核心 **11 個保留命名空間**（`system.*`、`auth.*`、`authz.*`、`view.*`、`ssot.*`、`lock.*`、`audit.*`、`history.*`、`sheet.*`、`export.*`、`analytics.*`）立即於啟動期拋出 `GasAppError`。
  3. 綁定 `config.hooks`（`onBeforeValidate`、`onAfterWrite`、`onResolveUserRole`）與 `config.middlewares`。
  4. 回傳具備 `dispatch(req)`、`doGet(e)`、`doPost(e)` 等方法的 `GasAppInstance`。
- **`exposeGasEntrypoints(app)`**：
  將 `doGet`、`doPost`、`initOrVerifySystem`、`runDailyMaintenanceJob`、`runWeeklyBackupJob` 掛載至 GAS 全域入口，供 `esbuild-gas-plugin` 自動生成頂層函式宣告。

---

## 2. Middleware Pipeline（責任鏈 5 步管線）

`coreDispatchRequest` 依序執行單職責 Middleware 鏈（所有例外統一攔截並轉換為 `CoreApiResponse`，同時支援 `GasAppError` 與向下相容舊式 `ERR_XXX: msg` 字串）：

1. **`authMiddleware`**：若有 `auth.idToken`，執行 `baseVerifyGoogleIdToken` 與 `coreResolveUserRoleAndStatus`（注入 `hooks.onResolveUserRole`）。
2. **`device2faMiddleware`**：當解析角色 ≥ `EDITOR` 時，強制執行 `baseVerifyBoundDevice` 2FA 設備綁定與環境指紋核驗。
3. **`guardMiddleware`**：依 Action Registry 的 `CoreActionDefinition` 統一檢查：
   - `isWriteAction === true` 且 `ctx.readOnlyMode === true` → 拋出 `ERR_CORE_READ_ONLY_MODE`
   - `minRole` → 呼叫 `coreAssertMinRole`
   - `requiresActiveAccount` → 呼叫 `coreAssertAccountActive`
4. **`metricsMiddleware`**：遞增 `api.requests` 計數指標。
5. **（可選）下游 `config.middlewares`** → **`dispatchAction`**：呼叫目標 Action `handler(ctx, payload)` 並封裝 `CoreApiResponse`。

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
- 28 個核心內建 Action 名稱維持 100% 向下相容，全部改以 `CoreActionDefinition` 顯式宣告（`allowGet: true` 僅限 `system.health` 與 `view.public`；`bypassDevice2fa: true` 僅限 `auth.status`、`auth.sendOtp`、`auth.verifyOtp`、`auth.unlockRecovery`）。

---

## 4. Template Method 寫入引擎與核心原語

| 函式簽章 | 所在模組 | 說明與不變量 |
| :--- | :--- | :--- |
| `coreNormalizeSitePath` / `coreAssertSafeFileName` / `coreComputeJsonDiff` / `coreMaskSensitiveString` | `src/core/utils.ts` | 無狀態純函式（Linter 強制禁止任何 GAS I/O）。 |
| `coreAssertMinRole` / `coreAssertAccountActive` / `coreResolveUserRoleAndStatus` / `coreUpsertWhitelistUser` | `src/core/authz.ts` | 5 級 RBAC（`GUEST` < `MEMBER` < `EDITOR` < `ADMIN` < `OWNER`）與最後一位 `OWNER` 保護。 |
| `coreReadBundle` / `coreProjectLang` | `src/core/json-engine.ts` | 單次多檔聚合讀取（按分區獨立過濾越權項）與 `--lang` 多語系投影。 |
| `coreMutateSsot(ctx, opts, hooks?)` | `src/core/json-engine.ts` | **Template Method 標準寫入交易**：① 唯讀與熔斷 → ② 90s 編輯鎖 → ③ `hooks.onBeforeValidate` → ④ 樂觀鎖與寫前快照 → ⑤ 稽核日誌 → ⑥ Best-Effort `hooks.onAfterWrite`。 |
| `coreSoftDeleteFile` | `src/core/json-engine.ts` | 整檔軟刪除搬移至 `_vault/_trash/`（保留 30 天）。 |
| `corePreviewSheetSync` / `coreCommitSheetSync` | `src/core/sheet-sync.ts` | 試算表兩段式預覽與寫入（搭配 `_vault/_sheet-idempotency-ledger.json` 冪等帳本）。 |
| `coreExportRecords` | `src/core/export.ts` | 透過 **`CORE_EXPORT_STRATEGIES`**（`csv` / `json`）執行脫敏與格式化匯出。 |

---

## 5. 排程與系統初始化編排器（`src/core/scheduler.ts`）

排程流程編排統一歸屬 Tier 2 `core`，由 `base` 提供純粹的原子原語與 `ScriptApp` Trigger 原語（`core` 嚴守 `Zero-GAS-IO-in-Core` 不變量）：
- **`coreInitOrVerifySystem(hooks?)`**：呼叫 `baseEnsureSystemBootstrap` → 透過 `baseEnsureDailyTrigger('runDailyMaintenanceJob', 3)` 與 `baseEnsureWeeklyTrigger('runWeeklyBackupJob', 'SUNDAY', 4)` 冪等註冊觸發器 → 執行首次每日巡檢。
- **`coreRunDailyMaintenanceJob(hooks?)`**：檢核主金鑰與寄信配額 → 清理過期設備 → 逐站台執行快照清理、過期垃圾桶清理、WAL 日誌批次歸檔至 Sheet、每日指標持久化與 `hooks?.onDailyMaintenance?.(sitePath)` → 記錄系統心跳。
- **`coreRunWeeklyBackupJob(hooks?)`**：依站台 `ops-settings.dirtyFlag` 篩選目標 → 呼叫 `baseSendBackupArchiveForTenants` 打包寄信 → 清除 `dirtyFlag` → 呼叫 `hooks?.onWeeklyBackup?.()`。

---

## 6. 強型別生命週期鉤子（`CoreLifecycleHooks`）

取代原本的 `globalThis` 反射，全部具備完整 TypeScript 編譯期型別檢查：

```ts
export interface CoreLifecycleHooks {
  onBeforeValidate?: (ctx: CoreRequestContext, targetPath: string, payload: unknown) => void;
  onAfterWrite?: (ctx: CoreRequestContext, targetPath: string, writtenData: unknown) => void;
  onResolveUserRole?: (email: string, sitePath: string) => CoreUserRole | null;
  onDailyMaintenance?: (sitePath: string) => void;
  onWeeklyBackup?: () => void;
}
```
