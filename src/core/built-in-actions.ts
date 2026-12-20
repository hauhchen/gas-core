/**
 * @layer core
 * @responsibility 宣告式 34 個核心內建治理 Action 定義清單（Command + Registry 模式）
 * @sideEffects 委派各 core 治理服務與 base 鎖／健康原語（Zero-GAS-IO-in-Core）
 * @invariants 僅 system.health 與 view.public 開啟 allowGet；僅 4 個解鎖入口開啟 bypassDevice2fa；ssot.mutate 強制 skipLockCheck=false
 */

import { baseResolveActiveRoot } from '../base/config';
import {
  baseAcquireEditLock,
  baseForceOverrideLock,
  baseReleaseEditLock,
  baseRenewEditLock,
} from '../base/lock';
import { baseCheckHeartbeatFreshness } from '../base/system-health';
import type {
  CoreAccountStatus,
  CoreActionDefinition,
  CoreBundleReadItem,
  CoreExportFormat,
  CoreLifecycleHooks,
  CoreSchemaMigrationSpec,
  CoreStorageZone,
  CoreUserRole,
} from '../types/core';
import type { CoreContextBundleFormat, CoreContextBundleSpec } from '../types/schema';
import { coreGetAnalyticsSummary, coreIncrementSiteMetric } from './analytics';
import { coreListAuditLogs, coreListHistorySnapshots, coreRestoreHistorySnapshot } from './audit-history';
import {
  coreApproveDevice,
  coreGetAuthStatus,
  coreListBoundDevices,
  coreRevokeDevice,
  coreSendEditorOtp,
  coreUnlockAdminRecovery,
  coreVerifyEditorOtp,
} from './auth-devices';
import {
  coreListWhitelistUsers,
  coreRemoveWhitelistUser,
  coreUpsertWhitelistUser,
} from './authz';
import { CORE_DEFAULTS } from './config';
import {
  coreCreateContextBundleRegistry,
  coreExportContextBundle,
  coreListContextBundles,
} from './context-bundle';
import { coreExportRecords } from './export';
import { coreMigrateSsotFile, coreMutateSsot, coreReadBundle, coreSoftDeleteFile } from './json-engine';
import { coreGetSystemMetrics, corePurgeExpiredStorage, coreSetReadOnlyMode } from './ops-service';
import { coreCreateMigrationRegistry } from './schema-migration';
import { coreCommitSheetSync, corePreviewSheetSync } from './sheet-sync';
import {
  coreCreateGuestPass,
  coreGetMemberView,
  coreGetPublicView,
  coreRedeemGuestPass,
} from './view-service';

