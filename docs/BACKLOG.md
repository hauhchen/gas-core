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
- [x] **擴充靜態守衛規則並整合文件自檢**
  - 已於 `scripts/audit-gas-rules.js` 補上 GAS 執行期封鎖 Web-only API 與 `async`、`kebab-case` 檔名及 `base*`/`core*`/`BASE_*`/`CORE_*` 匯出前綴檢查（附 Vitest 違規攔截測試），並將 `npm run lint:docs` 納入 `npm run check` 與 CI。
- [x] **補齊 CI 自動觸發**
  - 已於 `.github/workflows/ci.yml` 補齊 `push` / `pull_request`（`main`）自動觸發並加入 `npm run lint:docs` 步驟。（`backup.ts` 45MB 壓縮前容量防呆與 `ops-tools.ts` `GBASE:SYS:TENANTS` 9KB 保護水位亦已完成。）

---

## P2 — 結構解耦與品質精進

- [x] **解耦 CI 腳本並標準化 AI 設定目錄為 `.agents/`**
  - 已將 `audit-gas-rules.js` 與 `audit-docs-sync.js` 移至 `scripts/`，由 `package.json`（`lint:gas`、`lint:docs`）統一呼叫，並完成 `.agents/` 目錄標準化。
- [x] **補齊 E2E 雲端實機測試**
  - 已建立零依賴實機煙霧測試腳本 `tests/e2e/gas-webapp-smoke.mjs`（支援 `npm run test:e2e -- --url=<WEB_APP_URL>` 或 `GAS_WEB_APP_URL` 環境變數），並附 `tests/unit/build/e2e-smoke.test.ts` 驗證腳本本體；部署清單 `docs/guides/05-deployment-checklist.md` 已同步納入試跑步驟。
- [x] **決議 `docs/custom/` 下游範本去留**
  - 已將 7 支下游業務規格與動態上下文範本搬移至 `examples/minimal-app/docs/`，維持核心套件 `docs/` 100% 純粹，並同步更新 `docs/00-INDEX.md`、`examples/minimal-app/README.md` 與 `scripts/audit-docs-sync.js`。
