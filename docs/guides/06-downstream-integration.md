# 06 — 下游業務專案接入 `gas-core` 指南（Git 依賴 ＋ ESM）

> **文件定位（下游獨立業務專案專用）**：本指南說明如何建立一個獨立的下游業務專案倉庫，透過 Git Tag 依賴接入 `gas-core` 核心套件，並使用標準 ES Module（`import` / `export`）與內建打包工具完成開發、測試、AI Code Review 與 GAS 部署。

---

## 1. 建立獨立業務專案與安裝 `gas-core`

在業務專案的 `package.json` 中透過 Git Tag 加入 `gas-core`（鎖定版本確保穩定）：

```json
{
  "name": "my-shop-backend",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "build": "gas-core-build --entry=src/index.ts --outDir=dist",
    "check": "npm run typecheck && npm run test && npm run build",
    "push": "npm run check && clasp push -f"
  },
  "dependencies": {
    "gas-core": "git+https://<your-git-host>/gas-core.git#v1.0.0"
  },
  "devDependencies": {
    "@google/clasp": "^2.4.2",
    "@types/google-apps-script": "^1.0.95",
    "typescript": "^5.7.2",
    "vitest": "^3.0.0"
  }
}
```

> 執行 `npm install` 時，npm 會自動執行 `gas-core` 的 `prepare` 腳本建置 ESM 與 `.d.ts`，並一併安裝打包所需的 `esbuild` 與 `esbuild-gas-plugin`。

---

## 2. 推薦的下游業務目錄結構

```text
my-shop-backend/
├── package.json
├── tsconfig.json             # strict: true, moduleResolution: "bundler"
├── .clasp.json               # { "scriptId": "...", "rootDir": "dist" }
├── docs/                     # 業務 Data Schema、Business Rules、API Contracts
├── src/
│   ├── appsscript.json       # GAS OAuth Scopes 與 Web App 設定
│   ├── index.ts              # 唯一組裝入口（≤ 25 行）
│   ├── types.ts              # 業務型別（App*）
│   ├── utils.ts              # 業務無狀態純函式工具（禁止 GAS I/O）
│   ├── actions/              # 宣告式業務 Action（app.<domain>.<verb>）
│   └── hooks/                # onBeforeValidate / onAfterWrite / onResolveUserRole
└── tests/
    └── actions.test.ts       # Vitest 單元與整合測試
```

---

## 3. 標準 ESM 組裝範例

### 定義宣告式業務 Action（`src/actions/order.ts`）
```ts
/**
 * @layer app
 * @responsibility 處理訂單建立與列表查詢 Action
 * @sideEffects SSOT 寫入（經由 coreMutateSsot）
 * @invariants 建立訂單必須為 EDITOR 以上且受唯讀模式與編輯鎖保護
 */
import {
  CORE_ERRORS,
  GasAppError,
  coreMutateSsot,
  coreReadSsot,
  type CoreActionDefinition,
} from 'gas-core';

export const appOrderActions: Record<string, CoreActionDefinition> = {
  'app.order.create': {
    minRole: 'EDITOR',
    isWriteAction: true,
    requiresActiveAccount: true,
    handler: (ctx, payload) => {
      if (!payload.itemId) {
        throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '缺少 itemId');
      }
      return coreMutateSsot(ctx, {
        zone: 'data',
        fileName: 'orders.json',
        payload,
      });
    },
  },
  'app.order.list': {
    minRole: 'MEMBER',
    isWriteAction: false,
    requiresActiveAccount: true,
    handler: (ctx) => coreReadSsot(ctx, 'member', 'orders-view.json') ?? [],
  },
};
```

### 組裝與掛載 GAS 入口（`src/index.ts`）
```ts
import { createGasApp, exposeGasEntrypoints } from 'gas-core';
import { appOrderActions } from './actions/order';
import { appHooks } from './hooks';

const app = createGasApp({
  actions: {
    ...appOrderActions,
  },
  hooks: appHooks,
});

exposeGasEntrypoints(app);
```

---

## 4. 打包、離線工具與升級核心版本

- **打包 GAS Bundle**：執行 `npm run build`（或直接 `npx gas-core-build`），將自動輸出 `dist/Code.js`、`dist/appsscript.json` 並驗證 5 大 GAS 頂層入口宣告。
- **離線工具（開箱即用）**：
  - 本機模擬伺服器：`npx gas-core-demo`
  - 離線備份解密：`npx gas-core-decrypt --in=./backup --key=<BASE64_KEY>`
- **升級 `gas-core` 核心版本**：
  1. 修改 `package.json` 中的 Git tag（例：`#v1.0.0` → `#v1.1.0`）。
  2. 執行 `npm install && npm run check`。
  3. 通過後依部署流程執行 `clasp push`。
