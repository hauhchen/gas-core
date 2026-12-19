# docs/BACKLOG.md — 後續程式碼與工程強化待辦備忘錄

> **文件定位**：記錄於文件與 AI 協作體系盤點期間發現、但涉及 `src/`、`tests/`、`package.json` 或 CI 設定的待辦事項，留待後續另開程式碼分支依優先級處理（本檔不混入日常規格文件）。

---

## P0 — 實機高風險修復（上線前必修）

- [x] **修復 `CacheService.put()` 超過 GAS 21,600 秒（6 小時）硬上限**
  - 已於 `src/base/config.ts` 新增 `CACHE_MAX_TTL_SEC = 21600` 並將 `ANALYTICS_BUCKET_TTL_SEC` 調整為 `21600`；`src/base/metrics.ts` 與 `src/base/rate-limit.ts` 統一 clamp 至 `<= 21600`（備註：若未來需跨 24 小時留存當日指標，仍可評估排程由每日一次增頻為每 4 小時 flush）。

---

## P1 — AI-First 防護與平台配額強化

- [x] **於 `tests/helpers/gas-mock.ts` 補上 GAS 真實硬限制斷言**
  - 已強制檢核 `CacheService.put`（21,600s / 250 字元鍵 / 100KB 值）與 `PropertiesService.setProperty`（9KB 單值 / 500KB 總量）。
- [ ] **擴充靜態守衛規則並整合文件自檢**
  - **位置**：`scripts/audit-gas-rules.js`、`package.json`
  - **建議修法**：
    - 於 GAS 執行期層級封鎖 GAS V8 不支援的 Web-only API（`fetch`、`setTimeout`、`setInterval`、`new URL`、`TextEncoder`、`crypto.randomUUID`）與 `async` 函式宣告（僅 `src/build/` 允許 `async`）。
    - 補齊檔名 `kebab-case` 與一般匯出函式 `base*`/`core*` 前綴靜態檢查。
    - 評估將 `npm run lint:docs`（`scripts/audit-docs-sync.js`）併入 `npm run check` 與 CI。
- [ ] **補齊 CI 自動觸發**
  - **位置**：`.github/workflows/ci.yml`
  - **建議修法**：除 `workflow_dispatch` 外，補上 `push` 與 `pull_request` 自動觸發。（註：`backup.ts` 45MB 壓縮前容量防呆與 `ops-tools.ts` `GBASE:SYS:TENANTS` 9KB 保護水位已完成。）

---

## P2 — 結構解耦與品質精進

- [x] **解耦 CI 腳本並標準化 AI 設定目錄為 `.agents/`**
  - 已將 `audit-gas-rules.js` 與 `audit-docs-sync.js` 移至 `scripts/`，由 `package.json`（`lint:gas`、`lint:docs`）統一呼叫，並完成 `.agents/` 目錄標準化。
- [ ] **補齊 E2E 雲端實機測試**
  - **位置**：`tests/e2e/`
  - **建議修法**：建立實際 GAS 環境煙霧測試腳本。（註：`tests/unit/core/` 已補齊跨階層設備保護、獨立 RBAC/唯讀防禦、`personalScoped` Fail-Closed、Fail-Fast 配額保護、`sheet-sync` 冪等鍵與 `scheduler` 異常隔離測試；`src/base/index.ts` 標頭已修正。）
- [ ] **決議 `docs/custom/` 下游範本去留**
  - **位置**：`docs/custom/`（7 支 `.example` 檔案）
  - **待決事項**：待核心專案主體定案後，決定保留於核心倉庫、移入 `examples/minimal-app/` 或獨立為下游模板／Antigravity Plugin。
