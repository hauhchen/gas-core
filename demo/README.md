# `demo/` — `admin-web/` ✕ 真實 `gas-core` 離線整合展示入口

本目錄為 `admin-web/`（零依賴 TypeScript SDUI 薄框架）對接真實 `gas-core`（31 個內建 Action）的端到端離線示範入口：
- **前端外殼**：完全由 [`admin-web/`](../admin-web/) 提供（`mountAdminWebApp` ＋ `createHttpAdapter` ＋ `themes/*.css`），不再重複維護獨立前端框架程式碼。
- **本機橋接伺服器**：[`scripts/local-demo-server.js`](../scripts/local-demo-server.js) 載入真實 `dist/lib/index.mjs` 與 `dist/lib/testing/index.mjs`，並以標準下游擴充方式註冊 `app.bootstrap`、`page.load`、`batch.commit` 三大聚合 Action 橋接至 `gas-core` 真實核心引擎。
- **角色切換與沙盒重置**：透過頂部控制列即時切換 `OWNER` / `ADMIN` / `EDITOR` / `MEMBER` / `GUEST` 驗證 RBAC 與 2FA 權限邊界，並支援 `demo.reset` 一鍵重置記憶體沙盒。

## 本機離線啟動

```bash
npm run build:lib
npm run build:demo
npm run ops:demo
# 瀏覽器開啟 http://127.0.0.1:8787/
```

## 檔案說明

- `demo/main.ts`：掛載 `mountAdminWebApp` ＋ `createHttpAdapter`、頂部沙盒角色切換列，以及 `demo.systemOps`（`mode: 'custom'` 客製頁面示範）。
- `demo/index.html`：載入建置產出的 `base.css`、`theme-light.css`、`theme-dark.css` 與 `bundle.js`。
- 建置輸出目錄：`dist/demo/`（由 `npm run build:demo` 透過 `scripts/build-admin-web.mjs` 產出）。

> [!TIP]
> 若只想在不啟動後端伺服器的情況下快速預覽 `admin-web/`（`MockAdapter` 純前端展示或 `--pwa` 建置），請參閱 [`examples/admin-web-demo/`](../examples/admin-web-demo/) 與 `npm run build:web` / `npm run build:web:pwa`。
