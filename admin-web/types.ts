/**
 * @layer admin-types
 * @responsibility 定義 admin-web 前端框架第 0 層共用契約型別（API Envelope、Auth/Manifest、PageSchema、元件 Props、Layout 與變更集）
 * @sideEffects 無
 * @invariants 零內部與外部依賴；所有子層（pipeline/engine/shell/pages）共用單一型別真相
 */

export type AdminUserRole = 'GUEST' | 'MEMBER' | 'EDITOR' | 'ADMIN' | 'OWNER';

export type AdminErrorCode =
  | 'UNAUTHENTICATED'
  | 'DEVICE_2FA_REQUIRED'
  | 'FORBIDDEN'
  | 'READ_ONLY'
  | 'LOCK_CONFLICT'
  | 'RATE_LIMITED'
  | 'OFFLINE'
  | 'INVALID_REQUEST'
  | 'INTERNAL_ERROR'
  | string;

export interface ApiRequest<T = unknown> {
  action: 'app.bootstrap' | 'page.load' | 'batch.commit' | string;
  sitePath?: string;
  lang?: string;
  idempotencyKey?: string;
  payload?: T;
}

export interface ApiResponseMeta {
  version?: string;
  readOnlyMode?: boolean;
  notModified?: boolean;
}

export interface ApiErrorInfo {
  code: AdminErrorCode;
  rawCode?: string;
  message: string;
}

export interface ApiResponse<T = unknown> {
  ok: boolean;
  requestId?: string;
  data?: T;
  meta?: ApiResponseMeta;
  error?: ApiErrorInfo;
}

export interface ApiClient {
  invoke<TReq = unknown, TRes = unknown>(request: ApiRequest<TReq>): Promise<ApiResponse<TRes>>;
}

export interface AuthContext {
  authenticated: boolean;
  email: string | null;
  name?: string | null;
  externalRef?: string | null;
  role: AdminUserRole;
  accountStatus: 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';
  deviceBound: boolean;
  sitePath: string;
  lang: string;
}

export interface MenuEntry {
  pageId: string;
  label: string;
  group?: string;
  minRole: AdminUserRole;
  layout?: LayoutId;
}

export interface DashboardWidgetSpec {
  id: string;
  title: string;
  minRole: AdminUserRole;
  metricKey?: string;
  value?: string;
  description?: string;
  targetPageId?: string;
}

export interface AppManifest {
  brandTitle: string;
  brandSubtitle?: string;
  defaultLayout: LayoutId;
  defaultTheme?: string;
  themes?: string[];
  menu: MenuEntry[];
  widgets?: DashboardWidgetSpec[];
}

export interface BootstrapPayload {
  sitePath?: string;
  lang?: string;
}

export interface BootstrapResponse {
  auth: AuthContext;
  manifest: AppManifest;
  dictionaries?: Record<string, Array<{ value: string; label: string }>>;
  readOnlyMode?: boolean;
}

export type FieldType = 'text' | 'email' | 'number' | 'select' | 'date' | 'boolean' | 'json' | 'markdown' | string;

export interface FieldSpec {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  readOnly?: boolean;
  searchable?: boolean;
  sortable?: boolean;
  options?: Array<{ value: string; label: string }>;
  dictionaryKey?: string;
  rendererKey?: string;
  visibleWhen?: (values: Record<string, unknown>) => boolean;
}

export interface EntitySchemaFieldInput {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'string[]' | 'enum' | string;
  description?: string;
  required?: boolean;
  readOnly?: boolean;
  searchable?: boolean;
  sortable?: boolean;
  enumMeanings?: Record<string, string>;
  uiType?: string;
}

export interface EntitySchemaInput {
  entityId: string;
  title?: string;
  fields: ReadonlyArray<EntitySchemaFieldInput>;
}

export interface SchemaFieldBuildOptions {
  includeFields?: ReadonlyArray<string>;
  excludeFields?: ReadonlyArray<string>;
  order?: ReadonlyArray<string>;
  overrides?: Readonly<Record<string, Partial<Omit<FieldSpec, 'key'>>>>;
}

export interface ActionSpec {
  id: string;
  label: string;
  minRole?: AdminUserRole;
  isWriteAction?: boolean;
  danger?: boolean;
  confirmMessage?: string;
}

export type LayoutId = 'sidebar' | 'topnav' | 'minimal' | string;

export interface PageSchema {
  id: string;
  title: string;
  mode?: 'crud' | 'custom';
  componentKey?: string;
  layout?: LayoutId;
  minRole: AdminUserRole;
  keyField: string;
  fields: FieldSpec[];
  actions?: ActionSpec[];
  rowActions?: ActionSpec[];
  allowRawToggle?: boolean;
  validate?: (values: Record<string, unknown>) => Record<string, string>;
}

