# Admin Web Framework 規格書（v1.2）

> 定位：建立於 `gas-core` 倉庫中的零執行期依賴、純 TypeScript、Theme CSS 視覺解耦、Layout 可抽換且規則驅動（Server-Driven UI / SDUI）的 Admin SPA 薄框架。  
> 備註：`demo/` 與 `npm run ops:demo` 已整合採用本框架（`HttpAdapter` 串接真實 `gas-core` 31 個內建 Action）。

## 1. 目錄架構與職責邊界

```text
gas-core/
├── src/
│   ├── types/                  # 前後端共用契約型別（ApiEnvelope / AuthContext / PageSchema）
│   ├── base/                   # Tier 1：零修改
│   └── core/                   # Tier 2：零修改（維持 Zero-GAS-IO-in-Core）
├── admin-web/                  # 獨立 Admin SPA 薄框架（平時開發零 SW 干擾，獨立 admin-web/tsconfig.json）
│   ├── AGENTS.md               # 前端 AI 硬規則
│   ├── tsconfig.json           # 前端專用 TS 設定（含 DOM lib，不污染根目錄 GAS 設定）
│   ├── types.ts                # 第 0 層：前端共用型別契約（零依賴，供 pipeline / engine / shell / pages 共用）
│   ├── shell/
│   │   ├── api/                # api-client.ts、gas-adapter.ts、http-adapter.ts、mock-adapter.ts
│   │   ├── layouts/            # layout-registry.ts、sidebar-layout.ts、topnav-layout.ts、minimal-layout.ts
│   │   └── router.ts           # Hash 路由（#/<pageId>?<query> ＋ beforeLeave 守衛）
│   ├── pipeline/               # 第 1 層（純 TS，零 DOM、零 I/O）：normalizer.ts、error-handler.ts、permission.ts、state-store.ts、batch-commit.ts
│   ├── engine/
│   │   ├── components/         # search-bar.ts、data-table.ts、dynamic-form.ts、action-bar.ts、dialog.ts
│   │   ├── field-renderers.ts  # FieldRendererRegistry（欄位級擴充註冊表）
│   │   └── page-renderer.ts    # 第 2 層：SDUI 渲染引擎與 custom 註冊表
│   ├── themes/                 # base.css（僅用 var(--aw-*)，禁寫死色票）+ theme-*.css（僅覆寫 --aw-* 變數）
│   ├── pages/                  # 業務頁面宣告（*.spec.ts 純宣告＋純函式驗證，僅依賴 types.ts）
│   └── pwa/                    # [僅 --pwa 打包期讀取] manifest 範本與圖示素材，平時開發不載入
├── scripts/
│   ├── build-admin-web.mjs     # 雙軌＋可選 --pwa 打包腳本（支援 --entry / --outDir / --html，與 build-lib.mjs 解耦）
│   └── local-demo-server.js    # 本機離線橋接伺服器（載入真實 gas-core 31 Actions 並服務 dist/demo/）
├── docs/
│   ├── 00-INDEX.md
│   ├── ADMIN_WEB_FRAMEWORK.md
│   └── AGY_PROMPTS.md
├── demo/                       # admin-web/ ✕ 真實 gas-core 離線整合展示入口（搭配 build:demo ＋ ops:demo）
└── examples/
    └── admin-web-demo/         # 本機 MockAdapter 純前端展示與 --pwa 驗證範例
```

