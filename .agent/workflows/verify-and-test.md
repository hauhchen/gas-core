---
description: 執行 gas-core 單一品質閘門（lint:gas、typecheck、vitest、build:lib、build:gas 入口驗證）
---

1. 執行完整品質閘門：
// turbo
```bash
npm run check
```
2. 向使用者回報各項檢查、測試與建置結果（提醒：未經明確指示不執行 `npm run push` 或 `npm run deploy`）。
3. 若本次為重要架構或安全邏輯變更，建議接著執行 `/code-review` 進行第二層 AI 語意審查。
