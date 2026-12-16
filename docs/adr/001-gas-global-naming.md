# ADR-001：GAS V8 全域無模組環境下的分層與命名規範

- **狀態**：**已取代（Superseded by [ADR-002](./002-esm-bundle-architecture.md)）**
- **原背景**：Google Apps Script (GAS) 雲端不支援模組系統，若直接以 `clasp push` 推送未打包的 `.ts` 檔案，所有檔案會依路徑 ASCII 順序合併載入至單一全域命名空間。
- **原決策（歷史紀錄）**：
  1. 採用 `00_types/` → `10_base/` → `20_core/` → `30_*+` 數字前綴分層控制載入順序。
  2. 嚴禁任何頂層 `import` / `export`、`enum` 與頂層副作用執行。
  3. 內部跨檔共用函式一律加尾隨底線 `_`，並以 `globalThis` 反射探測下游鉤子。
- **取代原因**：
  - 改採 `esbuild` + `esbuild-gas-plugin` 打包後，開發期即可回歸標準 TypeScript ES Modules（`import` / `export`），且本專案得以轉型為獨立核心套件 **`gas-core`**，供多個下游業務專案透過 Git 依賴直接引入，徹底消除跨倉 `git rebase` 與全域命名衝突成本。
  - 新開發一律遵守 [ADR-002](./002-esm-bundle-architecture.md) 與 [ADR-003](./003-ai-automated-code-review.md)。
