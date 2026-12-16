# examples/minimal-app — 下游業務專案最小接入範本

本目錄為下游業務專案使用 `gas-core` 核心套件的標準骨架說明（程式碼將於下一階段依規格實作）。

## 目錄規劃

```text
minimal-app/
├── package.json              # 透過 Git 依賴引入 gas-core
├── tsconfig.json             # 啟用 strict: true 與 bundler moduleResolution
├── .clasp.json.template      # rootDir 指向 dist/
└── src/
    ├── appsscript.json       # GAS OAuth Scopes 與 Web App 設定
    ├── index.ts              # 呼叫 createGasApp() 與 exposeGasEntrypoints()
    ├── types.ts              # 業務專屬型別定義（App*）
    ├── actions/              # 宣告式業務 Action（CoreActionDefinition）
    └── hooks/                # 生命週期鉤子（onBeforeValidate / onAfterWrite / onResolveUserRole）
```

## 預計接入方式（規格預覽）

1. 在下游專案 `package.json` 透過 Git 加入 `gas-core`：
   ```json
   {
     "dependencies": {
       "gas-core": "git+https://github.com/hauhchen/gas-core.git#v1.0.0"
     }
   }
   ```
2. 在 `src/index.ts` 使用標準 ESM `import` 組裝應用：
   - `import { createGasApp, exposeGasEntrypoints } from 'gas-core';`
3. 使用 `gas-core` 內建打包工具建置 GAS bundle：
   - `npx gas-core-build` 或在建置腳本呼叫 `import { buildGasBundle } from 'gas-core/build';`
4. 使用 `clasp push` 推送 `dist/` 產物至 Google Apps Script 雲端。

完整接入指南請參閱 [06-downstream-integration.md](../../docs/guides/06-downstream-integration.md)。
