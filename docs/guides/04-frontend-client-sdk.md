# 04 — 前端 PWA 輕量串接 SDK 範本（`gas-client.js`）

> **文件定位（獨立前端專案參考範本）**：本檔提供給獨立前端 PWA 專案複製使用的零依賴原生 JavaScript 呼叫器範本（**非 `gas-core` 後端套件原始碼**），封裝 `POST text/plain;charset=utf-8`（繞過 CORS 預檢）、草稿無變更過濾（No-Op Filter）、60 秒編輯鎖心跳續命與離線 Demo 切換。

---

## 1. 標準前端呼叫器（`gas-client.js`）

可直接複製以下程式碼至獨立前端專案（Cloudflare Pages / GitHub Pages PWA）使用：

```javascript
/**
 * gas-core 前端輕量 API 客戶端（支援雲端 GAS Web App 與本機離線 Demo 伺服器）
 */
class GasAppClient {
  constructor({ endpointUrl, sitePath = 'default', lang = 'zh-TW' }) {
    this.endpointUrl = endpointUrl;
    this.sitePath = sitePath;
    this.lang = lang;
    this.auth = {
      idToken: '',
      deviceId: this._getOrCreateDeviceId(),
      deviceToken: localStorage.getItem('gas_app_device_token') || '',
      stableFingerprintHash: ''
    };
    this._lockTimer = null;
    this._lastDraftHash = new Map();
  }

  _getOrCreateDeviceId() {
    let id = localStorage.getItem('gas_app_device_id');
    if (!id) {
      id = 'dev-' + crypto.randomUUID();
      localStorage.setItem('gas_app_device_id', id);
    }
    return id;
  }

  setCredentials({ idToken, deviceToken, stableFingerprintHash }) {
    if (idToken !== undefined) this.auth.idToken = idToken;
    if (deviceToken !== undefined) {
      this.auth.deviceToken = deviceToken;
      localStorage.setItem('gas_app_device_token', deviceToken);
    }
    if (stableFingerprintHash !== undefined) {
      this.auth.stableFingerprintHash = stableFingerprintHash;
    }
  }

  /**
   * 統一透過 POST text/plain;charset=utf-8 呼叫後端，徹底避開瀏覽器 OPTIONS CORS 預檢
   */
  async call(action, payload = {}, options = {}) {
    const body = {
      requestId: 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      sitePath: options.sitePath || this.sitePath,
      action,
      lang: options.lang || this.lang,
      auth: this.auth,
      payload
    };

    const resp = await fetch(this.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    });

    const rawText = await resp.text();
    let json;
    try {
      json = JSON.parse(rawText);
    } catch (_e) {
      const parseErr = new Error(`後端回傳非 JSON 內容 (HTTP ${resp.status})，請確認 GAS 部署權限或網路連線`);
      parseErr.code = 'ERR_CLIENT_INVALID_RESPONSE';
      throw parseErr;
    }

    if (!resp.ok || !json.ok) {
      const err = new Error(json.message || json.code || `HTTP ${resp.status}`);
      err.code = json.code || `HTTP_${resp.status}`;
      err.meta = json.meta;
      throw err;
    }
    return json;
  }

  /**
   * 進入編輯模式：取得 90 秒編輯鎖、啟動每 60 秒自動心跳續命，並在分頁關閉時嘗試釋放鎖
   */
  async startEditing(resourceKey, { onLockLost } = {}) {
    const res = await this.call('lock.acquire', { resourceKey });
    await this.stopEditing();
    this._activeResourceKey = resourceKey;
    this._lockTimer = setInterval(() => {
      this.call('lock.renew', { resourceKey }).catch((e) => {
        console.warn('續鎖失敗:', e);
        if (typeof onLockLost === 'function') onLockLost(e);
      });
    }, 60000);
    this._unloadHandler = () => {
      if (this._activeResourceKey && typeof navigator !== 'undefined' && navigator.sendBeacon) {
        const beaconPayload = JSON.stringify({
          requestId: 'unload-' + Date.now(),
          sitePath: this.sitePath,
          action: 'lock.release',
          lang: this.lang,
          auth: this.auth,
          payload: { resourceKey: this._activeResourceKey }
        });
        navigator.sendBeacon(this.endpointUrl, new Blob([beaconPayload], { type: 'text/plain;charset=utf-8' }));
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this._unloadHandler);
    }
    return res.data;
  }

  /**
   * 離開編輯模式：停止心跳、移除監聽並主動釋放鎖
   */
  async stopEditing(resourceKey) {
    if (this._lockTimer) {
      clearInterval(this._lockTimer);
      this._lockTimer = null;
    }
    if (this._unloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this._unloadHandler);
      this._unloadHandler = null;
    }
    const targetKey = resourceKey || this._activeResourceKey;
    this._activeResourceKey = null;
    if (targetKey) {
      await this.call('lock.release', { resourceKey: targetKey }).catch(() => {});
    }
  }

  /**
   * 帶本機草稿無變更過濾（No-Op Filter）的 SSOT 寫入，避免重複送出浪費 GAS 寫入配額
   * 呼叫成功後請將回傳的 res.data.lastUpdated 存回前端狀態作為下次 expectedLastUpdated
   */
  async saveSsotIfChanged(zone, fileName, data, expectedLastUpdated = null) {
    const cacheKey = `${zone}/${fileName}`;
    const serialized = JSON.stringify(data);
    if (this._lastDraftHash.get(cacheKey) === serialized) {
      return { ok: true, skippedNoOp: true };
    }
    const res = await this.call('ssot.mutate', {
      zone,
      fileName,
      data,
      expectedLastUpdated
    });
    this._lastDraftHash.set(cacheKey, serialized);
    return res;
  }

  /**
   * 2FA 設備綁定輔助：查詢狀態、EDITOR OTP 綁定與 ADMIN/OWNER 離線救援碼解鎖
   */
  async getAuthStatus() {
    return (await this.call('auth.status', {})).data;
  }

  async requestEditorOtp() {
    return (await this.call('auth.sendOtp', { deviceId: this.auth.deviceId })).data;
  }

  async verifyEditorOtp(otpCode, deviceLabel = navigator.platform || 'Web Browser') {
    const res = await this.call('auth.verifyOtp', {
      deviceId: this.auth.deviceId,
      otpCode,
      stableFingerprintHash: this.auth.stableFingerprintHash,
      deviceLabel
    });
    this.setCredentials({ deviceToken: res.data.deviceToken });
    return res.data;
  }

  async unlockWithRecoveryCode(recoveryCode, deviceLabel = 'Recovery Browser') {
    const res = await this.call('auth.unlockRecovery', {
      deviceId: this.auth.deviceId,
      recoveryCode,
      stableFingerprintHash: this.auth.stableFingerprintHash,
      deviceLabel
    });
    this.setCredentials({ deviceToken: res.data.deviceToken });
    return res.data;
  }
}
```

