/**
 * @layer core
 * @responsibility 站台輕量指標統計查詢與持久化之極薄治理外殼（全權委派 base/metrics）
 * @sideEffects base/metrics
 * @invariants 查詢統計摘要必為 EDITOR 以上；零直接 CacheService 或 DriveApp 呼叫
 */

import { baseFlushDailyMetrics, baseIncrementMetric, baseReadDailyMetrics } from '../base/metrics';
import type { BaseDailyMetricsRecord } from '../types/base';
import type { CoreAnalyticsSummary, CoreRequestContext } from '../types/core';
import { coreAssertMinRole } from './authz';
import { CORE_DEFAULT_METRIC_KEYS, CORE_DEFAULTS } from './config';

/** 遞增站台當日指標計數器 */
export function coreIncrementSiteMetric(sitePath: string, metricName: string, delta = 1): number {
  return baseIncrementMetric(CORE_DEFAULTS.ORG_NAMESPACE, sitePath, metricName, delta);
}

/** 持久化站台當日統計指標（供每日排程呼叫） */
export function coreFlushSiteMetrics(
  sitePath: string,
  metricKeys?: readonly string[],
  targetDate?: string
): BaseDailyMetricsRecord {
  const keys = metricKeys && metricKeys.length > 0 ? metricKeys : CORE_DEFAULT_METRIC_KEYS;
  return baseFlushDailyMetrics(CORE_DEFAULTS.ORG_NAMESPACE, sitePath, keys, targetDate);
}

/** 讀取當日即時或歷史持久化統計摘要（EDITOR 以上） */
export function coreGetAnalyticsSummary(
  ctx: CoreRequestContext,
  metricKeys?: readonly string[],
  targetDate?: string
): CoreAnalyticsSummary {
  coreAssertMinRole(ctx, 'EDITOR');
  const keys = metricKeys && metricKeys.length > 0 ? metricKeys : CORE_DEFAULT_METRIC_KEYS;
  return baseReadDailyMetrics(CORE_DEFAULTS.ORG_NAMESPACE, ctx.sitePath, keys, targetDate);
}
