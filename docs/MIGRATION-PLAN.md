# `gas-core` 程式碼遷移與重構施工藍圖（Migration Plan）

本文件記錄從舊版無模組 `gas-app`（`src/00_types/`、`src/10_base/`、`src/20_core/`）遷移至獨立 ESM 核心套件 **`gas-core`** 的精確對照表與分階段實作清單。

> **目前階段**：✅ **全數遷移完成（`v1.0.0` Ready）** — `src/types/`、`src/base/`（20 支）、`src/core/`（15 支）、`src/build/`（4 支）、`src/index.ts`、`src/standalone.ts`、`examples/minimal-app/`、升級版 `lint:gas`、ESM `exports`/`bin`/`prepare` 與 15 支 Vitest 測試檔（45 案例）皆已實測通過，舊版檔案已全數清理完畢。

---

## 1. 新舊檔案結構對照表

### 型別與錯誤（`src/types/`）
| 舊檔案 | 新檔案 | 遷移重點 |
| :--- | :--- | :--- |
| `src/00_types/00_Types.ts`（Tier 1 區段） | `src/types/base.ts` | 改為 `export type` / `export interface`；補齊 `BaseZonePolicy` 與完整 strict 型別 |
| `src/00_types/00_Types.ts`（Tier 2 區段） | `src/types/core.ts` | 新增 `CoreActionDefinition`、`CoreMiddleware`、`CoreLifecycleHooks`、`CoreExportStrategy` |
| （新增） | `src/types/app.ts` | 定義 `GasAppConfig`、`GasAppInstance`、`GasBuildOptions` 與 `GasAppError` |
| （新增） | `src/types/index.ts` | 統一 barrel export |
| `src/00_types/03_AppTypes.ts.example` | 移至 `examples/minimal-app/` 參考 | 下游業務專案於各自倉庫維護 |

