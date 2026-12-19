---
name: gas-v8-guard
description: 當在本倉修改或重構 src/ 內的 TypeScript 程式碼，或需要執行靜態守衛、測試與 GAS bundle 打包驗證時觸發（亦支援 /gas-v8-guard）。僅負責確定性檢查與品質閘門，不含語意安全審查（語意審查請用 gas-code-review）。
---

# GAS ESM 語法、架構邊界靜態守衛與品質閘門（gas-v8-guard）

## 1. 確定性靜態守衛實際覆蓋範圍
執行 `npm run lint:gas`（`.agent/skills/gas-v8-guard/scripts/audit-gas-rules.js`）實際自動化攔截以下 7 項：
1. **檔案純淨度**：`src/` 僅允許 `.ts`、`.html` 與 `appsscript.json`。
2. **跨層單向依賴**：禁止 `types/` 依賴上層、`base/` 依賴 `core/` 或 `build/`、`core/` 依賴 `build/`。
3. **GAS 執行期純淨度**：非 `build/` 層禁止引入 Node 內建模組（`node:*`、`fs`、`crypto` 等）與 Node 全域物件（`process`、`Buffer`、`__dirname`、`__filename`）。
4. **Zero-GAS-IO-in-Core 與純函式紅線**：`src/core/` 禁止直接呼叫底層 GAS 服務；`src/base/json-utils.ts` 與 `src/core/utils.ts` 禁止呼叫任何 GAS 服務。
5. **禁用語法**：禁止 `enum`、`namespace` 與尾隨底線 `_` 函式名。
6. **模糊動詞攔截**：禁止 `export function base|core(Handle|Process|Do|Manage|Execute)...`。
7. **契約標頭與行數警戒**：強制頂部 20 行含 `@layer`、`@responsibility`、`@sideEffects`、`@invariants`；單檔逾 420 行發出警告。

> **尚未自動化（交由 `/gas-code-review` 把關）**：檔名 `kebab-case`、一般匯出函式 `base*`/`core*` 前綴、常數單位後綴（`_MS`/`_SEC` 等）、檔案頂層副作用與同層循環依賴。

## 2. 完整 5 關品質閘門、文件同步檢查與交付條件
1. 執行完整品質閘門：
   ```bash
   npm run check
   ```
   依序驗證 `lint:gas` → `typecheck` → `test:unit` → `build:lib` → `build:gas`（含 5 大 GAS 頂層入口宣告驗證）。
2. 若本次同時異動 `docs/`、`AGENTS.md`、`README.md` 或 `.agent/`，加跑文件同步自檢（驗證 0 斷鏈、0 不存在符號／錯誤碼／Action、Skill frontmatter 一致）：
   ```bash
   node .agent/skills/gas-v8-guard/scripts/audit-docs-sync.js
   ```
3. 向使用者簡明回報各項檢查、測試與建置結果（未經使用者明確指示，嚴禁執行 `npm run push` 或 `npm run deploy`）。
4. **完成判定**：5 關品質閘門（及適用的文件自檢）全數退出碼 `0`；若本次異動涉及安全、併發或公開契約，接著提示執行 `/gas-code-review`。
