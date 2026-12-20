import { describe, expect, it } from 'vitest';
import { buildDictionariesFromSchema, buildFieldSpecsFromSchema } from '../../../admin-web/pipeline/schema-adapter';
import type { CoreEntitySchema } from '../../../src/types';

const SAMPLE_SCHEMA: CoreEntitySchema = {
  entityId: 'club.member',
  title: '分會會員',
  specVersion: 'v1',
  businessRules: ['測試規則'],
  fields: [
    { key: 'memberId', label: '編號', type: 'string', description: 'ID', required: true, readOnly: true },
    { key: 'email', label: '信箱', type: 'string', uiType: 'email', description: 'Email', required: true, searchable: true },
    {
      key: 'status',
      label: '狀態',
      type: 'enum',
      description: '會籍',
      required: true,
      enumMeanings: { ACTIVE: '正式會員', ALUMNI: '校友' },
    },
    { key: 'joinDate', label: '入會日', type: 'date', description: '日期', sortable: true },
    { key: 'speechCount', label: '演講數', type: 'number', description: '數字' },
    { key: 'isOfficer', label: '幹部', type: 'boolean', description: '布林' },
    { key: 'privateNote', label: '內部備註', type: 'string', description: '不顯示於表單' },
  ],
};

describe('admin-web/pipeline/schema-adapter (單一實體 Schema 轉 SDUI FieldSpec 與字典)', () => {
  it('CoreEntitySchema 可零摩擦直接傳入 buildFieldSpecsFromSchema，自動映射欄位型別、enum options、排除、排序與覆寫', () => {
    const fields = buildFieldSpecsFromSchema(SAMPLE_SCHEMA, {
      excludeFields: ['privateNote'],
      order: ['status', 'memberId', 'email'],
      overrides: {
        email: { label: '聯絡電子郵件', readOnly: true },
        speechCount: { rendererKey: 'badge-counter' },
      },
    });

    expect(fields.map((f) => f.key)).toEqual(['status', 'memberId', 'email', 'joinDate', 'speechCount', 'isOfficer']);

    const statusField = fields.find((f) => f.key === 'status');
    expect(statusField?.type).toBe('select');
    expect(statusField?.options).toEqual([
      { value: 'ACTIVE', label: '正式會員' },
      { value: 'ALUMNI', label: '校友' },
    ]);

    const emailField = fields.find((f) => f.key === 'email');
    expect(emailField?.type).toBe('email');
    expect(emailField?.label).toBe('聯絡電子郵件');
    expect(emailField?.readOnly).toBe(true);
    expect(emailField?.searchable).toBe(true);

    const speechField = fields.find((f) => f.key === 'speechCount');
    expect(speechField?.type).toBe('number');
    expect(speechField?.rendererKey).toBe('badge-counter');

    const dateField = fields.find((f) => f.key === 'joinDate');
    expect(dateField?.type).toBe('date');
    expect(dateField?.sortable).toBe(true);

    const boolField = fields.find((f) => f.key === 'isOfficer');
    expect(boolField?.type).toBe('boolean');
  });

  it('支援 includeFields 白名單篩選與 buildDictionariesFromSchema 抽取列舉字典', () => {
    const picked = buildFieldSpecsFromSchema(SAMPLE_SCHEMA, {
      includeFields: ['memberId', 'status'],
    });
    expect(picked.map((f) => f.key)).toEqual(['memberId', 'status']);

    const dicts = buildDictionariesFromSchema(SAMPLE_SCHEMA);
    expect(dicts).toEqual({
      status: [
        { value: 'ACTIVE', label: '正式會員' },
        { value: 'ALUMNI', label: '校友' },
      ],
    });
  });
});
