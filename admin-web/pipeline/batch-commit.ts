/**
 * @layer admin-pipeline
 * @responsibility 封裝本機 pendingChanges 批次提交管線（單批 ≤ 20 筆防逾時、冪等鍵、部分衝突留存草稿與快取失效聯動）
 * @sideEffects 透過注入之 ApiClient 送出 batch.commit，並更新 AdminStateStore（零 DOM、零直接 I/O）
 * @invariants 單批上限 20 筆；readOnlyMode 下禁止提交；遇 LOCK_CONFLICT 僅保留失敗草稿、清除成功項並失效受影響頁面
 */

import type { ApiClient, BatchCommitRequest, BatchCommitResponse, PendingChange } from '../types';
import { type ErrorDirective, resolveErrorDirective } from './error-handler';
import { normalizeApiResponse } from './normalizer';
import type { AdminStateStore } from './state-store';

export const MAX_BATCH_COMMIT_ITEMS = 20;

export interface CommitBatchOutcome {
  ok: boolean;
  succeededIds: string[];
  failedIds: string[];
  invalidatedPages: string[];
  directive: ErrorDirective;
}

/** 將未儲存草稿轉為 batch.commit 請求負載並驗證單批上限 */
export function buildBatchCommitRequest(
  changes: PendingChange[],
  maxItems = MAX_BATCH_COMMIT_ITEMS
): { ok: true; payload: BatchCommitRequest } | { ok: false; message: string } {
  if (changes.length === 0) {
    return { ok: false, message: '目前沒有待送出的變更' };
  }
  if (changes.length > maxItems) {
    return {
      ok: false,
      message: `單次批次提交上限為 ${maxItems} 筆（目前 ${changes.length} 筆），請分批送出以避開 GAS 執行上限`,
    };
  }
  return {
    ok: true,
    payload: {
      changes: changes.map((c) => ({
        clientChangeId: c.clientChangeId,
        pageId: c.pageId,
        op: c.op,
        recordKey: c.recordKey,
        expectedVersion: c.expectedVersion ?? null,
        data: c.data,
      })),
    },
  };
}

/** 執行批次提交完整管線：校驗 -> 送出（含 idempotencyKey）-> 正規化 -> 部分成功結算 -> 頁面快取失效 */
export async function commitPendingChanges(
  client: ApiClient,
  store: AdminStateStore,
  options?: { idempotencyKey?: string; maxItems?: number }
): Promise<CommitBatchOutcome> {
  if (store.isReadOnlyMode()) {
    const directive = resolveErrorDirective({
      ok: false,
      error: { code: 'READ_ONLY', message: '系統處於唯讀維護模式，已暫停提交變更' },
    });
    return { ok: false, succeededIds: [], failedIds: [], invalidatedPages: [], directive };
  }

  const pending = store.getPendingChanges();
  const built = buildBatchCommitRequest(pending, options?.maxItems ?? MAX_BATCH_COMMIT_ITEMS);
  if (!built.ok) {
    const directive = resolveErrorDirective({
      ok: false,
      error: { code: 'INVALID_REQUEST', message: built.message },
    });
    return { ok: false, succeededIds: [], failedIds: [], invalidatedPages: [], directive };
  }

  const auth = store.getAuth();
  const idemKey = options?.idempotencyKey || `batch-${Date.now()}-${pending.length}`;
  const rawRes = await client.invoke<BatchCommitRequest, BatchCommitResponse>({
    action: 'batch.commit',
    sitePath: auth.sitePath,
    lang: auth.lang,
    idempotencyKey: idemKey,
    payload: built.payload,
  });

  const normalized = normalizeApiResponse<BatchCommitResponse>(rawRes);
  if (normalized.meta?.readOnlyMode !== undefined) {
    store.setReadOnlyMode(normalized.meta.readOnlyMode);
  }

  if (!normalized.ok || !normalized.data) {
    const directive = resolveErrorDirective(normalized);
    return {
      ok: false,
      succeededIds: [],
      failedIds: pending.map((p) => p.clientChangeId),
      invalidatedPages: [],
      directive,
    };
  }

  const { results = [], invalidatedPages = [] } = normalized.data;
  const { succeededIds, failedIds } = store.applyBatchCommitResults(results);
  if (invalidatedPages.length > 0) {
    store.invalidatePages(invalidatedPages);
  }

  const allOk = failedIds.length === 0;
  const directive = allOk
    ? resolveErrorDirective({ ok: true })
    : resolveErrorDirective({
        ok: false,
        error: {
          code: 'LOCK_CONFLICT',
          message: `部分變更送出失敗（成功 ${succeededIds.length} 筆、保留衝突草稿 ${failedIds.length} 筆）`,
        },
      });

  return {
    ok: allOk,
    succeededIds,
    failedIds,
    invalidatedPages,
    directive,
  };
}
