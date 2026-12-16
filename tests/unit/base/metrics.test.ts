import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASE_DEFAULTS,
  baseFlushDailyMetrics,
  baseIncrementMetric,
  baseReadDailyMetrics,
  baseReadJson,
  baseWriteJson,
} from '../../../src/base';
import type { BaseDailyMetricsStore } from '../../../src/types/base';
import { installGasMockEnv } from '../../helpers/gas-mock';

describe('base/metrics', () => {
  beforeEach(() => {
    installGasMockEnv();
  });

  it('應能透過 CacheService 累加指標、持久化至 _vault 並合併即時值讀取', () => {
    expect(baseIncrementMetric('site', 'default', 'api.requests')).toBe(1);
    expect(baseIncrementMetric('site', 'default', 'api.requests', 4)).toBe(5);
    expect(baseIncrementMetric('site', 'default', 'public.views', 2)).toBe(2);

    const flushed = baseFlushDailyMetrics('site', 'default', ['api.requests', 'public.views']);
    expect(flushed.counters['api.requests']).toBe(5);
    expect(flushed.counters['public.views']).toBe(2);

    // 持久化後繼續增加，讀取當日應即時反映最新較大值
    baseIncrementMetric('site', 'default', 'api.requests', 3);
    const live = baseReadDailyMetrics('site', 'default', ['api.requests', 'public.views']);
    expect(live.counters['api.requests']).toBe(8);
    expect(live.counters['public.views']).toBe(2);
  });

  it('持久化超過 90 天歷史紀錄時應自動裁切舊日期避免檔案膨脹', () => {
    const seedDays: Record<string, { date: string; counters: Record<string, number>; flushedAt: string }> = {};
    for (let i = 1; i <= 95; i++) {
      const dateStr = `2025-01-${String(i).padStart(2, '0')}`;
      seedDays[dateStr] = { date: dateStr, counters: { 'api.requests': i }, flushedAt: '2025-01-01T00:00:00.000Z' };
    }
    baseWriteJson('site', 'default', '_vault', BASE_DEFAULTS.ANALYTICS_DAILY_FILE, {
      days: seedDays,
      updatedAt: '2025-01-01T00:00:00.000Z',
    });

    baseFlushDailyMetrics('site', 'default', ['api.requests'], '2026-12-18');
    const stored = baseReadJson<BaseDailyMetricsStore>(
      'site',
      'default',
      '_vault',
      BASE_DEFAULTS.ANALYTICS_DAILY_FILE
    );
    expect(stored.ok).toBe(true);
    expect(Object.keys(stored.data?.days || {}).length).toBe(BASE_DEFAULTS.ANALYTICS_RETENTION_DAYS);
    expect(stored.data?.days['2026-12-18']).toBeDefined();
  });
});
