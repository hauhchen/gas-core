# Changelog

本文件依循 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/) 與 [Semantic Versioning](https://semver.org/) 紀錄 `gas-core` 的重要變更。

---

## [Unreleased]

### Added
- 新增 **輕量單一實體 Schema 來源（80/20 Single Schema Source）**（`src/core/entity-schema.ts` 與 `admin-web/pipeline/schema-adapter.ts`）：
  - 下游可宣告單一 `CoreEntitySchema`（欄位型別、Enum 字典、必填／長度／數值區間／正則、預設脫敏等級與商業規則），透過純函式轉換器同步驅動三端：
    1. 後端基礎驗證：`coreCheckRecordBySchema`（不拋錯狀態物件）與 `coreAssertRecordBySchema`（失敗拋 `ERR_CORE_INVALID_REQUEST`）。
    2. AI 語境包零重複建構：`coreBuildContextFieldsFromSchema` 與 `coreBuildContextBundleSpecFromSchema`（單向收緊脫敏、嚴禁放寬）。
    3. `admin-web` SDUI 欄位與字典轉換：`buildFieldSpecsFromSchema` 與 `buildDictionariesFromSchema`（結構相容、零 `src/core/` 耦合、自動映射 `enum` → `select` + `options`）。
- 新增 **SSOT Schema 版本與惰性遷移引擎**（`src/core/schema-migration.ts`、`coreCreateMigrationRegistry`、`coreResolveSchemaVersion`、`coreMigrateSsotData`、`coreNormalizeWritePayloadVersion`、`coreMigrateSsotFile` 與錯誤碼 `ERR_CORE_SCHEMA_VERSION_UNSUPPORTED`）：
  - 透過 `createGasApp({ migrations })` 宣告 `CoreSchemaMigrationSpec`：讀取期（`coreReadSsot`、`ssot.readBundle`、`view.public`、`view.member`）於記憶體內執行不可變惰性升級（零額外 Drive 寫入）；寫入期（`ssot.mutate`）自動標記 `_schemaVersion` 並支援純陣列檔自訂 `detectVersion`；`history.restore` 還原舊版歷史快照時自動升級至最新版；讀寫高於程式支援之未來版本一律 Fail-Closed 拒絕。
  - 新增內建 Action **`ssot.migrate`**（`minRole: 'ADMIN'`、`isWriteAction: true`，內建核心 Action 總數由 33 個擴充至 34 個），受唯讀模式、90s 編輯鎖、樂觀鎖、寫前快照與 `SSOT_MIGRATE` WAL 稽核保護，且對已是最新版檔案維持冪等免寫。
- 新增 **AI-Ready Context Bundle（脫敏語境包）匯出引擎**（`src/core/context-bundle.ts`、`coreCreateContextBundleRegistry`、`coreListContextBundles`、`coreExportContextBundle`、`coreEstimateContextTokens` 與 `CORE_CONTEXT_BUNDLE_RENDERERS`）：
  - 支援宣告式 `CoreContextBundleSpec`（白名單欄位投影、Enum 語意與商業規則摘要）、4 種不可弱化脫敏模式（`drop` / `mask` / 同批次穩定 `pseudonymize` / `truncate`）、巢狀點路徑讀取與單向收緊（`extraDropFields` / `extraMaskFields`）。
  - 內建 `ai-md`（YAML Frontmatter ＋ Schema／Enum 字典 ＋ 緊湊 CSV）與 `ai-json`（柱狀 `columns/rows` 壓縮）策略渲染、無狀態確定性分塊（Chunking）、零依賴 Token 估算器與 `EXPORT_CONTEXT_BUNDLE` WAL 稽核。
  - 新增 2 個內建 Action（`export.listBundles`、`export.contextBundle`，內建核心 Action 總數由 31 個擴充至 33 個，透過 `createGasApp({ contextBundles })` 掛載）。

---

## [1.2.0] - 2026-12-20

### Added
- 正式匯出前端薄框架子入口 **`gas-core/admin-web`**（ESM `dist/lib/admin-web/index.mjs` ＋ 完整 TypeScript `.d.ts` 型別宣告）與官方 Theme CSS 匯出（`gas-core/admin-web/themes/*`），供下游獨立業務專案直接 `import { mountAdminWebApp, createGasAdapter, createHttpAdapter } from 'gas-core/admin-web'` 使用。
- 新增跨專案前端建置 CLI **`gas-core-web-build`**（`scripts/build-admin-web.mjs`）：支援下游專案自訂 `--entry` / `--html` / `--outDir` / `--title` 與建置期可選 `--pwa` 注入，並自動從套件內複製 `base.css` / `theme-light.css` / `theme-dark.css`。
- 新增 `tsconfig.admin-web.build.json` 並整合進 `npm run build:lib`（`prepare` 鉤子自動建置）。

---

## [1.1.0] - 2026-12-20

### Added
- 新增零依賴 GAS Web App 實機煙霧測試腳本 `tests/e2e/gas-webapp-smoke.mjs`（`npm run test:e2e`）與單元驗證 `tests/unit/build/e2e-smoke.test.ts`，並更新部署檢核清單 `docs/guides/05-deployment-checklist.md`。
- 新增 `tests/helpers/gas-mock.ts` 真實 GAS 平台硬限制斷言（`CacheService.put` 21,600 秒 / 250 字元鍵 / 100KB 值；`PropertiesService.setProperty` 9KB 單值 / 500KB 總量）。
- 新增 `.agents/hooks.json` 與 `.agents/hooks/guard-deploy.js`，於 `PreToolUse` 攔截部署指令（`clasp push/deploy`、`npm run push/deploy`）與高風險 Git 操作。
- 新增 `docs/BACKLOG.md` 作為本倉工程待辦活文件，並補齊 `tests/unit/build/audit-gas-rules.test.ts` 驗證靜態守衛違規攔截。
- 新增 `.gitattributes` 強制跨平台文本與 CLI 腳本統一為 LF 換行符，避免 Windows CRLF 破壞 shebang 或 ESM 測試轉譯；同步更新 `README.md` 測試數、6 關檢查與 GAS 適用邊界說明。
- 新增 WAL 死信隔離機制（`_vault/_audit-deadletter/`、`baseGetAuditDeadletterFolder`、`baseParseAuditJsonlWithStats`）：單檔連續歸檔失敗達 3 次或全檔毀損自動移入死信隔離區，部分毀損行另存留證並回報 `malformedLines` / `deadLetteredFiles`。
- 新增選用冪等鍵原語與中介層（`src/base/idempotency.ts` ＋ `CoreApiRequest.idempotencyKey`）：提供 `CLAIMED` / `IN_FLIGHT` / `COMPLETED` 狀態機、跨操作者 SHA-256 隔離、90KB 超大回應安全降級與 `ERR_CORE_IDEMPOTENCY_IN_FLIGHT` / `ERR_CORE_IDEMPOTENCY_CONFLICT` 錯誤碼。
- 新增可插拔異常告警鉤子 `CoreLifecycleHooks.onAlert`（`CoreAlertEvent`、`coreNotifyAlertHook`），於 WAL 死信、每日巡檢異常、每週備份失敗與寫入熔斷時主動通知下游且確保例外隔離。
- 新增可匯出測試夾具子入口 `gas-core/testing`（`src/testing/`），支援 `lockBusy` / `cacheQuotaExceeded` / `propertiesQuotaExceeded` / `driveQuotaExceeded` 故障注入，並於 `scripts/audit-gas-rules.js` 強制隔離禁止執行期層引用。
- 補齊跨專案通用使用者與裝置管理契約（內建 Action 由 28 個擴充至 31 個，100% 向下相容）：新增 `authz.whitelist.list`（支援即時 `effectiveStatus` 與 `role`/`status`/`keyword` 篩選）、`authz.whitelist.remove`（最後一位 `ACTIVE OWNER` 保護與 `WHITELIST_REMOVE` 稽核）與 `auth.listDevices`（嚴格脫敏絕不外洩憑證雜湊）；`CoreWhitelistEntry` 新增選用業務外部關聯鍵 `externalRef` / `note` 並由 `auth.status` 一併回傳 `name` 與 `externalRef`。
- 新增零執行期依賴 TypeScript SDUI 管理後台薄框架（`admin-web/`：`types.ts`、`pipeline/`、`engine/`、`shell/`、`themes/`、`pages/`、`build:web` / `build:web:pwa` 與 `lint:admin` 靜態守衛），並全面整併 `demo/` 與 `scripts/local-demo-server.js` 改由 `admin-web/`（`HttpAdapter`）透過 `app.bootstrap` / `page.load` / `batch.commit` 直連真實 `dist/lib` 31 個核心 Action（新增 `npm run build:demo`，整合測試 `tests/unit/build/local-demo-server.test.ts`）。

### Changed
- 標準化 AI 協作目錄為 `.agents/`（8 支現代 Skills，移除舊版 workflows），並將靜態守衛與文件自檢腳本解耦至 `scripts/audit-gas-rules.js` 與 `scripts/audit-docs-sync.js`。
- 升級 `scripts/audit-gas-rules.js` 至 10 項靜態檢查（新增 GAS 執行期封鎖 Web-only API 與 `async`、`kebab-case` 檔名及 `base*`/`core*`/`BASE_*`/`CORE_*` 匯出前綴檢查）；將 `npm run lint:docs` 正式納入 6 階段 `npm run check` 與 `.github/workflows/ci.yml`（`push` / `pull_request` 自動觸發）。
- 將原 `docs/custom/` 下 7 份下游業務規格與動態上下文範本搬移至 `examples/minimal-app/docs/`，維持根目錄 `docs/` 100% 專注於 `gas-core` 核心套件文件。
- 清除舊專案遷移遺留文件，重編 ADR（`001-esm-bundle-architecture.md`、`002-ai-automated-code-review.md`），並將 `naming-conventions.md` 納入 `docs/specs/05-naming-conventions.md`（同步修正 11 保留命名空間、28 個內建 Action、6 步 Middleware 管線等規格數據）。
- 優化 `src/base/drive-fs.ts` 葉節點快取短路策略與 `src/core/router.ts` Fail-Fast 零 Drive RPC 驗證（未註冊 Action、方法不符、無效 Payload 於進認證前即拒絕）；單元測試擴充至 **21 支測試檔、68 個測試案例**，並將 `src/core/authz.ts` 拆分為 `authz.ts`（RBAC 與白名單 CRUD）與 `auth-devices.ts`（2FA 設備閉環）。

### Fixed
- 修復 `CacheService.put()` TTL 超過 GAS 21,600 秒（6 小時）硬上限之實機執行錯誤：新增 `CACHE_MAX_TTL_SEC = 21600`，調整 `ANALYTICS_BUCKET_TTL_SEC` 並於 `src/base/metrics.ts` 與 `src/base/rate-limit.ts` 統一 clamp。
- 強化 `src/base/backup.ts` 45MB 壓縮前容量防呆、`src/base/ops-tools.ts` `GBASE:SYS:TENANTS` 9KB 保護水位與 `ScriptLock`、`src/base/system-health.ts` 熔斷鎖保護、`src/base/auth-device-2fa.ts` OTP 寄信失敗回滾，以及 `src/base/storage.ts` / `src/base/lock.ts` 檔名安全檢核與損毀快取防禦。
- 強化 `src/core/sheet-sync.ts` 強制要求 `idempotencyField` 並映射 `ERR_CORE_SHEET_IDEMPOTENCY_CONFLICT`、`src/core/app-factory.ts` 非物件 JSON 防呆，以及 `src/core/json-engine.ts` 單筆檔名隔離。

### Security
- 強化 `src/core/authz.ts` 跨層級 `OWNER` 裝置保護，禁止低權限或平級越權撤銷 `OWNER` 裝置。
- 強化 `src/core/ops-service.ts` 獨立 RBAC / `readOnly` 守衛與樂觀鎖，以及 `src/core/view-service.ts` `personalScoped` 視圖 Fail-Closed 防護。

---

## [1.0.0] - 2026-12-18

### Architecture & Packaging
- 正式發佈獨立 ESM 核心套件 **`gas-core`**（執行期零第三方依賴 `Zero Runtime Dependencies`、TypeScript `strict: true`）。
- 提供完整 `exports`（`.`、`./base`、`./core`、`./types`、`./build`）、完整 `.d.ts` 型別宣告、`prepare` 自動建置（支援下游 Git Tag 依賴即裝即用）與 3 支 CLI（`gas-core-build`、`gas-core-decrypt`、`gas-core-demo`）。
- 確立 **ESM AI-First 命名規範**（`kebab-case` 領域檔名、`base*`/`core*` 層級語意前綴、結構化 `GasAppError`）與 **4 欄機器可讀契約標頭**（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`）。
- 導入 **5 大輕量設計模式**：Facade + Factory（`createGasApp` / `exposeGasEntrypoints`）、Middleware Pipeline、Command + Registry（宣告式 Action 權限註冊表）、Template Method（`coreMutateSsot`）與 Strategy（`BASE_ZONE_POLICIES`、`CORE_EXPORT_STRATEGIES`、`BaseAuditArchiveSink`）。

### Tier 1 (`src/base/`)
- 20 支純粹基礎原語模組（嚴格無環 DAG、零排程編排、零跨層回呼）：
  - 密碼學保險箱（`GAS-HMAC-CTR-SHA256` ＋ Encrypt-then-MAC ＋ `kid` 金鑰輪換，100% 互通離線工具 `scripts/decrypt-backup.js`）。
  - Drive 四分法儲存、軟刪除（`_vault/_trash/` 30 天保留）與歷史快照自動解密還原（`_vault/_history/` 保留 5 份）。
  - 雙階段 WAL 稽核日誌（熱路徑 `_audit-pending/` 64KB 輪轉小檔＋鎖忙 overflow 降級；冷路徑批次 `setValues()` 歸檔至按年 Google Sheet 按月分頁）。
  - 純函式 JSON 工具（`json-utils.ts`）、防洩密結構化運行日誌（`logger.ts`）、共用時間桶速率限制器（`rate-limit.ts`）、90 天指標緩衝（`metrics.ts`）、試算表唯讀轉表（`sheet-io.ts`）與冪等觸發器原語（`trigger-ops.ts`）。

### Tier 2 (`src/core/`)
- 15 支核心治理模組，全面達成 **`Zero-GAS-IO-in-Core`** 不變量。
- 6 步安全 Middleware Pipeline、28 個宣告式內建 Action（含 `auth.*` 2FA 閉環與 4 個 `bypassDevice2fa` 防死鎖開關）、11 個核心保留命名空間防佔用、排程編排器（`scheduler.ts` ＋ `onDailyMaintenance`/`onWeeklyBackup` 下游鉤子）。

### Build Tooling, Examples & Quality Gate
- 新增 **`src/build/`（`gas-core/build`）**：封裝 `esbuild` + `esbuild-gas-plugin`、自動補齊並驗證 GAS 5 大頂層入口宣告、自動複製 `appsscript.json` / `.html`，以及 `src/standalone.ts` 獨立打包驗證入口。
- 新增 **`examples/minimal-app/`** 下游業務專案最小接入範例。
- 完成雙層 AI Code Review 體系：5 關確定性閘門 `npm run check`（`lint:gas` → `typecheck` → `test:unit` → `build:lib` → `build:gas`）＋ `gas-code-review` Skill，以及 **15 支 Vitest 測試檔、45 個測試案例**（含 `Code.js` 於模擬 V8 沙盒端到端執行驗證）。
