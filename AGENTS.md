# AGENTS.md — `gas-core` 最高操作契約與 ESM 套件架構規範

本文件為 Antigravity (`agy`) 與 AI Code Review 代理進入 **`gas-core` 核心套件倉庫**時的唯一常駐最高規範。
- **按需檢索**：查閱架構與模組規格一律先讀 `docs/00-INDEX.md` 精準定位（僅載入相關 1～2 份文件），避免全量載入 `docs/`。
- **標準作業**：開始新功能開發或重構前請先執行 `/pre-dev-check`；修改 `admin-web/` 前請先讀取 `admin-web/AGENTS.md`；提交前執行 `npm run check` 與 `/gas-code-review`；階段收工可執行 `/handoff`。

---

## 1. 專案定位與模組邊界（獨立核心套件模式）

本倉庫維護獨立核心套件 **`gas-core`**（運行於 **Google Apps Script V8 + Google Drive** 的無頭後端核心與打包工具，套件名無 scope），涵蓋 `src/types/`、`src/base/`、`src/core/`、`src/build/`、`src/standalone.ts` 與 `examples/minimal-app/`。
下游業務專案為**獨立倉庫**，透過 Git Tag 依賴（`git+https://github.com/hauhchen/gas-core.git#v1.0.0`）安裝 `gas-core`，使用標準 ES Module（`import` / `export`）引入原語，並透過 `gas-core/build`（`esbuild` + `esbuild-gas-plugin`）打包為單一 GAS bundle（`dist/Code.js`）。

### 嚴格單向分層依賴拓撲

```text
src/standalone.ts (或下游 src/index.ts)
        │
        ▼
  src/core/      ← Tier 2 核心治理引擎（RBAC、Router、Middleware、SSOT 交易、視圖、稽核、匯入、匯出）
        │
        ▼
  src/base/      ← Tier 1 基礎底座原語（設定、加解密、Drive 儲存、90s 鎖、AuthN/2FA、健康監控、排程）
        │
        ▼
  src/types/     ← 全域型別契約與 GasAppError（零執行期外部依賴）

  src/build/     ← Node 建置期工具（esbuild + esbuild-gas-plugin + 入口驗證，僅供本機/CI 執行，嚴禁被 base/core 引用）
```

- **禁止反向或循環依賴**：`types/` 不可依賴任何層；`base/` 不可依賴 `core/` 或 `build/`；`core/` 不可依賴 `build/`；GAS 執行期目錄（`types/`、`base/`、`core/`）**絕對禁止引入任何 Node 內建模組**（如 `node:fs`、`fs`、`crypto`、`path`、`http`）。
- **Zero-GAS-IO-in-Core 與純函式紅線**：`src/core/` 禁止直接呼叫底層 GAS I/O 服務（一律委派 `base/`）；`src/base/json-utils.ts` 與 `src/core/utils.ts` 僅限無狀態純函式，嚴禁呼叫任何 GAS 服務。

---

## 2. 五大輕量設計模式契約（克制、高可讀、利於 Tree-Shaking）

為兼顧 GAS V8 冷啟動效能與 AI Code Review 精準度，核心統一採用以下 5 種輕量模式（**刻意不用**重型 DI Container、Decorator、多層 OOP 繼承樹與非同步 EventBus）：

1. **Facade + Factory（`createGasApp` / `exposeGasEntrypoints`）**：提供下游單一組裝工廠與 GAS 5 大頂層入口掛載介面（`doGet`、`doPost`、`initOrVerifySystem`、`runDailyMaintenanceJob`、`runWeeklyBackupJob`）。
2. **Middleware Pipeline（責任鏈）**：`core/router.ts` 將請求管線拆為可組合的單職責 6 步管線（`resolveAction → auth → device2fa → guard → metrics → dispatch`），並允許下游注入自訂 middleware。
3. **Command + Registry（宣告式 Action 註冊表）**：每個 Action 以 `CoreActionDefinition`（`minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`）宣告註冊；Router 分派前統一執行權限與唯讀守衛，並禁止下游佔用核心 11 個保留命名空間。
4. **Template Method（SSOT 寫入交易範本）**：`coreMutateSsot` 固定 6 步寫入不變量（唯讀與熔斷 → 編輯鎖 → `onBeforeValidate` → 樂觀鎖與寫前快照 → 稽核日誌 → `onAfterWrite` 視圖投影），透過強型別 `CoreLifecycleHooks` 提供擴充點。
5. **Strategy（策略表）**：儲存分區策略（`BASE_ZONE_POLICIES`）與匯出格式策略（`CORE_EXPORT_STRATEGIES`）以宣告式策略表集中治理，消除分散的 `if/else` 分支。

