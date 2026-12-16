import { describe, expect, it } from 'vitest';
import {
  BASE_ERRORS,
  baseAssertSafeFileName,
  baseComputeJsonDiff,
  baseDeepCloneJson,
  baseIsCryptoEnvelope,
  baseMaskSensitiveString,
  baseProjectJsonLang,
  baseSanitizeSheetCell,
} from '../../../src/base';
import { GasAppError } from '../../../src/types/error';

describe('base/json-utils (pure functions)', () => {
  it('baseAssertSafeFileName 應攔截路徑穿越、斜線與空字串', () => {
    expect(baseAssertSafeFileName('orders.json')).toBe('orders.json');

    for (const bad of ['', '   ', '../secret.json', 'sub/file.json', 'sub\\file.json']) {
      try {
        baseAssertSafeFileName(bad);
        expect.unreachable(`應拒絕非法檔名: ${bad}`);
      } catch (err) {
        expect(err).toBeInstanceOf(GasAppError);
        expect((err as GasAppError).code).toBe(BASE_ERRORS.ERR_BASE_INVALID_PAYLOAD);
      }
    }
  });

  it('baseProjectJsonLang 應遞迴展開對應語系並移除變體欄位', () => {
    const raw = {
      title: '預設標題',
      'title--en': 'English Title',
      nested: { desc: '預設', 'desc--en': 'English Desc' },
      list: [{ label: '項目', 'label--en': 'Item' }],
    };
    const projected = baseProjectJsonLang(raw, 'en') as Record<string, unknown>;
    expect(projected.title).toBe('English Title');
    expect(projected['title--en']).toBeUndefined();
    expect((projected.nested as Record<string, unknown>).desc).toBe('English Desc');
    expect(((projected.list as Array<Record<string, unknown>>)[0]).label).toBe('Item');
  });

  it('baseComputeJsonDiff 與 baseDeepCloneJson 應正確比對差異且不污染原物件', () => {
    const original = { name: 'A', meta: { count: 1 } };
    const cloned = baseDeepCloneJson(original);
    cloned.meta.count = 99;
    expect(original.meta.count).toBe(1);

    const diff = baseComputeJsonDiff({ name: 'A', same: true }, { name: 'B', same: true, added: 2 });
    expect(diff).toEqual({
      name: { before: 'A', after: 'B' },
      added: { before: undefined, after: 2 },
    });
  });

  it('baseMaskSensitiveString 與 baseSanitizeSheetCell 應正確脫敏並防範公式注入', () => {
    expect(baseMaskSensitiveString('0912345678')).toBe('09***8');
    expect(baseMaskSensitiveString('王明')).toBe('***');
    expect(baseMaskSensitiveString('')).toBe('');

    expect(baseSanitizeSheetCell('normal text')).toBe('normal text');
    expect(baseSanitizeSheetCell('=HYPERLINK("http://evil")')).toBe(`'=HYPERLINK("http://evil")`);
    expect(baseSanitizeSheetCell('+SUM(A1:A2)')).toBe(`'+SUM(A1:A2)`);
    expect(baseSanitizeSheetCell('-1+1')).toBe(`'-1+1`);
    expect(baseSanitizeSheetCell('@cmd')).toBe(`'@cmd`);
  });

  it('baseIsCryptoEnvelope 應準確辨識加密信封結構', () => {
    expect(baseIsCryptoEnvelope({ ciphertext: 'abc', iv: 'def', mac: 'ghi' })).toBe(true);
    expect(baseIsCryptoEnvelope({ title: 'plain json' })).toBe(false);
    expect(baseIsCryptoEnvelope(null)).toBe(false);
  });
});
