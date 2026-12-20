---
name: gas-code-review
description: 當使用者要求執行 Code Review、審查 PR/Diff、檢查安全與併發漏洞或呼叫 /gas-code-review 時觸發。採用「雙層審查架構（Deterministic Gate + 5 大語意象限）」並輸出結構化分級報告；不適用於純功能規劃（規劃請用 pre-dev-check）。
---

# AI 自動化 Code Review 技能（gas-code-review）

本技能專為 `gas-core` 與接入 `gas-core` 的下游業務專案設計，支援本地審查與 CI / PR Review Bot 自動化執行。

---

## 0. 審查核心原則（高訊噪比、零廢話）
1. **先跑確定性閘門，不搶機器工作、也絕不留盲區**：先確認 `npm run check`（`lint:gas` → `lint:docs` → `typecheck` → `test` → `build:lib` → `build:gas`）狀態；凡屬 `audit-gas-rules.js` 已自動檢核的項目（跨層依賴、禁 Node 模組與 Web-only API、執行期禁 `async`、`Zero-GAS-IO-in-Core`、`enum`/`namespace`、`kebab-case` 檔名、匯出層級前綴、標頭存在性）**不得重複贅述**；但下列**尚未自動化**的紅線仍須由本審查主動檢核：**檔案頂層副作用、同層內部循環依賴與常數數值單位後綴（`_MS`/`_SEC`/`_BYTES`/`_LIMIT`）**。
2. **以模組契約 `@invariants` 為錨點**：閱讀每個被修改檔案頂部的 `@layer`、`@responsibility`、`@sideEffects`、`@invariants`，優先驗證本次 diff 是否打破任何不變量。
3. **只報真實風險，每條必附證據與修法**：每一則發現都必須包含「檔案與行號、嚴重度、違反的不變量或象限、具體修正方式」。

---

## 1. 五大語意審查象限（Semantic Checklist）

### 象限 A：安全、RBAC 與 2FA 邊界（`SECURITY`）
- 新增或修改的 Action 是否透過宣告式 `CoreActionDefinition` 正確設定 `minRole`、`isWriteAction` 與 `requiresActiveAccount`？
- 所有寫入／刪除／管理操作是否必受 `readOnlyMode` 與寫入熔斷保護？是否可能由 `GET` 請求誤觸寫入？
- `_vault` 區檔案讀寫是否至少要求 `ADMIN` 並維持加密策略（`BASE_ZONE_POLICIES._vault.encrypted === true`）？
- 檔名與站台路徑是否皆經過 `baseAssertSafeFileName` / `coreNormalizeSitePath`，防範路徑穿越？
- 是否將機密資訊（主金鑰、Token、救援碼明文、未脫敏個資）寫入 `Logger` 或一般回傳訊息？

### 象限 B：併發、編輯鎖與寫入原子性（`CONCURRENCY`）
- 業務寫入是否統一走 `coreMutateSsot`（Template Method），確保經過「熔斷 → 編輯鎖 → `onBeforeValidate` → 樂觀鎖與寫前快照 → 稽核 → `onAfterWrite`」？
- 是否存在前端傳入參數繞過編輯鎖（`skipLockCheck` 絕不可由外部 payload 直接決定）或略過 `expectedLastUpdated` 樂觀鎖？
- 寫入失敗或中途 throw 時，是否可能留下半殘狀態或忘記在 `finally` 釋放 `ScriptLock`？

