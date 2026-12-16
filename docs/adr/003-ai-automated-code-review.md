# ADR-003：雙層 AI 自動化 Code Review 架構設計

- **狀態**：已採納（現行品質治理標準）

---

## 1. 背景與目標
為讓 `gas-core` 與下游業務專案能導入 **AI 自動化 Code Review**（涵蓋本地 `/code-review` 與未來的 CI / PR Review Bot），必須避免常見的 LLM 審查痛點：
- 重複挑剔排版、命名、型別等本應由工具自動攔截的噪音（高雜訊）。
- 檔案過長或權限散落各處，導致 AI 漏看安全漏洞與併發不變量（低召回）。
- 審查結論格式不一，無法被 CI 門檻解析。

---

## 2. 架構決策

### 決策 A：雙層分流（Deterministic Gate ＋ Semantic AI Review）
1. **第一層（確定性程式閘門：`npm run check`）**：
   - `lint:gas`（單向依賴、禁 Node 模組、`utils.ts` 零 I/O、AI-First 命名與禁止模糊動詞、4 欄模組標頭、行數警戒）
   - `typecheck`（`strict: true`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitReturns`）
   - `test`（`vitest run`）
   - `build:lib` ＋ `build:gas`（含驗證 `dist/Code.js` 頂層 5 個 GAS 入口函式宣告）
2. **第二層（AI 語意審查：`.agent/skills/gas-code-review/SKILL.md`）**：
   - 嚴禁重複評論第一層已檢核的項目，100% 聚焦 5 大高價值語意象限：`SECURITY`、`CONCURRENCY`、`GAS_RUNTIME`、`COMPATIBILITY`、`QUALITY_AND_TESTS`。

### 決策 B：程式碼層級的 Review-Friendly 設計
1. **機器可讀模組契約標頭**：所有 `src/**/*.ts` 檔案頂部強制宣告 `@layer`、`@responsibility`、`@sideEffects`、`@invariants`，AI Review 直接對照 diff 與 `@invariants` 核對違規。
2. **宣告式 Action 權限註冊表**：以 `CoreActionDefinition` 集中宣告 `minRole`、`isWriteAction`、`requiresActiveAccount`，消除散落於各 service 的隱性權限檢查。
3. **單檔粒度與純/不純分離**：目標單檔 ≤ 350 行（超過 420 行警告），原 405 行的 `25_BaseAuth2FA.ts` 拆分為 `auth-token.ts` 與 `auth-device-2fa.ts`，確保 AI 單次完整讀取無截斷。

### 決策 C：統一嚴重度分級與結構化輸出
- 固定四級：`P0 Blocker`（禁合）、`P1 Major`（強烈建議修正）、`P2 Minor`、`Nit`。
- 固定輸出 Markdown 摘要表（含 `Verdict`、`Counts`、`Location`、`Violated Invariant`、`Suggested Fix`），可直接接軌 CI PR Comment 機器人。

---

## 3. 後果
- 開發與 Review 規範高度一致，AI Review 誤報率顯著降低。
- 每個新模組需維持 4 欄標頭與不變量描述同步更新（由 `lint:gas` 強制把關存在性）。
