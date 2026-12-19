---
name: gas-core-dev
description: 在 gas-core 核心套件本倉內新增或修改 src/types/、src/base/、src/core/ 或 src/build/ 模組，以及補齊 GasMock 與 Vitest 核心測試時自動觸發（亦支援 /gas-core-dev）。不適用於下游業務專案的 app.* Action 開發（下游請用 gas-ssot-builder）。
---

# gas-core 核心套件開發指南（gas-core-dev）

本技能專用於 **`gas-core` 核心倉庫本體**的功能演進與重構，確保每次改動同時維持嚴格分層、零執行期依賴與完整測試覆蓋。

## 1. 先定層級與邊界（嚴守單向 DAG）
修改前先依 `docs/00-INDEX.md` 按需閱讀對應規格（`02-base-design.md`、`03-core-design.md` 或 `04-build-and-packaging.md`），確認目標檔案落點：
- **`src/types/`**：全域介面、型別與 `GasAppError`；零外部依賴、不可依賴任何上層。
- **`src/base/`（Tier 1 純原語）**：直接封裝 GAS I/O（`DriveApp`、`CacheService`、`PropertiesService`、`LockService`、`SpreadsheetApp`、`UrlFetchApp`、`MailApp`、`ScriptApp`、`Utilities`）；禁止依賴 `core/` 或 `build/`，禁止流程編排與跨層回呼。
- **`src/core/`（Tier 2 治理引擎）**：嚴守 **`Zero-GAS-IO-in-Core`**（禁止直接呼叫 GAS I/O 服務，必須委派 `base/` 原語）；透過 5 大輕量設計模式組裝治理與排程。
- **`src/build/`（Node 建置期）**：僅供本機 / CI 使用，可使用 `node:*` 與 `esbuild`，嚴禁被執行期層級引用。

## 2. 模組實作契約
1. **檔案標頭與粒度**：每個 `src/**/*.ts` 頂部必須包含 `@layer`、`@responsibility`、`@sideEffects`、`@invariants` 4 欄標頭；單檔建議 ≤ 350 行（警戒 420 行）。
2. **命名與錯誤契約**：遵守 `docs/specs/05-naming-conventions.md`（`kebab-case` 檔名、`base*`/`core*` 前綴、標準動詞、單位後綴、禁止 `enum`/`namespace`、一律拋出 `GasAppError`）。
3. **純函式抽離**：無狀態資料轉換放入 `src/base/json-utils.ts` 或 `src/core/utils.ts`（兩者皆禁止呼叫任何 GAS 服務）。
4. **匯出一致性**：若新增對外公開 API 或型別，同步更新對應層級 `index.ts`（`src/types/index.ts`、`src/base/index.ts`、`src/core/index.ts` 或 `src/build/index.ts`），並核對 `package.json` 的 `exports` 相容性。
5. **同步模型與 OAuth Scopes**：GAS 執行期層（`types/`、`base/`、`core/`）一律使用同步函式、禁止 `async` / 回傳 `Promise`（僅 `src/build/` 允許 `async`）；若 `src/base/` 新增 GAS 服務呼叫，必須同步核對 `src/appsscript.json` 的 `oauthScopes`。
6. **內建 Action 規範**：若調整內建 Action，必須於 `src/core/built-in-actions.ts` 以宣告式 `CoreActionDefinition` 註冊，且不可無故放寬 `allowGet`（僅 `system.health`、`view.public`）或 `bypassDevice2fa`（僅 4 個解鎖入口）。

## 3. 測試與文件同步
1. **擴充 GAS Mock（忠實反映平台硬上限）**：若新增或依賴新的 GAS API 方法，先在 `tests/helpers/gas-mock.ts` 補齊最小可控的記憶體版 mock，並忠實模擬 GAS 平台硬限制（例如 `CacheService` 21,600 秒 / 100KB / 250 字元鍵長、`PropertiesService` 9KB 單值上限），避免寬鬆 Mock 掩蓋雲端執行期錯誤。
2. **撰寫 Vitest 測試**：
   - `base/` 改動補於 `tests/unit/base/*.test.ts`
   - `core/` 改動補於 `tests/unit/core/*.test.ts`（涵蓋正常路徑、越權/唯讀/鎖衝突等錯誤分支）
   - `build/` 或頂層入口改動補於 `tests/unit/build/build-bundle.test.ts`
3. **文件同步**：若變更公開契約、保留命名空間數量、內建 Action 清單或分區策略，務必同步更新 `AGENTS.md`、`README.md` 與對應 `docs/specs/*.md`。

## 4. 交付驗證
1. 執行完整 5 關品質閘門：
   ```bash
   npm run check
   ```
2. 涉及安全、併發、儲存或對外協定變更時，執行 `/gas-code-review` 完成第二層語意審查。
3. **完成判定**：`npm run check` 全數通過、相關規格／匯出／測試已同步更新，且無違反 `Zero-GAS-IO-in-Core` 或單向依賴。
