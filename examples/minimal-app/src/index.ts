/**
 * @layer app
 * @responsibility 下游業務專案唯一組裝入口（呼叫 createGasApp 與 exposeGasEntrypoints）
 * @sideEffects 掛載 GAS 5 大頂層入口至 global
 * @invariants 保持入口極薄，所有商業邏輯拆分至 actions/ 與 hooks/
 */

import { createGasApp, exposeGasEntrypoints } from 'gas-core';
import { appCreateOrderActions } from './actions/order';
import { appHooks } from './hooks';

const app = createGasApp({
  actions: {
    ...appCreateOrderActions(appHooks),
  },
  hooks: appHooks,
});

exposeGasEntrypoints(app);
