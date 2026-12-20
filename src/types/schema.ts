/**
 * @layer types
 * @responsibility 定義 AI-Ready Context Bundle（脫敏語境包）與輕量單一實體 Schema 型別契約
 * @sideEffects 無
 * @invariants 零執行期外部依賴；單向依賴 types/core，確保型別層嚴格無環 DAG
 */

import type { CoreRequestContext } from './core';

export type CoreContextBundleFormat = 'ai-md' | 'ai-json';

export type CoreRedactionMode = 'drop' | 'mask' | 'pseudonymize' | 'truncate';

export interface CoreContextFieldRedaction {
  mode: CoreRedactionMode;
  prefix?: string;
  maxChars?: number;
}

export interface CoreContextFieldDef {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'string[]' | 'enum';
  description: string;
  enumMeanings?: Record<string, string>;
  redaction?: CoreContextFieldRedaction;
}

export interface CoreContextBundleLoadResult {
  dataVersion: string;
  appliedFilterSummary?: Record<string, unknown>;
  records: Array<Record<string, unknown>>;
}

export interface CoreContextBundleSpec {
  bundleId: string;
  title: string;
  specVersion: string;
  minRole?: 'EDITOR' | 'ADMIN' | 'OWNER';
  businessRules: ReadonlyArray<string>;
  fields: ReadonlyArray<CoreContextFieldDef>;
  suggestedPrompts?: ReadonlyArray<string>;
  maxRecords?: number;
  loadRecords: (ctx: CoreRequestContext, filter: Record<string, unknown>) => CoreContextBundleLoadResult;
}

export interface CoreContextBundleRequest {
  bundleId: string;
  format?: CoreContextBundleFormat;
  filter?: Record<string, unknown>;
  extraDropFields?: string[];
  extraMaskFields?: string[];
  chunkIndex?: number;
  maxCharsPerChunk?: number;
}

export interface CoreContextBundleSummary {
  bundleId: string;
  title: string;
  specVersion: string;
  minRole: 'EDITOR' | 'ADMIN' | 'OWNER';
  fieldCount: number;
  maxRecords: number;
  defaultRedactions: Array<{ field: string; mode: CoreRedactionMode }>;
}

export interface CoreContextBundleResult {
  bundleId: string;
  format: CoreContextBundleFormat;
  bundleDigest: string;
  chunkIndex: number;
  totalChunks: number;
  hasMore: boolean;
  totalRecords: number;
  chunkRecordCount: number;
  estimatedTokens: number;
  appliedRedactions: Array<{ field: string; mode: CoreRedactionMode }>;
  content: string;
}

export type CoreEntityFieldType = 'string' | 'number' | 'boolean' | 'date' | 'string[]' | 'enum';

export interface CoreEntityFieldDef {
  key: string;
  label: string;
  type: CoreEntityFieldType;
  description: string;
  required?: boolean;
  readOnly?: boolean;
  searchable?: boolean;
  sortable?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  enumMeanings?: Record<string, string>;
  redaction?: CoreContextFieldRedaction;
  uiType?: string;
}

export interface CoreEntitySchema {
  entityId: string;
  title: string;
  specVersion: string;
  schemaVersion?: number;
  businessRules: ReadonlyArray<string>;
  fields: ReadonlyArray<CoreEntityFieldDef>;
  suggestedPrompts?: ReadonlyArray<string>;
}

export type CoreSchemaValidationCode = 'REQUIRED' | 'TYPE' | 'ENUM' | 'MAX_LENGTH' | 'RANGE' | 'PATTERN';

export interface CoreSchemaValidationIssue {
  field: string;
  code: CoreSchemaValidationCode;
  message: string;
}

export interface CoreSchemaCheckResult {
  isValid: boolean;
  errors: CoreSchemaValidationIssue[];
}

export interface CoreContextFieldsBuildOptions {
  excludeFields?: ReadonlyArray<string>;
  extraRedactions?: Readonly<Record<string, CoreContextFieldRedaction>>;
}

export interface CoreContextBundleBuildFromSchemaOptions extends CoreContextFieldsBuildOptions {
  bundleId: string;
  title?: string;
  minRole?: 'EDITOR' | 'ADMIN' | 'OWNER';
  maxRecords?: number;
  extraBusinessRules?: ReadonlyArray<string>;
  suggestedPrompts?: ReadonlyArray<string>;
  loadRecords: (ctx: CoreRequestContext, filter: Record<string, unknown>) => CoreContextBundleLoadResult;
}
