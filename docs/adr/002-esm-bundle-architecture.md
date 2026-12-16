# ADR-002：轉型獨立 ESM 核心套件 `gas-core`、內建 Bundler 與五大輕量設計模式

- **狀態**：已採納（現行核心架構）
- **取代**：[ADR-001](./001-gas-global-naming.md)

---

## 1. 背景與問題
原 `gas-app` 採用無打包直推模式，導致以下限制：
1. **全域隱式依賴**：需靠檔名數字前綴（`05_`、`15_`、`2A_`）與尾隨底線 `_` 維護載入順序與隔離性。
2. **脆弱的下游擴充**：核心透過 `globalThis['appGetActionHandlers_']` 反射呼叫下游，缺乏編譯期型別檢查。
3. **跨專案複用成本高**：業務專案必須 fork 同倉並依賴 `git rebase` 同步上游核心，難以一對多獨立控管版本。
4. **測試門檻高**：單元測試必須自製 `gas-ts-loader.js` + `node:vm` 模擬全域執行環境。

---

## 2. 架構決策

### 決策 A：獨立核心套件 `gas-core`（無 scope，標準 ESM + Git 依賴）
- 套件名稱定為 **`gas-core`**，對外輸出標準 ESM（`.mjs`）與 TypeScript 型別宣告（`.d.ts`）。
- 支援子路徑匯出：`gas-core`、`gas-core/base`、`gas-core/core`、`gas-core/types`、`gas-core/build`。
- 下游業務專案為獨立倉庫，透過 Git 依賴（`git+https://...#vX.Y.Z`）安裝；`gas-core` 透過 `package.json` 的 `prepare` 自動建置 `dist/lib/`（不將編譯產物進 Git）。

### 決策 B：內建 `esbuild` + `esbuild-gas-plugin` 打包工具（`gas-core/build`）
- 將 `esbuild` 與 `esbuild-gas-plugin` 列為 `gas-core` 的 `dependencies`，下游裝完即具備統一打包能力（`gas-core-build` CLI 與 `buildGasBundle()` API）。
- GAS bundle 輸出為 `dist/Code.js`（**`minify: false`**，保留函式名與行段結構利於 Stackdriver 除錯），自動複製 `appsscript.json` 並驗證 GAS 5 大頂層入口宣告。

### 決策 C：ESM 現代版 AI-First 命名與 `GasAppError`
- 移除所有檔名數字前綴與內部函式尾隨底線 `_`，改以 `kebab-case` 檔名 + ES Module `export` 控制可見度。
- 保留 `base*` / `core*` 語意前綴、標準動詞庫（原 `coreHandleRequest_` 正名為 `coreDispatchRequest`）、常數單位後綴，並引入結構化 `GasAppError`（向下相容舊式 `ERR_XXX: msg` 字串）。
- 啟用 TypeScript `strict: true`，測試框架改用 `vitest`。

### 決策 D：導入 5 個輕量設計模式（同時明確禁止過度設計）
1. **Facade + Factory**：`createGasApp()` 與 `exposeGasEntrypoints()` 作為下游唯一組裝外觀。
2. **Middleware Pipeline**：將 Router 請求管線拆分為可組合、可單測的責任鏈中介層。
3. **Command + Registry**：以宣告式 `CoreActionDefinition`（`minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`）集中管理權限與防命名空間衝突。
4. **Template Method**：`coreMutateSsot` 固定 6 步寫入不變量骨架，以強型別 `CoreLifecycleHooks` 取代 `globalThis` 反射。
5. **Strategy**：以 `BASE_ZONE_POLICIES` 與 `CORE_EXPORT_STRATEGIES` 宣告式策略表消除分散分支。

**刻意不採用**：重型 DI Container / Decorator（`reflect-metadata`）、深層 OOP Class 繼承樹、非同步 EventBus。

---

## 3. 後果與相容性保證
- **外部契約零破壞**：Drive JSON 結構、加密信封演算法（`GAS-HMAC-CTR-SHA256` 與 `scripts/decrypt-backup.js` 互通）、HTTP `CoreApiRequest` / `CoreApiResponse` 欄位與 22 個核心內建 Action 名稱維持 100% 相容。
- **GAS 執行期紅線轉換**：不再禁止 `import`/`export`，改為嚴格禁止 GAS 執行期層級引入 Node 內建模組、禁止反向依賴與禁止檔案頂層副作用。
