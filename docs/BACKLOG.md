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

- [ ] **下游專案初始化與 AI 文件同步／防漂移 CLI（`gas-core-init`）**
  - **設計策略（分區託管 Copy ＋ 執行前指紋比對）**：
    - 上游託管區（Managed，由 `--sync` 統一覆寫）：僅同步下游適用 6 支 Skills（`gas-ssot-builder`、`gas-code-review`、`gas-ops-debugger`、`gas-upstream-sync`、`pre-dev-check`、`handoff`）與部署攔截 Hook（`.agents/hooks.json`、`guard-deploy.js`），排除本倉專用 `gas-core-dev` / `gas-v8-guard`，並於下游 `.agents/` 寫入同步指紋檔（`.gas-core-sync.json`，記錄 `gasCoreVersion` 與各託管檔 SHA-256）。
    - 專案私有區（Scaffold Once，僅 `--init` 建立一次、永不覆寫）：下游 `AGENTS.md`、業務規格（`01-data-schema.md` ～ `04-acceptance-criteria.md` 與 `context/{ACTIVE-PLAN,FEATURE-MAP,LESSONS-LEARNED}.md`）、`.gitattributes`、`.clasp.json.template` 與起始 `src/` / `tests/` 骨架。
  - **實作項目**：
    1. 於 `package.json` 的 `files` 納入 `.agents` 與 `examples/minimal-app/docs`，並於 `bin` 新增 `gas-core-init` 指向待建置之 `init-downstream.js` 腳本。
    2. 實作零依賴初始化 CLI（於 `scripts/` 規劃 `init-downstream.js`），支援 `--init`（新專案初始化）、`--sync`（升級 `gas-core` 後僅更新託管區）與 `--check`（毫秒級免聯網版本與 SHA-256 防漂移檢查，供下游串入 `npm run check` 第 1 關）。
    3. 補齊 Vitest 單元測試（驗證 `--init` 不覆寫私有檔、`--check` 偵測版本或雜湊漂移、`--sync` 修復漂移），並同步更新 `docs/guides/06-downstream-integration.md`。
    4. **同步注意事項（實測經驗）**：`pre-dev-check` 與 `handoff` 需提供下游版（對齊 `docs/01~04`、`docs/context/`、`gas-core/testing`、`npm run check`）或採倉別無關寫法；`examples/minimal-app/docs/` 範本內殘留之舊路徑描述應同步清理為 `docs/`；若下游 `package.json` 含 `"type": "module"`，需確認 `guard-deploy.js` 維持零 CJS `require` 依賴（或採 `.cjs` 副檔名）。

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
