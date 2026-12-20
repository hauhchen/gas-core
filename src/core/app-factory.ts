/**
 * @layer core
 * @responsibility Facade + Factory 組裝入口：createGasApp（多實例無單例污染）與 exposeGasEntrypoints（掛載 GAS 5 大入口）
 * @sideEffects ContentService（HTTP 回應封裝）, global（掛載 GAS 頂層入口供 esbuild-gas-plugin 生成宣告）
 * @invariants 每個 createGasApp 回傳獨立實例；exposeGasEntrypoints 必完整掛載 5 大 GAS 頂層入口函式
 */

import type { GasAppConfig, GasAppInstance } from '../types/app';
import type { CoreApiRequest, CoreApiResponse } from '../types/core';
import { CORE_DEFAULTS, CORE_ERRORS } from './config';
import { coreCreateActionRegistry, coreDispatchRequest } from './router';
import {
  coreInitOrVerifySystem,
  coreRunDailyMaintenanceJob,
  coreRunWeeklyBackupJob,
} from './scheduler';

/** 建立標準 GAS JSON HTTP TextOutput */
function buildJsonTextOutput(payload: CoreApiResponse): GoogleAppsScript.Content.TextOutput {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

/** Facade + Factory：組裝獨立的 gas-core 應用實例（含 34 個內建 Action、下游擴充、Hooks、Context Bundles、Schema Migrations 與 Middlewares） */
export function createGasApp(config: GasAppConfig = {}): GasAppInstance {
  const hooks = config.hooks || {};
  const customMiddlewares = config.middlewares || [];
  const actionRegistry = coreCreateActionRegistry(config.actions, hooks, config.contextBundles, config.migrations);

  const dispatch = (req: CoreApiRequest): CoreApiResponse =>
    coreDispatchRequest(req, actionRegistry, hooks, customMiddlewares);

  const doGet = (e: GoogleAppsScript.Events.DoGet): GoogleAppsScript.Content.TextOutput => {
    const params = (e && e.parameter) || {};
    const req: CoreApiRequest = {
      requestId: params.requestId || `get-${Date.now()}`,
      sitePath: params.sitePath || CORE_DEFAULTS.DEFAULT_SITE_PATH,
      action: params.action || 'system.health',
      lang: params.lang || CORE_DEFAULTS.DEFAULT_LANG,
      httpMethod: 'GET',
      payload: params,
    };
    return buildJsonTextOutput(dispatch(req));
  };

  const doPost = (e: GoogleAppsScript.Events.DoPost): GoogleAppsScript.Content.TextOutput => {
    let req: CoreApiRequest;
    try {
      const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('請求主體必須為 JSON 物件');
      }
      req = parsed as CoreApiRequest;
      req.httpMethod = 'POST';
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const badReqResp: CoreApiResponse = {
        ok: false,
        requestId: `invalid-json-${Date.now()}`,
        code: CORE_ERRORS.ERR_CORE_INVALID_REQUEST,
        message: `無效的 JSON 請求格式: ${errMsg}`,
        data: null,
        meta: {
          serverTime: new Date().toISOString(),
          role: 'GUEST',
          readOnlyMode: false,
          version: CORE_DEFAULTS.VERSION,
        },
      };
      return buildJsonTextOutput(badReqResp);
    }

    return buildJsonTextOutput(dispatch(req));
  };

  return {
    actionRegistry,
    hooks,
    dispatch,
    doGet,
    doPost,
    initOrVerifySystem: () => coreInitOrVerifySystem(hooks),
    runDailyMaintenanceJob: () => coreRunDailyMaintenanceJob(hooks),
    runWeeklyBackupJob: (onlyIfDirty = false) => coreRunWeeklyBackupJob(onlyIfDirty, hooks),
  };
}

declare const global: Record<string, unknown>;

/** 將 GasAppInstance 的 5 大 GAS 頂層入口掛載至全域（無 target 時以字面 global.* 供 esbuild-gas-plugin 靜態掃描生成頂層宣告） */
export function exposeGasEntrypoints(app: GasAppInstance, target?: Record<string, unknown>): void {
  if (target) {
    target.doGet = (e: GoogleAppsScript.Events.DoGet) => app.doGet(e);
    target.doPost = (e: GoogleAppsScript.Events.DoPost) => app.doPost(e);
    target.initOrVerifySystem = () => app.initOrVerifySystem();
    target.runDailyMaintenanceJob = () => app.runDailyMaintenanceJob();
    target.runWeeklyBackupJob = (onlyIfDirty?: boolean) => app.runWeeklyBackupJob(onlyIfDirty);
    return;
  }

  // 字面 global.* 指派供 esbuild-gas-plugin (gas-entry-generator) 自動生成 GAS 頂層 function stub
  global.doGet = (e: GoogleAppsScript.Events.DoGet) => app.doGet(e);
  global.doPost = (e: GoogleAppsScript.Events.DoPost) => app.doPost(e);
  global.initOrVerifySystem = () => app.initOrVerifySystem();
  global.runDailyMaintenanceJob = () => app.runDailyMaintenanceJob();
  global.runWeeklyBackupJob = (onlyIfDirty?: boolean) => app.runWeeklyBackupJob(onlyIfDirty);
}
