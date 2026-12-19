/**
 * @layer admin-shell
 * @responsibility GAS 內嵌模式通訊配接器（GasAdapter），透過 google.script.run 傳輸並強制純 JSON 序列化檢核
 * @sideEffects 呼叫全域 google.script.run
 * @invariants 送出前必檢核 payload 不含 Date、Function、Symbol 或循環參考；回應必經 normalizeApiResponse
 */

import { normalizeApiResponse } from '../../pipeline/normalizer';
import type { ApiClient, ApiRequest, ApiResponse } from '../../types';

interface GasScriptRunner {
  withSuccessHandler: (cb: (res: unknown) => void) => GasScriptRunner;
  withFailureHandler: (cb: (err: unknown) => void) => GasScriptRunner;
  [fnName: string]: unknown;
}

declare const google:
  | {
      script?: {
        run?: GasScriptRunner;
      };
    }
  | undefined;

/** 遞迴驗證物件是否為 google.script.run 可安全序列化之純 JSON 值（禁止 Date / Function / BigInt / 循環） */
export function assertPureJsonSerializable(value: unknown, seen = new WeakSet<object>()): void {
  if (value === null || value === undefined) return;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return;
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('GasAdapter 禁止傳遞 NaN 或 Infinity');
    }
    return;
  }
  if (t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new Error(`GasAdapter payload 不可包含 ${t} 型別`);
  }
  if (value instanceof Date) {
    throw new Error('GasAdapter payload 不可包含 Date 物件，請先轉為 ISO 8601 字串');
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      throw new Error('GasAdapter payload 偵測到循環參考');
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        assertPureJsonSerializable(item, seen);
      }
    } else {
      for (const v of Object.values(value as Record<string, unknown>)) {
        assertPureJsonSerializable(v, seen);
      }
    }
  }
}

export interface GasAdapterOptions {
  serverHandlerName?: string;
  runner?: GasScriptRunner;
}

/** 建立 GAS HtmlService 內嵌模式專用 ApiClient */
export function createGasAdapter(options?: GasAdapterOptions): ApiClient {
  const handlerName = options?.serverHandlerName || 'adminWebDispatch';

  return {
    invoke: <TReq = unknown, TRes = unknown>(request: ApiRequest<TReq>): Promise<ApiResponse<TRes>> => {
      try {
        assertPureJsonSerializable(request);
      } catch (err: unknown) {
        return Promise.resolve({
          ok: false,
          error: {
            code: 'INVALID_REQUEST',
            rawCode: 'GAS_NON_JSON_PAYLOAD',
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }

      const activeRunner =
        options?.runner || (typeof google !== 'undefined' ? google?.script?.run : undefined);
      if (!activeRunner) {
        return Promise.resolve({
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            rawCode: 'GAS_RUNNER_UNAVAILABLE',
            message: '目前環境不支援 google.script.run（請改用 HttpAdapter 或 MockAdapter）',
          },
        });
      }

      const plainJson = JSON.parse(JSON.stringify(request)) as ApiRequest<TReq>;
      return new Promise<ApiResponse<TRes>>((resolve) => {
        const chained = activeRunner
          .withSuccessHandler((rawRes: unknown) => {
            resolve(normalizeApiResponse<TRes>(rawRes));
          })
          .withFailureHandler((err: unknown) => {
            resolve({
              ok: false,
              error: {
                code: 'INTERNAL_ERROR',
                rawCode: 'GAS_RUN_FAILURE',
                message: err instanceof Error ? err.message : String(err),
              },
            });
          });

        const targetFn = chained[handlerName];
        if (typeof targetFn !== 'function') {
          resolve({
            ok: false,
            error: {
              code: 'INTERNAL_ERROR',
              rawCode: 'GAS_HANDLER_NOT_FOUND',
              message: `找不到 GAS 後端入口函式 (${handlerName})`,
            },
          });
          return;
        }
        (targetFn as (arg: unknown) => void)(plainJson);
      });
    },
  };
}
