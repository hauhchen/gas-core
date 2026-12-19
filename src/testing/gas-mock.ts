/**
 * @layer testing
 * @responsibility 提供可匯出予本倉與下游專案複用之 GAS V8 記憶體版測試夾具（gas-core/testing），忠實模擬 GAS 配額硬上限與故障注入
 * @sideEffects 掛載 globalThis 模擬 GAS 服務（DriveApp、SpreadsheetApp、CacheService、PropertiesService、LockService、Utilities、MailApp、UrlFetchApp、Session、ScriptApp、Logger、ContentService）
 * @invariants 僅供本機／CI Node 測試環境使用，嚴禁被 types/、base/、core/ 引用；忠實強制 21,600s / 250 字元 / 100KB / 9KB / 500KB GAS 硬上限
 */

import crypto from 'node:crypto';
import { baseResetRuntimeCache } from '../base/config';
import {
  type MockFileState,
  type MockFolderState,
  type MockSheetState,
  type MockSpreadsheetState,
  createBlob,
  createDriveAndSheetRuntime,
  fromSignedBytes,
  toSignedBytes,
} from './mock-drive-sheet';

export type { MockFileState, MockFolderState, MockSheetState, MockSpreadsheetState };

export interface MockSentEmail {
  to: string;
  subject: string;
  body: string;
  attachments?: unknown[];
}

export interface GasMockFaultOptions {
  lockBusy?: boolean;
  cacheQuotaExceeded?: boolean;
  propertiesQuotaExceeded?: boolean;
  driveQuotaExceeded?: boolean;
}

export interface GasMockOptions {
  mailQuota?: number;
  effectiveUserEmail?: string;
  faults?: GasMockFaultOptions;
}

export interface GasMockEnv {
  props: Record<string, string>;
  cache: Map<string, { value: string; expiresAt: number }>;
  sentEmails: MockSentEmail[];
  logs: string[];
  triggers: string[];
  rootFolders: MockFolderState[];
  spreadsheets: Map<string, MockSpreadsheetState>;
  rpcCounts: { getFolderById: number };
  setMailQuota: (quota: number) => void;
  setMailSendError: (err: Error | null) => void;
  setEffectiveUserEmail: (email: string) => void;
  setLockBusy: (isBusy: boolean) => void;
  setFaults: (faults: Partial<GasMockFaultOptions>) => void;
  setFetchHandler: (handler: (url: string) => { code: number; text: string }) => void;
  getRawFileContent: (pathSegments: string[]) => string | null;
  listFolderFileNames: (pathSegments: string[]) => string[];
  setFileLastUpdated: (pathSegments: string[], nextDate: Date) => void;
  getSpreadsheetByName: (name: string) => MockSpreadsheetState | null;
  reset: () => void;
}

const GAS_PROP_MAX_VALUE_BYTES = 9 * 1024;
const GAS_PROP_MAX_TOTAL_BYTES = 500 * 1024;
const GAS_CACHE_MAX_TTL_SEC = 21600;
const GAS_CACHE_MAX_KEY_LEN = 250;
const GAS_CACHE_MAX_VALUE_BYTES = 100 * 1024;