/** 建立 34 個核心內建宣告式 Action 註冊表 */
export function coreCreateBuiltInActions(
  hooks?: CoreLifecycleHooks,
  contextBundles?: ReadonlyArray<CoreContextBundleSpec>,
  migrations?: ReadonlyArray<CoreSchemaMigrationSpec>
): Record<string, CoreActionDefinition> {
  const bundleRegistry = coreCreateContextBundleRegistry(contextBundles);
  const migrationRegistry = coreCreateMigrationRegistry(migrations);
  return {
    'system.health': {
      minRole: 'GUEST',
      isWriteAction: false,
      allowGet: true,
      handler: (ctx) => {
        const root = baseResolveActiveRoot();
        const hb = baseCheckHeartbeatFreshness();
        return {
          service: 'gas-core',
          sitePath: ctx.sitePath,
          version: CORE_DEFAULTS.VERSION,
          rootFolderName: root.folderName,
          heartbeatHealthy: hb.healthy,
        };
      },
    },
    'system.getMetrics': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx) => coreGetSystemMetrics(ctx),
    },
    'system.setReadOnlyMode': {
      minRole: 'OWNER',
      isWriteAction: false,
      handler: (ctx, payload) => coreSetReadOnlyMode(ctx, Boolean(payload.readOnlyMode)),
    },
    'system.purgeStorage': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx) => corePurgeExpiredStorage(ctx),
    },
    'auth.status': {
      minRole: 'GUEST',
      isWriteAction: false,
      requiresActiveAccount: false,
      bypassDevice2fa: true,
      handler: (ctx, payload, auth) => coreGetAuthStatus(ctx, auth, payload),
    },
    'auth.sendOtp': {
      minRole: 'EDITOR',
      isWriteAction: false,
      bypassDevice2fa: true,
      handler: (ctx, payload) => coreSendEditorOtp(ctx, payload),
    },
    'auth.verifyOtp': {
      minRole: 'EDITOR',
      isWriteAction: false,
      bypassDevice2fa: true,
      handler: (ctx, payload) => coreVerifyEditorOtp(ctx, payload),
    },
    'auth.unlockRecovery': {
      minRole: 'ADMIN',
      isWriteAction: false,
      bypassDevice2fa: true,
      handler: (ctx, payload) => coreUnlockAdminRecovery(ctx, payload),
    },
    'auth.approveDevice': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) => coreApproveDevice(ctx, payload),
    },
    'auth.listDevices': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) => coreListBoundDevices(ctx, payload),
    },
    'auth.revokeDevice': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) => coreRevokeDevice(ctx, payload),
    },
    'authz.whitelist.list': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) =>
        coreListWhitelistUsers(ctx, {
          role: payload.role as CoreUserRole | undefined,
          status: payload.status as CoreAccountStatus | undefined,
          keyword: payload.keyword !== undefined ? String(payload.keyword) : undefined,
        }),
    },
    'authz.whitelist.upsert': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreUpsertWhitelistUser(ctx, {
          email: String(payload.email || ''),
          name: payload.name !== undefined ? String(payload.name) : undefined,
          role: payload.role as CoreUserRole,
          status: payload.status as CoreAccountStatus | undefined,
          expiresAt: payload.expiresAt as string | null | undefined,
          externalRef: payload.externalRef !== undefined ? String(payload.externalRef) : undefined,
          note: payload.note !== undefined ? String(payload.note) : undefined,
        }),
    },
    'authz.whitelist.remove': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) => coreRemoveWhitelistUser(ctx, String(payload.email || '')),
    },
    'view.public': {
      minRole: 'GUEST',
      isWriteAction: false,
      allowGet: true,
      handler: (ctx, payload) => {
        coreIncrementSiteMetric(ctx.sitePath, 'public.views', 1);
        return coreGetPublicView(ctx, String(payload.fileName || ''), migrationRegistry);
      },
    },
    'view.member': {
      minRole: 'MEMBER',
      isWriteAction: false,
      handler: (ctx, payload) => {
        coreIncrementSiteMetric(ctx.sitePath, 'member.views', 1);
        return coreGetMemberView(ctx, String(payload.fileName || ''), Boolean(payload.personalScoped), migrationRegistry);
      },
    },
    'view.guestPass.create': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreCreateGuestPass(ctx, {
          targetFile: String(payload.targetFile || ''),
          label: payload.label ? String(payload.label) : undefined,
          ttlHours: payload.ttlHours !== undefined ? Number(payload.ttlHours) : undefined,
        }),
    },
    'view.guestPass.redeem': {
      minRole: 'GUEST',
      isWriteAction: false,
      handler: (ctx, payload) => coreRedeemGuestPass(ctx, String(payload.passCode || ''), migrationRegistry),
    },
    'ssot.readBundle': {
      minRole: 'GUEST',
      isWriteAction: false,
      handler: (ctx, payload) => coreReadBundle(ctx, (payload.items as CoreBundleReadItem[]) || [], migrationRegistry),
    },
    'ssot.mutate': {
      minRole: 'EDITOR',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreMutateSsot(
          ctx,
          {
            zone: (payload.zone as CoreStorageZone) || 'data',
            fileName: String(payload.fileName || ''),
            payload: payload.data,
            expectedLastUpdated: (payload.expectedLastUpdated as string | null | undefined) ?? null,
            // 安全不變量：外部 HTTP 請求絕不允許傳入 skipLockCheck 繞過編輯鎖
            skipLockCheck: false,
          },
          hooks,
          migrationRegistry
        ),
    },
    'ssot.migrate': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreMigrateSsotFile(
          ctx,
          (payload.zone as CoreStorageZone) || 'data',
          String(payload.fileName || ''),
          migrationRegistry,
          hooks
        ),
    },
    'ssot.softDelete': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreSoftDeleteFile(ctx, (payload.zone as CoreStorageZone) || 'data', String(payload.fileName || '')),
    },
    'lock.acquire': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) =>
        baseAcquireEditLock(
          CORE_DEFAULTS.ORG_NAMESPACE,
          ctx.sitePath,
          String(payload.resourceKey || ''),
          ctx.identity ? ctx.identity.email : '',
          ctx.identity ? ctx.identity.deviceId : ''
        ),
    },
    'lock.renew': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) =>
        baseRenewEditLock(
          CORE_DEFAULTS.ORG_NAMESPACE,
          ctx.sitePath,
          String(payload.resourceKey || ''),
          ctx.identity ? ctx.identity.email : '',
          ctx.identity ? ctx.identity.deviceId : ''
        ),
    },
    'lock.release': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) =>
        baseReleaseEditLock(
          CORE_DEFAULTS.ORG_NAMESPACE,
          ctx.sitePath,
          String(payload.resourceKey || ''),
          ctx.identity ? ctx.identity.email : '',
          ctx.identity ? ctx.identity.deviceId : ''
        ),
    },
    'lock.forceOverride': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) =>
        baseForceOverrideLock(
          CORE_DEFAULTS.ORG_NAMESPACE,
          ctx.sitePath,
          String(payload.resourceKey || ''),
          ctx.identity ? ctx.identity.email : '',
          ctx.identity ? ctx.identity.deviceId : ''
        ),
    },
    'audit.list': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) =>
        coreListAuditLogs(ctx, payload.limit !== undefined ? Number(payload.limit) : undefined),
    },
    'history.list': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) =>
        coreListHistorySnapshots(ctx, (payload.zone as CoreStorageZone) || 'data', String(payload.fileName || '')),
    },
    'history.restore': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreRestoreHistorySnapshot(
          ctx,
          (payload.zone as CoreStorageZone) || 'data',
          String(payload.fileName || ''),
          String(payload.snapshotName || ''),
          hooks,
          migrationRegistry
        ),
    },
    'sheet.preview': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) =>
        corePreviewSheetSync(ctx, {
          spreadsheetId: String(payload.spreadsheetId || ''),
          sheetName: String(payload.sheetName || ''),
          idempotencyField: String(payload.idempotencyField || ''),
          requiredFields: payload.requiredFields as string[] | undefined,
          existingKeys: payload.existingKeys as string[] | undefined,
        }),
    },
    'sheet.commit': {
      minRole: 'ADMIN',
      isWriteAction: true,
      handler: (ctx, payload) =>
        coreCommitSheetSync(
          ctx,
          {
            spreadsheetId: String(payload.spreadsheetId || ''),
            sheetName: String(payload.sheetName || ''),
            idempotencyField: String(payload.idempotencyField || ''),
            requiredFields: payload.requiredFields as string[] | undefined,
            targetZone: payload.targetZone as CoreStorageZone | undefined,
            targetFileName: String(payload.targetFileName || ''),
            mergeArrayField: payload.mergeArrayField ? String(payload.mergeArrayField) : undefined,
          },
          hooks,
          migrationRegistry
        ),
    },
    'export.records': {
      minRole: 'ADMIN',
      isWriteAction: false,
      handler: (ctx, payload) =>
        coreExportRecords(ctx, {
          records: (payload.records as Array<Record<string, unknown>>) || [],
          format: payload.format as CoreExportFormat | undefined,
          maskFields: payload.maskFields as string[] | undefined,
        }),
    },
    'export.listBundles': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx) => coreListContextBundles(ctx, bundleRegistry),
    },
    'export.contextBundle': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) =>
        coreExportContextBundle(ctx, bundleRegistry, {
          bundleId: String(payload.bundleId || ''),
          format: payload.format as CoreContextBundleFormat | undefined,
          filter: payload.filter as Record<string, unknown> | undefined,
          extraDropFields: payload.extraDropFields as string[] | undefined,
          extraMaskFields: payload.extraMaskFields as string[] | undefined,
          chunkIndex: payload.chunkIndex as number | undefined,
          maxCharsPerChunk: payload.maxCharsPerChunk as number | undefined,
        }),
    },
    'analytics.summary': {
      minRole: 'EDITOR',
      isWriteAction: false,
      handler: (ctx, payload) =>
        coreGetAnalyticsSummary(
          ctx,
          payload.metricKeys as string[] | undefined,
          payload.targetDate ? String(payload.targetDate) : undefined
        ),
    },
  };
}