### 1.1 `admin-web/` AI-First 單向依賴、標頭與命名契約
- **檔名與標頭全倉一致**：一律採純小寫 `kebab-case`，所有 `admin-web/**/*.ts` 頂部必含 4 欄契約標頭（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`），單檔目標 ≤ 350 行（警戒 420 行），禁用模糊匯出動詞（`handle`/`process`/`do`/`manage`/`execute`）。
- **嚴格無環單向拓撲（`npm run lint:admin` 自動檢查）**：
  - 第 0 層 `types.ts` → 零內部依賴（徹底避免 `pipeline/` 反向引入 `engine/`）
  - 第 1 層 `pipeline/` → 僅依賴 `types.ts`，**嚴格純 TypeScript（零 DOM、零 `window`/`document`、零直接 I/O）**
  - 第 2 層 `engine/` → 依賴 `types.ts` 與 `pipeline/`，**禁止直接引入 `shell/`**；元件統一採用工廠簽章 `renderXxx(container, props) => ComponentHandle`，且**嚴禁直接修改 `StateStore`**（一律透過 `props.on*` 回傳意圖）
  - 第 3 層 `shell/` → 唯一接觸瀏覽器全域、Hash Router、Layout DOM 與網路 Adapter 的外殼組裝層
  - 平行宣告 `pages/*.spec.ts` → 僅依賴 `types.ts`，限純宣告常數與純驗證函式

## 2. 雙軌打包與建置期可選 PWA（Opt-in）規範

所有靜態資源與圖示一律採**相對路徑（`./`）**搭配 Hash 路由（`#/page-id`），確保部署於根網域或子路徑（如 GitHub Pages `/<repo>/`）皆零破圖。

| 建置目標 | 指令 | 通訊 Adapter | PWA / Service Worker | 適用情境 |
| :--- | :--- | :--- | :---: | :--- |
| **GAS 內嵌模式** | `build:gas-html` | `GasAdapter`（`google.script.run`，純 JSON＋ISO 8601 日期） | **強制關閉** | 直接由 GAS `HtmlService` 吐出單檔 HTML（iframe sandbox 不支援 SW） |
| **一般靜態／開發模式** | `build:web` | `HttpAdapter`（`POST text/plain` 避開 CORS preflight）或 `MockAdapter` | **預設關閉** | 平時開發與一般靜態網頁部署，零 SW 快取干擾除錯 |
| **PWA 正式發版模式** | `build:web --pwa` | `HttpAdapter`（`POST text/plain`） | **建置期自動注入** | 正式產品發版；由建置工具自動產出 `manifest.webmanifest`、帶版本雜湊之 `sw.js`、注入 `<link rel="manifest">` 與 SW 註冊片段 |

- **程式碼零 PWA 耦合**：平時業務與框架原始碼不手寫 SW 註冊邏輯；僅於啟動外殼預留選用更新回呼（如 `onPwaUpdateAvailable`），未啟用 `--pwa` 時為 no-op。

## 3. 統一 API Envelope 與頁面級聚合

```ts
export interface ApiRequest<T = unknown> {
  action: 'app.bootstrap' | 'page.load' | 'batch.commit' | string;
  sitePath?: string;
  lang?: string;
  idempotencyKey?: string;
  payload?: T;
}

export interface ApiResponse<T = unknown> {
  ok: boolean;
  requestId?: string;
  data?: T;
  meta?: {
    version?: string;
    readOnlyMode?: boolean;
    notModified?: boolean;
  };
  error?: {
    code:
      | 'UNAUTHENTICATED'
      | 'DEVICE_2FA_REQUIRED'
      | 'FORBIDDEN'
      | 'READ_ONLY'
      | 'LOCK_CONFLICT'
      | 'RATE_LIMITED'
      | 'OFFLINE'
      | string;
    rawCode?: string;
    message: string;
  };
}

export interface BatchCommitItemResult {
  clientChangeId: string;
  ok: boolean;
  newVersion?: string;
  error?: { code: string; rawCode?: string; message: string };
}

export interface BatchCommitResponse {
  results: BatchCommitItemResult[];
  invalidatedPages: string[];
}
```

> **與 `gas-core` 後端信封與錯誤碼對接（`pipeline/normalizer.ts` Strategy 映射表）**：
> `normalizer.ts` 負責將 `gas-core` 後端 `CoreApiResponse`（`{ ok, requestId, code, message, data, meta }`）無損轉為上述前端 `ApiResponse`，並保留 `rawCode` 與 `requestId` 供除錯：
> - `ERR_BASE_AUTH_UNAUTHORIZED` → `UNAUTHENTICATED`
> - `ERR_BASE_AUTH_DEVICE_UNBOUND` / `ERR_BASE_AUTH_FINGERPRINT_MISMATCH` / `ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED` → `DEVICE_2FA_REQUIRED`
> - `ERR_CORE_AUTHZ_FORBIDDEN` / `ERR_CORE_MEMBERSHIP_EXPIRED` / `ERR_CORE_ACCOUNT_SUSPENDED` → `FORBIDDEN`
> - `ERR_CORE_READ_ONLY_MODE` → `READ_ONLY`
> - `ERR_BASE_LOCK_CONFLICT` / `ERR_BASE_VERSION_CONFLICT` → `LOCK_CONFLICT`
> - `ERR_CORE_RATE_LIMIT` / `ERR_BASE_CIRCUIT_OPEN` → `RATE_LIMITED`

- **進站（`app.bootstrap`）**：1 次帶回 `AuthContext`、`AppManifest`、`defaultLayout` 與常用字典。
- **切頁（`page.load`）**：攜帶 `{ pageId, params, cachedVersion, bypassCache? }`；版本相同時後端回傳 `{ notModified: true }`，版本不同時打包回傳該頁 `schema`、`rows`、`dictionaries` 與 `allowedActions`。
- **存檔（`batch.commit`）**：送出本機變更集 `changes[]`（`create` / `update` / `delete` + `clientChangeId` + `expectedVersion`，並攜帶 `idempotencyKey` 防止網路重試重複寫入）；受限於 GAS 6 分鐘執行上限與每小時 300 次寫入熔斷，**單批安全上限為 ≤ 20 筆**（超過時由前端提示或分批送出）。回應以逐筆 `results[]` 表達部分成功／部分衝突語意並回傳 `invalidatedPages[]`。

## 4. 固定外殼區塊（Admin Shell）、路由守衛與全域回饋

1. **動態選單（Menu）**：依 `AuthContext` 與 `ui.getManifest` 過濾（`group`、`minRole`），無權限頁面不顯示；直打 Hash 網址導回首頁或無權限頁。
2. **動態主頁（Dashboard / Landing）**：採卡片註冊表 / Widget 宣告，依 `can()` 隱藏無權限卡片，不出現空位。
3. **固定個人設定頁（`#/settings/profile`）**：所有登入角色皆可進入，包含帳號權限資訊（唯讀）、2FA 狀態與登出、Theme 主題切換（即時改寫 `<html data-theme="...">` 並寫入 `localStorage`）。
4. **Hash Query 參數與離頁草稿守衛（`shell/router.ts`）**：
   - 支援單層深層連結與查詢參數 `#/<pageId>?<query>`，自動解析 `params` 傳遞給 `page.load` 與 `SearchBar.values`（不實作複雜多層巢狀子路由）。
   - 內建 `beforeLeave` 守衛與 `beforeunload` 提示：若 `pendingChanges.length > 0`，切換頁面時先以 `Dialog` 確認「捨棄草稿／留在本頁」，防止編輯遺失。
5. **非阻斷全域通知（Toast）與輕量 i18n（`t(key)`）**：
   - 外殼提供非阻斷 `Toast`（輸出 `data-role="toast"` 與 `data-state="info | ok | warn | error"`，樣式交由 `themes/*.css`），承載儲存成功、部分衝突與離線提醒。
   - 固定按鈕與提示文案（搜尋／重置／確認／取消／離線）一律透過極簡 `t(key, fallback)` 字典讀取（預設 `zh-TW`，呼應 `gas-core` `ApiRequest.lang` 多語系投影）。

## 5. 4 步資料管線、單向資料流與有限狀態機

- **單向資料流（Unidirectional Data Flow）**：
  `DOM 事件 (data-action-id)` → `Shell Dispatcher` → `ApiClient.invoke()` → `Normalizer` → `ErrorHandler` → `Permission` → `StateStore（唯一狀態寫入點）` → `PageRenderer` 重繪；元件嚴禁直接讀寫 `StateStore`。
- **顯式有限狀態機（可窮舉測試）**：
  - 頁面 4 態：`idle | loading | empty | error`
  - 草稿 3 態：`clean | dirty | conflict`
  - 系統 2 態：`normal | readonly`
- **權限單一真相**：後端 Middleware 為最終授權依據；前端 `can()` 結合 `AuthContext`、後端回傳 `_allowedActions` 與三層特例 `PermissionHook`（page / action / field，預設 Fail-Safe）。
- **本機變更集（`pendingChanges`）**：修改先暫存於前端並標記 `data-state="dirty"`，顯示未儲存筆數；支援「捨棄全部 / 預覽差異 / 確認送出」。若發生 `LOCK_CONFLICT`，僅保留失敗項於草稿，不得覆蓋清空。

## 6. 顯示基本元件統一接口（`engine/components/`）

```ts
export interface SearchBarProps {
  fields: FieldSpec[];
  values: Record<string, unknown>;
  loading?: boolean;
  onSearch: (query: Record<string, unknown>) => void;
  onReset: () => void;
}

export interface DataTableProps<TRow = Record<string, unknown>> {
  keyField: string;
  columns: FieldSpec[];
  rows: TRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  };
  actions?: ActionSpec[];
  state: 'idle' | 'loading' | 'empty' | 'error';
  onSort: (field: string, dir: 'asc' | 'desc') => void;
  onPageChange: (page: number) => void;
  onAction: (actionId: string, row: TRow) => void;
}

export interface DynamicFormProps {
  fields: FieldSpec[];
  initialValues: Record<string, unknown>;
  errors?: Record<string, string>;
  readOnly?: boolean;
  dirty?: boolean;
  editMode?: 'form' | 'raw-json' | 'raw-md';
  allowRawToggle?: boolean;
  onModeChange?: (mode: 'form' | 'raw-json' | 'raw-md') => void;
  onChange: (field: string, value: unknown) => void;
  onSubmit: (values: Record<string, unknown>) => void;
}

export interface ActionBarProps {
  actions: ActionSpec[];
  readOnlyMode?: boolean;
  pendingCount?: number;
  onInvoke: (actionId: string) => void;
}

export interface DialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}
```

### 6.1 原始資料雙模式編輯（Raw JSON / Markdown 逃生門）
- `FieldSpec.type` 支援 `'json'` 與 `'markdown'`，渲染為等寬 `<textarea>`（`data-role="code-editor"` / `data-role="md-editor"`）。
- `DynamicForm` 啟用 `allowRawToggle` 時支援 `form` ↔ `raw-json` / `raw-md` 切換；以 `stateStore` 單一 `draft` + `rawBuffer` 同步。
- 安全底線：JSON 語法錯誤時輸出 `data-role="field-error"` 並禁用儲存、不允許切回 `form` 覆蓋草稿；提供原生 `JSON.stringify(obj, null, 2)` 格式化；Markdown 預覽禁止將未過濾 HTML 寫入 `innerHTML`。

### 6.2 Theme CSS Token 契約、動態表單規則與欄位級擴充（`FieldRendererRegistry`）
- **統一 `--aw-*` CSS Token 契約（防宿主撞名且可自動化驗證）**：
  - 語意色：`--aw-color-bg`、`--aw-color-surface`、`--aw-color-border`、`--aw-color-text`、`--aw-color-muted`、`--aw-color-primary`、`--aw-color-accent`、`--aw-color-ok`、`--aw-color-warn`、`--aw-color-danger`。
  - 排距與字體：`--aw-space-xs|sm|md|lg|xl`、`--aw-radius-sm|md`、`--aw-sidebar-width`、`--aw-font-sans`、`--aw-font-mono`。
  - **`themes/base.css` 紅線**：只使用屬性選擇器與 `var(--aw-*)`，**禁止硬編碼 `#hex` / `rgb()` / `hsl()` 色票**（由 `lint:admin` 自動攔截）。
  - **`themes/theme-*.css` 紅線**：**只允許 `[data-theme="<id>"] { --aw-*: ...; }` 變數覆寫**，禁止寫入任何排版／定位屬性（由 `lint:admin` 自動攔截）。
- **受控 6 個語意屬性字典**：僅使用 `data-theme`、`data-layout`、`data-role`、`data-state`、`data-action-id`、`data-field`；禁止用樣式 class 綁定事件，禁止隨意自創非標準 `data-*` 屬性。
- **欄位級擴充註冊表（`FieldRendererRegistry`）**：於 `engine/field-renderers.ts` 維護輕量欄位渲染註冊表（依 `field.rendererKey` 或 `field.type` 查表），讓下游專案可針對 `DataTable` 單元格或 `DynamicForm` 輸入框註冊小型元件跨頁重用，無須動輒將整頁降級為 `mode: "custom"`；查無註冊者依安全底線降級純文字。
- **輕量動態表單規則（零 DSL 膨脹）**：`FieldSpec` 支援選用 `visibleWhen?: (values: Record<string, unknown>) => boolean` 控制條件顯示，`PageSchema` 支援選用 `validate?: (values: Record<string, unknown>) => Record<string, string>` 執行前端本地跨欄驗證（不通過即阻攔，節省無效 GAS RPC）。
- 禁止寫死尺寸、排版方向或 inline style。未知 `field.type` 一律降級顯示純文字，不拋出例外。
- 複雜非 CRUD 頁面走 `mode: "custom"` + `componentKey` 註冊表。

## 7. 後端快取與主動失效（`CacheService`）

- **分層 Key 與硬上限保護**：`page:<pageId>:v<version>:<roleOrScopeHash>`，依權限範圍隔離；Key 超過 **240 字元**時必經 SHA-256 截斷（避開 GAS 250 字元硬上限），TTL 強制夾限 `<= 21600` 秒（6 小時硬上限）。
- **100KB 上限防護（Chunking）**：單片門檻 90KB；超過則分片為 `:c0`、`:c1` 並於主 Key 記錄 `{ __chunked: true, count: N }`；任一分片缺失視為 Cache Miss 重新組裝。
- **`invalidationMap` 主動失效**：`batch.commit` 成功時依相依表遞增受影響 `pageId` 的 `version`，並於回應中回傳 `invalidatedPages[]` 供前端同步清快取。
- **Cache-First 讀取策略**：一般瀏覽一律優先讀快取；僅「進入單筆編輯取鎖」與「手動強制重新整理」帶 `bypassCache: true` 直讀 SSOT。

## 8. PWA 建置期選用策略與前端 3 層儲存

| 層級 | 內容 | 存放位置 | 備註 |
|---|---|---|---|
| **靜態外殼** | App Shell、`base.css`、`theme-*.css`、靜態 JS、Icons | Service Worker（Cache API） | **僅 `build:web --pwa` 建置期注入啟用**；平時開發（`build:web`）與 GAS `HtmlService`（`build:gas-html`）皆關閉 |
| **不敏感且少變動** | `PageSchema`、下拉字典、對照表（附 `version`） | `localStorage` / `IndexedDB`（不可用時降級記憶體 `Map`） | 依後端 `version` 決定更新 |
| **敏感與狀態資料** | 登入憑證、2FA 狀態、個人資料、`pendingChanges` 草稿 | 記憶體 / `sessionStorage`（不可用時降級記憶體 `Map`） | 嚴禁交由 Service Worker 快取；登出時清空 |

> **GAS `HtmlService` iframe Sandbox 防呆與多租戶隔離**：
> - 在第三方 Cookie 封鎖環境下，存取 `localStorage` / `sessionStorage` 可能拋出 `SecurityError`；`pipeline/state-store.ts` 所有 Storage 讀寫一律透過可注入的儲存介面並包覆 `try/catch`，失敗時自動降級為純記憶體 `Map`，絕不造成頁面白屏。
> - 前端快取鍵必須包含 `sitePath` 與 `role`（例如 `page:<sitePath>:<role>:<pageId>`），防止切換站台或帳號時讀到舊快取。

### 8.1 `--pwa` Service Worker 安全與離線約束
- **只快取 `GET` 靜態外殼**：自動產出的 `sw.js` 僅攔截同源 `GET` 靜態資源（HTML / CSS / JS / Icon），**絕不攔截任何 `POST` 請求**（`gas-core` 所有業務 API 皆為 `POST text/plain`），從根源杜絕敏感資料落入 Cache API。
- **版本化快取與自動清理**：每次 `build:web --pwa` 依建置產物內容雜湊產生新快取名稱，於 `activate` 自動清除舊快取，並透過選用鉤子提示使用者重新整理套用新版。
- **離線草稿保護**：`HttpAdapter` 偵測 `navigator.onLine === false` 或 `fetch` 網路例外時統一轉為 `error.code = 'OFFLINE'`，交由 `ErrorHandler` 提示離線狀態並**完整保留 `pendingChanges` 草稿不遺失**。

## 9. Layout 骨架與 `init` 生命週期（`shell/layouts/`）

```ts
export interface LayoutContext {
  root: HTMLElement;
  manifest: AppManifest;
  auth: AuthContext;
  router: Router;
}

export interface LayoutHandle {
  contentSlot: HTMLElement;
  destroy?: () => void;
}

export interface LayoutDefinition {
  id: string; // 'sidebar' | 'topnav' | 'minimal'
  init: (ctx: LayoutContext) => LayoutHandle;
}
```

- **選用優先順序**：`PageSchema.layout` → `app.bootstrap` 的 `defaultLayout` → 安全降級 `'sidebar'`。
- **切換不重抓資料**：呼叫舊 Layout 的 `destroy()` → 新 Layout 的 `init()` → 將快取內容重新掛載進 `contentSlot`（0 次 API 呼叫），並輸出 `data-layout="<id>"`。
