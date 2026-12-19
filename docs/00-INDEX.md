# docs/00-INDEX.md — `gas-core` AI 知識庫導航地圖

> **Antigravity (`agy`) 檢索指令**：開始任何開發、重構或 Code Review 任務前，請先掃描本索引表，**僅讀取與當前任務直接相關的 1～2 份文件**，避免載入過多無關上下文。

---

## 1. 專案指南與待辦（`docs/guides/` & `docs/BACKLOG.md`）

| 文件路徑 | 視角標籤 | 核心內容摘要 | 何時必須讀取？ |
| :--- | :---: | :--- | :--- |
| `docs/guides/01-use-cases.md` | `[評估選型]` | 系統核心價值、四大典型落地情境（社團、電商、知識庫、無網展示）與不適用邊界 | 評估新業務專案是否適合採用 `gas-core` 時 |
| `docs/guides/02-ecosystem-and-companion.md` | `[架構配套]` | 前後端 PWA 雙入口配套、外部表單分流、離線解密／模擬 CLI 與 3-2-1 資安救援機制 | 規劃前端串接、表單匯入或離線災難復原流程時 |
| `docs/guides/03-upgrade-and-lifecycle.md` | `[維運演進]` | 下游套件版本升級、金鑰輪換、SSOT 資料演進與跨帳號實例搬遷 | 執行套件升級、金鑰輪換或站台跨帳號搬遷時 |
| `docs/guides/04-frontend-client-sdk.md` | `[獨立前端範本]` | 前端 PWA 零依賴 `GasAppClient` 串接範本（非本倉後端碼，含 60s 心跳續鎖與草稿 No-Op 過濾） | 開發或串接獨立前端 PWA 網頁時 |
| `docs/guides/05-deployment-checklist.md` | `[上線 SOP]` | GAS Web App 部署前檢核清單與環境屬性確認 | 準備首次部署或正式環境上線檢核時 |
| `docs/guides/06-downstream-integration.md` | `[下游業務專案]` | 下游獨立倉庫透過 Git Tag 依賴接入 `gas-core`、ESM `import`、`createGasApp` 與 `gas-core/build` | 建立或升級使用 `gas-core` 的下游業務專案時 |
| `docs/BACKLOG.md` | `[本倉待辦]` | 後續程式碼分支待辦與 GAS 平台限制強化備忘錄（P0～P2） | 規劃下一個修復或強化分支時 |

---

## 2. 核心架構與模組規格（`docs/specs/` — 單一真相分工）

| 文件路徑 | 對應層級 / 角色 | 核心內容摘要 | 何時必須讀取？ |
| :--- | :--- | :--- | :--- |
| `docs/specs/01-architecture.md` | 全系統總覽 | `gas-core` 套件拓撲、單向依賴、5 大輕量設計模式、`POST text/plain` 協定與 Drive 四分法 | 了解系統全貌、模組邊界、請求信封或 Drive 路徑時 |
| `docs/specs/02-base-primitives.md` | `src/base/` `[API 速查 SSOT]` | Tier 1 公開原語與策略表完整清單 | 查詢 `base*` 函式名稱與可用原語時 |
| `docs/specs/02-base-design.md` | `src/base/` `[設計與 DAG SSOT]` | Tier 1 切分鐵則、22 檔無環 DAG、Runtime vs Audit Log、WAL＋Sheet 冷熱歸檔與資安設計 | 理解 `base` 設計脈絡、修改底座或 AI Code Review 時 |
| `docs/specs/03-core-governance.md` | `src/core/` `[契約與 API SSOT]` | `createGasApp`、6 步 Middleware 詳表、31 個 Action、`coreMutateSsot`、`scheduler.ts` 與 `CoreLifecycleHooks` | 註冊 Action、擴充 Middleware、查核心 API 或實作鉤子時 |
| `docs/specs/03-core-design.md` | `src/core/` `[設計與 DAG SSOT]` | `Zero-GAS-IO-in-Core`、16 檔無環 DAG、2FA 防死鎖、11 保留命名空間與編輯鎖安全不變量 | 理解 `core` 安全動機、修改治理引擎或 AI Code Review 時 |
| `docs/specs/04-build-and-packaging.md` | `src/build/` | `esbuild` + `esbuild-gas-plugin`、`gas-core` ESM 匯出、Git `prepare` 編譯、CLI 與 5 大 GAS 入口驗證 | 調整建置流程、打包設定或排查 GAS 入口宣告問題時 |
| `docs/specs/05-naming-conventions.md` | 全系統命名契約 | ESM AI-First 命名詳表（檔名、函式前綴、標準動詞庫、單位後綴、錯誤碼與 4 欄契約標頭） | 新增檔案、公開 API、常數、型別或錯誤碼時 |
| `docs/ADMIN_WEB_FRAMEWORK.md` | `admin-web/` `[前端框架規格]` | 零執行期依賴純 TypeScript Admin SPA 薄框架（Theme CSS、Layout 抽換、SDUI、Cache-First 與 Batch Commit） | 設計、開發或審查 `admin-web/` 前端框架時 |
| `docs/AGY_PROMPTS.md` | `admin-web/` `[雙階段執行指南]` | `admin-web/` 規格建立與最小可運行骨架實作之分階段提示詞與驗收條件 | 啟動 `admin-web/` 下一階段實作與驗收時 |
| `admin-web/AGENTS.md` | `admin-web/` `[前端 AI 硬規則]` | `admin-web/` 目錄職責、5 條硬規則（禁直接 I/O、禁 `.style.`、禁 `innerHTML`）與 `lint:admin` 閘門 | 修改 `admin-web/` 內任何檔案前必讀 |

---

## 3. 架構決策紀錄（`docs/adr/` — 設計紅線依據）

| 文件路徑 | 狀態 | 核心決策摘要 | 何時必須讀取？ |
| :--- | :---: | :--- | :--- |
| `docs/adr/001-esm-bundle-architecture.md` | **現行** | 採用 ESM + `esbuild-gas-plugin` 獨立核心套件 `gas-core` 與 5 大輕量設計模式 | 設計模組邊界、新增對外 API 或評估是否引入新模式時 |
| `docs/adr/002-ai-automated-code-review.md` | **現行** | 雙層 AI 自動化 Code Review 架構（`npm run check` 閘門 + `@invariants` + 宣告式 Action + 結構化報告） | 調整靜態守衛規則、撰寫模組標頭或執行／擴充 AI Review 時 |

---

## 4. 下游業務專案規格與動態上下文範本（`examples/minimal-app/docs/`）

供建立獨立下游業務專案時複製參考：
- `examples/minimal-app/docs/01-data-schema.md.example` ~ `04-acceptance-criteria.md.example`
- `examples/minimal-app/docs/context/FEATURE-MAP.md.example`、`ACTIVE-PLAN.md.example`、`LESSONS-LEARNED.md.example`
