# `examples/admin-web-demo/` — `admin-web/` MockAdapter 本機驗證範例

本範例展示零執行期依賴的 `admin-web/` SDUI 薄框架，透過 `MockAdapter` 在本機無網環境即可驗證：
- `app.bootstrap`、`page.load`（`cachedVersion` / `notModified` / `bypassCache`）與 `batch.commit`（`results[]` ＋ `invalidatedPages[]`）
- `sidebar` / `topnav` / `minimal` Layout 0-API 切換與 `light` / `dark` Theme CSS 即時換膚
- `DynamicForm` 雙模式（`form` ↔ `raw-json` / `raw-md`）、`visibleWhen` 與本地跨欄驗證

## 建置與預覽

```bash
# 一般靜態建置（平時開發預設不啟用 PWA / Service Worker）
node scripts/build-admin-web.mjs

# 正式發版啟用可選 PWA（自動產出 manifest.webmanifest 與只快取 GET 靜態外殼的 sw.js）
node scripts/build-admin-web.mjs --pwa
```

產物輸出至 `dist/admin-web/`（全相對路徑 `./`，可直接丟進靜態伺服器或 Cloudflare / GitHub Pages）。
