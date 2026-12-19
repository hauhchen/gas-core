---
name: pre-dev-check
description: 開始新功能開發、模組重構或架構調整前的規劃閘門（亦支援 /pre-dev-check）。僅做架構、分層、設計模式與測試規劃核對，不直接修改程式碼；核對通過後再進入 gas-core-dev 或實作階段。
---

# 開發前架構與契約核對（pre-dev-check）

## 執行步驟
1. 確認已掌握根目錄 `AGENTS.md`，並依需要快速查閱 `docs/specs/05-naming-conventions.md` 與 `docs/00-INDEX.md`。
2. 依本次任務僅按需載入 1～2 份直接相關的規格或 ADR 文件（`docs/specs/` 或 `docs/adr/`），不盲目全量讀取。
3. 針對即將執行的修改，逐項核對並向使用者簡要確認：
   - **分層與單向依賴**：確認檔案落點（`src/types/`、`src/base/`、`src/core/`、`src/build/`），不產生反向依賴；`src/core/` 嚴守 `Zero-GAS-IO-in-Core`；GAS 執行期層不引入 Node 內建模組。
   - **設計模式對齊**：確認是否落實 Facade/Factory、Middleware Pipeline、Command/Registry（宣告式權限）、Template Method 或 Strategy，且無過度抽象。
   - **AI-First 命名與模組標頭**：確認 `kebab-case` 檔名、正確層級前綴與標準動詞（禁用模糊動詞）、數值單位後綴、使用 `GasAppError`、檔案頂部具 4 欄契約標頭（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`）。
   - **相容性與測試規劃**：確認不破壞既有 Drive JSON / 加密信封 / HTTP 協定，並列出要補齊的 Vitest 測試案例（與 `tests/helpers/gas-mock.ts` 調整需求）。
4. **完成判定**：向使用者呈現上述核對結論並取得確認前，不直接寫入或修改 `src/` 程式碼。
