/**
 * @layer admin-pipeline
 * @responsibility 統一前端權限判定引擎（RBAC 階層 + _allowedActions + 三層 Fail-Safe PermissionHook）
 * @sideEffects 無（純函式，零 DOM、零 I/O）
 * @invariants 任何 PermissionHook 拋出例外一律 Fail-Safe 拒絕（回傳 false）；非 GUEST 帳號必為 ACTIVE 始可通過門檻
 */

import type { ActionSpec, AdminUserRole, AuthContext, PermissionHook } from '../types';

export const ADMIN_ROLE_LEVELS: Readonly<Record<AdminUserRole, number>> = Object.freeze({
  GUEST: 0,
  MEMBER: 1,
  EDITOR: 2,
  ADMIN: 3,
  OWNER: 4,
});

/** 檢查角色是否達到最低門檻（非 GUEST 連帶驗證帳號 ACTIVE） */
export function hasRequiredRole(auth: AuthContext, minRole: AdminUserRole): boolean {
  const userLevel = ADMIN_ROLE_LEVELS[auth.role] ?? 0;
  const minLevel = ADMIN_ROLE_LEVELS[minRole] ?? 0;
  if (userLevel < minLevel) {
    return false;
  }
  if (minLevel > ADMIN_ROLE_LEVELS.GUEST && auth.accountStatus !== 'ACTIVE') {
    return false;
  }
  return true;
}

/** 檢查是否可存取指定頁面（結合 RBAC 與 page 層級 Fail-Safe Hook） */
export function canAccessPage(
  auth: AuthContext,
  minRole: AdminUserRole,
  pageId: string,
  hook?: PermissionHook
): boolean {
  if (!hasRequiredRole(auth, minRole)) {
    return false;
  }
  if (hook?.canPage) {
    try {
      return Boolean(hook.canPage(pageId, auth));
    } catch {
      return false;
    }
  }
  return true;
}

/** 檢查是否可執行指定動作（結合唯讀模式、RBAC、後端 _allowedActions 與 action 層級 Fail-Safe Hook） */
export function canInvokeAction(
  auth: AuthContext,
  action: ActionSpec,
  options?: {
    readOnlyMode?: boolean;
    allowedActions?: string[];
    hook?: PermissionHook;
    record?: Record<string, unknown>;
  }
): boolean {
  if (action.isWriteAction && options?.readOnlyMode) {
    return false;
  }
  if (action.minRole && !hasRequiredRole(auth, action.minRole)) {
    return false;
  }
  if (options?.allowedActions && !options.allowedActions.includes(action.id)) {
    return false;
  }
  if (options?.hook?.canAction) {
    try {
      return Boolean(options.hook.canAction(action.id, auth, options.record));
    } catch {
      return false;
    }
  }
  return true;
}

/** 檢查欄位之檢視／編輯權限（field 層級 Fail-Safe Hook） */
export function canAccessField(
  auth: AuthContext,
  fieldKey: string,
  mode: 'view' | 'edit',
  hook?: PermissionHook
): boolean {
  if (hook?.canField) {
    try {
      return Boolean(hook.canField(fieldKey, mode, auth));
    } catch {
      return false;
    }
  }
  return true;
}

export interface PermissionChecker {
  page: (pageId: string, minRole: AdminUserRole) => boolean;
  action: (action: ActionSpec, record?: Record<string, unknown>) => boolean;
  field: (fieldKey: string, mode: 'view' | 'edit') => boolean;
}

/** 建立綁定當前會話與權限鉤子之統一 can() 檢查器 */
export function createPermissionChecker(
  auth: AuthContext,
  options?: { readOnlyMode?: boolean; allowedActions?: string[]; hook?: PermissionHook }
): PermissionChecker {
  return {
    page: (pageId, minRole) => canAccessPage(auth, minRole, pageId, options?.hook),
    action: (action, record) =>
      canInvokeAction(auth, action, {
        readOnlyMode: options?.readOnlyMode,
        allowedActions: options?.allowedActions,
        hook: options?.hook,
        record,
      }),
    field: (fieldKey, mode) => canAccessField(auth, fieldKey, mode, options?.hook),
  };
}
