import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_ERRORS,
  baseEnsureDailyTrigger,
  baseEnsureWeeklyTrigger,
  baseListTriggerHandlers,
  baseReadSheetTable,
} from '../../../src/base';
import { GasAppError } from '../../../src/types/error';
import { type GasMockEnv, installGasMockEnv } from '../../helpers/gas-mock';

describe('base/sheet-io & trigger-ops', () => {
  let env: GasMockEnv;

  beforeEach(() => {
    env = installGasMockEnv();
  });

  it('baseReadSheetTable 應將試算表轉為保留原始列號的結構化列陣列，缺分頁拋 GasAppError', () => {
    const ss = SpreadsheetApp.create('registrations');
    const sheet = ss.insertSheet('FormResponses');
    sheet.getRange(1, 1, 3, 3).setValues([
      ['id', 'name', 'email'],
      ['R-01', '王小明', 'a@example.com'],
      ['R-02', '林小華', 'b@example.com'],
    ]);

    const table = baseReadSheetTable(ss.getId(), 'FormResponses');
    expect(table.headers).toEqual(['id', 'name', 'email']);
    expect(table.rows).toEqual([
      { rowNumber: 2, record: { id: 'R-01', name: '王小明', email: 'a@example.com' } },
      { rowNumber: 3, record: { id: 'R-02', name: '林小華', email: 'b@example.com' } },
    ]);

    try {
      baseReadSheetTable(ss.getId(), 'MissingTab');
      expect.unreachable('找不到工作表應拋出 GasAppError');
    } catch (err) {
      expect(err).toBeInstanceOf(GasAppError);
      expect((err as GasAppError).code).toBe(BASE_ERRORS.ERR_BASE_STORAGE_NOT_FOUND);
    }
  });

  it('baseEnsureDailyTrigger 與 baseEnsureWeeklyTrigger 應具備冪等性，不重複註冊相同 handler', () => {
    expect(baseEnsureDailyTrigger('runDailyMaintenanceJob', 3)).toBe(true);
    expect(baseEnsureDailyTrigger('runDailyMaintenanceJob', 3)).toBe(false);

    expect(baseEnsureWeeklyTrigger('runWeeklyBackupJob', 'SUNDAY', 4)).toBe(true);
    expect(baseEnsureWeeklyTrigger('runWeeklyBackupJob', 'SUNDAY', 4)).toBe(false);

    expect(baseListTriggerHandlers()).toEqual(['runDailyMaintenanceJob', 'runWeeklyBackupJob']);
    expect(env.triggers.length).toBe(2);
  });
});
