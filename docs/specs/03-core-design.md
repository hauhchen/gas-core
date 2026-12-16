# 03B — Tier 2 核心治理引擎設計邏輯與架構（`src/core/` Design）

> **適用範圍**：`src/core/`（`gas-core/core`）完整設計理念、`Zero-GAS-IO-in-Core` 與 Zero Runtime Dependencies 原則、Middleware Pipeline、宣告式 Action Registry、排程編排與無環依賴拓撲（DAG）。
> 原語與擴充契約速查表請見 [03-core-governance.md](./03-core-governance.md)。

---

## 1. 核心設計鐵則

1. **Zero-GAS-IO-in-Core（零底層 GAS API 滲漏）**：
   - 整個 `src/core/` 嚴禁直接呼叫 `DriveApp`、`CacheService`、`PropertiesService`、`LockService`、`SpreadsheetApp`、`MailApp`、`UrlFetchApp`、`ScriptApp`、`Session`、`Utilities`。
   - 所有底層操作一律委派 `src/base/` 原語（僅 `app-factory.ts` HTTP 邊界使用 `ContentService` 包裝回應）。
2. **Zero Runtime Dependencies（執行期零第三方套件依賴）**：
   - `src/types/`、`src/base/`、`src/core/` 100% 自行實作精簡可控程式碼，零 npm 執行期相依，確保 GAS V8 冷啟動最快、bundle 最小且 AI Code Review 全透明零黑盒。
3. **無全域單例污染（Multi-Instance Safe）**：
   - `createGasApp(config)` 每次建立獨立 `GasAppInstance`（封裝各自的 Action Registry、Hooks、Middlewares），便於 Vitest 平行測試；僅於呼叫 `exposeGasEntrypoints(app)` 時才掛載 GAS 5 大頂層入口。

---

## 2. 嚴格無環依賴拓撲（14 支模組檔含 `index.ts`、單檔 ≤ 280 行）

```text
第 0 層：src/types/{error,base,core,app}.ts ＋ src/base/*
          ▲
第 1 層：config.ts                utils.ts（嚴格純函式零 I/O）
          ▲                          ▲
第 2 層：ops-service.ts（readOnlyMode / dirtyFlag / metrics / purge）
          ▲
第 3 層：authz.ts（5 級 RBAC、白名單、最後 OWNER 保護、6 個 auth.* 2FA 閉環）
          ▲
     ┌────┼──────────────────┬──────────────────┬────────────────┐
第 4 層：json-engine.ts  view-service.ts  audit-history.ts  export.ts  analytics.ts
     ▲
第 5 層：sheet-sync.ts                 scheduler.ts（每日/每週排程與系統初始化編排）
     ▲                                      ▲
     └────────────────┬─────────────────────┘
第 6 層：         router.ts（Middleware Pipeline ＋ 28 個宣告式內建 Action ＋ coreDispatchRequest）
                      ▲
第 7 層：      app-factory.ts（createGasApp ＋ exposeGasEntrypoints）
                      ▲
                   index.ts（統一匯出 gas-core/core）
```

---

## 3. 五大關鍵安全與架構設計

### 3.1 宣告式 Action 契約（Command + Registry）與 2FA 防死鎖開關
每個 Action 必須以 `CoreActionDefinition` 顯式宣告安全屬性：
- `minRole`：最低角色門檻（`GUEST` < `MEMBER` < `EDITOR` < `ADMIN` < `OWNER`）
- `isWriteAction`：若為 `true`，系統處於 `readOnlyMode` 時於 Middleware 層直接拒絕
- `requiresActiveAccount`：預設於 `minRole > GUEST` 時為 `true`，自動阻擋 `EXPIRED` 與 `SUSPENDED` 帳號
- `allowGet`：預設 `false`；僅 `system.health` 與 `view.public` 開放 `GET`，防 CSRF 誤觸寫入
- **`bypassDevice2fa`**：預設 `false`；**僅限 4 個解鎖入口（`auth.status`、`auth.sendOtp`、`auth.verifyOtp`、`auth.unlockRecovery`）開啟**，解決未綁定新設備陷入 2FA 死鎖問題，同時讓 AI Code Review 一眼驗出任何異常豁免。

### 3.2 精確排序的 Middleware Pipeline（責任鏈 6 步）
1. **`resolveAction`**：先驗證 action 存在與 `GET` 白名單（非法請求在打外網驗 Token 前即快速拒絕，節省配額）。
2. **`authMiddleware`**：有 `idToken` 時呼叫 `baseVerifyGoogleIdToken`（Fail-Closed）並解析站台白名單角色與 `hooks.onResolveUserRole`。
3. **`device2faMiddleware`**：`role >= EDITOR` 且 `!actionDef.bypassDevice2fa` 時，強制驗證已綁定設備與穩定環境指紋。
4. **`guardMiddleware`**：依 `actionDef` 統一執行 `readOnlyMode`、`coreAssertMinRole`、`coreAssertAccountActive`。
5. **`metricsMiddleware`**：遞增 `api.requests` 計數。
6. **下游 `config.middlewares` → `action.handler`**：執行核心或業務處理函式；捕捉未知例外時透過 `baseLogError` 記錄 `requestId` 並只回傳安全訊息 `ERR_CORE_INTERNAL_ERROR`（不外洩堆疊）。

### 3.3 11 個核心保留命名空間保護（Fail-Fast）
`createGasApp` 啟動期即檢核下游自訂 `actions`：若搶佔 `system.`、`auth.`、`authz.`、`view.`、`ssot.`、`lock.`、`audit.`、`history.`、`sheet.`、`export.`、`analytics.` 任一核心前綴，立即拋出 `GasAppError`。

### 3.4 編輯鎖不可由前端繞過不變量
`ssot.mutate` 路由入口強制傳入 `skipLockCheck: false`（絕不讀取前端 `payload.skipLockCheck`）；僅後端受控流程（`history.restore`、`sheet.commit`）可內部傳入 `skipLockCheck: true`。

### 3.5 排程編排器（`scheduler.ts`）與業務排程鉤子
排程流程統一於 `core/scheduler.ts` 編排，呼叫 `base` 純原語（`baseEnsureSystemBootstrap`、`baseEnsureDailyTrigger`、`baseEnsureWeeklyTrigger`、`baseFlushAuditLogsToSheet`、`baseFlushDailyMetrics`、`baseSendBackupArchiveForTenants` 等），並開放 `hooks.onDailyMaintenance(sitePath)` 與 `hooks.onWeeklyBackup()` 供下游業務專案無痛擴充定時任務。
