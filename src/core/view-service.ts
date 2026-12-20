/**
 * @layer core
 * @responsibility 公開視圖、會員視圖（含 personalScoped 本人資料隔離）與時效性 8 碼來賓通行碼服務
 * @sideEffects base/storage, base/crypto, base/rate-limit
 * @invariants 來賓通行碼兌換必經 rate-limit 限制每小時錯誤 10 次；通行碼雜湊比對必用常數時間比對；零直接 GAS API 呼叫
 */

import { BASE_DEFAULTS } from '../base/config';
import { baseGenerateUuid, baseHashSha256Hex, baseIsConstantTimeEqualStr } from '../base/crypto';
import { baseAssertSafeFileName } from '../base/json-utils';
import { baseCheckRateLimit, baseIncrementRateCounter } from '../base/rate-limit';
import { baseReadJson, baseWriteJson } from '../base/storage';
import type {
  CoreGuestPassCreateResult,
  CoreGuestPassRecord,
  CoreGuestPassRedeemResult,
  CoreRequestContext,
  CoreSchemaMigrationSpec,
} from '../types/core';
import { GasAppError } from '../types/error';
import { coreAssertAccountActive, coreAssertMinRole } from './authz';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';
import { coreReadSsot } from './json-engine';

/** 查詢公開視圖（免登入可讀，支援記憶體內惰性遷移） */
export function coreGetPublicView(
  ctx: CoreRequestContext,
  fileName: string,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): unknown {
  const safeName = baseAssertSafeFileName(fileName);
  const data = coreReadSsot(ctx, 'public', safeName, migrationRegistry);
  if (data === null) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_NOT_FOUND, `找不到公開視圖 (${safeName})`);
  }
  return data;
}

/** 查詢會員專屬視圖（需 MEMBER 且帳號 ACTIVE；支援 personalScoped 本人資料隔離與惰性遷移） */
export function coreGetMemberView(
  ctx: CoreRequestContext,
  fileName: string,
  personalScoped = false,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): unknown {
  coreAssertMinRole(ctx, 'MEMBER');
  coreAssertAccountActive(ctx);

  const safeName = baseAssertSafeFileName(fileName);
  const raw = coreReadSsot<unknown>(ctx, 'member', safeName, migrationRegistry);
  if (raw === null) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_NOT_FOUND, `找不到會員視圖 (${safeName})`);
  }

  if (personalScoped) {
    if (!ctx.identity) {
      return null;
    }
    const myEmail = ctx.identity.email.toLowerCase().trim();
    if (Array.isArray(raw)) {
      return raw.filter((row) => {
        if (!row || typeof row !== 'object') {
          return false;
        }
        const record = row as Record<string, unknown>;
        return String(record.email || record.ownerEmail || '').toLowerCase().trim() === myEmail;
      });
    }
    if (raw && typeof raw === 'object' && 'byEmail' in raw) {
      const byEmail = (raw as { byEmail?: unknown }).byEmail;
      if (byEmail && typeof byEmail === 'object') {
        return (byEmail as Record<string, unknown>)[myEmail] ?? null;
      }
    }
    // Fail-Closed：personalScoped 僅支援陣列或 byEmail 映射格式，其餘結構絕不回傳整份未過濾視圖
    return null;
  }

  return raw;
}

