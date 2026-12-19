# docs/BACKLOG.md — 本倉工程待辦備忘錄（活文件）

> **文件定位**：追蹤尚未實作的 `gas-core` 程式碼、測試、建置或 CI 待辦項目（不混入日常規格文件）。項目完成並合併至 `main` 後，應移入根目錄 `CHANGELOG.md` 並自本檔清除，維持 AI 檢索上下文精簡。

---

## P0 — 實機高風險修復（上線前必修）

_目前無待辦項目。_

---

## P1 — AI-First 防護與平台配額強化

_目前無待辦項目。_

---

## P2 — 結構解耦與品質精進

_目前無待辦項目。_

---

## 未來觀察項（Icebox — 非阻斷，視實機運行需求啟動）

- [ ] **高流量站台 24 小時指標留存（`src/base/metrics.ts`）**
  - 目前因受 GAS `CacheService` 6 小時（`21600s`）硬上限限制，若未來實機出現需跨 6～24 小時完整保留當日熱點指標的需求，可評估將 metrics flush 排程由每日一次增頻為每 4 小時觸發一次。
- [ ] **多租戶清單分片演進（`src/base/ops-tools.ts`）**
  - 目前 `GBASE:SYS:TENANTS` 已有 9KB 單值保護水位防爆；若未來單一 GAS 實例託管超過約 50 個租戶，可評估改為 Drive 儲存或分桶 Properties。
- [ ] **預發佈環境自動 E2E 煙霧驗證（CI）**
  - 目前已具備 `npm run test:e2e -- --url=<WEB_APP_URL>`；若未來建置專用 GAS Staging 部署環境，可於 GitHub Actions 新增手動觸發（`workflow_dispatch`）煙霧驗證工作流（透過 Repository Secret 注入 Staging URL）。
- [ ] **下游 `git+https://` 安裝 `prepare` 與 `tsc` 解析實測（下次發版前檢核）**
  - `scripts/build-lib.mjs` 目前以 `node_modules/typescript/bin/tsc` 呼叫編譯器；發佈下一個 Git Tag 前應以暫存目錄實測下游專案 `npm install`，並視 hoisting 情境評估改用 `createRequire(import.meta.url).resolve('typescript/bin/tsc')`。

---

> 已完成的歷史強化與修復紀錄，請見根目錄 `CHANGELOG.md`。
