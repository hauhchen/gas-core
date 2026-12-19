/**
 * @layer admin-shell
 * @responsibility 分離式靜態／PWA 模式通訊配接器（HttpAdapter），採 POST text/plain 避開 GAS CORS preflight
 * @sideEffects 透過 fetch() 呼叫 GAS Web App HTTP Endpoint
 * @invariants 禁加自訂 HTTP Header（憑證與 idempotencyKey 全放 JSON Body）；斷網統一轉標準碼 OFFLINE
 */

import { normalizeApiResponse } from '../../pipeline/normalizer';
import type { ApiClient, ApiRequest, ApiResponse } from '../../types';

export interface HttpAdapterCredentials {
  idToken?: string;
  deviceId?: string;
  deviceToken?: string;
  stableFingerprintHash?: string;
}

export interface HttpAdapterOptions {
  endpointUrl: string;
  sitePath?: string;
  lang?: string;
  getCredentials?: () => HttpAdapterCredentials;
  fetchImpl?: typeof fetch;
  isOnline?: () => boolean;
}

/** 建立分離式 Web / PWA 模式專用 ApiClient（POST text/plain;charset=utf-8） */
export function createHttpAdapter(options: HttpAdapterOptions): ApiClient {
  const fetchFn = options.fetchImpl || fetch;
  const checkOnline =
    options.isOnline ||
    (() => (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean' ? true : navigator.onLine));

  return {
    invoke: async <TReq = unknown, TRes = unknown>(request: ApiRequest<TReq>): Promise<ApiResponse<TRes>> => {
      if (!checkOnline()) {
        return {
          ok: false,
          error: {
            code: 'OFFLINE',
            rawCode: 'NETWORK_OFFLINE',
            message: '目前處於離線狀態，變更草稿已保留於本機',
          },
        };
      }

      const bodyObj = {
        requestId: `aw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sitePath: request.sitePath || options.sitePath || 'default',
        lang: request.lang || options.lang || 'zh-TW',
        action: request.action,
        ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
        ...(options.getCredentials ? { auth: options.getCredentials() } : {}),
        payload: request.payload ?? {},
      };

      try {
        const resp = await fetchFn(options.endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          redirect: 'follow',
          body: JSON.stringify(bodyObj),
        });
        const rawText = await resp.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return {
            ok: false,
            error: {
              code: 'INTERNAL_ERROR',
              rawCode: `HTTP_${resp.status}_NON_JSON`,
              message: `後端回傳非 JSON 內容 (HTTP ${resp.status})`,
            },
          };
        }
        return normalizeApiResponse<TRes>(parsed);
      } catch (err: unknown) {
        return {
          ok: false,
          error: {
            code: 'OFFLINE',
            rawCode: 'FETCH_NETWORK_ERROR',
            message: err instanceof Error ? err.message : '網路連線失敗，草稿已保留於本機',
          },
        };
      }
    },
  };
}
