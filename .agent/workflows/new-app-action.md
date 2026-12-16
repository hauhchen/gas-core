---
description: 新增一個符合 gas-core 宣告式權限契約與 AI-First 命名規範的 API Action
---

1. 展開並遵循 `.agent/skills/gas-ssot-builder/SKILL.md` 的五步標準建造流程。
2. 確認型別定義（Payload / Result / Record）與錯誤碼（`ERR_CORE_*` 或 `ERR_APP_*`）。
3. 撰寫宣告式 `CoreActionDefinition`（明確填寫 `minRole`、`isWriteAction`、`requiresActiveAccount`、`handler`）並註冊至 Action Registry（或下游 `createGasApp({ actions })`）。
4. 撰寫對應的 Vitest 單元與整合測試（涵蓋權限拒絕、唯讀模式與正常路徑）。
5. 執行完整品質閘門並視需要執行 `/code-review`：
// turbo
```bash
npm run check
```
