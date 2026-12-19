# 02B — Tier 1 基礎底座設計邏輯與無環架構（`src/base/` Design）

> **文件角色（設計與 DAG SSOT）**：本檔專責記錄 `src/base/` 的切分鐵則、22 檔無環 DAG、Runtime vs Audit Log 分流、WAL＋Sheet 冷熱歸檔與資安設計脈絡；公開原語完整清單請查 [02-base-primitives.md](./02-base-primitives.md)。

---

## 1. `base` 層定位：純粹無編排的 GAS 基礎設施積木

`src/base/` 封裝所有與 Google Apps Script (GAS V8) 與 Google Drive 互動的底層原子操作，使上層 **`src/core/` 達成 `Zero-GAS-IO-in-Core` 不變量**（不直接呼叫 `DriveApp`、`CacheService`、`PropertiesService`、`LockService`、`SpreadsheetApp`、`MailApp`、`UrlFetchApp`、`ScriptApp`；僅 `app-factory.ts` HTTP 邊界使用 `ContentService`）。

### 兩條黃金切分鐵則
1. **資料層 vs 治理層**：不依賴 `CoreRequestContext`（RBAC 角色、帳號狀態、唯讀模式）與業務 `Hooks` 的資料存取、JSON 轉換、限流、指標與讀表，一律歸 `base`。
2. **純原語 vs 排程編排**：`base` 僅提供 `ScriptApp` 冪等註冊原語與單一原子維運動作（不寫死任何上層排程函式名、不含跨層回呼）；每日／每週排程流程編排與業務排程鉤子全部歸 `src/core/scheduler.ts`。

---

## 2. 嚴格無環依賴拓撲（22 支模組檔：21 支純原語 ＋ `index.ts`、零循環、零跨層回呼）

```text
第 0 層：src/types/error.ts & src/types/base.ts
          ▲
第 1 層：config.ts                      json-utils.ts（純函式零 I/O）
          ▲                                 ▲
第 2 層：logger.ts  crypto.ts  alert.ts  drive-fs.ts  rate-limit.ts  sheet-io.ts  trigger-ops.ts
          ▲           ▲          ▲          ▲              ▲
第 3 層：history-snapshot.ts  idempotency.ts  audit-buffer.ts（Hot Path：64KB 輪轉小檔）
          ▲                                      ▲
第 4 層：storage.ts（CRUD＋軟刪除）           audit-archive.ts（Cold Path：批次歸檔＋死信隔離）
          ▲                                      ▲
第 5 層：lock.ts  metrics.ts（90 天統計）  auth-token.ts  auth-device-2fa.ts  backup.ts  system-health.ts  ops-tools.ts
          ▲
       index.ts（統一匯出 gas-core/base）
```

---

## 3. 兩類 Log 職責徹底分流

| 類型 | 所屬模組 | 儲存去向 | 用途與不變量 |
| :--- | :--- | :--- | :--- |
| **Runtime / Error Log**（系統運行日誌） | `src/base/logger.ts` | GAS Cloud Logging (`Logger` / `console`) | 供開發者／維運除錯追蹤 `requestId` 與錯誤碼；零 Drive 寫入；**遞迴自動遮罩 `token`/`password`/`secret`/`otp`/`recovery` 等敏感鍵名為 `[REDACTED]`**。 |
| **Audit Log**（業務稽核日誌） | `audit-buffer.ts` ＋ `audit-archive.ts` | 熱：`_vault/_audit-pending/` 64KB 小檔<br>冷：`_vault/audit-log-YYYY` Google Sheet | 供管理者查帳與合規追蹤；即時寫入零 Sheet 冷啟動，排程批次 `setValues()` 歸檔至按月分頁，透過 `baseReadAuditLogs` 提供冷熱合併即時查詢。 |

---

## 4. 雙階段稽核日誌架構（WAL ＋ Batch Compaction）

```text
[即時 API 寫 Log — Hot Path]
  └─ baseAppendAuditLog() → _vault/_audit-pending/audit-pending-YYYYMMDD-HH-001.jsonl
     • 單檔上限 64KB（滿檔自動開 -002.jsonl），全程零 SpreadsheetApp 呼叫
     • 鎖忙極端情境自動優雅降級為獨立微檔 audit-overflow-<ts>-<uuid>.jsonl（零阻塞、零遺失）

[離峰排程由 core/scheduler.ts 觸發 — Cold Path]
  └─ baseFlushAuditLogsToSheet()
     1. 兩段式封口（pending → flushing）：短 ScriptLock 內改名為 *.flushing.jsonl
     2. 逐檔解析 JSONL → 按年月分組 → 所有欄位經 baseSanitizeSheetCell() 消毒防公式注入
     3. 單次 sheet.getRange(startRow, 1, rows.length, 8).setValues(rows) 批次寫入
        • 按年試算表：_vault/audit-log-YYYY（ID 快取 6 小時）
        • 按月分頁：YYYY-MM（首列凍結 8 欄表頭；逾 50,000 列自動切 YYYY-MM-p2）
     4. 確認寫入成功後立即移至垃圾桶（內建 4 分鐘軟上限，永不撞 GAS 6 分鐘硬逾時）
     5. 壞檔與毀損行隔離：單檔連續失敗達 3 次或整檔無有效列時移入 `_vault/_audit-deadletter/`；部分毀損行亦另存留證並回報 `malformedLines` / `deadLetteredFiles`

[統一即時查詢 — Tiered Read-Through Facade]
  └─ baseReadAuditLogs(limit)
     • 先讀 _audit-pending/ 未歸檔熱小檔 ＋ 不足筆數自當月 Sheet 最末列補齊，依 eventId 去重倒序回傳
```

---

## 5. 核心資安、配額與設計模式總整理

- **密碼學（`crypto.ts`）**：Split-Storage（密文存 Drive、主金鑰存 `ScriptProperties` 根目錄命名空間隔離）、`GAS-HMAC-CTR-SHA256` ＋ Encrypt-then-MAC ＋ 常數時間比對（100% 互通 `scripts/decrypt-backup.js`）＋ `kid` 金鑰版本輪換。
- **驗證與分級 2FA（`auth-token.ts`、`auth-device-2fa.ts`）**：缺 `GOOGLE_CLIENT_ID` 採 Fail-Closed 拒登；`EDITOR` 6 碼 OTP（維持剩餘 TTL、錯 3 次作廢）；`ADMIN`/`OWNER` 12 碼救援碼（每小時限誤 5 次觸發告警）；每帳號最新 3 台設備（90 天效期＋環境指紋核對）。
- **共用限流與指標（`rate-limit.ts`、`metrics.ts`）**：收斂全系統 4 處時間桶限流（OTP 冷卻／日限、救援碼、300 次/小時寫入熔斷、來賓通行碼），並將 90 天統計緩衝獨立為純原語。
- **三層快取與避雷**：根目錄記憶體快取、資料夾 ID 6 小時快取、`public/` 50KB 上限 ＋ 300～600s 抖動 TTL ＋ 60s 負快取；`backup.ts` 偵測 Google Sheet MIME Type 自動跳過原生 `getBlob()` 轉 PDF 雷區，同時納入 `_audit-pending/` 未歸檔小檔。
- **導入的輕量設計模式**：WAL＋Batch Compaction、File-State Machine（兩段式封口）、Tiered Read-Through Facade、Strategy（`BASE_ZONE_POLICIES`、`BaseAuditArchiveSink`、`BaseRateLimitWindow`）、Graceful Degradation。
