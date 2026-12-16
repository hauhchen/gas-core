# AI-First 程式命名與開發慣例（ESM 現代版）

本規範適用於 `gas-core` 核心套件及所有接入 `gas-core` 的下游業務專案。
設計目標：**讓 AI 代理與人類開發者無需跨檔跳轉，單看名稱即可準確推斷「所屬層級、副作用性質、回傳型態、數值單位與錯誤歸屬」**，並可由 `npm run lint:gas` 自動化檢查。

---

## 1. 目錄與檔案命名（高語意 `kebab-case`，無數字前綴）
- **核心分層目錄**：`src/types/`、`src/base/`、`src/core/`、`src/build/`。
- **檔名格式**：純領域名詞 `kebab-case`（如 `storage.ts`、`edit-lock.ts`、`auth-token.ts`、`auth-device-2fa.ts`、`json-engine.ts`、`sheet-sync.ts`、`router.ts`），嚴禁使用舊版數字前綴（`05_`、`15_`、`90_`）。
- **特殊檔名契約**：
  - `utils.ts`：固定代表**無狀態純函式**（禁止呼叫任何 GAS I/O）。
  - `index.ts`：僅作該層級對外匯出（barrel export）或應用組裝入口，不堆疊複雜業務邏輯。
  - `*.test.ts`：Vitest 單元／整合測試檔。
  - `*.mjs`：Node 建置或維運腳本。

---

## 2. 函式命名（去尾隨 `_`、保留層級前綴 ＋ 副作用契約動詞）
- **公私有隔離**：全面廢除舊 GAS 尾隨底線 `_`，一律透過 ES Module `export` 區分對外 API 與模組內部實作。
- **匯出函式格式**：`<layerPrefix><Verb><Object>[Modifier]`（camelCase）
  - **`base*`**：Tier 1 基礎底座原語（例：`baseReadJson`、`baseEncryptJson`、`baseAcquireEditLock`）
  - **`core*`**：Tier 2 核心治理原語（例：`coreMutateSsot`、`coreAssertMinRole`、`coreDispatchRequest`）
  - **套件工廠與建置入口**：`createGasApp`、`exposeGasEntrypoints`、`buildGasBundle`、`verifyGasBundle`
  - **下游業務前綴**：建議 `app*` 或領域前綴（如 `order*`、`member*`）
- **模組內部私有 helper（未 `export`）**：可省略層級前綴，採 `<verb><Object>`（例：`resolveZoneFolder`），但仍須遵守標準動詞庫。
- **GAS 雲端固定入口（唯一無層級前綴的公開函式）**：`doGet`、`doPost`、`initOrVerifySystem`、`runDailyMaintenanceJob`、`runWeeklyBackupJob`（統一由 `exposeGasEntrypoints` 掛載）。

---

## 3. 嚴格標準動詞庫（明辨回傳值、拋錯行為與 I/O 副作用）
- **嚴禁模糊動詞**：禁止使用 `handle`、`process`、`do`、`manage`、`execute`（原 `coreHandleRequest_` 正名為 **`coreDispatchRequest`**）。
- **標準動詞與契約對應**：
  - **讀取**：`Get`（單筆／設定）、`Find`（查詢，**明確可能回傳 `null`**）、`List`（多筆，**必回陣列**）、`Read`（直接讀取儲存層）
  - **寫入**：`Create`、`Update`、`Upsert`、`Delete`、`SoftDelete`、`Write`（底層寫檔）、`Mutate`（走完整 SSOT 交易管線寫入）
  - **狀態判斷 vs 強制斷言**：
    - `Is` / `Has` / `Can` / `Check`：回傳 `boolean` 或結構化狀態物件（**不拋業務錯誤**）
    - `Assert` / `Validate`：**不通過時直接拋出 `GasAppError`**
  - **鎖與生命週期**：`Acquire`、`Renew`、`Release`、`Override`、`Init`、`Resolve`、`Reset`、`Run`、`Purge`、`Restore`、`Rotate`
  - **純資料轉換與密碼學（無外部 I/O）**：`Parse`、`Format`、`Build`、`Compute`、`Project`、`Mask`、`Normalize`、`Encrypt`、`Decrypt`、`Hash`
  - **管線、匯出入與組裝**：`Dispatch`、`Preview`、`Commit`、`Export`、`Increment`、`Expose`、`Verify`

