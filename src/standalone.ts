/**
 * @layer core
 * @responsibility gas-core 純核心獨立打包驗證入口（供 npm run build:gas 驗證 GAS V8 相容性與 5 大入口宣告）
 * @sideEffects 掛載 GAS 5 大頂層入口至 global
 * @invariants 不含任何特定業務邏輯，僅以預設核心組態建立實例並掛載標準入口
 */

import { createGasApp, exposeGasEntrypoints } from './core';

const app = createGasApp();
exposeGasEntrypoints(app);
