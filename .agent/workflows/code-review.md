---
description: 執行雙層 AI 自動化 Code Review（先跑 npm run check 確定性閘門，再依 gas-code-review 五大象限產出結構化分級報告）
---

1. 展開並遵循 `.agent/skills/gas-code-review/SKILL.md` 的審查標準。
2. 若環境已安裝依賴且存在可執行程式碼，先執行確定性品質閘門：
// turbo
```bash
npm run check
```
3. 取得本次待審查變更清單（`git diff` / `git status` 或使用者指定的檔案範圍），讀取變更檔案頂部的 `@layer`、`@responsibility`、`@sideEffects`、`@invariants` 標頭與實作內容。
4. 逐一檢核五大語意象限：
   - `SECURITY`（宣告式 Action 權限、`readOnlyMode`、2FA、`_vault` 加密、路徑安全）
   - `CONCURRENCY`（編輯鎖、樂觀鎖、`coreMutateSsot` 不變量）
   - `GAS_RUNTIME`（N+1 RPC、Cache 50KB 上限、無頂層副作用、無 Node 內建 API）
   - `COMPATIBILITY`（HTTP 信封、Drive JSON、加密信封與 `decrypt-backup.js` 互通）
   - `QUALITY_AND_TESTS`（設計模式一致性、單檔粒度、Vitest 測試覆蓋）
5. 依固定模板輸出包含 `Severity (P0/P1/P2/Nit)`、`Category`、`Location`、`Issue` 與 `Suggested Fix` 的結構化審查報告。