---

## 4. API Action 字串命名（前後端通訊契約）
- **格式**：`<namespace>.<verb>` 或 `<namespace>.<resource>.<verb>`（全小寫點分隔 ＋ camelCase 動作）。
- **核心保留命名空間（10 個，禁止下游覆寫）**：
  `system.*`、`view.*`、`ssot.*`、`authz.*`、`lock.*`、`audit.*`、`history.*`、`sheet.*`、`export.*`、`analytics.*`
- **下游業務命名空間**：統一以 `app.<domain>.<verb>` 命名（例：`app.order.create`、`app.member.list`）。

---

## 5. 常數與變數命名（消除單位與型別幻覺）
- **常數與常數物件**：`UPPER_SNAKE_CASE` 帶層級前綴，**全面移除尾隨 `_`**（例：`BASE_DEFAULTS`、`BASE_ERRORS`、`BASE_ZONE_POLICIES`、`CORE_DEFAULTS`、`CORE_ERRORS`、`CORE_ROLE_LEVELS`）。
- **數值單位強制後綴**：`_MS`（毫秒）、`_SEC`（秒）、`_HOURS`（小時）、`_DAYS`（天）、`_BYTES`（位元組）、`_LIMIT`（次數上限）。
- **布林值變數**：強制以 `is`、`has`、`can`、`should` 開頭（例：`isReadOnlyMode`、`isWriteAction`、`hasValidLock`）。
- **集合與字典**：陣列用複數（`records`、`devices`）；字典映射表以 `By<Key>` 或 `Map` 結尾（例：`usersByEmail`、`handlersByAction`、`resultMap`）。
- **ID vs 路徑 vs 檔名**：Drive 資源 ID 一律 `*FileId` / `*FolderId`；邏輯站台路徑 `*Path`；檔案名稱 `*FileName`。

---

## 6. TypeScript 型別與介面命名（PascalCase，禁用 `I` 前綴、`enum`、`namespace`）
- **格式**：`<Layer><Domain><Role>`（例：`BaseStorageReadResult`、`CoreRequestContext`、`CoreActionDefinition`、`CoreLifecycleHooks`、`GasAppConfig`、`GasAppInstance`、`GasBuildOptions`）。
- **標準 Role 後綴**：`Record`、`Store`、`Request`、`Response`、`Context`、`Options`、`Result`、`Config`、`Settings`、`Policy`、`Strategy`、`Definition`、`Handler`、`Middleware`、`Hooks`、`Instance`。

---

## 7. 錯誤碼與結構化錯誤（`GasAppError`）
- **錯誤碼格式**：`ERR_<LAYER>_<DOMAIN>_<REASON>`（全大寫蛇形：`ERR_BASE_*`、`ERR_CORE_*`、`ERR_APP_*`）。
- **拋錯方式**：統一使用 `throw new GasAppError(CORE_ERRORS.ERR_CORE_AUTHZ_FORBIDDEN, '說明訊息', details?)`。

---

## 8. 機器可讀模組契約標頭（供 AI 自動化 Code Review 使用）
每個 `src/**/*.ts` 檔案最上方必須宣告固定 4 欄契約註解：
```ts
/**
 * @layer core
 * @responsibility SSOT JSON 讀取、多語系投影與交易寫入
 * @sideEffects DriveApp (via base/storage), AuditLog, CoreLifecycleHooks
 * @invariants 所有寫入必須經由 readOnlyMode、熔斷、編輯鎖與樂觀鎖驗證
 */
```
