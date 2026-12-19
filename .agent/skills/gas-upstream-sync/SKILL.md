---
name: gas-upstream-sync
description: 當準備發佈 gas-core 新版 Git Tag、檢核公開 ESM exports 相容性，或在下游業務專案升級 gas-core 版本時觸發（亦支援 /gas-upstream-sync）。不適用於日常功能開發與單純除錯。
---

# gas-core 版本發佈與下游升級助手（gas-upstream-sync）

`gas-core` 為獨立 ESM 核心套件，下游業務專案透過 Git Tag 依賴安裝與升級版本。

## 上游發佈檢核（於 `gas-core` 倉庫）
1. 確認無破壞性變更（Drive JSON 結構、加密信封、HTTP 信封與 28 個核心內建 Action 維持相容；若有破壞性變更須升主版本號並更新 `CHANGELOG`）。
2. 執行完整品質閘門（含 `build:lib` 與 `build:gas` 入口驗證）：
   ```bash
   npm run check
   ```
3. 執行 `/gas-code-review` 確認無 `P0` / `P1` 阻斷問題後，打上語意化 Git Tag（例如 `v1.0.0`、`v1.1.0`）。

## 下游升級步驟（於各獨立業務專案倉庫）
1. 更新 `package.json` 中的 `gas-core` Git tag（例如 `#v1.0.0` → `#v1.1.0`）。
2. 執行 `npm install`（npm 會自動執行 `gas-core` 的 `prepare` 腳本建置最新 ESM 與 `.d.ts`）。
3. 執行下游專案的 `npm run check`（型別檢查、測試、打包驗證），確認無誤後才依指示部署。

## 完成判定
- 上游發版：`npm run check` 通過、`/gas-code-review` 無 `P0`/`P1` 阻斷、`CHANGELOG.md` 與 Git Tag 對齊。
- 下游升級：`package.json` 版本更新完成、`npm install` 自動編譯成功且下游 `npm run check` 全數通過。
