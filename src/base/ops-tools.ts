/**
 * @layer base
 * @responsibility 系統基礎環境引導（根目錄、主金鑰、核准設備檔、一次性救援碼）與租戶開通／狀態切換原語（不含排程觸發器編排）
 * @sideEffects PropertiesService, DriveApp (via drive-fs/storage), Session, AuditBuffer
 * @invariants 單一實例租戶數不可超過 MAX_TENANTS_PER_INSTANCE (5)；離線救援碼僅存 SHA-256 雜湊；絕不硬編碼註冊上層排程名稱
 */

import type {
  BaseSystemBootstrapResult,
  BaseTenantProvisionResult,
  BaseTenantRecord,
  BaseTenantStatus,
} from '../types/base';
import { GasAppError } from '../types/error';
import { baseAppendAuditLog } from './audit-buffer';
import {
  BASE_DEFAULTS,
  BASE_ERRORS,
  BASE_ROLES,
  BASE_SYS_KEYS,
  BASE_TENANT_STATUS,
  baseResolveActiveRoot,
} from './config';
import { baseGetMasterKey, baseHashSha256Hex } from './crypto';
import { baseGetSystemFolder, baseGetTenantZoneFolder, baseGetVaultHistoryFolder } from './drive-fs';
import { baseLogInfo, baseLogWarn } from './logger';
import { baseReadJson, baseReadSystemJson, baseWriteJson, baseWriteSystemJson } from './storage';

/** 取得目前部署者／系統有效執行者之標準化信箱（封裝 Session 供上層免直接呼叫） */
export function baseGetEffectiveUserEmail(): string {
  return (Session.getEffectiveUser().getEmail() || '').toLowerCase().trim();
}

/** 檢核即將寫入 PropertiesService 之序列化字串不超過 9KB 保護水位 */
function assertPropertyWithinLimit(propKey: string, serialized: string): void {
  const byteLen = Utilities.newBlob(serialized, 'application/json').getBytes().length;
  if (byteLen > BASE_DEFAULTS.PROPERTIES_MAX_VALUE_BYTES) {
    throw new GasAppError(
      BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD,
      `屬性 ${propKey} 容量 (${byteLen} bytes) 超過 GAS 9KB 安全上限 (${BASE_DEFAULTS.PROPERTIES_MAX_VALUE_BYTES} bytes)`
    );
  }
}

/** 冪等初始化系統基礎環境：根目錄、_base-system、主金鑰、設備檔、一次性 12 碼救援碼與預設租戶 */
export function baseEnsureSystemBootstrap(): BaseSystemBootstrapResult {
  const props = PropertiesService.getScriptProperties();
  const root = baseResolveActiveRoot();
  const sysFolder = baseGetSystemFolder();
  const master = baseGetMasterKey();

  if (!baseReadSystemJson(BASE_DEFAULTS.APPROVED_DEVICES_FILE)) {
    baseWriteSystemJson(BASE_DEFAULTS.APPROVED_DEVICES_FILE, { devices: [] });
  }

  let generatedRecoveryCode: string | null = null;
  if (!props.getProperty(BASE_SYS_KEYS.RECOVERY_HASH)) {
    const rawHex = baseHashSha256Hex(`${Utilities.getUuid()}:${Date.now()}`).toUpperCase();
    const code12 = `${rawHex.slice(0, 4)}-${rawHex.slice(4, 8)}-${rawHex.slice(8, 12)}`;
    const normalized = code12.replace(/-/g, '');
    props.setProperty(BASE_SYS_KEYS.RECOVERY_HASH, baseHashSha256Hex(normalized));
    generatedRecoveryCode = code12;
  }

  const existingOwner = (Session.getEffectiveUser().getEmail() || '').toLowerCase().trim();
  const rawTenants = props.getProperty(BASE_SYS_KEYS.TENANTS);
  if (!rawTenants && existingOwner) {
    baseCreateOrUpdateTenant('site', 'default', root.folderName, existingOwner);
  }

  const hasGoogleClientId = Boolean((props.getProperty(BASE_SYS_KEYS.GOOGLE_CLIENT_ID) || '').trim());
  baseLogInfo('gas-core 基礎環境初始化完成', {
    layer: 'base',
    rootFolderName: root.folderName,
    rootFolderId: root.folderId,
    systemFolderName: sysFolder.getName(),
    masterKid: master.kid,
    hasGoogleClientId,
  });

  if (!hasGoogleClientId) {
    baseLogWarn('尚未設定 GBASE:SYS:GOOGLE_CLIENT_ID，已啟用 Fail-Closed 拒絕登入', { layer: 'base' });
  }
  if (generatedRecoveryCode && typeof Logger !== 'undefined' && typeof Logger.log === 'function') {
    // 僅於首次初始化時向部署者主控台一次性顯示明文救援碼（不走結構化紅線脫敏）
    Logger.log(`【極重要！請立即抄寫保存】離線緊急救援碼 (僅顯示這一次): ${generatedRecoveryCode}`);
  }

  return {
    ok: true,
    rootFolderName: root.folderName,
    rootFolderId: root.folderId,
    systemFolderName: sysFolder.getName(),
    masterKid: master.kid,
    hasGoogleClientId,
    recoveryCodeGenerated: Boolean(generatedRecoveryCode),
  };
}

