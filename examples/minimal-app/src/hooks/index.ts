/**
 * @layer app
 * @responsibility 下游業務生命週期鉤子（寫前商業驗證 onBeforeValidate 與寫後視圖投影 onAfterWrite）
 * @sideEffects 透過 baseWriteJson 將公開／會員唯讀視圖投影至 member/
 * @invariants 數量小於等於 0 之訂單必於寫入前被攔截拋出 ERR_APP_ORDER_INVALID_QTY
 */

import { GasAppError, baseWriteJson, type CoreLifecycleHooks } from 'gas-core';
import { APP_ERRORS, type AppOrderStore } from '../types';

export const appHooks: CoreLifecycleHooks = {
  onBeforeValidate: (_ctx, targetPath, payload) => {
    if (targetPath !== 'data/orders.json') {
      return;
    }
    const store = payload as AppOrderStore;
    const hasInvalid = (store.items || []).some((item) => !Number.isFinite(item.qty) || item.qty <= 0);
    if (hasInvalid) {
      throw new GasAppError(APP_ERRORS.ERR_APP_ORDER_INVALID_QTY, '訂單數量必須大於 0');
    }
  },
  onAfterWrite: (ctx, targetPath, writtenData) => {
    if (targetPath !== 'data/orders.json') {
      return;
    }
    const store = writtenData as AppOrderStore;
    baseWriteJson(
      'site',
      ctx.sitePath,
      'member',
      'orders-view.json',
      { items: store.items, updatedAt: store.updatedAt },
      null,
      ctx.identity ? ctx.identity.email : 'system-projection'
    );
  },
};
