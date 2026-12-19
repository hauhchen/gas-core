---
name: gas-ops-debugger
description: 當遇到 ERR_BASE_* 或 ERR_CORE_* 錯誤碼、90 秒編輯鎖衝突、2FA 設備綁定失敗、寫入熔斷、或需要執行離線備份解密與歷史快照還原時自動觸發（亦支援 /gas-ops-debugger）。
---

# 錯誤碼診斷與離線維運助手（gas-ops-debugger）

## 1. 標準排查流程
1. **先抓 `code` 與 `requestId`**：從 `CoreApiResponse` 取得錯誤碼前綴，先定位問題層級：
   - `ERR_BASE_*` → Tier 1 基礎底座（`src/base/`：AuthN/2FA、Drive 儲存、加解密、鎖、熔斷）。
   - `ERR_CORE_*` → Tier 2 核心治理（`src/core/`：Router、RBAC、唯讀模式、Sheet 冪等、Action 契約）。
   - `ERR_CORE_INTERNAL_ERROR` → 未預期例外，需以 `requestId` 查詢 GAS Stackdriver 或執行 `npm run logs`。
2. **比對下方錯誤碼速查表**，確認是設定缺漏、權限/狀態受限、併發衝突或資料異常。
3. **本機重現與驗證**：優先在 Vitest（`npm run test:unit`）或離線模擬伺服器（`npm run ops:demo`）重現；若為災難復原或備份驗密，使用離線解密 CLI 驗證還原結果。

---

## 2. 常見錯誤碼診斷速查表

| 錯誤碼 | 常見根因 | 標準處置方式 |
| :--- | :--- | :--- |
| `ERR_BASE_AUTH_CONFIG_MISSING` | GAS 指令碼屬性 `GBASE:SYS:GOOGLE_CLIENT_ID` 未設定（Fail-Closed 拒登） | 於 GAS 專案設定補上 GIS OAuth Client ID |
| `ERR_BASE_AUTH_UNAUTHORIZED` | `id_token` 過期、簽章無效，或 `iss` / `aud` / `email_verified` 不符 | 請前端重新取得 Google GIS `id_token` 並核對 Client ID |
| `ERR_BASE_AUTH_DEVICE_UNBOUND` | `EDITOR` 新設備尚未完成 2FA 綁定 | 依序呼叫 `auth.sendOtp` 與 `auth.verifyOtp` 取得 `deviceToken` |
| `ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED` | `ADMIN` / `OWNER` 新設備未獲核准 | 由已綁定高權限設備呼叫 `auth.approveDevice`，或以 12 碼救援碼呼叫 `auth.unlockRecovery` |
| `ERR_BASE_AUTH_RECOVERY_RATE_LIMIT` / `ERR_CORE_RATE_LIMIT` | 救援碼或來賓通行碼每小時錯誤次數達上限 | 等待 1 小時後重試，並檢查告警信確認是否遭暴力嘗試 |
| `ERR_BASE_LOCK_CONFLICT` | 資源正由其他 `EDITOR` 持有 90 秒編輯鎖 | 等待原持有者釋放或 90 秒逾時，或由 `ADMIN` 呼叫 `lock.forceOverride`（`ssot.mutate` 嚴禁前端繞過鎖） |
| `ERR_BASE_VERSION_CONFLICT` | 樂觀鎖 `expectedLastUpdated` 與最新檔案版本不符 | 重新讀取最新資料，合併異動後帶入最新 `lastUpdated` 重試 |
| `ERR_BASE_CIRCUIT_OPEN` | 短時間寫入頻率過高觸發寫入熔斷保護 | 排查前端是否缺少草稿 No-Op 過濾或陷入重試迴圈，待視窗重置後恢復 |
| `ERR_BASE_CRYPTO_INTEGRITY` | 密文 MAC 驗證失敗或指定 `kid` 主金鑰不存在 | 核對 GAS `PropertiesService` 的 `MASTER_KEY_<KID>` 與備份金鑰版本 |
| `ERR_CORE_READ_ONLY_MODE` | 站台目前處於唯讀維護模式 | 由 `OWNER` 呼叫 `system.setReadOnlyMode`（`{ readOnlyMode: false }`）解除 |
| `ERR_CORE_METHOD_NOT_ALLOWED` | 對非白名單 Action 使用 `GET` | `GET` 僅允許 `system.health` 與 `view.public`，其餘一律改用 `POST text/plain;charset=utf-8` |
| `ERR_CORE_INTERNAL_ERROR` | 非預期系統例外（堆疊已由 Router 隱藏） | 依回應 `requestId` 至 GAS Stackdriver / `npm run logs` 追查原始錯誤 |

---

## 3. 離線維運與歷史還原指令範例

- **離線模擬展示伺服器**（無需連網驗證 API 行為）：
  ```bash
  npm run ops:demo
  # 或於下游專案：npx gas-core-demo
  ```
- **離線解密每週備份（單一金鑰 / 金鑰輪換多版本）**：
  ```bash
  # 單一主金鑰
  npm run ops:decrypt -- --in=./backup --out=./restored --key=<BASE64_KEY>

  # 輪換後多版本金鑰環（v1 + v2）
  npm run ops:decrypt -- --in=./backup --out=./restored --keys=v1:<B64_V1>,v2:<B64_V2>
  ```
- **雲端歷史快照還原**：
  1. 先由 `ADMIN` 呼叫 `history.list` 查詢目標檔案於 `_vault/_history/` 的可用快照名稱（最多保留 5 份）。
  2. 呼叫 `history.restore` 帶入 `zone`、`fileName` 與 `snapshotName` 還原（底層自動解密並走完整樂觀鎖與稽核流程）。

## 4. 完成判定
明確回報「根因（對應層級與錯誤碼）、重現／驗證方式、具體修復或還原動作」；若涉及程式碼修補，須通過 `npm run check` 才視為完成。
