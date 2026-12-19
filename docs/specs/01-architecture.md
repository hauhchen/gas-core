# 01 — 系統總覽、套件拓撲與通訊協定（Architecture）

> **適用範圍**：`gas-core` 全系統架構契約（AI 檢索用精簡規格，篇幅 < 160 行）

---

## 1. 系統定位與單向分層拓撲
`gas-core` 為運行於 **Google Apps Script (GAS V8) + Google Drive** 的獨立 ESM 核心模組與打包工具套件（無 scope），供多個獨立下游業務專案透過標準 `import` 複用：

- **`src/types/`**：全域型別契約（`base.ts`、`core.ts`、`app.ts`）與 `GasAppError`（零執行期外部依賴）。
- **`src/base/`（Tier 1 基礎底座）**：Drive 四分法儲存（`BASE_ZONE_POLICIES`）、`GAS-HMAC-CTR-SHA256` 加密、90 秒資源鎖、GIS `id_token` + 2FA 設備綁定與系統排程原語。
- **`src/core/`（Tier 2 核心引擎）**：`createGasApp` 工廠、Middleware 請求管線、宣告式 Action 權限註冊表、SSOT 寫入交易範本、稽核快照、試算表兩段式冪等匯入與策略匯出。
- **`src/build/`（建置期工具）**：Node 環境限定之 `esbuild` + `esbuild-gas-plugin` 封裝與 GAS 入口宣告驗證器（嚴禁被 GAS 執行期層級引入）。
- **嚴格單向依賴**：`standalone.ts`（或下游 `src/index.ts`） → `core/` → `base/` → `types/`。

---

## 2. 五大輕量設計模式摘要
1. **Facade + Factory**：`createGasApp(config)` ＋ `exposeGasEntrypoints(app)` 封裝內部管線與 GAS 5 大頂層入口。
2. **Middleware Pipeline**：將請求管線拆分為單職責 6 步責任鏈（`resolveAction → auth → device2fa → guard → metrics → dispatch`），支援下游追加自訂 middleware。
3. **Command + Registry**：以宣告式 `CoreActionDefinition`（`minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`）集中管理權限並防核心命名空間覆寫。
4. **Template Method**：`coreMutateSsot` 固定 6 步交易寫入不變量骨架，透過強型別 `CoreLifecycleHooks` 注入業務鉤子。
5. **Strategy**：以 `BASE_ZONE_POLICIES` 與 `CORE_EXPORT_STRATEGIES` 宣告式策略表集中管理分區讀寫與匯出格式。

---

## 3. HTTP 通訊協定（CORS 免預檢設計）
- **請求端點與方法**：寫入與受保護操作統一使用 **`POST`** 打向 GAS Web App URL；`GET` 僅允許 `system.health` 與 `view.public`。
- **Content-Type**：強制使用 **`text/plain;charset=utf-8`** 傳送 JSON 字串，繞過瀏覽器 `OPTIONS` CORS 預檢。

### 標準請求封包（`CoreApiRequest`）
```json
{
  "requestId": "req-20261218-001",
  "sitePath": "default",
  "action": "app.order.create",
  "lang": "zh-TW",
  "auth": {
    "idToken": "<GOOGLE_GIS_ID_TOKEN>",
    "deviceId": "<CLIENT_DEVICE_FINGERPRINT>",
    "deviceToken": "<BOUND_DEVICE_TOKEN>",
    "stableFingerprintHash": "<SHA256_FINGERPRINT>"
  },
  "payload": {
    "itemId": "sku-01",
    "qty": 2
  }
}
```

### 標準回應信封（`CoreApiResponse`）
```json
{
  "ok": true,
  "requestId": "req-20261218-001",
  "code": "OK",
  "message": "OK",
  "data": {},
  "meta": {
    "serverTime": "2026-12-18T12:00:00.000Z",
    "role": "MEMBER",
    "readOnlyMode": false,
    "version": "1.0.0"
  }
}
```

---

## 4. Google Drive SSOT 四分法目錄結構
所有業務資料以 JSON 或加密信封存放於 Google Drive 站台根目錄 `{sitePath}` 下：

| 分區名稱 | `usePublicCache` | `encrypted` | 最低寫入角色 | 存放內容說明 |
| :--- | :---: | :---: | :---: | :--- |
| **`public/`** | `true`（50KB 上限 + 60s 負快取） | `false` | `EDITOR` | 免登入前台公開視圖（含時效性活動檔） |
| **`member/`** | `false` | `false` | `EDITOR` | 會員登入唯讀視圖（由 `onAfterWrite` 投影產出） |
| **`data/`** | `false` | `false` | `EDITOR` | 核心業務主檔 JSON（受編輯鎖、樂觀鎖與寫前快照保護） |
| **`_vault/`** | `false` | `true`（自動加解密） | `ADMIN` | 加密白名單、系統設定、`_history/` 快照、`_trash/` 軟刪除、`_audit-pending/` WAL 緩衝與按年試算表 `audit-log-YYYY` |