/** 安裝記憶體版 GAS V8 執行期 Mock 至 globalThis（支援配額與鎖競爭故障注入） */
export function installGasMockEnv(options?: GasMockOptions): GasMockEnv {
  const props: Record<string, string> = {};
  const cache = new Map<string, { value: string; expiresAt: number }>();
  const sentEmails: MockSentEmail[] = [];
  const logs: string[] = [];
  const triggers: string[] = [];

  let mailQuota = options?.mailQuota ?? 100;
  let mailSendError: Error | null = null;
  let effectiveUserEmail = options?.effectiveUserEmail ?? 'owner@example.com';
  const faults: Required<GasMockFaultOptions> = {
    lockBusy: Boolean(options?.faults?.lockBusy),
    cacheQuotaExceeded: Boolean(options?.faults?.cacheQuotaExceeded),
    propertiesQuotaExceeded: Boolean(options?.faults?.propertiesQuotaExceeded),
    driveQuotaExceeded: Boolean(options?.faults?.driveQuotaExceeded),
  };
  let fetchHandler: (url: string) => { code: number; text: string } = () => ({
    code: 400,
    text: JSON.stringify({ error: 'unmocked_fetch' }),
  });

  const driveSheet = createDriveAndSheetRuntime(() => faults.driveQuotaExceeded);
  const g = globalThis as Record<string, unknown>;

  g.Logger = {
    log: (msg: unknown) => {
      logs.push(String(msg));
    },
  };

  g.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k: string) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
      setProperty: (k: string, v: string) => {
        if (faults.propertiesQuotaExceeded) {
          throw new Error('Service invoked too many times for one day: properties');
        }
        const keyStr = String(k);
        const valStr = String(v);
        if (Buffer.byteLength(valStr, 'utf8') > GAS_PROP_MAX_VALUE_BYTES) {
          throw new Error(`Property value exceeds GAS 9KB limit (${keyStr})`);
        }
        const nextTotal = Object.entries({ ...props, [keyStr]: valStr }).reduce(
          (sum, [pk, pv]) => sum + Buffer.byteLength(pk, 'utf8') + Buffer.byteLength(pv, 'utf8'),
          0
        );
        if (nextTotal > GAS_PROP_MAX_TOTAL_BYTES) {
          throw new Error('Total properties size exceeds GAS 500KB limit');
        }
        props[keyStr] = valStr;
      },
      deleteProperty: (k: string) => {
        delete props[k];
      },
    }),
  };

  g.CacheService = {
    getScriptCache: () => ({
      get: (k: string) => {
        const entry = cache.get(k);
        if (!entry) return null;
        if (entry.expiresAt <= Date.now()) {
          cache.delete(k);
          return null;
        }
        return entry.value;
      },
      put: (k: string, v: string, ttlSec = 600) => {
        if (faults.cacheQuotaExceeded) {
          throw new Error('Service invoked too many times for one day: cache');
        }
        const keyStr = String(k);
        const valStr = String(v);
        if (keyStr.length > GAS_CACHE_MAX_KEY_LEN) {
          throw new Error(`Cache key exceeds GAS 250-char limit (${keyStr.length})`);
        }
        if (!Number.isFinite(ttlSec) || ttlSec < 1 || ttlSec > GAS_CACHE_MAX_TTL_SEC) {
          throw new Error(`Invalid argument: expirationInSeconds (${ttlSec}) must be between 1 and 21600`);
        }
        if (Buffer.byteLength(valStr, 'utf8') > GAS_CACHE_MAX_VALUE_BYTES) {
          throw new Error(`Cache value exceeds GAS 100KB limit (${keyStr})`);
        }
        cache.set(keyStr, { value: valStr, expiresAt: Date.now() + ttlSec * 1000 });
      },
      remove: (k: string) => {
        cache.delete(k);
      },
      removeAll: (keys: string[]) => {
        keys.forEach((k) => cache.delete(k));
      },
    }),
  };

  g.LockService = {
    getScriptLock: () => ({
      tryLock: (_waitMs: number) => !faults.lockBusy,
      waitLock: (_waitMs: number) => {
        if (faults.lockBusy) {
          throw new Error('Lock timeout');
        }
      },
      releaseLock: () => {},
    }),
  };

  g.DriveApp = driveSheet.DriveApp;
  g.SpreadsheetApp = driveSheet.SpreadsheetApp;

  g.Utilities = {
    Charset: { UTF_8: 'UTF-8' },
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    getUuid: () => crypto.randomUUID(),
    base64Encode: (bytes: number[]) => fromSignedBytes(bytes).toString('base64'),
    base64Decode: (b64: string) => toSignedBytes(Buffer.from(b64, 'base64')),
    base64EncodeWebSafe: (bytes: number[]) => fromSignedBytes(bytes).toString('base64url'),
    newBlob: (data: string | number[], mimeType?: string, name?: string) => createBlob(data, mimeType, name),
    computeDigest: (_alg: string, input: string | number[]) => {
      const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : fromSignedBytes(input);
      return toSignedBytes(crypto.createHash('sha256').update(buf).digest());
    },
    computeHmacSha256Signature: (dataBytes: number[] | string, keyBytes: number[] | string) => {
      const dataBuf = typeof dataBytes === 'string' ? Buffer.from(dataBytes, 'utf8') : fromSignedBytes(dataBytes);
      const keyBuf = typeof keyBytes === 'string' ? Buffer.from(keyBytes, 'utf8') : fromSignedBytes(keyBytes);
      return toSignedBytes(crypto.createHmac('sha256', keyBuf).update(dataBuf).digest());
    },
    formatDate: (date: Date, _tz: string, fmt: string) => {
      const pad = (n: number) => String(n).padStart(2, '0');
      return fmt
        .replace('yyyy', String(date.getUTCFullYear()))
        .replace('MM', pad(date.getUTCMonth() + 1))
        .replace('dd', pad(date.getUTCDate()))
        .replace('HH', pad(date.getUTCHours()))
        .replace('mm', pad(date.getUTCMinutes()))
        .replace('ss', pad(date.getUTCSeconds()));
    },
    zip: (blobs: Array<ReturnType<typeof createBlob>>, name: string) => {
      const merged = blobs.map((b) => `${b.getName()}:${b.getDataAsString('UTF-8')}`).join('\n');
      return createBlob(merged, 'application/zip', name);
    },
  };

  g.MailApp = {
    getRemainingDailyQuota: () => mailQuota,
    sendEmail: (opts: MockSentEmail) => {
      if (mailSendError) {
        throw mailSendError;
      }
      sentEmails.push(opts);
      mailQuota = Math.max(0, mailQuota - 1);
    },
  };

  g.UrlFetchApp = {
    fetch: (url: string) => {
      const res = fetchHandler(url);
      return {
        getResponseCode: () => res.code,
        getContentText: () => res.text,
      };
    },
  };

  g.Session = {
    getEffectiveUser: () => ({
      getEmail: () => effectiveUserEmail,
    }),
  };

  g.ContentService = {
    MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
    createTextOutput: (text: string) => {
      let mime = 'text/plain';
      const out = {
        getContent: () => text,
        getMimeType: () => mime,
        setMimeType: (nextMime: string) => {
          mime = nextMime;
          return out;
        },
      };
      return out;
    },
  };

  g.ScriptApp = {
    WeekDay: {
      SUNDAY: 'SUNDAY',
      MONDAY: 'MONDAY',
      TUESDAY: 'TUESDAY',
      WEDNESDAY: 'WEDNESDAY',
      THURSDAY: 'THURSDAY',
      FRIDAY: 'FRIDAY',
      SATURDAY: 'SATURDAY',
    },
    getProjectTriggers: () => triggers.map((name) => ({ getHandlerFunction: () => name })),
    newTrigger: (fnName: string) => ({
      timeBased: () => ({
        everyDays: () => ({
          atHour: () => ({
            create: () => {
              triggers.push(fnName);
            },
          }),
        }),
        onWeekDay: () => ({
          atHour: () => ({
            create: () => {
              triggers.push(fnName);
            },
          }),
        }),
      }),
    }),
  };

  baseResetRuntimeCache();

  return {
    props,
    cache,
    sentEmails,
    logs,
    triggers,
    rootFolders: driveSheet.rootFolders,
    spreadsheets: driveSheet.spreadsheets,
    rpcCounts: driveSheet.rpcCounts,
    setMailQuota: (q) => {
      mailQuota = q;
    },
    setMailSendError: (err) => {
      mailSendError = err;
    },
    setEffectiveUserEmail: (email) => {
      effectiveUserEmail = email;
    },
    setLockBusy: (isBusy) => {
      faults.lockBusy = isBusy;
    },
    setFaults: (partial) => {
      Object.assign(faults, partial);
    },
    setFetchHandler: (handler) => {
      fetchHandler = handler;
    },
    getRawFileContent: (pathSegments) => {
      const folder = driveSheet.findFolderByPath(pathSegments.slice(0, -1));
      const fileName = pathSegments[pathSegments.length - 1];
      const file = folder?.files.find((f) => !f.trashed && f.name === fileName);
      return file ? file.content : null;
    },
    listFolderFileNames: (pathSegments) => {
      const folder = driveSheet.findFolderByPath(pathSegments);
      return folder ? folder.files.filter((f) => !f.trashed).map((f) => f.name) : [];
    },
    setFileLastUpdated: (pathSegments, nextDate) => {
      const folder = driveSheet.findFolderByPath(pathSegments.slice(0, -1));
      const fileName = pathSegments[pathSegments.length - 1];
      const file = folder?.files.find((f) => !f.trashed && f.name === fileName);
      if (file) {
        file.lastUpdated = nextDate;
      }
    },
    getSpreadsheetByName: (name) => {
      for (const ss of driveSheet.spreadsheets.values()) {
        if (ss.name === name) return ss;
      }
      return null;
    },
    reset: () => {
      baseResetRuntimeCache();
    },
  };
}
