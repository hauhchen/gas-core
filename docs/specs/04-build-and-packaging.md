# 04 — 套件封裝、GAS Bundler 與 CLI 規格（`src/build/` / `gas-core/build`）

> **適用範圍**：`gas-core` ESM 套件建置、Git 依賴機制與下游 GAS bundle 打包驗證契約。

---

## 1. 雙目標建置管線（Library Build vs GAS Bundle Build）

`gas-core` 區分兩種建置產物，輸出至 `dist/`（不提交進 Git）：

| 建置目標 | 指令 | 輸出位置 | 用途 |
| :--- | :--- | :--- | :--- |
| **ESM 套件建置** | `npm run build:lib` | `dist/lib/*.mjs` ＋ `dist/lib/*.d.ts` | 供下游業務專案透過標準 ESM `import` 與完整 TypeScript 型別引用（由 `prepare` 自動執行） |
| **GAS Bundle 建置** | `npm run build:gas` | `dist/gas/Code.js` ＋ `dist/gas/appsscript.json` | 驗證純核心獨立打包為 GAS V8 bundle，並通過 5 大 GAS 頂層入口宣告檢查 |

---

## 2. `package.json` 匯出與 Git 依賴契約

- **套件名稱**：`gas-core`（無 scope）。
- **Package `exports`**：
  - `"."` → `dist/lib/index.mjs`（types: `dist/lib/index.d.ts`）
  - `"./base"` → `dist/lib/base/index.mjs`
  - `"./core"` → `dist/lib/core/index.mjs`
  - `"./types"` → `dist/lib/types/index.mjs`
  - `"./build"` → `dist/lib/build/index.mjs`
  - `"./testing"` → `dist/lib/testing/index.mjs`（測試期專用記憶體版 GAS Mock 與故障注入夾具，嚴禁被執行期層引用）
- **Git 依賴自動建置**：
  - 設定 `"prepare": "npm run build:lib"`。
  - 下游業務專案於 `package.json` 加入 `"gas-core": "git+https://<host>/gas-core.git#v1.0.0"` 執行 `npm install` 時，自動建置 `dist/lib/` 供 ESM 匯入。
- **依賴配置**：
  - `esbuild` 與 `esbuild-gas-plugin` 列於 `gas-core` 的 **`dependencies`**，下游安裝 `gas-core` 後即開箱具備打包能力，無須重複管理打包器版本。
- **模組相容性**：
  - 根 `package.json` 不強制設 `"type": "module"`，確保既有的零依賴維運工具 `scripts/decrypt-backup.js` 與 `scripts/local-demo-server.js` 維持零改動執行；套件產物一律採 `.mjs` 明確宣告為標準 ESM。

---

## 3. `gas-core/build` 打包與入口驗證 API

### `buildGasBundle(options: GasBuildOptions): Promise<GasBuildResult>`
1. 使用 `esbuild` ＋ `esbuild-gas-plugin` 將入口檔（預設 `src/index.ts`）打包為單一 GAS V8 檔案（預設 `dist/Code.js`）。
2. 固定配置：
   - `bundle: true`、`target: 'es2020'`、`charset: 'utf8'`
   - **`minify: false`**（預設不壓縮混淆，保留函式名稱與清楚行號以利 GAS Stackdriver 除錯）
3. 自動複製 `src/appsscript.json`（及選用之 `src/**/*.html`）至目標 `outDir`。
4. 打包完成後自動呼叫 `verifyGasBundle()`，確認產出檔頂層包含所有必要的 GAS 入口函式宣告；若缺少任何入口直接失敗並回報錯誤。

### `verifyGasBundle(bundlePath: string, requiredEntries?: string[]): GasBundleVerifyResult`
- 預設檢查 5 大頂層函式宣告存在於 `dist/Code.js`：
  `doGet`、`doPost`、`initOrVerifySystem`、`runDailyMaintenanceJob`、`runWeeklyBackupJob`。
- 確保 `esbuild-gas-plugin` 成功輸出頂層 `function <name>()` stub，避免推送至 GAS 雲端後 Web App 或排程觸發器找不到函式。

---

## 4. 內建 CLI 指令（`bin`）

| CLI 指令 | 對應模組／腳本 | 用途 |
| :--- | :--- | :--- |
| `gas-core-build` | `dist/lib/build/cli.mjs` | 一鍵打包下游專案 `src/index.ts` → `dist/Code.js` ＋ 複製 `appsscript.json` ＋ 入口驗證 |
| `gas-core-decrypt` | `scripts/decrypt-backup.js` | 離線備份加密信封解密工具（Zero-Dependency） |
| `gas-core-demo` | `scripts/local-demo-server.js` | 本機不聯網離線展示模擬伺服器（Zero-Dependency） |

---

## 5. `clasp` 推送設定（下游與獨立驗證）
- `.clasp.json.template` 的 `rootDir` 指向 **`dist`**（或獨立驗證用的 `dist/gas`）。
- 推送前一律先執行打包與入口驗證，只推送編譯後產物，不推送原始 `src/`。
