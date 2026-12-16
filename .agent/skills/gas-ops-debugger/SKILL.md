---
name: gas-ops-debugger
description: 當遇到 ERR_BASE_* 或 ERR_CORE_* 錯誤碼、90 秒編輯鎖衝突、2FA 設備綁定失敗、寫入熔斷、或需要執行備份解密與歷史快照還原時自動觸發。
---

# 錯誤碼診斷與離線維運助手（gas-ops-debugger）
- `ERR_BASE_AUTH_CONFIG_MISSING`：GAS 指令碼屬性 `GBASE:SYS:GOOGLE_CLIENT_ID` 尚未設定（Fail-Closed 模式拒絕登入），請於專案設定補上 OAuth Client ID。
- `ERR_BASE_AUTH_UNAUTHORIZED`：檢查 `id_token` 是否過期、簽章或 `iss`/`aud` 是否不符。
- `ERR_BASE_AUTH_DEVICE_UNBOUND`：`EDITOR` 新設備尚未綁定，請依序呼叫 `auth.sendOtp` 與 `auth.verifyOtp`。
- `ERR_BASE_AUTH_ADMIN_APPROVAL_REQUIRED`：`ADMIN` / `OWNER` 新設備請由已綁定高權限設備呼叫 `auth.approveDevice`，或輸入 12 碼救援碼呼叫 `auth.unlockRecovery`。
- `ERR_BASE_AUTH_RECOVERY_RATE_LIMIT` / `ERR_CORE_RATE_LIMIT`：救援碼或來賓通行碼每小時錯誤次數已達上限，等待 1 小時後再試並檢查系統告警信。
- `ERR_BASE_LOCK_CONFLICT`：等待 90 秒或由 `ADMIN` 呼叫 `lock.forceOverride`（`ssot.mutate` 不接受前端 `skipLockCheck` 繞過）。
- `ERR_BASE_VERSION_CONFLICT`：重新讀取最新資料帶入最新 `lastUpdated` 重試。
- `ERR_CORE_READ_ONLY_MODE`：由 `OWNER` 呼叫 `system.setReadOnlyMode`（`{ readOnlyMode: false }`）解除。
- `ERR_CORE_METHOD_NOT_ALLOWED`：`GET` 僅允許 `system.health` 與 `view.public`，其餘請改用 `POST text/plain;charset=utf-8`。
- `ERR_CORE_INTERNAL_ERROR`：非預期系統例外，請以回應中的 `requestId` 至 GAS Stackdriver / `npm run logs` 查詢原始錯誤詳情。
- **離線維運 CLI**：`npx gas-core-demo` / `npm run ops:demo`（離線模擬伺服器）與 `npx gas-core-decrypt` / `npm run ops:decrypt`（支援 `--key=<B64>` 或金鑰輪換後的 `--keys=v1:<B64>,v2:<B64>` / `--key-file=keys.json`）。
