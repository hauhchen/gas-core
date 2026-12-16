# 02 — 系統配套機制與運維工具（Companion Ecosystem）

> **文件定位**：說明 `gas-app` 核心引擎之外，前後端協作、本機維運腳本、測試與資安配套機制。

---

## 1. 前後端解耦與雙入口 PWA 配套
`gas-app` 為純無頭後端（Headless JSON API），不負責渲染網頁 HTML，建議搭配以下前端架構：
- **公開與會員前台 PWA（`index.html`）**：
  - 託管於免費靜態 CDN（如 Cloudflare Pages、Vercel、GitHub Pages）。
  - 首屏直接讀取 `public/` 公開視圖（零登入 SDK 負擔）；點擊會員登入後才按需載入 Google GIS SDK 取得 `id_token`，解鎖 `member/` 專屬內容。
- **管理後台專用 PWA（`admin.html`）**：
  - 獨立安裝至桌面或手機主畫面，強制 Google 登入 + 設備 2FA 綁定。
  - 編輯資料前呼叫 `lock.acquire` 取得 90 秒資源鎖，編輯期間每 30～60 秒呼叫 `lock.renew` 心跳續命，存檔時夾帶 `expectedLastUpdated` 進行樂觀鎖比對。
- **外部表單分流（Google Forms）**：
  - 訪客入會申請、活動報名、問卷填報等高寫入動作，統一引導至外部 Google Form 收集，再由管理者透過 `sheet.preview` 冪等鍵兩段式匯入系統，徹底避免匿名爬蟲灌爆 GAS 寫入配額。

---

## 2. 本機維運 CLI 工具（`scripts/`）
所有輔助腳本統一收斂於 `scripts/` 並透過 `package.json` 執行：
- **`npm run ops:decrypt`（`scripts/decrypt-backup.js`）**：
  - **用途**：離線災難復原工具。當管理者收到每週異地備份壓縮檔（`.zip`）後，可在斷網本機還原 `_vault/*.enc.json` 密文。支援單一金鑰（`--key=<B64>`）、多版本輪換金鑰（`--keys=v1:<B64>,v2:<B64>`）與金鑰檔（`--key-file=keys.json`），且具單檔容錯與失敗彙報機制。
- **`npm run ops:demo`（`scripts/local-demo-server.js`）**：
  - **用途**：本機離線展示與開發模擬伺服器。無需連網即可掛載範例資料夾模擬 `gas-app` API 回應（內建防目錄穿越、5MB Body 上限、GET 白名單與治理 Actions 模擬），適合展場無網環境展示或前端離線開發。

---

## 3. 資安與災難復原配套（3-2-1 金鑰保存與緊急救援）
- **Fail-Closed 身份驗證守門（`GBASE:SYS:GOOGLE_CLIENT_ID`）**：
  - `baseVerifyGoogleIdToken_` 強制比對 `aud` 與 `iss`，部署上線前**必須**於 GAS 指令碼屬性設定 `GBASE:SYS:GOOGLE_CLIENT_ID`，未設定時將拒絕所有 Google 登入請求（詳見 `docs/guides/05-deployment-checklist.md`）。
- **Split-Storage 金鑰隔離**：
  - 加密後的 `.enc.json` 存放在 Google Drive（與每週備份壓縮檔中），但主金鑰（`GBASE:<rootNs>:MASTER_KEY_V1` 等）永遠只存在 GAS `PropertiesService` 中，**備份檔永遠不包含主金鑰**。
- **12 碼離線緊急救援碼（Recovery Code）**：
  - 首次執行 `initOrVerifySystem()` 時會產生一組 12 碼英數救援碼（系統僅存 SHA-256 雜湊）。當 `OWNER` 或 `ADMIN` 遺失所有已綁定設備時，可透過 `auth.unlockRecovery` 解鎖新設備（內建每小時 5 次錯誤限流，啟用或異常嘗試均會寄發系統告警信）。
- **唯讀維護模式逃生門（`READ_ONLY_MODE`）**：
  - 進行跨帳號搬遷、年度資料結算或幹部交接時，`OWNER` 可呼叫 `system.setReadOnlyMode` 開啟全站唯讀模式，鎖定所有寫入動作以確保資料一致性。

---

## 4. Antigravity (`agy`) AI 協作與自動化測試配套
- **三層 AI 治理體系（Rules + Workflows + Skills）**：
  - **Rules（`.agent/rules/`）**：常駐核心紅線與命名契約。
  - **Workflows（`.agent/workflows/`）**：手動觸發的標準作業流（`/pre-dev-check`、`/new-app-action`、`/handoff`、`/verify-and-test`）。
  - **Skills（`.agent/skills/`）**：依意圖自動展開的專業技能包（含 `gas-v8-guard` 靜態規則掃描腳本、`gas-ssot-builder`、`gas-ops-debugger`、`gas-upstream-sync`）。
- **跨平台雙層單元測試與 CI**：
  - 透過 `scripts/run-tests.js` 跨平台驅動 `node --test`（相容 Git Bash / PowerShell / Linux / macOS），並提供共用記憶體版 GAS Runtime Mock（`tests/helpers/gas-mock-env.js`）。
  - `tests/unit/core/`：驗證上游底座與核心治理引擎；`tests/unit/custom/`：驗證下游實作專案的自訂商業邏輯。
  - `.github/workflows/ci.yml`：每次 Push / PR 自動執行 `lint:gas`、`typecheck`（`strict: true`）與 `test:unit`。
