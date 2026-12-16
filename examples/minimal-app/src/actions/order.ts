/**
 * @layer app
 * @responsibility 下游業務範例：訂單建立與查詢宣告式 Action（app.order.*）
 * @sideEffects 透過 coreMutateSsot / coreReadSsot 讀寫 Drive SSOT
 * @invariants 寫入必宣告 isWriteAction=true 與 minRole=EDITOR，不得佔用核心保留命名空間
 */

import {
  CORE_ERRORS,
  GasAppError,
  coreMutateSsot,
  coreReadSsot,
  type CoreActionDefinition,
  type CoreLifecycleHooks,
} from 'gas-core';
import type { AppOrderRecord, AppOrderStore } from '../types';

export function appCreateOrderActions(hooks: CoreLifecycleHooks): Record<string, CoreActionDefinition> {
  return {
    'app.order.list': {
      minRole: 'MEMBER',
      isWriteAction: false,
      handler: (ctx) => {
        const view = coreReadSsot<AppOrderStore>(ctx, 'member', 'orders-view.json');
        return view ? view.items : [];
      },
    },
    'app.order.create': {
      minRole: 'EDITOR',
      isWriteAction: true,
      handler: (ctx, payload) => {
        const itemId = String(payload.itemId || '').trim();
        const qty = Number(payload.qty || 0);
        if (!itemId) {
          throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '缺少 itemId');
        }

        const existing = coreReadSsot<AppOrderStore>(ctx, 'data', 'orders.json') || {
          items: [],
          updatedAt: new Date().toISOString(),
        };
        const nowIso = new Date().toISOString();
        const newOrder: AppOrderRecord = {
          orderId: `ORD-${Date.now()}`,
          itemId,
          qty,
          createdBy: ctx.identity ? ctx.identity.email : 'editor',
          createdAt: nowIso,
        };
        const nextStore: AppOrderStore = {
          items: existing.items.concat([newOrder]),
          updatedAt: nowIso,
        };

        return coreMutateSsot(
          ctx,
          {
            zone: 'data',
            fileName: 'orders.json',
            payload: nextStore,
            expectedLastUpdated: (payload.expectedLastUpdated as string | null | undefined) ?? null,
          },
          hooks
        );
      },
    },
  };
}
