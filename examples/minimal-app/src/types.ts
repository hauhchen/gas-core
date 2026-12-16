/**
 * @layer app
 * @responsibility 下游業務專案自訂資料模型與錯誤碼常數
 * @sideEffects 無
 * @invariants 所有業務錯誤碼皆以 ERR_APP_ 開頭，型別以 App* 命名
 */

export const APP_ERRORS = Object.freeze({
  ERR_APP_ORDER_INVALID_QTY: 'ERR_APP_ORDER_INVALID_QTY',
});

export interface AppOrderRecord {
  orderId: string;
  itemId: string;
  qty: number;
  createdBy: string;
  createdAt: string;
}

export interface AppOrderStore {
  items: AppOrderRecord[];
  updatedAt: string;
}
