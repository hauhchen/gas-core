import { describe, expect, it } from 'vitest';
import { BASE_SYS_KEYS } from '../../../src/base';
import {
  CORE_ERRORS,
  coreAssertRecordBySchema,
  coreBuildContextBundleSpecFromSchema,
  coreBuildContextFieldsFromSchema,
  coreCheckRecordBySchema,
  createGasApp,
} from '../../../src/core';
import type { CoreContextBundleResult, CoreEntitySchema } from '../../../src/types';
import { isGasAppError } from '../../../src/types';
import { installGasMockEnv } from '../../helpers/gas-mock';

const MEMBER_SCHEMA: CoreEntitySchema = {
  entityId: 'club.member',
  title: '分會會員名冊',
  specVersion: 'docs/01-data-schema.md#member',
  schemaVersion: 1,
  businessRules: ['非 ACTIVE 會員不具幹部投票資格。'],
  fields: [
    {
      key: 'memberId',
      label: '會員編號',
      type: 'string',
      description: '唯一會員識別碼',
      required: true,
      maxLength: 16,
      pattern: '^TM-\\d{3}$',
      redaction: { mode: 'pseudonymize', prefix: 'M' },
    },
    {
      key: 'displayName',
      label: '顯示名稱',
      type: 'string',
      description: '會友中文或英文名稱',
      required: true,
      maxLength: 40,
      searchable: true,
      sortable: true,
    },
    {
      key: 'email',
      label: '聯絡信箱',
      type: 'string',
      uiType: 'email',
      description: '登入與通知信箱',
      required: true,
      redaction: { mode: 'mask' },
    },
    {
      key: 'status',
      label: '會籍狀態',
      type: 'enum',
      description: '目前會籍狀態',
      required: true,
      enumMeanings: { ACTIVE: '正式會員', ALUMNI: '校友', GUEST: '來賓' },
    },
    {
      key: 'joinDate',
      label: '入會日期',
      type: 'date',
      description: 'ISO 日期',
      required: true,
    },
    {
      key: 'speechCount',
      label: '累計演講數',
      type: 'number',
      description: '完成演講次數',
      min: 0,
      max: 500,
    },
    {
      key: 'isOfficer',
      label: '現任幹部',
      type: 'boolean',
      description: '是否具幹部職位',
    },
    {
      key: 'tags',
      label: '專長標籤',
      type: 'string[]',
      description: '標籤陣列',
      maxLength: 20,
    },
    {
      key: 'privateNote',
      label: '內部備註',
      type: 'string',
      description: '敏感個資備註',
      redaction: { mode: 'drop' },
    },
    {
      key: 'meta.pathway',
      label: 'Pathways 路徑',
      type: 'string',
      description: '巢狀點路徑測試',
      maxLength: 30,
    },
  ],
  suggestedPrompts: ['請統計 ACTIVE 會員的累計演講分布。'],
};