### Tier 1 基礎底座（`src/base/`）
| 舊檔案 | 新檔案 | 遷移重點（皆移除尾隨 `_`、加 4 欄契約標頭、嚴格型別） |
| :--- | :--- | :--- |
| `src/10_base/05_BaseConfig.ts` | `src/base/config.ts` | `BASE_DEFAULTS`、`BASE_ERRORS`、`BASE_SYS_KEYS`、`BASE_ZONE_POLICIES`、`baseResolveActiveRoot` |
| `src/20_core/03_CoreUtils.ts`（純 JSON 轉換下沉） | `src/base/json-utils.ts` | 純函式零 I/O：檔名安全、深拷貝、JSON Diff、多語系投影、脫敏遮罩、Sheet 公式防注入 |
| （新增結構化運行日誌） | `src/base/logger.ts` | `baseLogInfo` / `baseLogWarn` / `baseLogError` ＋ 遞迴敏感欄位自動 `[REDACTED]` |
| （抽離共用限流器） | `src/base/rate-limit.ts` | `fixed`/`hour`/`day` 時間桶限流，收斂 OTP、救援碼、寫入熔斷與來賓通行碼 |
| `src/20_core/45_CoreAnalytics.ts`（計數原語下沉） | `src/base/metrics.ts` | 當日計數緩衝與 90 天 `_analytics-daily.json` 持久化 |
| `src/20_core/35_CoreSheetSync.ts`（讀表原語下沉） | `src/base/sheet-io.ts` | `baseReadSheetTable` 封裝 `SpreadsheetApp` 唯讀轉表並保留原始 `rowNumber` |
| （抽離 `ScriptApp` 原語） | `src/base/trigger-ops.ts` | 冪等註冊每日／每週 Trigger 原語（不含上層排程編排） |
| `src/10_base/10_BaseCrypto.ts` | `src/base/crypto.ts` | 保留 100% 互通之 `GAS-HMAC-CTR-SHA256` 演算法，改拋 `GasAppError` |
| （自 `35_BaseSystemHealth.ts` 抽出） | `src/base/alert.ts` | `baseSendAlertOnce` 告警節流，消除內部循環依賴 |
| （自 `15_BaseStorage.ts` 抽出） | `src/base/drive-fs.ts` | Drive 目錄 6 小時 ID 快取與未刪除最新檔案查找 |
| `src/10_base/30_BaseAuditAndBackup.ts`（拆分） | `src/base/history-snapshot.ts`<br>`src/base/audit-buffer.ts`<br>`src/base/audit-archive.ts`<br>`src/base/backup.ts` | 快照存/列/解密還原；**WAL 64KB 熱小檔緩衝** ＋ **排程批次歸檔至按年 Google Sheet**；週備份純打包寄信並略過 Sheet 轉 PDF 雷區 |
| `src/10_base/15_BaseStorage.ts` | `src/base/storage.ts` | `BASE_ZONE_POLICIES` 策略表、樂觀鎖、**新增 `baseSoftDeleteJson` 與 `basePurgeExpiredTrashFiles`** |
| `src/10_base/20_BaseLock.ts` | `src/base/lock.ts` | `baseAcquireEditLock` / `baseRenewEditLock` / `baseReleaseEditLock` / `baseForceOverrideLock` |
| `src/10_base/25_BaseAuth2FA.ts`（拆分） | `src/base/auth-token.ts`<br>`src/base/auth-device-2fa.ts` | 拆為 GIS Token/租戶驗證 ＋ 設備綁定/OTP/救援碼（改用共用 `rate-limit.ts`） |
| `src/10_base/35_BaseSystemHealth.ts` | `src/base/system-health.ts` | 純化為原子原語：寫入熔斷、寄信配額、金鑰核檢、過期設備清理、心跳讀寫 |
| `src/10_base/45_BaseOpsTools.ts` | `src/base/ops-tools.ts` | 純化為基礎環境引導（`baseEnsureSystemBootstrap`）與租戶開通／狀態切換 |
| `src/10_base/40_BaseTriggers.ts` | 移至 `src/core/scheduler.ts` | 排程流程編排正式歸屬 Tier 2 `core`，並支援 `onDailyMaintenance` / `onWeeklyBackup` 業務鉤子 |
| （新增） | `src/base/index.ts` | 統一匯出 Tier 1 全部 19 支純粹基礎原語模組 |

### Tier 2 核心治理引擎（`src/core/`）
| 舊檔案 | 新檔案 | 遷移重點 |
| :--- | :--- | :--- |
| `src/20_core/03_CoreUtils.ts` | `src/core/utils.ts` | 純函式零 I/O：`coreNormalizeSitePath`、`coreAssertSafeFileName`、`coreComputeJsonDiff`、`coreMaskSensitiveString`、`coreParseErrorCodeAndMessage` |
| `src/20_core/05_CoreConfig.ts` | `src/core/config.ts` | `CORE_DEFAULTS`、`CORE_ROLE_LEVELS`、`CORE_ERRORS`、`CORE_RESERVED_NAMESPACES` |
| `src/20_core/10_CoreAuthzService.ts` | `src/core/authz.ts` | 注入 `hooks?.onResolveUserRole`（取代 `globalThis` 反射） |
| `src/20_core/15_CoreJsonEngine.ts` | `src/core/json-engine.ts` | Template Method 交易寫入 + 注入 `hooks?.onBeforeValidate` / `hooks?.onAfterWrite` |
| `src/20_core/20_CoreViewService.ts` | `src/core/view-service.ts` | 公開/會員視圖與時效來賓通行碼 |
| `src/20_core/25_CoreAuditAndHistory.ts` | `src/core/audit-history.ts` | 稽核日誌查詢與寫前快照清單/還原 |
| `src/20_core/30_CoreOpsAndBackup.ts` | `src/core/ops-backup.ts` | 站台營運設定、唯讀模式與過期清理 |
| `src/20_core/35_CoreSheetSync.ts` | `src/core/sheet-sync.ts` | 試算表冪等鍵兩段式預覽與匯入 |
| `src/20_core/40_CoreExport.ts` | `src/core/export.ts` | 引入 `CORE_EXPORT_STRATEGIES`（`csv` / `json`）策略表 |
| `src/20_core/45_CoreAnalytics.ts` | `src/core/analytics.ts` | 輕量指標計數器與摘要 |
| `src/20_core/90_CoreRouter.ts` | `src/core/router.ts` | **Middleware Pipeline** + **宣告式 Action Registry** + **`coreDispatchRequest`** + **`createGasApp`** + **`exposeGasEntrypoints`** |
| （自 `base` 排程編排移入） | `src/core/scheduler.ts` | `coreInitOrVerifySystem`、`coreRunDailyMaintenanceJob`、`coreRunWeeklyBackupJob`（支援 `onDailyMaintenance`/`onWeeklyBackup` 鉤子） |
| （新增） | `src/core/index.ts` | 統一匯出 Tier 2 公開 API |

