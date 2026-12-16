## 變更摘要
<!-- 簡要說明本次 PR 解決的問題或新增的功能 -->

## 變更類型
- [ ] `feat`: 新功能或新原語
- [ ] `fix`: 修復 Bug 或安全漏洞
- [ ] `refactor`: 架構重構（不改變外部契約）
- [ ] `docs`: 文件、規格或 ADR 更新
- [ ] `chore`: 建置、CI 或工具鏈調整

---

## 第一層：確定性品質閘門（必勾）
- [ ] `npm run lint:gas` 通過（單向依賴、禁 Node 模組、`Zero-GAS-IO-in-Core`、AI-First 命名、4 欄契約標頭）
- [ ] `npm run typecheck` 通過（`strict: true`）
- [ ] `npm run test:unit` 通過（Vitest 全綠，並補齊對應單元／邊界測試）

## 第二層：AI / 人工語意檢核（對照 `gas-code-review` 五大象限）
- [ ] **Security / RBAC**：新增或修改之 Action 皆正確宣告 `minRole`、`isWriteAction`、`allowGet`、`bypassDevice2fa`；無憑證／個資洩漏至日誌
- [ ] **Concurrency**：寫入操作遵守編輯鎖與樂觀鎖不變量；無前端可繞過鎖之參數
- [ ] **GAS Runtime**：無迴圈內 N+1 RPC、無頂層副作用、快取符合 50KB 上限
- [ ] **Compatibility**：未破壞 Drive JSON 結構、`GAS-HMAC-CTR-SHA256` 加密互通與 HTTP `CoreApiRequest`/`CoreApiResponse` 契約
- [ ] **Invariants & Docs**：異動檔案頂部 `@invariants` 與對應 `docs/specs/` 文件已同步更新
