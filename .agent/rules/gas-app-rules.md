# gas-core 專案永久規則（Antigravity Rules）

## 0. 規範與知識庫載入順序
1. 讀取 `.agent/repo-role.md` 確認本倉庫為 `GAS_CORE_PACKAGE`。
2. 嚴格遵守根目錄 `AGENTS.md`（架構與設計模式契約）與 `.agent/rules/naming-conventions.md`（ESM AI-First 命名規範）。
3. 查閱文件一律先讀 `docs/00-INDEX.md` 按需定位，不盲目全量載入 `docs/`。
4. 執行特定領域任務時，自動展開對應 Skill：
   - 語法與架構邊界檢查 → `gas-v8-guard`
   - 程式碼自動化審查 → `gas-code-review`
   - 新增 SSOT 功能與宣告式 Action → `gas-ssot-builder`
   - 錯誤碼與離線維運排解 → `gas-ops-debugger`
   - 下游套件版本發佈與升級 → `gas-upstream-sync`

---

## 1. 單向分層依賴與模組邊界（紅線）
- **嚴格單向依賴**：`standalone.ts` → `core/` → `base/` → `types/`；`build/` 僅供 Node 建置期使用，嚴禁被 `types/`、`base/`、`core/` 引用。
- **GAS 執行期純淨度**：`src/types/`、`src/base/`、`src/core/` 與 `src/standalone.ts` **絕對禁止引入 Node 內建模組**（如 `node:fs`、`fs`、`crypto`、`path`、`http`、`os`）。
- **純函式工具紅線**：`src/core/utils.ts` 禁止呼叫任何 GAS 外部服務（`DriveApp`、`CacheService`、`PropertiesService`、`SpreadsheetApp`、`UrlFetchApp`、`MailApp`、`LockService`、`Session`）。
- **禁止檔案頂層副作用**：各模組頂層僅允許型別宣告、常數物件與函式宣告，所有 GAS 服務存取皆採 Lazy 執行。
- **禁用 `enum` 與 `namespace`**：改用 TypeScript Union Type 搭配 `Object.freeze` / `as const`。

---

## 2. 設計模式與 AI Code Review 友善契約
- **宣告式 Action 權限**：所有內建與擴充 Action 統一使用 `CoreActionDefinition`（明確宣告 `minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`），由 Router 統一執行權限與唯讀守衛。
- **機器可讀模組標頭**：每個 `src/**/*.ts` 檔案頂部必含 `@layer`、`@responsibility`、`@sideEffects`、`@invariants` 4 欄契約註解。
- **單檔粒度控管**：目標單檔 ≤ 350 行（超過 420 行觸發警告並規劃拆分），讓 AI Review 單次完整閱讀無截斷。
- **結構化錯誤**：一律透過 `new GasAppError(code, message, details?)` 拋出已知錯誤（Router 仍向下相容舊式 `ERR_XXX: msg` 字串）。

---

## 3. 雙層驗證與部署禁令
- 修改程式碼後必須執行 `npm run check`（`lint:gas` → `typecheck` → `test` → `build:lib` → `build:gas`）確認全數通過，並視改動範圍執行 `/code-review`。
- 除非使用者明確同意，否則**嚴禁執行 `npm run push` 或 `npm run deploy`**。