### 建置工具與頂層入口（`src/build/` & `src/`）
| 新檔案 | 職責 |
| :--- | :--- |
| `src/build/bundle.ts` | `buildGasBundle(options)`（封裝 `esbuild` + `esbuild-gas-plugin` + 複製 `appsscript.json`） |
| `src/build/verify-entry.ts` | `verifyGasBundle(bundlePath, requiredEntries)`（靜態檢查 5 大 GAS 頂層入口宣告） |
| `src/build/cli.ts` | `gas-core-build` CLI 執行入口 |
| `src/build/index.ts` | `gas-core/build` 子路徑匯出 |
| `src/index.ts` | `gas-core` 主套件匯出入口 |
| `src/standalone.ts` | 純核心獨立打包驗證入口（`npm run build:gas`） |

---

## 2. 下一階段寫 Code 的執行順序

- [x] **階段 1：套件與工具鏈設定**
  - 更新 `package.json`（改名為 `gas-core`、設定 `exports`、`bin`、`prepare`、`esbuild` + `esbuild-gas-plugin`、`vitest`、`npm run check`）、`tsconfig.json`（`strict: true`）、`tsconfig.build.json`、`.clasp.json.template`、`.claspignore`、`.gitignore`，並安裝依賴。
- [x] **階段 2：重構核心程式碼（`src/types/` → `src/base/` → `src/core/` → `src/build/` → `src/index.ts` & `src/standalone.ts`）**
  - 依上述對照表完整實作、加入 4 欄契約標頭、全面通過 `strict: true`，並已移除舊 `src/00_types/`、`src/10_base/`、`src/20_core/`。
- [x] **階段 3：升級靜態守衛與建置驗證**
  - 升級 `.agent/skills/gas-v8-guard/scripts/audit-gas-rules.js`（單向依賴、禁 Node 模組與全域物件、`Zero-GAS-IO-in-Core`、AI-First 命名、4 欄標頭檢查）。
  - 驗證 `npm run build:lib`（產出 `dist/lib/*.mjs` + `.d.ts`）與 `npm run build:gas`（產出 `dist/gas/Code.js` + 5 大 GAS 入口驗證通過）。
- [x] **階段 4：Vitest 測試遷移與補齊 + 最小下游範例**
  - 建立 `tests/helpers/gas-mock.ts`，完成 15 支測試檔（45 案例），含 `router-security.test.ts`、`services.test.ts`、`cli-decrypt.test.ts` 與 `build-bundle.test.ts`（含模擬 V8 載入 `Code.js` 實跑 `doGet`）。
  - 完成 `examples/minimal-app/` 下游接入範例，並移除舊測試載入器與 `.test.js`。
- [x] **階段 5：全套品質閘門通過**
  - 執行 5 關品質閘門 `npm run check`（`lint:gas` → `typecheck` → `test:unit` → `build:lib` → `build:gas`）與 ESM `import` 實測全綠通過。
