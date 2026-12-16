/**
 * @layer base
 * @responsibility 系統安全與異常告警節流寄信（同告警碼 2 小時內僅寄一次＋寄信配額底線保護）
 * @sideEffects CacheService, PropertiesService, Session, MailApp
 * @invariants 剩餘每日寄信配額 <= MAIL_ALERT_MIN_QUOTA 時必須停止寄信；相同 alertCode 於 7200 秒內不重複寄送
 */

import { BASE_DEFAULTS, BASE_SYS_KEYS, baseBuildCacheKey } from './config';

/** 節流寄發系統告警信（同告警碼 2 小時內僅寄一次） */
export function baseSendAlertOnce(alertCode: string, subject: string, body: string): boolean {
  const cache = CacheService.getScriptCache();
  const dedupKey = baseBuildCacheKey('AUTH', 'sys', 'alert', alertCode);
  if (cache.get(dedupKey)) {
    return false;
  }

  const props = PropertiesService.getScriptProperties();
  const backupEmail = (
    props.getProperty(BASE_SYS_KEYS.BACKUP_EMAIL) ||
    Session.getEffectiveUser().getEmail() ||
    ''
  ).trim();
  if (!backupEmail) {
    return false;
  }

  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining <= BASE_DEFAULTS.MAIL_ALERT_MIN_QUOTA) {
    return false;
  }

  cache.put(dedupKey, '1', BASE_DEFAULTS.ALERT_DEDUP_TTL_SEC);
  MailApp.sendEmail({
    to: backupEmail,
    subject: `[gas-core 系統告警] ${subject}`,
    body: `${body}\n\n發生時間：${new Date().toISOString()}`,
  });
  return true;
}