/** 管理者產生時效性 8 碼來賓通行碼（供未登入訪客解鎖指定活動手冊） */
export function coreCreateGuestPass(
  ctx: CoreRequestContext,
  opts: { targetFile: string; label?: string; ttlHours?: number }
): CoreGuestPassCreateResult {
  if (ctx.readOnlyMode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，無法建立通行碼');
  }
  coreAssertMinRole(ctx, 'ADMIN');

  const safeTarget = baseAssertSafeFileName(opts.targetFile);
  const ttlHours = Math.max(1, Math.min(720, Number(opts.ttlHours || 24)));
  const rawCode = baseHashSha256Hex(`${baseGenerateUuid()}:${Date.now()}`).slice(0, 8).toUpperCase();
  const passId = `GP-${baseGenerateUuid().slice(0, 8)}`;
  const expiresAt = new Date(Date.now() + ttlHours * 3600000).toISOString();

  const existingRes = baseReadJson<{ passes: CoreGuestPassRecord[] }>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.GUEST_PASSES_FILE
  );
  const nowIso = new Date().toISOString();
  const activePasses = (existingRes.ok && existingRes.data ? existingRes.data.passes : []).filter(
    (p) => p.expiresAt > nowIso
  );

  activePasses.push({
    passId,
    codeHash: baseHashSha256Hex(rawCode),
    targetFile: safeTarget,
    label: String(opts.label || safeTarget).slice(0, 80),
    expiresAt,
    createdBy: ctx.identity ? ctx.identity.email : 'admin',
    createdAt: nowIso,
  });

  const writeRes = baseWriteJson(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.GUEST_PASSES_FILE,
    { passes: activePasses },
    existingRes.lastUpdated,
    ctx.identity ? ctx.identity.email : 'admin'
  );
  if (!writeRes.ok) {
    throw new GasAppError(writeRes.code, writeRes.message);
  }

  return { passId, passCode: rawCode, targetFile: safeTarget, expiresAt };
}

/** 訪客憑通行碼解鎖指定受保護文件（透過共用 rate-limit 防暴力猜解，每小時限誤 10 次；支援惰性遷移） */
export function coreRedeemGuestPass(
  ctx: CoreRequestContext,
  passCode: string,
  migrationRegistry?: Readonly<Record<string, CoreSchemaMigrationSpec>>
): CoreGuestPassRedeemResult {
  const cleanCode = String(passCode || '').trim().toUpperCase();
  if (!cleanCode) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_GUEST_PASS_INVALID, '請輸入來賓通行碼');
  }

  const rateActor = (ctx.identity && ctx.identity.email) || (ctx.identity && ctx.identity.deviceId) || 'anon';
  const rateOpts = {
    scope: 'guest_pass_fail',
    orgType: CORE_DEFAULTS.ORG_NAMESPACE,
    tenantId: ctx.sitePath,
    actorKey: rateActor,
    window: 'hour' as const,
    maxCount: BASE_DEFAULTS.GUEST_PASS_MAX_ATTEMPTS_PER_HOUR,
  };

  if (!baseCheckRateLimit(rateOpts).allowed) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_RATE_LIMIT, '通行碼嘗試錯誤次數過多，請稍後再試');
  }

  const storeRes = baseReadJson<{ passes: CoreGuestPassRecord[] }>(
    CORE_DEFAULTS.ORG_NAMESPACE,
    ctx.sitePath,
    '_vault',
    CORE_DEFAULTS.GUEST_PASSES_FILE
  );
  const passes = storeRes.ok && storeRes.data ? storeRes.data.passes : [];
  const codeHash = baseHashSha256Hex(cleanCode);
  const nowIso = new Date().toISOString();

  const matched = passes.find(
    (p) => baseIsConstantTimeEqualStr(p.codeHash, codeHash) && p.expiresAt > nowIso
  );

  if (!matched) {
    baseIncrementRateCounter(rateOpts);
    throw new GasAppError(CORE_ERRORS.ERR_CORE_GUEST_PASS_INVALID, '通行碼無效或已過期');
  }

  const memberContent = coreReadSsot(ctx, 'member', matched.targetFile, migrationRegistry);
  const content =
    memberContent !== null ? memberContent : coreReadSsot(ctx, 'public', matched.targetFile, migrationRegistry);
  if (content === null) {
    throw new GasAppError(CORE_ERRORS.ERR_CORE_NOT_FOUND, '通行碼對應的目標文件不存在');
  }

  return {
    passId: matched.passId,
    label: matched.label,
    expiresAt: matched.expiresAt,
    content,
  };
}
