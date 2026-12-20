# 03B — Tier 2 核心治理引擎設計邏輯與架構（`src/core/` Design）

> **文件角色（設計與 DAG SSOT）**：本檔專責記錄 `src/core/` 的架構鐵則、19 支核心模組無環 DAG 與關鍵安全設計動機；公開介面簽章、6 步 Middleware 詳表與 `CoreLifecycleHooks` 契約請查 [03-core-governance.md](./03-core-governance.md)。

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

## 2. 嚴格無環依賴拓撲（20 支模組檔：19 支治理模組 ＋ `index.ts`，單檔目標 ≤ 350 / 警戒 420 行）

```text
第 0 層：src/types/{error,base,core,app}.ts ＋ src/base/*
          ▲
第 1 層：config.ts  utils.ts  schema-migration.ts  entity-schema.ts  context-bundle-renderers.ts（皆純函式零 I/O）
          ▲              ▲                        ▲                                  ▲
第 2 層：authz.ts（5 級 RBAC、白名單完整 CRUD、最後 OWNER 保護）                         │
          ▲                                       │                                  │
     ┌────┼──────────────────┬────────────────────┴───┬──────────────────────────────┘
第 3 層：auth-devices.ts  ops-service.ts   json-engine.ts   export.ts   context-bundle.ts   analytics.ts
          │                    ▲                    ▲
          │               ┌────┴───────┬────────────┴──────────┐
第 4 層：  │           view-service.ts  audit-history.ts  sheet-sync.ts  scheduler.ts
          │               ▲               ▲                 ▲              ▲
          └───────────────┴───────────────┴─────────────────┴──────────────┘
第 5 層：      built-in-actions.ts（34 個宣告式內建 Action 註冊清單）
                       ▲
第 6 層：         router.ts（6 步 Middleware Pipeline ＋ 保留命名空間防佔用 ＋ coreDispatchRequest）
                       ▲
第 7 層：      app-factory.ts（createGasApp ＋ exposeGasEntrypoints）
                       ▲
                    index.ts（統一匯出 gas-core/core）
```

---

## 3. 五大關鍵安全與架構設計動機

### 3.1 宣告式權限與 2FA 防死鎖不變量
- 所有 Action 皆透過 `CoreActionDefinition`（完整介面見 [03-core-governance.md](./03-core-governance.md)）顯式宣告安全屬性，讓權限與唯讀守衛集中於 Middleware 層、杜絕散落於各 service 的隱性漏檢。
- **`allowGet` 白名單不變量**：預設 `false`，僅 `system.health` 與 `view.public` 開放 `GET`，防範 CSRF 誤觸寫入。
- **`bypassDevice2fa` 防死鎖不變量**：預設 `false`，**僅限 4 個解鎖入口（`auth.status`、`auth.sendOtp`、`auth.verifyOtp`、`auth.unlockRecovery`）開啟**，兼顧未綁定新設備可完成認證流程與讓 AI Code Review 一眼驗出任何異常豁免。

### 3.2 管線排序動機（Fail-Fast 節省配額）
- 6 步管線（詳見 [03-core-governance.md](./03-core-governance.md)）刻意將 `resolveAction` 置於 `authMiddleware` 之前，使未知 Action 或非法 `GET` 在呼叫 `UrlFetchApp` 驗 Token 前即被拒絕，保護外部網路配額；未知例外統一由 `baseLogError` 記錄 `requestId` 並隱藏堆疊，僅對外回傳 `ERR_CORE_INTERNAL_ERROR`。

### 3.3 11 個核心保留命名空間保護（Fail-Fast）
- `createGasApp` 啟動期即檢核下游自訂 `actions`：若搶佔 `system.`、`auth.`、`authz.`、`view.`、`ssot.`、`lock.`、`audit.`、`history.`、`sheet.`、`export.`、`analytics.` 任一核心前綴，立即拋出 `GasAppError`。

### 3.4 編輯鎖不可由前端繞過不變量
- `ssot.mutate` 路由入口強制傳入 `skipLockCheck: false`（絕不讀取前端 `payload.skipLockCheck`）；僅後端受控流程（`history.restore`、`sheet.commit`）可內部傳入 `skipLockCheck: true`。

### 3.5 排程編排歸屬 `core`（依賴反轉）
- 每日巡檢與每週備份涉及多模組串聯（快照、垃圾桶、WAL 歸檔、指標持久化、`dirtyFlag` 與下游業務排程鉤子），因此刻意不放在 Tier 1 `base`，而是由 `src/core/scheduler.ts` 統一編排並委派 `base` 純原語（完整函式簽章見 [03-core-governance.md](./03-core-governance.md)），確保 `base` 永遠保持無編排、無跨層回呼。