### 象限 C：GAS V8 配額、效能與執行雷區（`GAS_RUNTIME`）
- 是否在迴圈內重複呼叫 `DriveApp`、`SpreadsheetApp`、`PropertiesService`、`UrlFetchApp`（N+1 RPC 易觸發 GAS 6 分鐘執行上限）？
- `CacheService.put()` 是否嚴格遵守 **TTL ≤ `21600` 秒（6 小時硬上限）**、鍵長 ≤ 250 字元、單值 ≤ 50KB 保護上限（GAS 硬上限 100KB）與 TTL 抖動策略？
- `PropertiesService` 是否遵守單值 **≤ 9KB** / 總量 **≤ 500KB** 硬上限，未存放會隨業務無限成長的清單？
- `Utilities.zip()` 與備份流程是否考量 GAS 50MB 壓縮記憶體與 20MB 郵件附件上限？
- 是否有檔案頂層執行副作用，或依賴模組頂層全域變數保存跨請求持久化狀態（GAS 無長駐進程，冷啟動會清空）？
- 是否意外引入 GAS V8 不支援的 Node 或 Web-only API（`Buffer`、`process`、`fetch`、`setTimeout`、`setInterval`、`URL`、`TextEncoder`、`crypto.randomUUID`）於 GAS 執行期模組？
- 是否在 GAS 執行期層（`src/base/`、`src/core/`、下游 `actions/` 與 `hooks/`）誤用 `async` / 回傳 `Promise`（GAS Web App `doGet`/`doPost` 與觸發器皆為同步宿主，不會 `await` Promise）？
- 若 `src/base/` 新增了新的 GAS 服務呼叫，是否同步核對 `src/appsscript.json` 的 `oauthScopes`（並記錄下游升級需同步更新 manifest）？

### 象限 D：外部協定與持久化資料相容性（`COMPATIBILITY`）
- 是否破壞 `CoreApiRequest` / `CoreApiResponse` 欄位形狀、既有核心內建 Action 名稱（現共 34 個）或既有錯誤碼語意？
- 是否破壞 Drive JSON 檔案結構或 `GAS-HMAC-CTR-SHA256` 加密信封格式（必須與 `scripts/decrypt-backup.js` 保持 100% 互通）？
- 若變更 `gas-core` 公開匯出 API，是否同步更新型別契約、規格文件與版本升級說明？

### 象限 E：設計模式一致性與測試覆蓋（`QUALITY_AND_TESTS`）
- 是否遵守 5 大輕量設計模式（Facade/Factory、Middleware Pipeline、Command/Registry、Template Method、Strategy）而未引入過度抽象或反向耦合？
- 單檔是否維持精簡（目標 ≤ 350 行）且將純邏輯與 GAS I/O 妥善分離？
- 核心邏輯異動與錯誤分支是否附帶對應的 `vitest` 單元／整合測試？

---

## 2. 嚴重度分級定義

| 等級 | 意義 | 合併閘門建議 |
| :--- | :--- | :--- |
| **`P0 Blocker`** | 安全漏洞、權限繞過、資料損毀／遺失、破壞 GAS 執行期或加密互通 | **禁止合併**，必須立即修復 |
| **`P1 Major`** | 併發競態、N+1 RPC 配額風險、違反模組 `@invariants`、缺少關鍵錯誤處理或測試 | **強烈建議修復後再合併** |
| **`P2 Minor`** | 設計模式偏離、可讀性不佳、邊界案例未覆蓋、文件未同步 | 可追蹤修復 |
| **`Nit`** | 細微命名或註解建議 | 選擇性調整 |

---

## 3. 結構化審查報告輸出格式（支援本地閱讀與 CI 自動解析）

每次審查結束必須固定輸出以下結構：

```markdown
## Code Review Summary
- **Deterministic Gate (`npm run check`)**: PASS | FAIL | NOT_RUN
- **Verdict**: APPROVE | REQUEST_CHANGES | COMMENT
- **Counts**: P0=0, P1=0, P2=0, Nit=0

## Findings
| Severity | Category | Location | Issue & Violated Invariant | Suggested Fix |
| :--- | :--- | :--- | :--- | :--- |
| P0 | SECURITY | `src/core/router.ts:42` | ... | ... |

## Verified Invariants
- 列出本次已核對且通過的關鍵不變量（1~3 點）
```
