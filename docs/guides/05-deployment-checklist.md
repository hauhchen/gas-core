# 05 — 首次部署與指令碼屬性檢查清單（Deployment Checklist）

> **文件定位**：新 Google Apps Script 實例從零部署上線的標準 SOP，避免遺漏必設屬性造成登入失敗或備份未觸發。

---

## 1. 本機安裝、驗證與綁定 `clasp`
```bash
npm install
npm run check
npm run clasp:login
npm run clasp:create
```
> 註：若已有既有的 GAS 專案，請參考 `.clasp.json.template` 建立 `.clasp.json`（勿納入 Git 版本控制）。

---

## 2. 推送程式碼並開啟雲端 GAS 編輯器
確認所有檢查與單元測試皆通過後，由人工執行：
```bash
npm run push
npm run open
```

---

## 3. 設定 GAS 指令碼屬性（Script Properties）
於 GAS 編輯器左側 **專案設定 → 指令碼屬性** 設定以下項目：

| 屬性鍵名 | 必填 | 說明 |
| :--- | :---: | :--- |
| `GBASE:SYS:GOOGLE_CLIENT_ID` | **必填** | Google Identity Services (GIS) OAuth 2.0 Client ID。系統採 **Fail-Closed** 設計，未設定將拒絕所有 Google 登入請求。 |
| `GBASE:SYS:BACKUP_EMAIL` | 建議 | 接收每週異地備份（`.zip`）與系統安全告警信的外部信箱（未設時退回部署者 Gmail）。 |
| `GBASE:SYS:ROOT_FOLDER_NAME` | 選填 | Google Drive 根目錄名稱（預設 `G-Base-Root`；首次執行初始化後會自動鎖定 `GBASE:SYS:ROOT_FOLDER_ID`）。 |

---

## 4. 執行系統初始化與抄寫 12 碼救援碼
1. 在 GAS 編輯器選擇函式 **`initOrVerifySystem`** 並點選「執行」（首次執行會跳出 Google Drive / Mail / Trigger 授權視窗，請以部署帳號同意授權）。
2. 此步驟會自動完成：
   - 建立並鎖定 Google Drive 根目錄、`_base-system/` 與預設站台 `site/default/` 四分法目錄。
   - 生成主金鑰（`GBASE:<rootNs>:MASTER_KEY_V1`）與 12 碼離線緊急救援碼（僅存雜湊）。
   - 自動掛載每日離峰巡檢（`runDailyMaintenanceJob`，03:00）與每週異地備份（`runWeeklyBackupJob`，週日 04:00）排程觸發器。
3. **【極重要】立即從執行紀錄抄寫離線救援碼**（僅顯示這一次），並離線安全保存於密碼管理器或紙本保險箱（3-2-1 原則），同時備份 `MASTER_KEY_V1` 供日後離線還原使用。

---

## 5. 發布 Web App 並完成 OWNER 首台設備 2FA 綁定
1. 執行 `npm run deploy` 或於 GAS 編輯器點擊 **部署 → 新增部署作業 → 網頁應用程式**（執行身分：`我`、誰可以存取：`所有人`，已定義於 `src/appsscript.json`）。
2. 執行雲端實機煙霧測試（驗證 `system.health`、`GET` 白名單、`POST text/plain` 協定與訪客越權攔截）：
   ```bash
   npm run test:e2e -- --url=<WEB_APP_URL>
   ```
3. 管理員於前端後台以部署者帳號完成 Google 登入，透過 `auth.unlockRecovery` 輸入步驟 4 抄寫的 12 碼救援碼完成首台 `OWNER` 設備綁定，即可開始呼叫 `authz.whitelist.upsert` 管理白名單與核准其他管理員設備（`auth.approveDevice`）。
