/**
 * @layer core
 * @responsibility Action Registry 命名空間防佔用組裝與 6 步安全 Middleware Pipeline 請求分派引擎
 * @sideEffects base/auth-token, base/auth-device-2fa, base/idempotency, base/logger, core/analytics 與目標 Action handler
 * @invariants 必依 resolveAction -> auth -> device2fa -> guard -> metrics -> customMiddlewares -> handler 執行；未預期例外隱藏堆疊回傳 ERR_CORE_INTERNAL_ERROR
 */

import { baseVerifyBoundDevice } from '../base/auth-device-2fa';
import { baseVerifyGoogleIdToken } from '../base/auth-token';
import {
  baseClaimIdempotencyKey,
  baseCompleteIdempotencyKey,
  baseReleaseIdempotencyKey,
} from '../base/idempotency';
import { baseLogError } from '../base/logger';
import type { BaseAuthContext, BaseVerifiedIdentity } from '../types/base';
import type {
  CoreActionDefinition,
  CoreApiRequest,
  CoreApiResponse,
  CoreHttpMethod,
  CoreLifecycleHooks,
  CoreMiddleware,
  CoreMiddlewareContext,
  CoreRequestContext,
  CoreSchemaMigrationSpec,
} from '../types/core';
import type { CoreContextBundleSpec } from '../types/schema';
import { GasAppError } from '../types/error';
import { coreIncrementSiteMetric } from './analytics';
import { coreAssertMinRole, coreResolveUserRoleAndStatus } from './authz';
import { coreCreateBuiltInActions } from './built-in-actions';
import { CORE_DEFAULTS, CORE_ERRORS, CORE_RESERVED_NAMESPACES, CORE_ROLE_LEVELS } from './config';
import { coreGetOpsSettings } from './ops-service';
import { coreNormalizeSitePath, coreParseErrorCodeAndMessage } from './utils';

/** 合併內建與下游 Action 註冊表，啟動期即攔截佔用核心 11 個保留命名空間之違規註冊 */
export function coreCreateActionRegistry(
  customActions?: Record<string, CoreActionDefinition>,
  hooks?: CoreLifecycleHooks,
  contextBundles?: ReadonlyArray<CoreContextBundleSpec>,
  migrations?: ReadonlyArray<CoreSchemaMigrationSpec>
): Readonly<Record<string, CoreActionDefinition>> {
  const registry: Record<string, CoreActionDefinition> = coreCreateBuiltInActions(hooks, contextBundles, migrations);

  if (customActions) {
    Object.keys(customActions).forEach((actionName) => {
      const cleanName = actionName.trim();
      const isReserved = CORE_RESERVED_NAMESPACES.some((prefix) => cleanName.startsWith(prefix));
      if (isReserved || Object.prototype.hasOwnProperty.call(registry, cleanName)) {
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
          `下游業務 Action 不可佔用核心保留命名空間 (${cleanName})`
        );
      }
      registry[cleanName] = customActions[actionName];
    });
  }

  return Object.freeze(registry);
}

/** 依序組合並執行 Middleware Pipeline（責任鏈模式） */
function runMiddlewareChain(
  middlewares: CoreMiddleware[],
  mCtx: CoreMiddlewareContext,
  terminal: () => unknown
): unknown {
  let cursor = -1;
  const invoke = (idx: number): unknown => {
    if (idx <= cursor) {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_INTERNAL_ERROR, 'Middleware 不可重複呼叫 next()');
    }
    cursor = idx;
    if (idx >= middlewares.length) {
      return terminal();
    }
    return middlewares[idx](mCtx, () => invoke(idx + 1));
  };
  return invoke(0);
}

