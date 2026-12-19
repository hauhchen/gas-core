---
name: handoff
description: 階段收工、準備切換對話或交接任務前觸發（亦支援 /handoff）。盤點本次異動、驗證交付狀態並整理精簡交接摘要。
---

# 階段收工與交接摘要（handoff）

## 執行步驟
1. 檢查當前分支與未提交變更（`git branch --show-current`、`git status -s`），確認所有修改與本次任務目標一致，未混入無關檔案。
2. 若本次開發踩到新的 GAS V8 限制、`esbuild-gas-plugin` 特性或架構邊界經驗，確認是否已補充至對應 `docs/specs/`、`docs/adr/` 或 `docs/guides/`。
3. 依本次異動類型執行對應驗收：
   - 修改程式碼（`src/`、`tests/`、`scripts/` 或 `package.json`）：執行 `npm run check`。
   - 修改文件或 `.agent/`：執行 `node .agent/skills/gas-v8-guard/scripts/audit-docs-sync.js`。
4. **完成判定**：向使用者輸出精簡交接摘要後收尾，必含三欄：
   - **已完成項目**（含關鍵檔案與分支狀態）
   - **驗證結果**（`npm run check` 或 `audit-docs-sync.js` 結論）
   - **待辦起點與待決事項**（下一個對話直接接手的第一步）
