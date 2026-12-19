/**
 * @layer admin-shell
 * @responsibility 極簡前端固定文案字典查詢（t(key, fallback)），呼應 gas-core lang 多語系契約
 * @sideEffects 無
 * @invariants 查無鍵值時必回傳 fallback，永不回傳空字串或拋例外
 */

import type { TranslateFn } from '../types';

const BUILTIN_MESSAGES: Readonly<Record<string, Record<string, string>>> = Object.freeze({
  'zh-TW': {
    'nav.profile': '個人設定與主題',
    'nav.backHome': '返回首頁',
    'status.readonly': '唯讀維護模式',
    'status.normal': '正常運作',
  },
  en: {
    'nav.profile': 'Profile & Theme',
    'nav.backHome': 'Back to Home',
    'status.readonly': 'Read-Only Mode',
    'status.normal': 'Online',
  },
});

/** 建立依語系查詢之精簡翻譯函式 */
export function createTranslator(lang = 'zh-TW', extra?: Record<string, string>): TranslateFn {
  const baseDict = BUILTIN_MESSAGES[lang] || BUILTIN_MESSAGES['zh-TW'];
  return (key, fallback) => extra?.[key] || baseDict[key] || fallback;
}
