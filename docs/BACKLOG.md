# docs/BACKLOG.md — 後續程式碼與工程強化待辦備忘錄

> **文件定位**：記錄於文件與 AI 協作體系盤點期間發現、但涉及 `src/`、`tests/`、`package.json` 或 CI 設定的待辦事項，留待後續另開程式碼分支依優先級處理（本檔不混入日常規格文件）。

---

## P0 — 實機高風險修復（上線前必修）

- [ ] **修復 `CacheService.put()` 超過 GAS 21,600 秒（6 小時）硬上限**
  - **位置**：`src/base/config.ts`（`ANALYTICS_BUCKET_TTL_SEC`、`DAY_TTL_SEC`）、`src/base/metrics.ts`、`src/base/rate-limit.ts`
  - **問題**：GAS `Cache.put(key, value, expirationInSeconds)` 最大僅支援 `21600` 秒（6 小時），現行程式碼對當日指標與 `day` 限流視窗直接傳入 `86400` 秒；且 `metricsMiddleware` 每個 API 請求都會觸發，實機環境存在直接拋錯或 6 小時後即過期（撐不到凌晨 03:00 排程 flush）的雙重風險。
  - **建議修法**：
    1. 所有傳給 `CacheService.put()` 的 TTL 統一 clamp 至 `<= 21600`。
    2. 評估當日指標改為較短週期 flush（或每 4 小時觸發），並檢視 `day` 視窗限流的儲存介質或將視窗語意對齊 6 小時。

---

## P1 — AI-First 防護與平台配額強化

- [ ] **於 `tests/helpers/gas-mock.ts` 補上 GAS 真實硬限制斷言**
  - **位置**：`tests/helpers/gas-mock.ts`
  - **問題**：目前記憶體版 Mock 過於寬鬆，無法在 Vitest 階段抓出超過 GAS 平台硬上限的呼叫（如上述 `86400` 秒）。
  - **建議修法**：
    - `CacheService.put`：強制檢查 `ttlSec <= 21600`、鍵長 `<= 250`、UTF-8 大小 `<= 100KB`，超標直接拋錯。
    - `PropertiesService.setProperty`：強制檢查單值 `<= 9KB`、總量 `<= 500KB`。
- [ ] **擴充靜態守衛規則並整合文件自檢**
  - **位置**：`.agent/skills/gas-v8-guard/scripts/audit-gas-rules.js`、`package.json`
  - **建議修法**：
    - 於 GAS 執行期層級封鎖 GAS V8 不支援的 Web-only API（`fetch`、`setTimeout`、`setInterval`、`new URL`、`TextEncoder`、`crypto.randomUUID`）與 `async` 函式宣告（僅 `src/build/` 允許 `async`）。
    - 補齊檔名 `kebab-case` 與一般匯出函式 `base*`/`core*` 前綴靜態檢查。
    - 評估將 `.agent/skills/gas-v8-guard/scripts/audit-docs-sync.js` 納入 `npm run check`（或獨立 `npm run lint:docs`）。
- [ ] **補齊 CI 自動觸發與備份／屬性容量防呆**
  - **位置**：`.github/workflows/ci.yml`、`src/base/backup.ts`、`src/base/ops-tools.ts`
  - **建議修法**：
    - `.github/workflows/ci.yml` 除 `workflow_dispatch` 外，補上 `push` 與 `pull_request` 自動觸發。
    - `src/base/backup.ts` 於呼叫 `Utilities.zip()` 前預檢累積檔案大小，防範超過 GAS 約 50MB 壓縮記憶體上限。
    - 檢視 `GBASE:SYS:TENANTS` 寫入大小保護，避免成員成長觸及 `PropertiesService` 9KB 單值上限。

---

## P2 — 結構解耦與品質精進

- [ ] **解耦 CI 腳本與 `.agent/` 目錄，並標準化為 `.agents/`**
  - **位置**：`package.json`、`.agent/skills/gas-v8-guard/scripts/`
  - **建議修法**：將 `audit-gas-rules.js` 與 `audit-docs-sync.js` 移至 `scripts/` 由 `package.json` 呼叫，同時將 `.agent/` 更名為 Antigravity 官方推薦複數目錄 `.agents/`。
- [ ] **修正程式碼標頭微瑕與擴充測試密度**
  - **位置**：`src/base/index.ts`（第 3 行標頭「共 17 支」→ 實際 20 支）、`tests/unit/core/`、`tests/e2e/`
  - **建議修法**：修正註解數字，並針對 28 個內建 Action、`scheduler.ts` 與 `sheet-sync.ts` 異常恢復分支補齊單元測試。
- [ ] **決議 `docs/custom/` 下游範本去留**
  - **位置**：`docs/custom/`（7 支 `.example` 檔案）
  - **待決事項**：待核心專案主體定案後，決定保留於核心倉庫、移入 `examples/minimal-app/` 或獨立為下游模板／Antigravity Plugin。