export interface PageLoadRequest {
  pageId: string;
  params?: Record<string, string>;
  cachedVersion?: string;
  bypassCache?: boolean;
}

export interface PageLoadResponse<TRow = Record<string, unknown>> {
  pageId: string;
  version: string;
  notModified?: boolean;
  schema?: PageSchema;
  rows?: TRow[];
  total?: number;
  dictionaries?: Record<string, Array<{ value: string; label: string }>>;
  allowedActions?: string[];
}

export type PendingChangeOp = 'create' | 'update' | 'delete';

export interface PendingChange {
  clientChangeId: string;
  pageId: string;
  op: PendingChangeOp;
  recordKey: string;
  expectedVersion?: string | null;
  data?: Record<string, unknown>;
  status: 'dirty' | 'conflict';
  errorMessage?: string;
}

export interface BatchCommitRequest {
  changes: Array<{
    clientChangeId: string;
    pageId: string;
    op: PendingChangeOp;
    recordKey: string;
    expectedVersion?: string | null;
    data?: Record<string, unknown>;
  }>;
}

export interface BatchCommitItemResult {
  clientChangeId: string;
  ok: boolean;
  newVersion?: string;
  error?: ApiErrorInfo;
}

export interface BatchCommitResponse {
  results: BatchCommitItemResult[];
  invalidatedPages: string[];
}

export type PageViewState = 'idle' | 'loading' | 'empty' | 'error';
export type FormEditMode = 'form' | 'raw-json' | 'raw-md';
export type ToastLevel = 'info' | 'ok' | 'warn' | 'error';

export interface ComponentHandle {
  update?: (nextProps: unknown) => void;
  destroy?: () => void;
}

export interface SearchBarProps {
  fields: FieldSpec[];
  values: Record<string, unknown>;
  loading?: boolean;
  onSearch: (query: Record<string, unknown>) => void;
  onReset: () => void;
}

export interface DataTableMeta {
  page: number;
  pageSize: number;
  total: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}

export interface DataTableProps<TRow = Record<string, unknown>> {
  keyField: string;
  columns: FieldSpec[];
  rows: TRow[];
  meta: DataTableMeta;
  actions?: ActionSpec[];
  state: PageViewState;
  onSort: (field: string, dir: 'asc' | 'desc') => void;
  onPageChange: (page: number) => void;
  onAction: (actionId: string, row: TRow) => void;
}

export interface DynamicFormProps {
  fields: FieldSpec[];
  initialValues: Record<string, unknown>;
  errors?: Record<string, string>;
  readOnly?: boolean;
  dirty?: boolean;
  editMode?: FormEditMode;
  allowRawToggle?: boolean;
  onModeChange?: (mode: FormEditMode) => void;
  onChange: (field: string, value: unknown) => void;
  onSubmit: (values: Record<string, unknown>) => void;
  validate?: (values: Record<string, unknown>) => Record<string, string>;
}

export interface ActionBarProps {
  actions: ActionSpec[];
  readOnlyMode?: boolean;
  pendingCount?: number;
  onInvoke: (actionId: string) => void;
}

export interface DialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export interface PermissionHook {
  canPage?: (pageId: string, auth: AuthContext) => boolean;
  canAction?: (actionId: string, auth: AuthContext, record?: Record<string, unknown>) => boolean;
  canField?: (fieldKey: string, mode: 'view' | 'edit', auth: AuthContext) => boolean;
}

export interface RouteLocation {
  pageId: string;
  params: Record<string, string>;
}

export interface Router {
  getCurrent: () => RouteLocation;
  navigate: (pageId: string, params?: Record<string, string>) => void;
  subscribe: (listener: (loc: RouteLocation) => void) => () => void;
  setBeforeLeave: (guard: ((nextLoc: RouteLocation) => boolean | Promise<boolean>) | null) => void;
  destroy: () => void;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface TranslateFn {
  (key: string, fallback: string): string;
}

export interface LayoutContext {
  root: HTMLElement;
  manifest: AppManifest;
  auth: AuthContext;
  router: Router;
  readOnlyMode: boolean;
  t: TranslateFn;
  permissionHook?: PermissionHook;
  onThemeChange?: (themeId: string) => void;
}

export interface LayoutHandle {
  contentSlot: HTMLElement;
  syncActivePage?: (pageId: string) => void;
  destroy?: () => void;
}

export interface LayoutDefinition {
  id: LayoutId;
  init: (ctx: LayoutContext) => LayoutHandle;
}