describe('core/entity-schema (輕量單一實體 Schema：80% 基礎驗證 ＋ Context Bundle 零重複轉換)', () => {
  it('coreCheckRecordBySchema 與 coreAssertRecordBySchema 正確驗證 6 種型別、必填、Enum、日期、範圍、長度、正則與巢狀點路徑', () => {
    const validRecord = {
      memberId: 'TM-001',
      displayName: '王小美',
      email: 'mei@example.com',
      status: 'ACTIVE',
      joinDate: '2026-04-01',
      speechCount: 12,
      isOfficer: true,
      tags: ['幽默演講', '主持'],
      meta: { pathway: 'Presentation Mastery' },
    };
    const okRes = coreCheckRecordBySchema(MEMBER_SCHEMA, validRecord);
    expect(okRes.isValid).toBe(true);
    expect(okRes.errors).toEqual([]);
    expect(() => coreAssertRecordBySchema(MEMBER_SCHEMA, validRecord)).not.toThrow();

    // 非物件根值拒絕
    const rootBad = coreCheckRecordBySchema(MEMBER_SCHEMA, ['not-object']);
    expect(rootBad.isValid).toBe(false);
    expect(rootBad.errors[0].field).toBe('$root');

    // 觸發所有錯誤類型：pattern / required / enum（含原型鍵 constructor） / 非法日曆日期 2026-02-31 / range / type / string[] maxLength / nested maxLength
    const badRecord = {
      memberId: 'BAD-ID',
      displayName: '   ',
      email: 'mei@example.com',
      status: 'constructor',
      joinDate: '2026-02-31',
      speechCount: -5,
      isOfficer: 'yes',
      tags: ['這是一個超過二十個字元的超長專長標籤名稱測試資料'],
      meta: { pathway: 'P'.repeat(40) },
    };
    const badRes = coreCheckRecordBySchema(MEMBER_SCHEMA, badRecord);
    expect(badRes.isValid).toBe(false);
    const byField = new Map(badRes.errors.map((e) => [e.field, e.code]));
    expect(byField.get('memberId')).toBe('PATTERN');
    expect(byField.get('displayName')).toBe('REQUIRED');
    expect(byField.get('status')).toBe('ENUM');
    expect(byField.get('joinDate')).toBe('TYPE');
    expect(byField.get('speechCount')).toBe('RANGE');
    expect(byField.get('isOfficer')).toBe('TYPE');
    expect(byField.get('tags')).toBe('MAX_LENGTH');
    expect(byField.get('meta.pathway')).toBe('MAX_LENGTH');

    try {
      coreAssertRecordBySchema(MEMBER_SCHEMA, badRecord);
      expect.unreachable('應拋出 ERR_CORE_INVALID_REQUEST');
    } catch (err: unknown) {
      expect(isGasAppError(err)).toBe(true);
      if (isGasAppError(err)) {
        expect(err.code).toBe(CORE_ERRORS.ERR_CORE_INVALID_REQUEST);
      }
    }

    // 跨型別空值（如 number 傳 []、boolean 傳 ''）必回報 TYPE 錯誤而非靜默當成缺失
    const crossTypeEmpty = coreCheckRecordBySchema(MEMBER_SCHEMA, {
      ...validRecord,
      speechCount: [],
      isOfficer: '',
    });
    expect(crossTypeEmpty.isValid).toBe(false);
    const crossMap = new Map(crossTypeEmpty.errors.map((e) => [e.field, e.code]));
    expect(crossMap.get('speechCount')).toBe('TYPE');
    expect(crossMap.get('isOfficer')).toBe('TYPE');

    // 超長或無效 pattern 拋出 ERR_CORE_INVALID_REQUEST
    const overlongPatternSchema: CoreEntitySchema = {
      ...MEMBER_SCHEMA,
      fields: [{ key: 'code', label: '代碼', type: 'string', description: '代碼', pattern: 'a'.repeat(200) }],
    };
    expect(() => coreCheckRecordBySchema(overlongPatternSchema, { code: 'a' })).toThrowError(/正則樣式長度超過安全上限/);

    const invalidPatternSchema: CoreEntitySchema = {
      ...MEMBER_SCHEMA,
      fields: [{ key: 'code', label: '代碼', type: 'string', description: '代碼', pattern: '[unclosed' }],
    };
    expect(() => coreCheckRecordBySchema(invalidPatternSchema, { code: 'a' })).toThrowError(/正則樣式無效/);
  });

  it('coreBuildContextFieldsFromSchema 支援排除與單向收緊脫敏，嚴禁放寬預設脫敏等級', () => {
    // 1. 合法排除與收緊（displayName 原無脫敏 -> truncate；email 原 mask -> drop）
    const tightened = coreBuildContextFieldsFromSchema(MEMBER_SCHEMA, {
      excludeFields: ['tags'],
      extraRedactions: {
        displayName: { mode: 'truncate', maxChars: 10 },
        email: { mode: 'drop' },
      },
    });
    expect(tightened.some((f) => f.key === 'tags')).toBe(false);
    expect(tightened.find((f) => f.key === 'displayName')?.redaction).toEqual({ mode: 'truncate', maxChars: 10 });
    expect(tightened.find((f) => f.key === 'email')?.redaction).toEqual({ mode: 'drop' });

    // 2. 企圖將 drop 放寬為 mask，或將 pseudonymize 放寬為 mask -> 立即拋錯
    expect(() =>
      coreBuildContextFieldsFromSchema(MEMBER_SCHEMA, {
        extraRedactions: { privateNote: { mode: 'mask' } },
      })
    ).toThrowError(/不可將預設脫敏等級/);

    expect(() =>
      coreBuildContextFieldsFromSchema(MEMBER_SCHEMA, {
        extraRedactions: { memberId: { mode: 'mask' } },
      })
    ).toThrowError(/不可將預設脫敏等級/);

    // 3. 同級 truncate 放寬 maxChars 或傳入非法 mode 亦必遭拒
    const truncSchema: CoreEntitySchema = {
      ...MEMBER_SCHEMA,
      fields: [
        {
          key: 'summary',
          label: '摘要',
          type: 'string',
          description: '短摘要',
          redaction: { mode: 'truncate', maxChars: 20 },
        },
      ],
    };
    expect(() =>
      coreBuildContextFieldsFromSchema(truncSchema, {
        extraRedactions: { summary: { mode: 'truncate', maxChars: 500 } },
      })
    ).toThrowError(/不可將 truncate 截斷上限/);

    expect(() =>
      coreBuildContextFieldsFromSchema(truncSchema, {
        extraRedactions: { summary: { mode: 'none' as unknown as 'mask' } },
      })
    ).toThrowError(/無效之脫敏模式/);

    // 收緊 truncate (20 -> 10) 則允許
    const tighterTrunc = coreBuildContextFieldsFromSchema(truncSchema, {
      extraRedactions: { summary: { mode: 'truncate', maxChars: 10 } },
    });
    expect(tighterTrunc[0].redaction).toEqual({ mode: 'truncate', maxChars: 10 });
  });

  it('coreBuildContextBundleSpecFromSchema 一鍵接入 createGasApp 並產出完整脫敏 AI 語境包', () => {
    const env = installGasMockEnv();
    env.setEffectiveUserEmail('owner@example.com');
    env.props[BASE_SYS_KEYS.GOOGLE_CLIENT_ID] = 'schema-bundle-client.apps.googleusercontent.com';
    env.props[BASE_SYS_KEYS.BACKUP_EMAIL] = 'backup@example.com';

    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    env.setFetchHandler(() => ({
      code: 200,
      text: JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: 'schema-bundle-client.apps.googleusercontent.com',
        sub: 'sub-owner',
        email: 'owner@example.com',
        email_verified: true,
        exp: futureExp,
      }),
    }));

    const bundleSpec = coreBuildContextBundleSpecFromSchema(MEMBER_SCHEMA, {
      bundleId: 'club.members',
      minRole: 'ADMIN',
      extraBusinessRules: ['匯出前已剔除敏感內部備註。'],
      loadRecords: () => ({
        dataVersion: '2026-07-01',
        records: [
          {
            memberId: 'TM-001',
            displayName: '林教育',
            email: 'vpe@example.com',
            status: 'ACTIVE',
            joinDate: '2026-04-01',
            speechCount: 15,
            isOfficer: true,
            tags: ['講評'],
            privateNote: '絕不可外洩的秘密電話 0912345678',
            meta: { pathway: 'Dynamic Leadership' },
          },
        ],
      }),
    });

    const app = createGasApp({ contextBundles: [bundleSpec] });
    app.initOrVerifySystem();
    const recoveryLog = env.logs.find((l) => l.includes('離線緊急救援碼 (僅顯示這一次): '));
    const recoveryCode = recoveryLog ? recoveryLog.split(': ').pop()?.trim() || '' : '';
    const unlock = app.dispatch({
      action: 'auth.unlockRecovery',
      auth: { idToken: 'tok-owner', deviceId: 'dev-o' },
      payload: { recoveryCode, stableFingerprintHash: 'fp-o' },
    }).data as { deviceId: string; deviceToken: string };

    const res = app.dispatch({
      action: 'export.contextBundle',
      auth: {
        idToken: 'tok-owner',
        deviceId: unlock.deviceId,
        deviceToken: unlock.deviceToken,
        stableFingerprintHash: 'fp-o',
      },
      payload: { bundleId: 'club.members', format: 'ai-md' },
    });
    expect(res.ok).toBe(true);
    const data = res.data as CoreContextBundleResult;
    expect(data.content).toContain('非 ACTIVE 會員不具幹部投票資格');
    expect(data.content).toContain('匯出前已剔除敏感內部備註');
    expect(data.content).toContain('`ACTIVE`=正式會員');
    expect(data.content).toContain('M-01');
    expect(data.content).not.toContain('TM-001');
    expect(data.content).not.toContain('0912345678');
  });
});