---

## 3. ESM 現代化開發與 AI-First 規範

1. **標準 ES Module 與 TypeScript 嚴格模式**：
   - 全面使用標準 `import` / `export` 控制模組邊界；TypeScript 啟用 `strict: true`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitReturns`。
   - 禁止 `enum` 與 `namespace`（改用 Union Type + `as const` / `Object.freeze`），維持最乾淨的 bundle 輸出與 tree-shaking。
   - 嚴禁檔案頂層執行 GAS 外部服務副作用（維持 Lazy Initialization），且 GAS 執行期層（`types/`、`base/`、`core/`、`standalone.ts`）一律採同步函式，禁止使用 `async` / 回傳 `Promise`（僅 Node 建置期 `src/build/` 允許 `async`）。
2. **AI-First 命名規範**：詳見 `docs/specs/05-naming-conventions.md`；核心紅線為 `kebab-case` 檔名、`base*`/`core*` 層級前綴、禁用模糊動詞（`handle`/`process`/`do`/`manage`/`execute`）、強制數值單位後綴（`_MS`/`_SEC`/`_BYTES`/`_LIMIT` 等）、統一拋出 `GasAppError`。
3. **機器可讀模組標頭契約**：每個 `src/` 檔案頂部必須包含固定 4 欄結構化標頭（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`），且單檔建議維持在 300～350 行以內（警戒門檻 420 行），讓 AI 自動化 Code Review 能完整載入並精準核對不變量。
4. **外部協定與持久化資料向下相容**：任何重構必須 100% 保留 Drive JSON 結構、加密信封格式（`GAS-HMAC-CTR-SHA256`）、HTTP `CoreApiRequest` / `CoreApiResponse` 欄位與既有核心內建 Action 名稱（現共 31 個）。

---

## 4. 雙層品質把關、Skills 路由與部署禁令

- **第一層：確定性程式閘門（`npm run check`）**
  每次修改程式碼後必跑 `npm run check`，依序驗證：`lint:gas`（單向依賴、禁 Node 模組與 Web-only API、執行期禁 `async`、`Zero-GAS-IO-in-Core`、純函式、AI-First 命名與前綴、行數）→ `lint:admin`（`admin-web/` 禁直接 I/O、禁 `.style.` 與 `innerHTML` 硬規則）→ `lint:docs`（文件斷鏈、符號／錯誤碼／Action 同步與 Skill frontmatter）→ `typecheck` → `test`（`vitest`）→ `build:lib`（ESM + `.d.ts`）→ `build:gas`（bundle 與 5 大 GAS 入口宣告檢查）。
- **第二層：AI 語意 Code Review（`/gas-code-review`）**
  專注審查靜態檢查無法涵蓋的 5 大風險：AuthZ/2FA 安全漏洞、鎖與併發一致性、GAS N+1 RPC 與配額雷區、外部協定相容性、測試覆蓋缺口；輸出統一嚴重度分級（`P0` / `P1` / `P2` / `Nit`）。
- **專用 Skills 索引**：本倉核心開發（`gas-core-dev`）、開發前核對（`pre-dev-check`）、靜態守衛與驗證（`gas-v8-guard`）、語意審查（`gas-code-review`）、下游 SSOT 建構（`gas-ssot-builder`）、錯誤與維運除錯（`gas-ops-debugger`）、版本發佈與升級（`gas-upstream-sync`）、交接總結（`handoff`）。
- **部署禁令（軟規則 ＋ `hooks.json` 系統攔截）**：除非使用者明確下令，否則**嚴禁執行 `npm run push`、`npm run deploy`、`clasp push` 或 `clasp deploy`**（`.agents/hooks.json` 亦已於 `PreToolUse` 強制介入確認）。
