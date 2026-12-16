# AGENTS.md — `gas-core` 操作契約與 ESM 套件架構規範

本文件為 Antigravity (`agy`) 與 AI Code Review 代理進入 **`gas-core`** 專案時的最高指導規範（`.agent/rules/` 與 `.agent/skills/` 亦同步引用本契約）。
**每次開始新功能開發或重構前，請先執行 `/pre-dev-check`；提交前請執行 `npm run check` 與 `/code-review`。**

---

## 1. 專案定位與模組邊界（獨立核心套件模式）

`gas-core` 為運行於 **Google Apps Script (GAS V8) + Google Drive** 的無頭後端核心模組與打包工具套件（套件名稱：`gas-core`，無 scope）。
下游業務專案為**獨立倉庫**，透過 Git 依賴（`git+https://github.com/hauhchen/gas-core.git#v1.0.0`）安裝 `gas-core`，使用標準 ES Module（`import` / `export`）引入核心原語，並透過 `gas-core/build`（`esbuild` + `esbuild-gas-plugin`）打包為單一 GAS bundle（`dist/Code.js`）推送部署。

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
- **純函式紅線**：`src/core/utils.ts` 僅限無狀態純函式，嚴禁呼叫任何 GAS I/O 服務（`DriveApp`、`CacheService`、`PropertiesService`、`SpreadsheetApp`、`UrlFetchApp`、`MailApp`）。

---

## 2. 五大輕量設計模式契約（克制、高可讀、利於 Tree-Shaking）

為兼顧 GAS V8 冷啟動效能與 AI Code Review 精準度，核心統一採用以下 5 種輕量模式（**刻意不用**重型 DI Container、Decorator、多層 OOP 繼承樹與非同步 EventBus）：

1. **Facade + Factory（`createGasApp` / `exposeGasEntrypoints`）**：提供下游單一組裝工廠與 GAS 5 大頂層入口掛載介面（`doGet`、`doPost`、`initOrVerifySystem`、`runDailyMaintenanceJob`、`runWeeklyBackupJob`）。
2. **Middleware Pipeline（責任鏈）**：`core/router.ts` 將請求管線拆為可組合的單職責 Middleware（`auth → device2fa → guard → metrics → dispatch`），並允許下游注入自訂 middleware。
3. **Command + Registry（宣告式 Action 註冊表）**：每個 Action 以 `CoreActionDefinition`（`minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`）宣告註冊；Router 分派前統一執行權限與唯讀守衛，並禁止下游佔用核心 10 個保留命名空間。
4. **Template Method（SSOT 寫入交易範本）**：`coreMutateSsot` 固定 6 步寫入不變量（唯讀與熔斷 → 編輯鎖 → `onBeforeValidate` → 樂觀鎖與寫前快照 → 稽核日誌 → `onAfterWrite` 視圖投影），以強型別 `CoreLifecycleHooks` 取代 `globalThis` 反射。
5. **Strategy（策略表）**：儲存分區策略（`BASE_ZONE_POLICIES`）與匯出格式策略（`CORE_EXPORT_STRATEGIES`）以宣告式策略表集中治理，消除分散的 `if/else` 分支。

---

## 3. ESM 現代化開發與 AI-First 規範

1. **標準 ES Module 與 TypeScript 嚴格模式**：
   - 全面使用 `import` / `export`（移除所有尾隨底線 `_` 與檔案數字前綴）；TypeScript 啟用 `strict: true`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitReturns`。
   - 仍禁止 `enum` 與 `namespace`（改用 Union Type + `as const` / `Object.freeze`），維持最乾淨的 bundle 輸出與 tree-shaking。
   - 嚴禁檔案頂層執行 GAS 外部服務副作用（維持 Lazy Initialization）。
2. **AI-First 命名規範**：所有檔名、函式、常數、型別、Action 與錯誤碼嚴格遵循 `.agent/rules/naming-conventions.md`（保留 `base*`/`core*` 語意前綴、零模糊動詞、強制數值單位後綴、統一 `GasAppError`）。
3. **機器可讀模組標頭契約**：每個 `src/` 檔案頂部必須包含固定 4 欄結構化標頭（`@layer`、`@responsibility`、`@sideEffects`、`@invariants`），且單檔建議維持在 300～350 行以內（警戒門檻 420 行），讓 AI 自動化 Code Review 能完整載入並精準核對不變量。
4. **外部協定與持久化資料向下相容**：任何重構必須 100% 保留 Drive JSON 結構、加密信封格式（`GAS-HMAC-CTR-SHA256`）、HTTP `CoreApiRequest` / `CoreApiResponse` 欄位與 22 個核心內建 Action 名稱。

---

## 4. 雙層品質把關（Deterministic Gate ＋ AI Code Review）

- **第一層：確定性程式閘門（`npm run check`）**
  每次修改程式碼後必跑 `npm run check`，依序驗證：`lint:gas`（單向依賴、禁 Node 模組、純函式、AI-First 命名、行數）→ `typecheck` → `test`（`vitest`）→ `build:lib`（ESM + `.d.ts`）→ `build:gas`（bundle 與 5 大 GAS 入口宣告檢查）。
- **第二層：AI 語意 Code Review（`gas-code-review` Skill / `/code-review`）**
  專注審查靜態檢查無法涵蓋的 5 大風險：AuthZ/2FA 安全漏洞、鎖與併發一致性、GAS N+1 RPC 與配額雷區、外部協定相容性、測試覆蓋缺口；輸出統一嚴重度分級（`P0` / `P1` / `P2` / `Nit`）。
- **部署禁令**：除非使用者明確下令，否則**嚴禁執行 `npm run push` 或 `npm run deploy`**。
