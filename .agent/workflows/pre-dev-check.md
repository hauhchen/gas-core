---
description: 開發或重構前，對照 AGENTS.md、naming-conventions.md、docs/00-INDEX.md 與設計模式契約進行自我檢查
---

1. 讀取 `.agent/repo-role.md`、`AGENTS.md`、`.agent/rules/naming-conventions.md` 以及 `docs/00-INDEX.md`。
2. 依當前任務按需載入 1～2 份直接相關的規格文件（`docs/specs/`、`docs/adr/` 或 `docs/MIGRATION-PLAN.md`）。
3. 針對即將執行的開發項目，逐項核對並向使用者確認：
   - **分層與單向依賴**：確認檔案落點（`src/types/`、`src/base/`、`src/core/`、`src/build/`），不產生反向依賴，不在 GAS 執行期層引入 Node 內建模組。
   - **設計模式對齊**：確認是否妥善落實 Facade/Factory、Middleware Pipeline、Command/Registry（宣告式權限）、Template Method 或 Strategy，且無過度抽象。
   - **AI-First 命名與模組標頭**：確認 `kebab-case` 檔名、無尾隨 `_`、正確前綴與標準動詞（禁用模糊動詞）、數值單位後綴、使用 `GasAppError`、檔案頂部具 4 欄契約標頭（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`）。
   - **相容性與測試規劃**：確認不破壞既有 Drive JSON / 加密信封 / HTTP 協定，並列出要補齊的 Vitest 測試案例。
4. 等待使用者確認後，再開始撰寫或修改程式碼。
