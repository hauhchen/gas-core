# 03 — 版本升級與生命週期管理（Upgrade & Lifecycle）

> **文件定位**：說明下游專案升級 `gas-core` 套件版本的標準流程，以及加密主金鑰輪換、SSOT 資料結構演進與跨帳號實例搬遷機制。

---

## 1. 下游套件版本升級流程（Git Tag 依賴）
`gas-core` 為獨立 ESM 核心套件，下游業務專案透過 `package.json` 的 Git Tag 依賴引入與升級（完整接入與組裝規範詳見 [06-downstream-integration.md](./06-downstream-integration.md)）：

```bash
# 1. 更新下游 package.json 中的 gas-core Git Tag（例如 #v1.0.0 -> #v1.1.0）
# 2. 重新安裝（npm 會自動執行 gas-core 的 prepare 腳本編譯 ESM 與 .d.ts）
npm install

# 3. 執行下游專案的型別檢查、單元測試與 GAS bundle 打包驗證
npm run check

# 4. 確認無誤後，再依指示推送並部署至 GAS 雲端
npm run deploy
```

---

## 2. 系統內部三大平滑演進機制

### 機制 A：加密主金鑰無痛輪換（Crypto Key Rotation）
- 當管理員異動或例行資安輪換需要更換加密金鑰時，可呼叫 `baseRotateMasterKey('v2')` 啟用新版本金鑰 `v2`。
- 系統會保留舊版 `v1` 金鑰於 `PropertiesService` 中：讀取舊版 `.enc.json`（信封標記 `kid: "v1"`）時自動用 `v1` 解密；寫入新資料時則自動改用 `v2` 加密，達成零停機平滑過渡。
- **離線還原多版本備份**：輪換金鑰後，備份壓縮包可能同時包含 `v1` 與 `v2` 密文；使用本機解密工具時請傳入完整金鑰環：`node scripts/decrypt-backup.js --in=./backup --out=./out --keys=v1:<B64_V1>,v2:<B64_V2>`（或 `--key-file=keys.json`）。

### 機制 B：SSOT 資料結構版本升級（`hooks.onBeforeValidate` ＋ 樂觀鎖）
- 每個 SSOT JSON 檔案皆由 `baseWriteJson` 自動維護 `lastUpdated` 時間戳記（樂觀鎖）與 `_vault/_history/` 寫前快照。
- 當下游業務資料結構需要升級（例如新增欄位或變更狀態機）時，只需在下游 `CoreLifecycleHooks.onBeforeValidate` 鉤子中加入向後相容的欄位補齊（Lazy Migration），舊資料在下次被讀取或寫入時即自動升級為新格式，且舊版仍留存在 `_history/` 供隨時回溯。

### 機制 C：跨 Google 帳號實例搬遷（Pod Migration）
當單一 Google 帳號達到配額上限或需要移交給新組織管理時，可透過內建狀態機執行零遺失搬遷：
1. **舊端鎖定寫入**：呼叫 `baseUpdateTenantStatus(orgType, tenantId, 'MIGRATED')`（或開啟 `READ_ONLY_MODE`），防止搬遷期間產生新異動。
2. **匯出完整備份**：執行 `runWeeklyBackupJob()` 取得包含 `public/`、`member/`、`data/` 與 `_vault/` 的最新壓縮包。
3. **新端還原與重加密**：在新的 Google 帳號部署 `gas-core` 下游應用、設定 `GBASE:SYS:GOOGLE_CLIENT_ID` 與 `GBASE:SYS:BACKUP_EMAIL` 屬性並執行 `initOrVerifySystem()` 生成全新主金鑰；將備份資料匯入並以新金鑰重新加密 `_vault/` 檔案，最後將前端設定檔的 GAS Web App URL 切換至新端點即可。