---

## 2. 管理後台 2FA 登入綁定流程範例
```javascript
// 1. 取得 Google GIS idToken 與穩定環境指紋後先檢查狀態
api.setCredentials({ idToken, stableFingerprintHash });
const status = await api.getAuthStatus();

// 2. 若 EDITOR 尚未綁定設備 -> 寄送並驗證 Email OTP
if (!status.deviceBound && !status.requiresAdminApproval) {
  await api.requestEditorOtp();
  const otp = window.prompt('請輸入信箱收到的 6 位數驗證碼');
  await api.verifyEditorOtp(otp);
}

// 3. 若 ADMIN / OWNER 尚未綁定設備 -> 輸入 12 碼救援碼（或由已綁定設備呼叫 auth.approveDevice）
if (!status.deviceBound && status.requiresAdminApproval) {
  const code = window.prompt('請輸入 12 碼離線緊急救援碼');
  await api.unlockWithRecoveryCode(code);
}
```

---

## 3. 切換連線至本機不聯網 Demo 伺服器
開發或無網路簡報時，只需將 `endpointUrl` 指向本機啟動的 `npm run ops:demo` 位址即可，前後端程式碼完全不用改動：
```javascript
const api = new GasAppClient({
  endpointUrl: 'http://127.0.0.1:8787',
  sitePath: 'default'
});
```
