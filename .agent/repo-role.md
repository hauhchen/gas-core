# 倉庫角色宣告（Repo Role）

> **REPO_ROLE: GAS_CORE_PACKAGE**

- **`GAS_CORE_PACKAGE`（本倉庫）**：獨立核心模組套件 `gas-core`，負責維護：
  - `src/types/`（型別契約與 `GasAppError`）
  - `src/base/`（Tier 1 GAS / Drive 基礎底座）
  - `src/core/`（Tier 2 核心治理引擎）
  - `src/build/`（`esbuild` + `esbuild-gas-plugin` 共用打包與入口驗證工具）
  - `src/standalone.ts`（純核心獨立打包驗證入口）
  - `examples/minimal-app/`（下游業務專案接入範本）
  - `docs/` 與 `.agent/`（架構規格、ADR、AI-First 命名規範與 AI 自動化 Code Review 規則）

- **下游業務專案（獨立倉庫）**：透過 Git 依賴安裝 `gas-core`（`import ... from 'gas-core'`），於各自獨立倉庫內維護業務型別、宣告式 Actions、生命週期 Hooks 與客製規格文件，**無須 fork 本倉庫或執行 `git rebase`**。
