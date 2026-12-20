# docs/BACKLOG.md — 本倉工程待辦備忘錄（活文件）

> **文件定位**：追蹤尚未實作的 `gas-core` 程式碼、測試、建置或 CI 待辦項目（不混入日常規格文件）。項目完成並合併至 `main` 後，應移入根目錄 `CHANGELOG.md` 並自本檔清除，維持 AI 檢索上下文精簡。

---

## P0 — 實機高風險修復（上線前必修）

_目前無待辦項目。_

---

## P1 — AI-First 防護與平台配額強化

### 分批演進路線圖（逐步開發清單）

#### 第一批（規劃中 — 高槓桿地基、零執行期膨脹）
- [x] **1A. Schema 版本與惰性遷移機制（Schema Migration）**
  - **狀態**：已實作於 `src/core/schema-migration.ts` 與 `ssot.migrate`（含記憶體內惰性遷移、寫入版本標記、高版本 Fail-Closed、歷史快照還原自動升級與冪等落盤升級）。
- [x] **1B. 輕量單一實體 Schema 來源（80/20 Single Schema Source）**
  - **狀態**：已實作於 `src/core/entity-schema.ts`（`coreCheckRecordBySchema`、`coreAssertRecordBySchema`、`coreBuildContextFieldsFromSchema`、`coreBuildContextBundleSpecFromSchema`）與 `admin-web/pipeline/schema-adapter.ts`（`buildFieldSpecsFromSchema`、`buildDictionariesFromSchema`）。

#### 第二批（中期 — 視下游實戰痛點逐步落地）
- [ ] **2A. 本機離線／連線 AI Context 橋接工具（Node CLI ／ 選配唯讀 MCP）**
  - **目標**：於獨立 Node 工具層提供一鍵取得脫敏語境包能力（零影響 GAS bundle），支援「離線讀取解密備份目錄」與「透過已綁定裝置憑證連線拉取並自動合併分塊」，絕不為 CLI 開設繞過 2FA 之後門。
- [ ] **2B. `admin-web/` 公開唯讀展示模式（Public Zone Layout）**
  - **目標**：延伸現有 `public` 區 50KB 抖動快取、免登入 `view.public` 與 8 碼來賓通行碼（`view.guestPass.redeem`），提供極簡公開唯讀 Layout 樣板，讓同一套專案同時服務內部管理後台與對外活動／議程／知識庫展示頁。
- [ ] **2C. Google Sheets 批次匯入 Dry-Run 差異預覽（Upsert Diff）**
  - **目標**：擴充 `src/core/sheet-sync.ts` 支援 `upsert` 模式與欄位級 Diff 預覽（新增列數、修改欄位明細、潛在衝突），維持單次列數保護上限與預覽樣本上限，讓試算表可安全作為非技術人員之批次編輯器。

#### 第三批（長期 — 有明確跨系統自動化需求時啟動）
- [ ] **3A. 宣告式視圖投影表（Lightweight Materialized Views）**
  - **目標**：於下游衍生投影檔超過 3 個以上時，將 `onAfterWrite` 常見樣板抽為宣告式投影註冊表（維持 Best-Effort 隔離與單主檔低寫入放大紅線，不做通用查詢索引引擎）。
- [ ] **3B. 非同步事件 Outbox 佇列（Webhook / 自動化中樞）**
  - **目標**：沿用 WAL 熱緩衝 ＋ 死信隔離模式實作事件佇列與排程沖刷（含冪等事件編號、退避重試與簽章），供串接外部通知或靜態站台重建（需明確接受 GAS 5～15 分鐘排程延遲邊界）。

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
