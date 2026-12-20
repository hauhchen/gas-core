# gas-core

**專為 Google Apps Script (TypeScript) ＋ Google Drive 打造的 AI-First、零執行期依賴 ESM 無頭後端核心、治理引擎與 SDUI 管理後台薄框架。**

> [繁體中文](#繁體中文) | [English](#english)

---

<a id="繁體中文"></a>

## 繁體中文

### 專案現況
- **最新版本 `v1.2.0`**：`src/types/`（`GasAppError` 與嚴格型別契約）、Tier 1 `src/base/`（21 支純原語模組 ＋ 桶檔 `index.ts`）、Tier 2 `src/core/`（19 支治理模組 ＋ 桶檔 `index.ts`，34 個宣告式內建 Action、`Zero-GAS-IO-in-Core`，含 AI-Ready Context Bundle、SSOT Schema 惰性遷移與輕量單一實體 Schema 轉換器）、`src/build/`（內建 `esbuild` + `esbuild-gas-plugin` 打包器、GAS 5 大入口驗證與 `gas-core-build` CLI）、`src/testing/`（可匯出測試夾具 `gas-core/testing` 含故障注入）、可匯出零依賴 TypeScript SDUI 管理後台薄框架（[admin-web/](admin-web/)、`gas-core/admin-web` 與 `gas-core-web-build` CLI ＋ 整合示範入口 [demo/](demo/) ＋ `npm run build:demo` / `npm run ops:demo`）、完整 ESM `exports`/`bin`/`prepare` 套件封裝、[examples/minimal-app/](examples/minimal-app/) 與 [examples/admin-web-demo/](examples/admin-web-demo/) 範例、零依賴實機 E2E 煙霧測試（`npm run test:e2e`），以及 **28 支測試檔、91 個 Vitest 測試案例**全數通過 7 階段 `npm run check` 驗證。

### 核心架構與特色

`gas-core` 專為**零固定主機費、資料主權 100% 留存客戶 Google Drive、且需要完整權限與稽核治理**的系統打造，設計為可供多個獨立下游業務倉庫透過標準 ESM `import` 複用的核心套件：

- **GAS 執行期零第三方依賴（Zero GAS Runtime Dependencies）**：`types/`、`base/`、`core/` 與 `admin-web/` 100% 以精簡可控 TypeScript 自寫，確保 GAS V8 冷啟動最快、bundle 最小且 AI Code Review 全透明零黑盒（`package.json` 的 `dependencies` 僅包含供本機／CI 打包工具 `gas-core/build` 使用的 `esbuild` 與 `esbuild-gas-plugin`）。
- **Tier 1 基礎底座（`src/base/`）— 純原語積木（嚴格無環 DAG、零排程編排）**：
  - Drive 四分法儲存（`public` / `member` / `data` / `_vault`）搭配宣告式策略表 `BASE_ZONE_POLICIES`、50KB 公開快取（抖動 TTL ＋ 60s 負快取）、樂觀鎖、30 天軟刪除垃圾桶與 5 份寫前快照（支援自動解密與防跨檔還原）。
  - GAS 原生密碼學保險箱（`GAS-HMAC-CTR-SHA256` ＋ Encrypt-then-MAC ＋ `kid` 金鑰輪換），100% 互通本機零依賴解密工具 `scripts/decrypt-backup.js`。
  - **雙階段 WAL 稽核日誌**：熱路徑寫入 `_vault/_audit-pending/` 64KB 輪轉小檔（零 `SpreadsheetApp` 冷啟動，鎖忙自動降級獨立微檔）；冷路徑由排程以單次 `setValues()` 批次歸檔至按年 Google Sheet（`_vault/audit-log-YYYY`）之按月分頁，並內建防公式注入消毒、死信隔離（`_audit-deadletter/`）與冷熱合併查詢。
  - 90 秒編輯排他鎖、Fail-Closed Google GIS `id_token` 驗證、分級 2FA 設備綁定（`EDITOR` 6 碼 Email OTP、`ADMIN`/`OWNER` 12 碼離線救援碼）、可選冪等鍵防重複寫入（`idempotency.ts`）、防洩密結構化運行日誌（`logger.ts`）、共用時間桶速率限制器（`rate-limit.ts`）、90 天指標緩衝（`metrics.ts`）、試算表唯讀轉表（`sheet-io.ts`）與冪等觸發器原語（`trigger-ops.ts`）。
- **Tier 2 核心治理引擎（`src/core/`）— `Zero-GAS-IO-in-Core`**：
  - **Facade + Factory**：`createGasApp(config)`（多實例零單例污染）與 `exposeGasEntrypoints(app)` 掛載 GAS 5 大頂層入口。
  - **6 步安全 Middleware Pipeline**：`resolveAction`（`GET` 白名單）→ `auth` → `device2fa`（`bypassDevice2fa` 防死鎖）→ `guard`（RBAC 與 `readOnlyMode`）→ `metrics` → 下游自訂 middlewares → handler。
  - **34 個宣告式內建治理 Action**（受 11 個核心保留命名空間保護，含完整白名單 CRUD `authz.whitelist.list` / `upsert` / `remove`、脫敏裝置列表 `auth.listDevices`、SSOT Schema 遷移 `ssot.migrate` 與 AI-Ready Context Bundle 匯出 `export.listBundles` / `export.contextBundle`）。
  - **Template Method SSOT 寫入交易**（`coreMutateSsot`）、Google Sheets 兩段式冪等匯入、Strategy 脫敏 CSV/JSON 匯出，以及統一排程編排器（`scheduler.ts` ＋ `onDailyMaintenance` / `onWeeklyBackup` / `onAlert` 鉤子）。
- **零依賴 SDUI 管理後台薄框架（`admin-web/`）**：
  - 嚴格 4 層單向拓撲（`types.ts` ← `pipeline/` ← `engine/` ← `shell/`），內建 `GasAdapter` / `HttpAdapter` / `MockAdapter`、Cache-First 版本驗證（`notModified`）、草稿批次提交（`batch.commit`）、`--aw-*` Theme CSS 變數換膚、可抽換 Layout 與建置期可選 `--pwa` 封裝。
- **雙層 AI 自動化 Code Review 體系**：
  - 第一層確定性閘門（`npm run check`，共 7 關）自動攔截單向依賴違規、Node 內建模組與 Web-only API／執行期 `async`、`Zero-GAS-IO-in-Core`、`admin-web/` 禁直接 I/O／`.style.`／`innerHTML`、AI-First 命名與 4 欄 `@invariants` 契約標頭缺漏，並同步執行文件自檢（`lint:docs`）。
  - 第二層語意審查（[gas-code-review](.agents/skills/gas-code-review/SKILL.md) / `/gas-code-review`）聚焦安全權限、併發鎖、GAS 配額、外部相容性與測試覆蓋。

### 適用邊界與 GAS 配額提醒

適合**中小企業內部系統、社團／協會管理、輕量電商／知識庫與中低併發後台**；不適合高併發公開 API、毫秒級即時協作或大型二進位檔案儲存——受限於 Google Apps Script 每日執行時數、單次 6 分鐘上限、`CacheService` 21,600 秒上限、`PropertiesService` 單值 9KB 上限與 Drive API 配額（詳見 [01-use-cases.md](docs/guides/01-use-cases.md)）。

### 下游專案接入方式（Git 依賴 ＋ ESM）

直接透過 Git Tag 安裝（`prepare` 會自動建置 `dist/lib/*.mjs` 與 `.d.ts`）：

```json
{
  "dependencies": {
    "gas-core": "git+https://github.com/hauhchen/gas-core.git#v1.2.0"
  }
}
```

```ts
import { createGasApp, exposeGasEntrypoints } from 'gas-core';
import { appActions } from './actions';
import { appHooks } from './hooks';

const app = createGasApp({
  actions: appActions,
  hooks: appHooks,
});

exposeGasEntrypoints(app);
```

### 知識庫與本機驗證

- **文件總索引**：[docs/00-INDEX.md](docs/00-INDEX.md)
- **Tier 1 / Tier 2 設計邏輯**：[02-base-design.md](docs/specs/02-base-design.md) ｜ [03-core-design.md](docs/specs/03-core-design.md)
- **Admin Web 薄框架規格**：[ADMIN_WEB_FRAMEWORK.md](docs/ADMIN_WEB_FRAMEWORK.md)
- **下游接入指南**：[06-downstream-integration.md](docs/guides/06-downstream-integration.md)
- **AI-First 命名規範**：[05-naming-conventions.md](docs/specs/05-naming-conventions.md)
- **本機品質閘門與離線工具**：
  ```bash
  npm install
  npm run check                                   # lint:gas → lint:admin → lint:docs → typecheck → test:unit → build:lib → build:gas
  npm run test:e2e -- --url=<GAS_WEB_APP_URL>     # 零依賴 GAS Web App 實機煙霧測試
  npm run build:demo                              # 建置 admin-web ✕ 真實 gas-core 展示前端 (dist/demo)
  npm run ops:demo                                # 本機無網離線展示伺服器
  npm run ops:decrypt -- --in=./backup --key=<BASE64_KEY>
  ```

---

<a id="english"></a>

## English

### Project Status
- **Latest Release `v1.2.0`**: `src/types/` (`GasAppError` & strict contracts), Tier 1 `src/base/` (21 pure primitive modules + barrel `index.ts`), Tier 2 `src/core/` (19 governance modules + barrel `index.ts`, 34 declarative actions, `Zero-GAS-IO-in-Core`, including AI-Ready Context Bundle export, SSOT Schema lazy migration & single entity schema adapters), `src/build/` (`esbuild` + `esbuild-gas-plugin` bundler, GAS 5-entrypoint verifier & `gas-core-build` CLI), `src/testing/` (`gas-core/testing` exportable GAS mock with fault injection), exportable zero-dependency TypeScript SDUI Admin Web Framework (`gas-core/admin-web` + `gas-core-web-build` CLI + integrated `demo/` + `npm run ops:demo`), full ESM `exports`/`bin`/`prepare` packaging, `examples/minimal-app/` & `examples/admin-web-demo/` starters, zero-dependency live E2E smoke test (`npm run test:e2e`), and **91 Vitest tests (28 suites)** verified via the 7-stage `npm run check` gate.

### Core Architecture & Highlights

`gas-core` is designed for **zero fixed server cost, 100% client-owned Google Drive data sovereignty, and enterprise-grade governance**, structured as a standalone ESM core package for independent downstream business repositories:

- **Zero GAS Runtime Dependencies**: Core GAS runtime layers (`types/`, `base/`, `core/`) and `admin-web/` are 100% self-contained TypeScript with zero third-party runtime packages—fast GAS V8 cold starts and full transparency for AI code review. (`package.json` `dependencies` only holds build-time `esbuild` + `esbuild-gas-plugin` for the Node CLI `gas-core/build`.)
- **Tier 1 Foundation (`src/base/`) — Pure Primitives (Strict DAG, Zero Orchestration)**:
  - Google Drive 4-zone storage (`public` / `member` / `data` / `_vault`) via declarative `BASE_ZONE_POLICIES`, 50KB public cache with jitter & negative cache, optimistic locking, 30-day soft-delete trash, and 5-version pre-write snapshots with auto-decryption.
  - Native crypto vault (`GAS-HMAC-CTR-SHA256` + Encrypt-then-MAC + `kid` key rotation), 100% compatible with the zero-dependency offline CLI `scripts/decrypt-backup.js`.
  - Two-stage **WAL Audit Log**: hot writes append to 64KB rolling chunks under `_vault/_audit-pending/` (zero `SpreadsheetApp` cold start, overflow fallback on lock contention); off-peak compaction flushes batches via single `setValues()` into yearly Google Sheets (`_vault/audit-log-YYYY`) with monthly tabs, formula-injection sanitization, and dead-letter isolation (`_audit-deadletter/`).
  - 90-second exclusive edit locks, Fail-Closed Google GIS `id_token` verification, tiered 2FA device binding (6-digit Email OTP for `EDITOR`, 12-char offline recovery code for `ADMIN`/`OWNER`), optional idempotency keys (`idempotency.ts`), structured redacting runtime logger, unified rate limiter, 90-day daily metrics buffer, read-only Sheet table reader, and idempotent trigger primitives.
- **Tier 2 Governance Engine (`src/core/`) — `Zero-GAS-IO-in-Core`**:
  - **Facade + Factory**: `createGasApp(config)` (multi-instance safe) and `exposeGasEntrypoints(app)` for GAS's 5 top-level entrypoints.
  - **6-Step Middleware Pipeline**: `resolveAction` (`GET` allowlist) → `auth` → `device2fa` (`bypassDevice2fa` deadlock guard) → `guard` (RBAC & `readOnlyMode`) → `metrics` → custom middlewares → handler.
  - **34 Declarative Built-In Actions** across 11 reserved namespaces (`system.*`, `auth.*`, `authz.*`, `view.*`, `ssot.*`, `lock.*`, `audit.*`, `history.*`, `sheet.*`, `export.*`, `analytics.*`), including complete whitelist CRUD (`authz.whitelist.list` / `upsert` / `remove`), sanitized device listing (`auth.listDevices`), SSOT schema migration (`ssot.migrate`), and AI-Ready Context Bundle export (`export.listBundles` / `export.contextBundle`).
  - **Template Method SSOT Writes** (`coreMutateSsot`), two-stage idempotent Google Sheets sync, strategy-based masked CSV/JSON export, and `scheduler.ts` orchestrating daily/weekly maintenance with downstream `onDailyMaintenance` / `onWeeklyBackup` / `onAlert` hooks.
- **Zero-Dependency SDUI Admin Web Framework (`admin-web/`)**:
  - Strict 4-layer unidirectional topology (`types.ts` ← `pipeline/` ← `engine/` ← `shell/`), built-in `GasAdapter` / `HttpAdapter` / `MockAdapter`, Cache-First version checks (`notModified`), draft batch commits (`batch.commit`), `--aw-*` Theme CSS tokens, swappable layouts, and build-time opt-in `--pwa` bundling.
- **Two-Layer AI Code Review System**:
  - Deterministic Gate (`npm run check`, 7 stages) enforces unidirectional dependencies, no Node built-ins or Web-only APIs/async in GAS runtime, `Zero-GAS-IO-in-Core`, `admin-web/` no direct I/O / `.style.` / `innerHTML`, AI-First naming & 4-tag `@invariants` module headers, and automated doc/spec sync (`lint:docs`).
  - Semantic AI Review ([gas-code-review](.agents/skills/gas-code-review/SKILL.md) / `/gas-code-review`) focuses on security, concurrency, GAS quotas, compatibility, and test coverage.

### Scope & GAS Platform Boundaries

Best suited for **internal SMB tools, associations, lightweight e-commerce / knowledge hubs, and low-to-medium write-concurrency admin apps**. Not suitable for high-concurrency public APIs, sub-second realtime collaboration, or multi-GB binary workloads—Google Apps Script daily runtime, 6-minute execution cap, 21,600s `CacheService` TTL, 9KB `PropertiesService` value limit, and Drive API quotas still apply (see [docs/guides/01-use-cases.md](docs/guides/01-use-cases.md)).

### Local Verification

```bash
npm install
npm run check                                   # lint:gas → lint:admin → lint:docs → typecheck → test:unit → build:lib → build:gas
npm run test:e2e -- --url=<GAS_WEB_APP_URL>     # zero-dependency live GAS Web App smoke test
npm run build:demo                              # build admin-web × real gas-core demo frontend (dist/demo)
npm run ops:demo                                # local offline demo server
```

---

## License

[MIT](./LICENSE) © 2026 Will Chen
