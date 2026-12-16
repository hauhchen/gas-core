---
name: gas-v8-guard
description: 當新增、修改或重構 src/ 內的 TypeScript 程式碼，或準備執行建置與部署前自動觸發。負責檢查 ESM 單向分層依賴、禁用 Node 內建模組、utils.ts 純函式紅線、AI-First 命名與 GAS bundle 入口驗證。
---

# GAS ESM 語法與架構邊界靜態守衛（gas-v8-guard）

## 執行步驟
1. 執行靜態規則掃描腳本：`npm run lint:gas`
2. 靜態守衛（`scripts/audit-gas-rules.js`）自動化檢核以下紅線：
   - **單向分層依賴**：僅允許 `standalone.ts → core/ → base/ → types/`；禁止反向與循環依賴；`build/` 不可被執行期層級引用。
   - **GAS 執行期純淨度**：`src/types/`、`src/base/`、`src/core/`、`src/standalone.ts` 禁止引入任何 Node 內建模組（`node:*`、`fs`、`crypto`、`path`、`http` 等）。
   - **禁用語法**：禁止 `enum`、`namespace` 與舊版尾隨底線 `_` 命名；禁止頂層呼叫 GAS I/O 副作用。
   - **純函式工具紅線**：`src/core/utils.ts` 禁止直接呼叫 Drive/Cache/Properties/Spreadsheet/Mail/UrlFetch/Lock/Session 等服務。
   - **AI-First 命名與模組標頭**：檢查匯出函式前綴與標準動詞（禁止模糊動詞 `handle`/`process`/`do`/`manage`/`execute`）、模組頂部含 4 欄契約標頭（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`）、單檔超過 420 行發出警告。
3. 執行完整品質閘門（含嚴格型別檢查、Vitest 測試、ESM 套件編譯與 GAS 5 大頂層入口宣告驗證）：
   ```bash
   npm run check
   ```