/** 統一 6 步請求分派核心管線（Middleware Pipeline + 宣告式權限守衛 + 安全錯誤封裝） */
export function coreDispatchRequest(
  req: CoreApiRequest,
  registry: Readonly<Record<string, CoreActionDefinition>>,
  hooks?: CoreLifecycleHooks,
  customMiddlewares: CoreMiddleware[] = []
): CoreApiResponse {
  const requestId = String((req && req.requestId) || `req-${Date.now()}`);
  const sitePath = coreNormalizeSitePath(req && req.sitePath);
  const actionName = String((req && req.action) || '').trim();
  const lang = String((req && req.lang) || CORE_DEFAULTS.DEFAULT_LANG).trim();
  const httpMethod: CoreHttpMethod = req && req.httpMethod === 'GET' ? 'GET' : 'POST';
  const auth: BaseAuthContext = (req && req.auth) || {};
  const payload: Record<string, unknown> = (req && req.payload) || {};

  let readOnlyMode = false;

  const ctx: CoreRequestContext = {
    requestId,
    sitePath,
    lang,
    httpMethod,
    identity: null,
    role: 'GUEST',
    accountStatus: 'ACTIVE',
    readOnlyMode,
  };

  try {
    // 1. 解析 Action 並執行 GET 白名單守衛（先於讀取 Drive 設定與 AuthN 拒絕無效請求，節省配額）
    if (!actionName) {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, '缺少 action 參數');
    }
    const actionDef = registry[actionName];
    if (!actionDef || typeof actionDef.handler !== 'function') {
      throw new GasAppError(CORE_ERRORS.ERR_CORE_UNKNOWN_ACTION, `未知的 action (${actionName})`);
    }
    if (httpMethod === 'GET' && !actionDef.allowGet) {
      throw new GasAppError(
        CORE_ERRORS.ERR_CORE_METHOD_NOT_ALLOWED,
        `GET 方法僅允許呼叫白名單唯讀查詢，請改用 POST (${actionName})`
      );
    }

    const opsSettings = coreGetOpsSettings(sitePath);
    readOnlyMode = Boolean(opsSettings.readOnlyMode);
    ctx.readOnlyMode = readOnlyMode;

    // 2. AuthN + AuthZ Middleware
    const authMiddleware: CoreMiddleware = (mCtx, next) => {
      if (mCtx.auth.idToken) {
        const idRes = baseVerifyGoogleIdToken(mCtx.auth.idToken);
        if (!idRes.ok) {
          throw new GasAppError(idRes.code, idRes.message);
        }
        const verifiedIdentity: BaseVerifiedIdentity = {
          email: idRes.email,
          sub: idRes.sub || idRes.email,
          deviceId: mCtx.auth.deviceId || '',
        };
        mCtx.ctx.identity = verifiedIdentity;

        const access = coreResolveUserRoleAndStatus(mCtx.ctx.sitePath, idRes.email, hooks);
        mCtx.ctx.role = access.role;
        mCtx.ctx.accountStatus = access.status;
      }
      return next();
    };

    // 3. Device 2FA Middleware（EDITOR 以上強制核對，僅 4 個解鎖入口豁免防死鎖）
    const device2faMiddleware: CoreMiddleware = (mCtx, next) => {
      if (
        mCtx.ctx.identity &&
        CORE_ROLE_LEVELS[mCtx.ctx.role] >= CORE_ROLE_LEVELS.EDITOR &&
        !mCtx.actionDef.bypassDevice2fa
      ) {
        const devCheck = baseVerifyBoundDevice(
          mCtx.ctx.identity.email,
          mCtx.ctx.role,
          mCtx.auth.deviceId,
          mCtx.auth.deviceToken,
          mCtx.auth.stableFingerprintHash
        );
        if (!devCheck.ok) {
          throw new GasAppError(devCheck.code, devCheck.message);
        }
      }
      return next();
    };

    // 4. Declarative Guard Middleware（統一執行唯讀模式、minRole 與帳號狀態斷言）
    const guardMiddleware: CoreMiddleware = (mCtx, next) => {
      if (mCtx.actionDef.isWriteAction && mCtx.ctx.readOnlyMode) {
        throw new GasAppError(CORE_ERRORS.ERR_CORE_READ_ONLY_MODE, '系統目前處於唯讀維護模式，已暫停寫入操作');
      }
      const requireActive = mCtx.actionDef.requiresActiveAccount !== false;
      coreAssertMinRole(mCtx.ctx, mCtx.actionDef.minRole, requireActive);
      return next();
    };

    // 4.5. Optional Idempotency Middleware（僅對寫入型 Action 且帶 idempotencyKey 啟用，位於權限通過之後防未授權污染快取）
    const idempotencyMiddleware: CoreMiddleware = (mCtx, next) => {
      const rawKey = typeof mCtx.request.idempotencyKey === 'string' ? mCtx.request.idempotencyKey.trim() : '';
      if (!mCtx.actionDef.isWriteAction || !rawKey) {
        return next();
      }
      if (rawKey.length > 128) {
        throw new GasAppError(CORE_ERRORS.ERR_CORE_INVALID_REQUEST, 'idempotencyKey 長度不可超過 128 字元');
      }

      const actorKey = (mCtx.ctx.identity && mCtx.ctx.identity.email) || 'anon';
      const claim = baseClaimIdempotencyKey(
        CORE_DEFAULTS.ORG_NAMESPACE,
        mCtx.ctx.sitePath,
        mCtx.actionName,
        actorKey,
        rawKey
      );

      if (claim.status === 'IN_FLIGHT') {
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_IDEMPOTENCY_IN_FLIGHT,
          '相同 idempotencyKey 的請求正在處理中，請稍後重試'
        );
      }
      if (claim.status === 'COMPLETED') {
        if (claim.responseCached) {
          return claim.cachedResult;
        }
        throw new GasAppError(
          CORE_ERRORS.ERR_CORE_IDEMPOTENCY_CONFLICT,
          '相同 idempotencyKey 的寫入請求已完成（回應過大未快取），請勿重複提交'
        );
      }

      try {
        const output = next();
        baseCompleteIdempotencyKey(
          CORE_DEFAULTS.ORG_NAMESPACE,
          mCtx.ctx.sitePath,
          mCtx.actionName,
          actorKey,
          rawKey,
          output
        );
        return output;
      } catch (err: unknown) {
        baseReleaseIdempotencyKey(
          CORE_DEFAULTS.ORG_NAMESPACE,
          mCtx.ctx.sitePath,
          mCtx.actionName,
          actorKey,
          rawKey
        );
        throw err;
      }
    };

    // 5. Metrics Middleware
    const metricsMiddleware: CoreMiddleware = (mCtx, next) => {
      coreIncrementSiteMetric(mCtx.ctx.sitePath, 'api.requests', 1);
      return next();
    };

    const mCtx: CoreMiddlewareContext = {
      request: req,
      ctx,
      actionName,
      actionDef,
      auth,
      payload,
    };

    const chain: CoreMiddleware[] = [
      authMiddleware,
      device2faMiddleware,
      guardMiddleware,
      idempotencyMiddleware,
      metricsMiddleware,
      ...customMiddlewares,
    ];

    const resultData = runMiddlewareChain(chain, mCtx, () => actionDef.handler(ctx, payload, auth));

    return {
      ok: true,
      requestId,
      code: CORE_ERRORS.OK,
      message: 'OK',
      data: resultData !== undefined ? resultData : null,
      meta: {
        serverTime: new Date().toISOString(),
        role: ctx.role,
        readOnlyMode,
        version: CORE_DEFAULTS.VERSION,
      },
    };
  } catch (err: unknown) {
    const parsed = coreParseErrorCodeAndMessage(err, CORE_ERRORS.ERR_CORE_INTERNAL_ERROR);
    if (!parsed.isKnownErrCode) {
      baseLogError('非預期系統例外', err, {
        layer: 'core',
        requestId,
        sitePath,
        action: actionName,
      });
    }

    return {
      ok: false,
      requestId,
      code: parsed.code,
      message: parsed.isKnownErrCode
        ? parsed.message
        : `系統發生未預期錯誤，請攜帶 requestId (${requestId}) 聯繫管理員`,
      data: null,
      meta: {
        serverTime: new Date().toISOString(),
        role: ctx.role,
        readOnlyMode,
        version: CORE_DEFAULTS.VERSION,
      },
    };
  }
}
