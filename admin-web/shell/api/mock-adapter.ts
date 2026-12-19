/**
 * @layer admin-shell
 * @responsibility 本機無網開發與測試配接器（MockAdapter），完整實作 app.bootstrap / page.load / batch.commit 契約
 * @sideEffects 維護記憶體內模擬資料、頁面版本號與衝突模擬開關（零網路呼叫）
 * @invariants 支援 cachedVersion -> notModified、bypassCache、expectedVersion 樂觀鎖衝突與 invalidatedPages 回傳
 */

import { normalizeApiResponse } from '../../pipeline/normalizer';
import type {
  ApiClient,
  ApiRequest,
  ApiResponse,
  AppManifest,
  AuthContext,
  BatchCommitItemResult,
  BatchCommitRequest,
  BatchCommitResponse,
  BootstrapResponse,
  PageLoadRequest,
  PageLoadResponse,
  PageSchema,
} from '../../types';

export interface MockPageDataset {
  schema: PageSchema;
  rows: Array<Record<string, unknown>>;
  allowedActions?: string[];
  version?: number;
}

export interface MockAdapterOptions {
  auth: AuthContext;
  manifest: AppManifest;
  pages: Record<string, MockPageDataset>;
  dictionaries?: Record<string, Array<{ value: string; label: string }>>;
  invalidationMap?: Record<string, string[]>;
  readOnlyMode?: boolean;
}

export interface MockAdapterController extends ApiClient {
  setReadOnlyMode: (readOnly: boolean) => void;
  setAuth: (auth: Partial<AuthContext>) => void;
  getPageVersion: (pageId: string) => string;
  getCallCount: (action?: string) => number;
}

