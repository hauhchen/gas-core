# ADR-001：獨立 ESM 核心套件 `gas-core`、內建 Bundler 與五大輕量設計模式

- **狀態**：已採納（現行核心架構）

---

## 1. 背景與問題
直接在 Google Apps Script (GAS) 進行多檔案無打包開發時，常面臨以下限制：
1. **缺乏模組隔離**：GAS 原生將所有檔案載入同一全域命名空間，缺乏標準 `import` / `export` 邊界與編譯期依賴檢查。
2. **下游擴充脆弱**：若缺乏強型別契約，核心引擎與業務邏輯間容易出現隱式耦合。
3. **跨專案複用困難**：多個業務專案難以共享核心治理模組並各自獨立控管版本。
4. **本機測試門檻高**：缺乏標準 ESM 模組結構會導致單元測試難以直接匯入模組進行隔離驗證。

---

## 2. 架構決策

### 決策 A：獨立核心套件 `gas-core`（無 scope，標準 ESM + Git 依賴）
- 套件名稱定為 **`gas-core`**，對外輸出標準 ESM（`.mjs`）與 TypeScript 型別宣告（`.d.ts`）。
- 支援子路徑匯出：`gas-core`、`gas-core/base`、`gas-core/core`、`gas-core/types`、`gas-core/build`。
- 下游業務專案為獨立倉庫，透過 Git Tag 依賴（`git+https://...#vX.Y.Z`）安裝；`gas-core` 透過 `package.json` 的 `prepare` 自動建置 `dist/lib/`（不將編譯產物進 Git）。

### 決策 B：內建 `esbuild` + `esbuild-gas-plugin` 打包工具（`gas-core/build`）
- 將 `esbuild` 與 `esbuild-gas-plugin` 列為 `gas-core` 的 `dependencies`，下游裝完即具備統一打包能力（`gas-core-build` CLI 與 `buildGasBundle()` API）。
- GAS bundle 輸出為 `dist/Code.js`（**`minify: false`**，保留函式名與行段結構利於 Stackdriver 除錯），自動複製 `appsscript.json` 並驗證 GAS 5 大頂層入口宣告。

### 決策 C：ESM AI-First 命名規範與 `GasAppError`
- 採用 `kebab-case` 領域檔名搭配 ES Module `export` 控制公私有可見度。
- 以 `base*` / `core*` 語意前綴區分層級、遵守標準動詞庫與常數數值單位後綴，並統一以結構化 `GasAppError` 傳遞錯誤碼與上下文。
- 啟用 TypeScript `strict: true`，測試框架採用 `vitest`。

### 決策 D：導入 5 個輕量設計模式（同時明確禁止過度設計）
1. **Facade + Factory**：`createGasApp()` 與 `exposeGasEntrypoints()` 作為下游唯一組裝外觀。
2. **Middleware Pipeline**：將 Router 請求管線拆分為可組合、可單測的責任鏈中介層。
3. **Command + Registry**：以宣告式 `CoreActionDefinition`（`minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`）集中管理權限與防命名空間衝突。
4. **Template Method**：`coreMutateSsot` 固定 6 步寫入不變量骨架，透過強型別 `CoreLifecycleHooks` 提供業務擴充點。
5. **Strategy**：以 `BASE_ZONE_POLICIES` 與 `CORE_EXPORT_STRATEGIES` 宣告式策略表消除分散分支。

**刻意不採用**：重型 DI Container / Decorator（`reflect-metadata`）、深層 OOP Class 繼承樹、非同步 EventBus。

---

## 3. 後果與紅線保證
- **契約穩定性**：Drive JSON 結構、加密信封演算法（`GAS-HMAC-CTR-SHA256` 與 `scripts/decrypt-backup.js` 互通）、HTTP `CoreApiRequest` / `CoreApiResponse` 欄位與 28 個核心內建 Action 名稱皆維持嚴格契約。
- **GAS 執行期紅線**：嚴格禁止 GAS 執行期層級引入 Node 內建模組、禁止反向依賴與禁止檔案頂層副作用。
