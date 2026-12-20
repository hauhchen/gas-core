# admin-web/AGENTS.md

> 適用範圍：`admin-web/` 前端 SPA 薄框架（零重型框架、純 TypeScript、Theme CSS、Layout 可抽換、SDUI）。  
> 完整契約與規格請見 `docs/ADMIN_WEB_FRAMEWORK.md`。

## 目錄職責與單向依賴（檔名一律純小寫 `kebab-case`，頂部必含 4 欄標頭）
- `types.ts`（第 0 層）：前端共用型別契約，零內部依賴。
- `pipeline/`（第 1 層）：純 TypeScript 資料處理管線（`normalizer.ts`、`error-handler.ts`、`state-store.ts`、`permission.ts`、`batch-commit.ts`、`schema-adapter.ts`）；僅依賴 `types.ts`，**嚴禁操作 DOM（`document`/`window`/`HTMLElement`）與直接 I/O**。
- `engine/`（第 2 層）：SDUI 渲染引擎（`page-renderer.ts`）、`field-renderers.ts` 與基本元件（`search-bar.ts`、`data-table.ts`、`dynamic-form.ts`、`action-bar.ts`、`dialog.ts`）；統一採 `renderXxx(container, props) => ComponentHandle` 簽章，**嚴禁直接讀寫 `StateStore` 或引入 `shell/`**。
- `shell/`（第 3 層）：Hash 路由（`router.ts`）、Auth/2FA、LayoutRegistry（`layouts/`）與 ApiClient（`api/`：`gas-adapter.ts` / `http-adapter.ts` / `mock-adapter.ts`）；為唯一接觸瀏覽器全域與外部通訊的邊界。
- `themes/`：`base.css` 定義骨架並一律使用 `var(--aw-*)`（**禁硬寫 `#hex` / `rgb()` 色票**）；`theme-*.css` **僅允許 `--aw-*` 變數覆寫**（禁排版規則）。
- `pages/`：業務頁面宣告（`*.spec.ts`），僅依賴 `types.ts`。

## 5 條硬規則（Invariants）
1. **禁止直接 I/O 與反向依賴**：`engine/`、`pipeline/`、`pages/` 嚴禁呼叫 `google.script.run`、`fetch(` 或引入 `shell/`，一律走 `apiClient.invoke()`；所有 `admin-web/**/*.ts` 頂部必具 `@layer`、`@responsibility`、`@sideEffects`、`@invariants` 4 欄標頭，單檔建議 ≤ 350 行（警戒 420 行），禁用模糊匯出動詞。
2. **禁止視覺耦合與 CSS Token 紅線**：`engine/`、`pipeline/`、`shell/layouts/` 嚴禁操作 `element.style.*`；狀態與互動錨點僅使用 6 個標準屬性（`data-theme`、`data-layout`、`data-role`、`data-state`、`data-action-id`、`data-field`）；`base.css` 禁硬寫色票、`theme-*.css` 僅覆寫 `--aw-*` 變數。
3. **規則優先，漸進擴充走註冊表**：新增頁面優先新增 `PageSchema`（支援 `FieldSpec.visibleWhen` 與 `PageSchema.validate`）；單一欄位客製走 `FieldRendererRegistry`；非 CRUD 複雜互動才走 `mode: "custom"` + `componentKey`。
4. **安全與降級底線**：全目錄禁止寫入 `innerHTML`；未知 `field.type` 降級純文字、未知 `layout` 降級 `'sidebar'`。
5. **雙軌、快取、相對路徑與建置期可選 PWA**：Router 強制 Hash 模式（`#/<pageId>?<query>`）且靜態資源一律採相對路徑（`./`）；`GasAdapter` payload 須為純 JSON（日期用 ISO 8601）；`state-store.ts` 存取 Storage 必包 `try/catch` 降級記憶體 `Map` 且快取鍵含 `sitePath` ＋ `role`；寫入累積於 `pendingChanges` 由 `batch.commit`（單批 ≤ 20 筆、附 `idempotencyKey`）送出；平時開發不註冊 Service Worker（統一於 `build:web --pwa` 建置期注入），敏感資料與 `POST` API 嚴禁進 Service Worker。

## 驗證閘門
修改後必須執行 `npm run check`（內含 `npm run lint:admin`），自動檢查 `kebab-case` 檔名、4 欄標頭、單檔行數、單向依賴、`pipeline/` 零 DOM、`.style.`、`innerHTML`、`google.script.run`、`fetch(`、`base.css` 禁硬寫色票與 `theme-*.css` 純 `--aw-*` 變數覆寫。
