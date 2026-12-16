---
name: gas-ssot-builder
description: 當使用者要求新增 SSOT 業務功能、建立資料模型、新增宣告式 API Action、實作資料寫入驗證鉤子或設定公開/會員視圖投影時自動觸發。
---

# SSOT 業務功能與宣告式 Action 建構器（gas-ssot-builder）

適用於使用 `gas-core` 套件建構業務功能的標準五步流程（契約驅動 ＋ 型別先行 ＋ 宣告式權限 ＋ 驗收測試）。

## 標準五步建構流程

### 第 1 步：確認業務規格與資料契約
1. 對齊該業務模組的 Data Schema、商業規則、API 負載契約與驗收標準（Given-When-Then）。
2. 確認新 Action 命名遵守 `app.<domain>.<verb>`（嚴禁佔用核心 10 個保留命名空間）。

### 第 2 步：型別先行（`src/types.ts`）
1. 定義標準 ESM `export interface` / `export type`：`App<Domain>Record`、`App<Action>Payload`、`App<Action>Result`（禁用 `enum`、`namespace` 與 `I` 前綴）。

### 第 3 步：純函式與商業邏輯抽離（`src/utils.ts`）
1. 若需要資料轉換、金額／配額計算或驗證規則，優先抽離為無 GAS I/O 副作用的純函式，方便 Vitest 單測與 AI Code Review。

### 第 4 步：註冊宣告式 Action 與強型別生命週期鉤子
1. 透過 `CoreActionDefinition` 明確宣告權限與性質：
   ```ts
   export const appActions: Record<string, CoreActionDefinition> = {
     'app.order.create': {
       minRole: 'EDITOR',
       isWriteAction: true,
       requiresActiveAccount: true,
       handler: (ctx, payload) => coreMutateSsot(ctx, ...),
     },
   };
   ```
2. 商業規則驗證放入 `hooks.onBeforeValidate`（失敗拋出 `new GasAppError('ERR_APP_...', ...)`），公開／會員視圖投影放入 `hooks.onAfterWrite`，動態角色覆寫放入 `hooks.onResolveUserRole`。
3. 於入口 `src/index.ts` 傳入 `createGasApp({ actions, hooks, middlewares })` 並呼叫 `exposeGasEntrypoints(app)`。

### 第 5 步：撰寫 Vitest 驗收測試並通過雙層審查
1. 撰寫單元與整合測試（涵蓋正常流、越權拒絶、唯讀模式拒絕與邊界輸入）。
2. 執行完整品質閘門與 AI Code Review：
   ```bash
   npm run check
   ```
   並視需要執行 `/code-review`。
