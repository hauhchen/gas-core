# AGY 雙階段執行提示詞（docs/AGY_PROMPTS.md）

## Prompt 1：建立規格文件與前端閘門（已完成）

```text
任務目標：在不修改 src/base/ 與 src/core/ 任何邏輯的前提下，於 gas-core 倉庫建立 Admin Web Framework（純前端 SPA、Theme CSS 解耦、Layout init 抽換、SDUI、Cache-First 與 Batch Commit）的規格文件、前端 AI 規範與確定性檢查規則。

步驟與限制：
1. 只讀取根目錄 AGENTS.md、docs/00-INDEX.md、package.json，不要掃描無關檔案。
2. 建立 `admin-web/AGENTS.md`（寫入目錄職責、5 條硬規則與驗證閘門）。
3. 建立 `docs/ADMIN_WEB_FRAMEWORK.md`（完整記錄：目錄架構、雙軌打包、統一 ApiEnvelope、app.bootstrap / page.load / batch.commit、固定 3 區塊外殼、4 步管線與權限模型、4 個基本元件接口 + Raw JSON/MD 雙模式、後端 CacheService 分層與 100KB 分片 + invalidationMap、PWA 3 層儲存、LayoutRegistry init/destroy 生命週期）。
4. 更新 `docs/00-INDEX.md` 加入 `ADMIN_WEB_FRAMEWORK.md` 索引；在根目錄 `AGENTS.md` 加入指標：「修改 admin-web/ 前請先讀取 admin-web/AGENTS.md」。
5. 在現有 lint / `npm run check` 中加入對 `admin-web/` 的確定性檢查（攔截 `engine/`、`pipeline/`、`shell/layouts/` 中的 `.style.`、`innerHTML`、`google.script.run`、`fetch(`），並執行 `npm run check` 確認全綠。

完成後只需回報：新增/修改的檔案清單與 `npm run check` 結果。
```

## Prompt 2：實作最小可運行骨架與 `MockAdapter` 測試（下一階段執行）

```text
任務目標：請先讀取 `admin-web/AGENTS.md` 與 `docs/ADMIN_WEB_FRAMEWORK.md`，依規範建立零執行期依賴的 `admin-web/` 最小可運行骨架，並在 `examples/admin-web-demo/` 提供展示與本機測試。

範圍與驗收標準：
1. 嚴禁修改 `src/base/` 與 `src/core/` 既有邏輯；所有檔名一律採 `kebab-case`、頂部必含 4 欄契約標頭（`@layer`/`@responsibility`/`@sideEffects`/`@invariants`），並建立獨立 `admin-web/tsconfig.json`（含 DOM lib，不污染根目錄 GAS 設定）；第 0 層共用型別集中於 `admin-web/types.ts`（零內部依賴）。
2. 實作 `admin-web/shell/api/`：定義 `ApiClient` 介面，實作 `gas-adapter.ts`（純 JSON 序列化檢查）、`http-adapter.ts`（`POST text/plain` 避開 CORS preflight、帶 `idempotencyKey`、斷網統一轉標準錯誤碼 `OFFLINE` 並保留草稿）、`mock-adapter.ts`（支援 `app.bootstrap`、`page.load`、`cachedVersion`、`notModified`、`bypassCache` 與 `batch.commit` 回傳逐筆 `results[]` ＋ `invalidatedPages[]`）。
3. 實作 `admin-web/shell/layouts/` 與 `admin-web/shell/router.ts`：定義 `LayoutDefinition` 與 `LayoutRegistry`（`layout-registry.ts`），實作 `sidebar-layout.ts` 與 `minimal-layout.ts`（或 `topnav-layout.ts`）至少 2 組 Layout，支援 `init`/`destroy` 生命週期、選用優先順序與降級 `'sidebar'`，切換時不重抓資料，輸出 `data-layout="<id>"`；`router.ts` 支援 Hash Query `#/<pageId>?<query>` 與 `beforeLeave` 未存草稿確認守衛；外殼提供非阻斷 `Toast`（`data-role="toast"`）與極簡 `t(key, fallback)` 文案查詢；所有資源與連結採相對路徑（`./`），平時開發不註冊 Service Worker（PWA 由日後 `build:web --pwa` 建置期注入）。
4. 實作 `admin-web/pipeline/`（嚴格純 TS、零 DOM、零直接 I/O，僅依賴 `../types`）：`normalizer.ts`（內建 `gas-core` `ERR_BASE_*` / `ERR_CORE_*` 錯誤碼對照表）、`error-handler.ts`、`permission.ts`（統一 `can()` 與 Fail-Safe `PermissionHook`）、`state-store.ts`（區分 3 層儲存、快取鍵含 `sitePath` + `role`、Storage 存取 `try/catch` 降級記憶體 `Map`、`pendingChanges` 草稿與 `invalidatedPages` 失效聯動）、`batch-commit.ts`（單批 ≤ 20 筆上限與部分失敗僅留失敗項草稿）。
5. 實作 `admin-web/engine/components/`（`search-bar.ts`、`data-table.ts`、`dynamic-form.ts`、`action-bar.ts`、`dialog.ts`，統一簽章 `renderXxx(container, props) => ComponentHandle` 且不直接修改 `StateStore`）、`admin-web/engine/field-renderers.ts`（`FieldRendererRegistry`）與 `admin-web/themes/`：
   - 依規格實作 `SearchBar`、`DataTable`、`DynamicForm`（支援 `visibleWhen`、`PageSchema.validate` 與 `allowRawToggle` 雙模式：form ↔ raw-json / raw-md、`JSON.parse` 語法攔截與 Pretty Print）、`ActionBar`/`Dialog`（含未儲存筆數與送出前摘要）。
   - 禁用樣式 class 綁定事件，一律用 6 個標準語意屬性（`data-theme`/`data-layout`/`data-role`/`data-state`/`data-action-id`/`data-field`）或直接綁定；禁止寫死尺寸、排版方向或 inline style。
   - 未知 `field.type` 降級純文字；Markdown 預覽禁用未過濾 `innerHTML`；提供 `themes/base.css`（僅用 `var(--aw-*)`，禁硬寫 `#hex` / `rgb()`）＋ 至少 2 組 `themes/theme-*.css`（僅覆寫 `--aw-*` 變數）。
6. 為 `admin-web/pipeline/` 補上 Vitest 單元測試（覆蓋錯誤碼攔截、RBAC + Hook、dirty 草稿保護、`version` / `invalidatedPages` 快取失效），並透過 `MockAdapter` 讓 demo 頁面可本機啟動驗證。
7. 執行 `npm run check` 與所有新增測試，確認全數通過。

完成後只需回報：檔案結構摘要、測試通過數量與 `npm run check` 結果。
```
