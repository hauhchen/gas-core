---
name: gas-v8-guard
description: 當在本倉修改或重構 src/ 內的 TypeScript 程式碼，或需要執行靜態守衛、測試與 GAS bundle 打包驗證時觸發（亦支援 /gas-v8-guard）。僅負責確定性檢查與品質閘門，不含語意安全審查（語意審查請用 gas-code-review）。
---

# GAS ESM 語法、架構邊界靜態守衛與品質閘門（gas-v8-guard）

## 1. 確定性靜態守衛實際覆蓋範圍
執行 `npm run lint:gas`（`scripts/audit-gas-rules.js`）實際自動化攔截以下 10 項：
1. **檔案純淨度與 `kebab-case` 檔名**：`src/` 僅允許 `.ts`、`.html`、`appsscript.json`，且 `.ts` 檔名必為純小寫 `kebab-case`。
2. **跨層單向依賴**：禁止 `types/` 依賴上層、`base/` 依賴 `core/` 或 `build/`、`core/` 依賴 `build/`。
3. **GAS 執行期禁 Node 模組與全域物件**：非 `build/` 層禁止引入 Node 內建模組（`node:*`、`fs`、`crypto` 等）與 `process` / `Buffer` / `__dirname` / `__filename`。
4. **GAS 執行期禁 Web-only API**：非 `build/` 層禁止 `fetch`、`setTimeout`、`setInterval`、`new URL`、`URLSearchParams`、`TextEncoder`/`TextDecoder`、`crypto.randomUUID`/`getRandomValues`。
5. **GAS 同步執行模型**：非 `build/` 層禁止 `async` 函式宣告（僅 `src/build/` 允許 `async`）。
6. **Zero-GAS-IO-in-Core 與純函式紅線**：`src/core/` 禁止直接呼叫底層 GAS 服務；`src/base/json-utils.ts` 與 `src/core/utils.ts` 禁止呼叫任何 GAS 服務。
7. **禁用語法**：禁止 `enum`、`namespace` 與尾隨底線 `_` 函式名。
8. **匯出層級前綴**：`base/` 匯出函式必 `base*`、常數必 `BASE_*`；`core/` 匯出函式必 `core*`（白名單 `createGasApp`、`exposeGasEntrypoints`）、常數必 `CORE_*`。
9. **模糊動詞攔截**：禁止 `export function base|core(Handle|Process|Do|Manage|Execute)...`。
10. **契約標頭與行數警戒**：強制頂部 20 行含 `@layer`、`@responsibility`、`@sideEffects`、`@invariants`；單檔逾 420 行發出警告。

> **尚未自動化（交由 `/gas-code-review` 把關）**：常數數值單位後綴（`_MS`/`_SEC`/`_BYTES`/`_LIMIT`）、檔案頂層副作用與同層循環依賴。

## 2. 完整 6 關品質閘門與交付條件
1. 執行完整品質閘門：
   ```bash
   npm run check
   ```
   依序驗證 `lint:gas` → `lint:docs`（`scripts/audit-docs-sync.js`，0 斷鏈、0 符號／錯誤碼／Action 漂移）→ `typecheck` → `test:unit` → `build:lib` → `build:gas`（含 5 大 GAS 頂層入口宣告驗證）。
2. 向使用者簡明回報各項檢查、測試與建置結果（未經使用者明確指示，嚴禁執行 `npm run push` 或 `npm run deploy`）。
3. **完成判定**：6 關品質閘門全數退出碼 `0`；若本次異動涉及安全、併發或公開契約，接著提示執行 `/gas-code-review`。
