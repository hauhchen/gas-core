# Changelog

本文件依循 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/) 與 [Semantic Versioning](https://semver.org/) 紀錄 `gas-core` 的重要變更。

---

## [1.0.0] - 2026-12-18

### Architecture & Packaging
- 正式發佈獨立 ESM 核心套件 **`gas-core`**（執行期零第三方依賴 `Zero Runtime Dependencies`、TypeScript `strict: true`）。
- 提供完整 `exports`（`.`、`./base`、`./core`、`./types`、`./build`）、完整 `.d.ts` 型別宣告、`prepare` 自動建置（支援下游 Git Tag 依賴即裝即用）與 3 支 CLI（`gas-core-build`、`gas-core-decrypt`、`gas-core-demo`）。
- 確立 **ESM AI-First 命名規範**（無數字前綴與尾隨底線 `_`，保留 `base*`/`core*` 語意前綴，結構化 `GasAppError`）與 **4 欄機器可讀契約標頭**（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`）。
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
- 完成雙層 AI Code Review 體系：5 關確定性閘門 `npm run check`（`lint:gas` → `typecheck` → `test:unit` → `build:lib` → `build:gas`）＋ `gas-code-review` Skill / `/code-review` Workflow，以及 **15 支 Vitest 測試檔、45 個測試案例**（含 `Code.js` 於模擬 V8 沙盒端到端執行驗證）。
