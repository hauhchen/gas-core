# 03 — 上下游同步與版本升級機制（Upgrade & Lifecycle）

> **文件定位**：說明上游 `gas-app` 核心更新時，下游實作專案如何零衝突升級，以及系統資料結構與加密金鑰的平滑演進機制。

---

## 1. 上下游 Git Rebase 零衝突升級流程
`gas-app` 在架構設計上已將「上游核心」與「下游業務」物理隔離。當上游發布新版本（修復 Bug 或新增核心治理能力）時，下游實作專案只需執行以下步驟即可安全升級：

### 升級前確認（一次性隔離檢查）
確保下游專案的所有客製化內容皆位於**下游專屬區**：
- 型別定義：`src/00_types/03_*.ts` 及之後（未修改 `00_Types.ts`）。
- 業務程式碼：`src/30_*` 及之後的目錄（未修改 `10_base/` 與 `20_core/`）。
- 專案規範與文件：`AGENTS.more.md` 與 `docs/custom/`（未修改 `AGENTS.md`、`docs/specs/` 與 `docs/guides/`）。
- AI 技能隔離：`.agent/skills/app-*`（未修改 `.agent/skills/gas-*`）。
- 倉庫角色設定：`.agent/repo-role.md` 維持 `REPO_ROLE: DOWNSTREAM_APP`。

### 標準升級指令
```bash
# 1. 取得上游最新變更
git fetch upstream

# 2. 將下游專案的客製化提交重播（Rebase）到上游最新 main 分支之上
git rebase upstream/main

# 3. 執行靜態規則掃描、型別檢查與雙層單元測試
npm run lint:gas && npm run typecheck && npm run test:unit

# 4. 確認無誤後，由人工下令推送至 GAS 雲端並建立新部署版本
npm run deploy
```

---

## 2. 系統內部四大平滑升級機制

### 機制 A：緊急插隊編號逃生門（檔案載入順序升級）
- 若上游或下游在某個資料夾（如 `src/20_core/`）的 `05_` ~ `90_` 之間需要插入新的前置模組，但相鄰編號之間已無空號（例如 `10_` 與 `11_` 之間），可直接使用**大寫 Base-36 字母插隊**（例如 `10A_CorePatch.ts`）。
- 依據 ASCII 排序規則，數字 `0-9` 永遠排在大寫字母 `A-Z` 之前，因此 `10A_` 必定在 `10_` 之後、`11_` 之前載入，完全無需大規模重新命名既有檔案。

### 機制 B：加密主金鑰無痛輪換（Crypto Key Rotation）
- 當管理員異動或例行資安輪換需要更換加密金鑰時，可呼叫 `baseRotateMasterKey_('v2')` 啟用新版本金鑰 `v2`。
- 系統會保留舊版 `v1` 金鑰於 `PropertiesService` 中：讀取舊版 `.enc.json`（信封標記 `kid: "v1"`）時自動用 `v1` 解密；寫入新資料時則自動改用 `v2` 加密，達成零停機平滑過渡。
- **離線還原多版本備份**：輪換金鑰後，備份壓縮包可能同時包含 `v1` 與 `v2` 密文；使用本機解密工具時請傳入完整金鑰環：`node scripts/decrypt-backup.js --in=./backup --out=./out --keys=v1:<B64_V1>,v2:<B64_V2>`（或 `--key-file=keys.json`）。

### 機制 C：SSOT 資料結構版本升級（`onBeforeValidate_` ＋ 樂觀鎖）
- 每個 SSOT JSON 檔案皆由 `baseWriteJson_` 自動維護 `lastUpdated` 時間戳記（樂觀鎖）與 `_vault/_history/` 寫前快照。
- 當下游業務資料結構需要升級（例如新增欄位或變更狀態機）時，只需在下游的 `onBeforeValidate_` 鉤子中加入向後相容的欄位補齊（Lazy Migration），舊資料在下次被讀取或寫入時即自動升級為新格式，且舊版仍留存在 `_history/` 供隨時回溯。

### 機制 D：跨 Google 帳號實例遷移（Pod Migration）
當單一 Google 帳號達到配額上限或需要移交給新組織管理時，可透過內建狀態機執行零遺失搬遷：
1. **舊端鎖定寫入**：呼叫 `baseSetTenantStatus_(orgType, tenantId, 'MIGRATED')`（或開啟 `READ_ONLY_MODE`），防止搬遷期間產生新異動。
2. **匯出完整備份**：執行 `runWeeklyBackupJob()` 取得包含 `public/`、`member/`、`data/` 與 `_vault/` 的最新壓縮包。
3. **新端還原與重加密**：在新的 Google 帳號部署 `gas-app`、設定 `GBASE:SYS:GOOGLE_CLIENT_ID` 與 `GBASE:SYS:BACKUP_EMAIL` 屬性並執行 `initOrVerifySystem()` 生成全新主金鑰；將備份資料匯入並以新金鑰重新加密 `_vault/` 檔案，最後將前端設定檔的 GAS Web App URL 切換至新端點即可。
