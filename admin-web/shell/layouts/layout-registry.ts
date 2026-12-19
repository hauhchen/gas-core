/**
 * @layer admin-shell
 * @responsibility Layout 骨架註冊表（LayoutRegistry），實作選用優先順序、安全降級 'sidebar' 與 0-API 切換生命週期
 * @sideEffects 呼叫 LayoutDefinition.init / destroy 並搬移既已渲染之內容節點（禁 .style.、禁 innerHTML）
 * @invariants 未知 layout 一律安全降級 'sidebar'；切換骨架不重抓資料，並輸出 data-layout="<id>"
 */

import type { LayoutContext, LayoutDefinition, LayoutHandle, LayoutId } from '../../types';

export interface LayoutRegistry {
  register: (def: LayoutDefinition) => void;
  resolve: (pageLayout?: LayoutId, defaultLayout?: LayoutId) => LayoutDefinition;
  mountOrSwitch: (
    ctx: LayoutContext,
    pageLayout?: LayoutId,
    defaultLayout?: LayoutId
  ) => { layoutId: LayoutId; handle: LayoutHandle; switched: boolean };
  getActiveLayoutId: () => LayoutId | null;
  destroyActive: () => void;
}

/** 建立支援 init/destroy 生命週期與安全降級之 LayoutRegistry */
export function createLayoutRegistry(initialLayouts: LayoutDefinition[] = []): LayoutRegistry {
  const map = new Map<string, LayoutDefinition>();
  for (const def of initialLayouts) {
    map.set(def.id, def);
  }

  let activeLayoutId: LayoutId | null = null;
  let activeHandle: LayoutHandle | null = null;

  function resolve(pageLayout?: LayoutId, defaultLayout?: LayoutId): LayoutDefinition {
    if (pageLayout && map.has(pageLayout)) {
      return map.get(pageLayout)!;
    }
    if (defaultLayout && map.has(defaultLayout)) {
      return map.get(defaultLayout)!;
    }
    const fallback = map.get('sidebar') || map.values().next().value;
    if (!fallback) {
      throw new Error('LayoutRegistry 尚未註冊任何 LayoutDefinition');
    }
    return fallback;
  }

  return {
    register: (def) => {
      map.set(def.id, def);
    },
    resolve,
    getActiveLayoutId: () => activeLayoutId,
    destroyActive: () => {
      activeHandle?.destroy?.();
      activeHandle = null;
      activeLayoutId = null;
    },
    mountOrSwitch: (ctx, pageLayout, defaultLayout) => {
      const targetDef = resolve(pageLayout, defaultLayout);
      if (activeLayoutId === targetDef.id && activeHandle) {
        return { layoutId: activeLayoutId, handle: activeHandle, switched: false };
      }

      // 保留舊 contentSlot 內既有節點，切換 Layout 時 0 次 API 重抓資料
      const preservedNodes: Node[] = activeHandle ? Array.from(activeHandle.contentSlot.childNodes) : [];
      activeHandle?.destroy?.();

      const nextHandle = targetDef.init(ctx);
      ctx.root.setAttribute('data-layout', targetDef.id);
      for (const node of preservedNodes) {
        nextHandle.contentSlot.appendChild(node);
      }

      activeLayoutId = targetDef.id;
      activeHandle = nextHandle;
      return { layoutId: targetDef.id, handle: nextHandle, switched: true };
    },
  };
}