/** 冪等開通租戶四分法目錄、OWNER 授權與初始站台設定 */
export function baseCreateOrUpdateTenant(
  orgType: string,
  tenantId: string,
  displayName: string,
  ownerEmail: string
): BaseTenantProvisionResult {
  const safeOrg = String(orgType || '').toLowerCase().trim();
  const safeTenant = String(tenantId || '').toLowerCase().trim();
  const cleanOwner = String(ownerEmail || '').toLowerCase().trim();

  if (!safeOrg || !safeTenant || !cleanOwner) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, 'orgType、tenantId 與 ownerEmail 皆為必填');
  }

  const key = `${safeOrg}:${safeTenant}`;
  let current: BaseTenantRecord;

  const scriptLock = LockService.getScriptLock();
  scriptLock.waitLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS);
  try {
    const props = PropertiesService.getScriptProperties();
    const rawTenants = props.getProperty(BASE_SYS_KEYS.TENANTS);
    const tenantsMap: Record<string, BaseTenantRecord> = rawTenants
      ? (JSON.parse(rawTenants) as Record<string, BaseTenantRecord>)
      : {};

    const existingKeys = Object.keys(tenantsMap);
    if (!tenantsMap[key] && existingKeys.length >= BASE_DEFAULTS.MAX_TENANTS_PER_INSTANCE) {
      throw new GasAppError(
        BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD,
        `此實例已達租戶上限 (${BASE_DEFAULTS.MAX_TENANTS_PER_INSTANCE} 個)，請另開新 Google 帳號部署新 Pod！`
      );
    }

    current = tenantsMap[key] || {
      orgType: safeOrg,
      tenantId: safeTenant,
      displayName: displayName || safeTenant.toUpperCase(),
      status: BASE_TENANT_STATUS.ACTIVE,
      createdAt: new Date().toISOString(),
      members: {},
    };
    current.displayName = displayName || current.displayName;
    current.members[cleanOwner] = BASE_ROLES.OWNER;
    tenantsMap[key] = current;

    const serialized = JSON.stringify(tenantsMap);
    assertPropertyWithinLimit(BASE_SYS_KEYS.TENANTS, serialized);
    props.setProperty(BASE_SYS_KEYS.TENANTS, serialized);
  } finally {
    scriptLock.releaseLock();
  }

  BASE_DEFAULTS.TENANT_SUBDIRS.forEach((zone) => {
    baseGetTenantZoneFolder(safeOrg, safeTenant, zone);
  });
  baseGetVaultHistoryFolder(safeOrg, safeTenant);

  const existingConfig = baseReadJson(safeOrg, safeTenant, 'public', 'site-config.json');
  if (!existingConfig.ok) {
    baseWriteJson(
      safeOrg,
      safeTenant,
      'public',
      'site-config.json',
      {
        orgType: safeOrg,
        tenantId: safeTenant,
        title: current.displayName,
        initializedAt: new Date().toISOString(),
      },
      null,
      cleanOwner
    );
  }

  baseAppendAuditLog(safeOrg, safeTenant, {
    action: 'PROVISION_TENANT',
    actor: cleanOwner,
    displayName: current.displayName,
  });

  return {
    ok: true,
    tenantKey: key,
    status: current.status,
    owner: cleanOwner,
  };
}

/** 切換指定租戶之系統營運狀態（ACTIVE / READ_ONLY / MIGRATED / SUSPENDED） */
export function baseUpdateTenantStatus(
  orgType: string,
  tenantId: string,
  newStatus: BaseTenantStatus
): BaseTenantProvisionResult {
  const validStatuses = Object.values(BASE_TENANT_STATUS);
  if (validStatuses.indexOf(newStatus) === -1) {
    throw new GasAppError(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD, `不合法的租戶狀態: ${newStatus}`);
  }

  const key = `${orgType}:${tenantId}`.toLowerCase().trim();
  const scriptLock = LockService.getScriptLock();
  scriptLock.waitLock(BASE_DEFAULTS.LOCK_WAIT_WRITE_MS);
  try {
    const props = PropertiesService.getScriptProperties();
    const rawTenants = props.getProperty(BASE_SYS_KEYS.TENANTS);
    const tenantsMap: Record<string, BaseTenantRecord> = rawTenants
      ? (JSON.parse(rawTenants) as Record<string, BaseTenantRecord>)
      : {};

    if (!tenantsMap[key]) {
      throw new GasAppError(BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND, `找不到指定租戶: ${key}`);
    }

    tenantsMap[key].status = newStatus;
    tenantsMap[key].statusUpdatedAt = new Date().toISOString();
    const serialized = JSON.stringify(tenantsMap);
    assertPropertyWithinLimit(BASE_SYS_KEYS.TENANTS, serialized);
    props.setProperty(BASE_SYS_KEYS.TENANTS, serialized);
  } finally {
    scriptLock.releaseLock();
  }

  baseAppendAuditLog(orgType, tenantId, {
    action: 'SET_TENANT_STATUS',
    actor: 'ops-admin',
    newStatus,
  });

  return { ok: true, tenantKey: key, status: newStatus };
}
