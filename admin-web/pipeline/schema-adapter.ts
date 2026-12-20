/**
 * @layer admin-pipeline
 * @responsibility 將單一實體 Schema（EntitySchemaInput）無副作用轉換為 admin-web SDUI FieldSpec 陣列與下拉字典
 * @sideEffects 無（純函式，零 DOM、零 I/O）
 * @invariants 僅依賴 admin-web/types.ts（零 src/core 耦合）；enum 自動映射為 select 與 options；保留欄位過濾、排序與覆寫彈性
 */

import type {
  EntitySchemaFieldInput,
  EntitySchemaInput,
  FieldSpec,
  FieldType,
  SchemaFieldBuildOptions,
} from '../types';

const SCHEMA_TO_UI_FIELD_TYPE_MAP: Readonly<Record<string, FieldType>> = Object.freeze({
  string: 'text',
  number: 'number',
  boolean: 'boolean',
  date: 'date',
  enum: 'select',
  'string[]': 'text',
});

function buildOptionsFromEnumMeanings(
  enumMeanings?: Record<string, string>
): Array<{ value: string; label: string }> | undefined {
  if (!enumMeanings) return undefined;
  const keys = Object.keys(enumMeanings);
  if (keys.length === 0) return undefined;
  return keys.map((value) => ({
    value,
    label: enumMeanings[value],
  }));
}

function mapSingleField(
  field: EntitySchemaFieldInput,
  override?: Partial<Omit<FieldSpec, 'key'>>
): FieldSpec {
  const mappedType: FieldType =
    (field.uiType && field.uiType.trim()) ||
    (Object.prototype.hasOwnProperty.call(SCHEMA_TO_UI_FIELD_TYPE_MAP, field.type)
      ? SCHEMA_TO_UI_FIELD_TYPE_MAP[field.type]
      : 'text');

  const options = buildOptionsFromEnumMeanings(field.enumMeanings);

  const baseSpec: FieldSpec = {
    key: field.key,
    label: field.label,
    type: mappedType,
    ...(field.required !== undefined ? { required: field.required } : {}),
    ...(field.readOnly !== undefined ? { readOnly: field.readOnly } : {}),
    ...(field.searchable !== undefined ? { searchable: field.searchable } : {}),
    ...(field.sortable !== undefined ? { sortable: field.sortable } : {}),
    ...(options ? { options } : {}),
  };

  if (!override) {
    return baseSpec;
  }
  return {
    ...baseSpec,
    ...override,
    key: field.key,
  };
}

/** 由單一實體 Schema 產出 admin-web SDUI FieldSpec 陣列（支援篩選、排序與個別欄位屬性覆寫） */
export function buildFieldSpecsFromSchema(
  schema: EntitySchemaInput,
  options?: SchemaFieldBuildOptions
): FieldSpec[] {
  const includeSet = options?.includeFields ? new Set(options.includeFields) : null;
  const excludeSet = new Set(options?.excludeFields || []);
  const overrides = options?.overrides || {};

  const filtered = schema.fields.filter((f) => {
    if (excludeSet.has(f.key)) return false;
    if (includeSet && !includeSet.has(f.key)) return false;
    return true;
  });

  const mapped = filtered.map((f) => {
    const ov = Object.prototype.hasOwnProperty.call(overrides, f.key) ? overrides[f.key] : undefined;
    return mapSingleField(f, ov);
  });

  if (!options?.order || options.order.length === 0) {
    return mapped;
  }

  const orderRank = new Map<string, number>();
  options.order.forEach((key, idx) => {
    if (!orderRank.has(key)) {
      orderRank.set(key, idx);
    }
  });

  return mapped.slice().sort((a, b) => {
    const rankA = orderRank.has(a.key) ? orderRank.get(a.key)! : Number.MAX_SAFE_INTEGER;
    const rankB = orderRank.has(b.key) ? orderRank.get(b.key)! : Number.MAX_SAFE_INTEGER;
    return rankA - rankB;
  });
}

/** 由單一實體 Schema 抽取所有具 enumMeanings 之欄位，產出供 BootstrapResponse.dictionaries 使用之字典表 */
export function buildDictionariesFromSchema(
  schema: EntitySchemaInput
): Record<string, Array<{ value: string; label: string }>> {
  const dicts: Record<string, Array<{ value: string; label: string }>> = {};
  for (const field of schema.fields) {
    const opts = buildOptionsFromEnumMeanings(field.enumMeanings);
    if (opts) {
      dicts[field.key] = opts;
    }
  }
  return dicts;
}