/** 建立可控制版本、唯讀與樂觀鎖衝突之本機 MockAdapter */
export function createMockAdapter(options: MockAdapterOptions): MockAdapterController {
  let currentAuth: AuthContext = { ...options.auth };
  let readOnlyMode = Boolean(options.readOnlyMode);
  const callCounts = new Map<string, number>();

  const store = new Map<
    string,
    {
      schema: PageSchema;
      rows: Array<Record<string, unknown>>;
      allowedActions: string[];
      versionNum: number;
    }
  >();

  for (const [pageId, ds] of Object.entries(options.pages)) {
    store.set(pageId, {
      schema: ds.schema,
      rows: ds.rows.map((r) => ({ ...r })),
      allowedActions: ds.allowedActions || ['create', 'edit', 'delete'],
      versionNum: ds.version ?? 1,
    });
  }

  function recordCall(action: string): void {
    callCounts.set(action, (callCounts.get(action) || 0) + 1);
  }

  function formatVersion(num: number): string {
    return `v${num}`;
  }

  return {
    setReadOnlyMode: (next) => {
      readOnlyMode = Boolean(next);
    },
    setAuth: (partial) => {
      currentAuth = { ...currentAuth, ...partial };
    },
    getPageVersion: (pageId) => {
      const entry = store.get(pageId);
      return entry ? formatVersion(entry.versionNum) : 'v0';
    },
    getCallCount: (action) => {
      if (!action) {
        let total = 0;
        callCounts.forEach((n) => {
          total += n;
        });
        return total;
      }
      return callCounts.get(action) || 0;
    },
    invoke: async <TReq = unknown, TRes = unknown>(request: ApiRequest<TReq>): Promise<ApiResponse<TRes>> => {
      recordCall(request.action);

      if (request.action === 'app.bootstrap') {
        const data: BootstrapResponse = {
          auth: { ...currentAuth },
          manifest: options.manifest,
          dictionaries: options.dictionaries || {},
          readOnlyMode,
        };
        return normalizeApiResponse<TRes>({
          ok: true,
          requestId: 'mock-bootstrap',
          data,
          meta: { version: 'v1', readOnlyMode },
        });
      }

      if (request.action === 'page.load') {
        const payload = (request.payload || {}) as unknown as PageLoadRequest;
        const entry = store.get(payload.pageId);
        if (!entry) {
          return normalizeApiResponse<TRes>({
            ok: false,
            error: { code: 'INVALID_REQUEST', message: `找不到頁面 (${payload.pageId})` },
          });
        }

        const verStr = formatVersion(entry.versionNum);
        if (!payload.bypassCache && payload.cachedVersion && payload.cachedVersion === verStr) {
          const notMod: PageLoadResponse = {
            pageId: payload.pageId,
            version: verStr,
            notModified: true,
          };
          return normalizeApiResponse<TRes>({
            ok: true,
            data: notMod,
            meta: { version: verStr, readOnlyMode, notModified: true },
          });
        }

        let filtered = entry.rows.map((r) => ({ ...r }));
        if (payload.params) {
          for (const [k, v] of Object.entries(payload.params)) {
            const kw = String(v || '').trim().toLowerCase();
            if (!kw) continue;
            filtered = filtered.filter((row) => String(row[k] ?? '').toLowerCase().includes(kw));
          }
        }

        const pageRes: PageLoadResponse = {
          pageId: payload.pageId,
          version: verStr,
          notModified: false,
          schema: entry.schema,
          rows: filtered,
          total: filtered.length,
          dictionaries: options.dictionaries || {},
          allowedActions: entry.allowedActions,
        };
        return normalizeApiResponse<TRes>({
          ok: true,
          data: pageRes,
          meta: { version: verStr, readOnlyMode, notModified: false },
        });
      }

      if (request.action === 'batch.commit') {
        if (readOnlyMode) {
          return normalizeApiResponse<TRes>({
            ok: false,
            meta: { readOnlyMode: true },
            error: { code: 'READ_ONLY', message: '系統處於唯讀維護模式，禁止提交變更' },
          });
        }

        const payload = (request.payload || { changes: [] }) as unknown as BatchCommitRequest;
        const results: BatchCommitItemResult[] = [];
        const invalidated = new Set<string>();

        for (const ch of payload.changes || []) {
          const entry = store.get(ch.pageId);
          if (!entry) {
            results.push({
              clientChangeId: ch.clientChangeId,
              ok: false,
              error: { code: 'INVALID_REQUEST', message: `未知頁面 (${ch.pageId})` },
            });
            continue;
          }

          const currentVer = formatVersion(entry.versionNum);
          if (ch.expectedVersion && ch.expectedVersion !== currentVer) {
            results.push({
              clientChangeId: ch.clientChangeId,
              ok: false,
              error: {
                code: 'LOCK_CONFLICT',
                rawCode: 'ERR_BASE_VERSION_CONFLICT',
                message: `版本衝突（預期 ${ch.expectedVersion}，目前為 ${currentVer}）`,
              },
            });
            continue;
          }

          const keyField = entry.schema.keyField;
          if (ch.op === 'create' && ch.data) {
            entry.rows.push({ ...ch.data });
          } else if (ch.op === 'update' && ch.data) {
            const idx = entry.rows.findIndex((r) => String(r[keyField]) === ch.recordKey);
            if (idx >= 0) {
              entry.rows[idx] = { ...entry.rows[idx], ...ch.data };
            } else {
              entry.rows.push({ ...ch.data });
            }
          } else if (ch.op === 'delete') {
            entry.rows = entry.rows.filter((r) => String(r[keyField]) !== ch.recordKey);
          }

          entry.versionNum += 1;
          const nextVer = formatVersion(entry.versionNum);
          results.push({ clientChangeId: ch.clientChangeId, ok: true, newVersion: nextVer });
          invalidated.add(ch.pageId);
          const linked = options.invalidationMap?.[ch.pageId] || [];
          linked.forEach((p) => invalidated.add(p));
        }

        const data: BatchCommitResponse = {
          results,
          invalidatedPages: Array.from(invalidated),
        };
        return normalizeApiResponse<TRes>({
          ok: true,
          data,
          meta: { readOnlyMode },
        });
      }

      return normalizeApiResponse<TRes>({
        ok: false,
        error: { code: 'INVALID_REQUEST', message: `MockAdapter 未支援 action (${request.action})` },
      });
    },
  };
}
