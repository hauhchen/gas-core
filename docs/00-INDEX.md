# docs/00-INDEX.md — `gas-core` AI 知識庫導航地圖

> **Antigravity (`agy`) 檢索指令**：開始任何開發、重構或 Code Review 任務前，請先掃描本索引表，**僅讀取與當前任務直接相關的 1～2 份文件**，避免載入過多無關上下文。

---

## 1. 遷移藍圖與專案指南（`docs/` & `docs/guides/`）

| 文件路徑 | 核心內容摘要 | 何時必須讀取？ |
| :--- | :--- | :--- |
| `docs/MIGRATION-PLAN.md` | 從舊版無模組 `gas-app` 遷移至 `gas-core` ESM 套件的新舊檔案對照與施工階段表 | 準備執行程式碼遷移重構或對照舊版函式名稱時 |
| `docs/guides/01-use-cases.md` | 系統核心價值、四大典型落地情境（社團、電商、知識庫、無網展示）與不適用邊界 | 評估新業務專案是否適合採用 `gas-core` 時 |
| `docs/guides/02-ecosystem-and-companion.md` | 前後端 PWA 雙入口配套、外部表單分流、離線解密／模擬 CLI 與 3-2-1 資安救援機制 | 規劃前端串接、表單匯入或離線災難復原流程時 |
| `docs/guides/03-upgrade-and-lifecycle.md` | 金鑰輪換、跨帳號實例搬遷與版本生命週期管理（註：Git 依賴升級流程已更新見 `06-downstream-integration.md`） | 執行金鑰輪換或站台跨帳號遷移時 |
| `docs/guides/04-frontend-client-sdk.md` | 前端 PWA 零依賴 `GasAppClient` 串接 SDK 範本（含 60s 心跳續鎖與草稿 No-Op 過濾） | 開發或串接前端 PWA 網頁時 |
| `docs/guides/05-deployment-checklist.md` | GAS Web App 部署前檢核清單與環境屬性確認 | 準備首次部署或正式環境上線檢核時 |
| `docs/guides/06-downstream-integration.md` | **下游業務專案透過 Git 依賴接入 `gas-core`**：ESM `import`、`createGasApp`、`gas-core/build` 與部署 SOP | 建立或升級使用 `gas-core` 的下游業務專案時 |

---

## 2. 核心架構與模組規格（`docs/specs/`）

| 文件路徑 | 對應程式碼層級 | 核心內容摘要 | 何時必須讀取？ |
| :--- | :--- | :--- | :--- |
| `docs/specs/01-architecture.md` | 全系統架構 | `gas-core` 套件拓撲、單向依賴、5 大輕量設計模式、`POST text/plain` 協定與 Drive 四分法 | 了解系統全貌、模組邊界、請求信封或 Drive 路徑時 |
| `docs/specs/02-base-primitives.md` | `src/base/` | Tier 1 儲存策略（`BASE_ZONE_POLICIES`）、加密、90s 鎖、AuthN/2FA 與排程原語速查表 | 操作 Drive JSON、加解密、鎖或撰寫底層測試時 |
| `docs/specs/02-base-design.md` | `src/base/` | **Tier 1 基礎底座完整設計邏輯**：6 大痛點、5 層無環依賴 DAG、密碼學／配額防禦與依賴反轉詳解 | 理解 `base` 設計脈絡、修改底座原語或進行 AI Code Review 時 |
| `docs/specs/03-core-governance.md` | `src/core/` | `createGasApp`、Middleware Pipeline、28 個宣告式 Action、`coreMutateSsot`、`scheduler.ts` 與 `GasAppError` | 註冊新 Action、擴充 Middleware 或實作生命週期鉤子時 |
| `docs/specs/03-core-design.md` | `src/core/` | **Tier 2 核心引擎完整設計邏輯**：`Zero-GAS-IO-in-Core`、Zero Runtime Dependencies、2FA 防死鎖與無環 DAG | 理解 `core` 安全管線、修改治理引擎或進行 AI Code Review 時 |
| `docs/specs/04-build-and-packaging.md` | `src/build/` | `esbuild` + `esbuild-gas-plugin`、`gas-core` ESM 匯出、Git `prepare` 編譯、CLI 與 5 大 GAS 入口驗證 | 調整建置流程、打包設定或排查 GAS 入口宣告問題時 |

---

## 3. 架構決策紀錄（`docs/adr/` — 設計紅線依據）

| 文件路徑 | 狀態 | 核心決策摘要 | 何時必須讀取？ |
| :--- | :---: | :--- | :--- |
| `docs/adr/001-gas-global-naming.md` | **已取代** | 歷史決策：舊版 GAS 無打包全域命名與數字前綴（已由 ADR-002 取代） | 理解舊版 `00_types/`、`10_base/`、`20_core/` 設計背景時 |
| `docs/adr/002-esm-bundle-architecture.md` | **現行** | 採用 ESM + `esbuild-gas-plugin` 獨立核心套件 `gas-core` 與 5 大輕量設計模式 | 設計模組邊界、新增對外 API 或評估是否引入新模式時 |
| `docs/adr/003-ai-automated-code-review.md` | **現行** | 雙層 AI 自動化 Code Review 架構（`npm run check` 閘門 + `@invariants` + 宣告式 Action + 結構化報告） | 調整靜態守衛規則、撰寫模組標頭或執行／擴充 AI Review 時 |

---

## 4. 下游業務專案規格與動態上下文範本（`docs/custom/` — 參考範本）

供建立獨立下游業務專案時複製參考：
- `docs/custom/01-data-schema.md.example` ~ `04-acceptance-criteria.md.example`
- `docs/custom/context/FEATURE-MAP.md.example`、`ACTIVE-PLAN.md.example`、`LESSONS-LEARNED.md.example`
