/**
 * @layer base
 * @responsibility 輕量當日時間桶計數緩衝（CacheService）與 90 天統計持久化（_vault/_analytics-daily.json）
 * @sideEffects CacheService, DriveApp (via storage), Utilities
 * @invariants 持久化檔案僅保留最新 ANALYTICS_RETENTION_DAYS (90) 天；即時合併一律取 Math.max 避免快取回寫覆蓋較大值
 */

import type { BaseDailyMetricsRecord, BaseDailyMetricsStore } from '../types/base';
import { BASE_DEFAULTS, baseBuildCacheKey } from './config';
import { baseReadJson, baseWriteJson } from './storage';

/** 取得今日 yyyy-MM-dd 日期字串 */
function getTodayDateStr(): string {
  return Utilities.formatDate(new Date(), BASE_DEFAULTS.TIMEZONE, 'yyyy-MM-dd');
}

/** 產生單一指標日桶快取鍵 */
function buildMetricCacheKey(orgType: string, tenantId: string, dateStr: string, metricName: string): string {
  return baseBuildCacheKey('METRIC', orgType, tenantId, `${dateStr}_${metricName}`);
}

/** 遞增當日指定指標計數器（透過 CacheService 緩衝，零 Drive 寫入開銷） */
export function baseIncrementMetric(
  orgType: string,
  tenantId: string,
  metricName: string,
  delta = 1
): number {
  const cache = CacheService.getScriptCache();
  const dateStr = getTodayDateStr();
  const key = buildMetricCacheKey(orgType, tenantId, dateStr, metricName);
  const current = Number(cache.get(key) || '0');
  const next = current + Number(delta || 1);
  const ttlSec = Math.min(BASE_DEFAULTS.ANALYTICS_BUCKET_TTL_SEC, BASE_DEFAULTS.CACHE_MAX_TTL_SEC);
  cache.put(key, String(next), ttlSec);
  return next;
}

/** 將 CacheService 中指定日期之指標持久化至 _vault/_analytics-daily.json（自動裁切保留最新 90 天） */
export function baseFlushDailyMetrics(
  orgType: string,
  tenantId: string,
  metricKeys: readonly string[],
  targetDate?: string
): BaseDailyMetricsRecord {
  const dateStr = targetDate || getTodayDateStr();
  const cache = CacheService.getScriptCache();

  const existingRes = baseReadJson<BaseDailyMetricsStore>(
    orgType,
    tenantId,
    '_vault',
    BASE_DEFAULTS.ANALYTICS_DAILY_FILE
  );
  const store: BaseDailyMetricsStore =
    existingRes.ok && existingRes.data && existingRes.data.days
      ? existingRes.data
      : { days: {}, updatedAt: new Date().toISOString() };

  const prevCounters = store.days[dateStr]?.counters || {};
  const mergedCounters: Record<string, number> = { ...prevCounters };

  metricKeys.forEach((metricName) => {
    const cacheKey = buildMetricCacheKey(orgType, tenantId, dateStr, metricName);
    const liveVal = Number(cache.get(cacheKey) || '0');
    mergedCounters[metricName] = Math.max(Number(mergedCounters[metricName] || 0), liveVal);
  });

  const nowIso = new Date().toISOString();
  const record: BaseDailyMetricsRecord = {
    date: dateStr,
    counters: mergedCounters,
    flushedAt: nowIso,
  };
  store.days[dateStr] = record;

  const sortedDates = Object.keys(store.days).sort();
  if (sortedDates.length > BASE_DEFAULTS.ANALYTICS_RETENTION_DAYS) {
    const excess = sortedDates.length - BASE_DEFAULTS.ANALYTICS_RETENTION_DAYS;
    for (let i = 0; i < excess; i++) {
      delete store.days[sortedDates[i]];
    }
  }
  store.updatedAt = nowIso;

  baseWriteJson(
    orgType,
    tenantId,
    '_vault',
    BASE_DEFAULTS.ANALYTICS_DAILY_FILE,
    store,
    existingRes.lastUpdated,
    'system-metrics'
  );

  return record;
}

/** 讀取指定日期之指標統計（當日自動合併快取即時值，歷史日期讀持久化檔） */
export function baseReadDailyMetrics(
  orgType: string,
  tenantId: string,
  metricKeys: readonly string[],
  targetDate?: string
): { date: string; counters: Record<string, number>; updatedAt: string } {
  const todayStr = getTodayDateStr();
  const dateStr = targetDate || todayStr;

  const existingRes = baseReadJson<BaseDailyMetricsStore>(
    orgType,
    tenantId,
    '_vault',
    BASE_DEFAULTS.ANALYTICS_DAILY_FILE
  );
  const persistedCounters = existingRes.ok && existingRes.data?.days?.[dateStr]?.counters
    ? existingRes.data.days[dateStr].counters
    : {};

  const cache = CacheService.getScriptCache();
  const counters: Record<string, number> = {};

  metricKeys.forEach((metricName) => {
    const persistedVal = Number(persistedCounters[metricName] || 0);
    if (dateStr === todayStr) {
      const key = buildMetricCacheKey(orgType, tenantId, dateStr, metricName);
      const liveVal = Number(cache.get(key) || '0');
      counters[metricName] = Math.max(persistedVal, liveVal);
    } else {
      counters[metricName] = persistedVal;
    }
  });

  return {
    date: dateStr,
    counters,
    updatedAt: new Date().toISOString(),
  };
}
