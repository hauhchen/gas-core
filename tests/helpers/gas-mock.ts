/**
 * Vitest 專用的記憶體版 Google Apps Script (GAS V8) Runtime Mock
 * 涵蓋 DriveApp、SpreadsheetApp、CacheService、PropertiesService、LockService、Utilities、MailApp、UrlFetchApp、Session、ScriptApp、Logger
 */
import crypto from 'node:crypto';
import { baseResetRuntimeCache } from '../../src/base/config';

export interface MockSentEmail {
  to: string;
  subject: string;
  body: string;
  attachments?: unknown[];
}

export interface MockFileState {
  id: string;
  name: string;
  content: string;
  mimeType: string;
  description: string;
  trashed: boolean;
  lastUpdated: Date;
  parentFolder: MockFolderState;
}

export interface MockFolderState {
  id: string;
  name: string;
  trashed: boolean;
  folders: MockFolderState[];
  files: MockFileState[];
}

export interface MockSheetState {
  name: string;
  rows: unknown[][];
  frozenRows: number;
}

export interface MockSpreadsheetState {
  id: string;
  name: string;
  sheets: MockSheetState[];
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
  setFetchHandler: (handler: (url: string) => { code: number; text: string }) => void;
  getRawFileContent: (pathSegments: string[]) => string | null;
  listFolderFileNames: (pathSegments: string[]) => string[];
  setFileLastUpdated: (pathSegments: string[], nextDate: Date) => void;
  getSpreadsheetByName: (name: string) => MockSpreadsheetState | null;
  reset: () => void;
}

function toSignedBytes(buf: Buffer): number[] {
  return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
}

function fromSignedBytes(bytes: number[]): Buffer {
  return Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b)));
}

function createIterator<T>(items: T[]) {
  let idx = 0;
  return {
    hasNext: () => idx < items.length,
    next: () => items[idx++],
  };
}

function createBlob(data: string | number[], mimeType = 'application/octet-stream', name = 'blob') {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : fromSignedBytes(data);
  let blobName = name;
  const blobObj = {
    getBytes: () => toSignedBytes(buf),
    getDataAsString: (_charset?: string) => buf.toString('utf8'),
    getContentType: () => mimeType,
    getName: () => blobName,
    setName: (nextName: string) => {
      blobName = nextName;
      return blobObj;
    },
    copyBlob: () => createBlob(toSignedBytes(buf), mimeType, blobName),
  };
  return blobObj;
}

export function installGasMockEnv(): GasMockEnv {
  let idCounter = 1;
  const nextId = (prefix: string) => `${prefix}_${String(idCounter++).padStart(10, '0')}`;

  const props: Record<string, string> = {};
  const cache = new Map<string, { value: string; expiresAt: number }>();
  const sentEmails: MockSentEmail[] = [];
  const logs: string[] = [];
  const triggers: string[] = [];
  const rootFolders: MockFolderState[] = [];
  const folderById = new Map<string, MockFolderState>();
  const fileById = new Map<string, MockFileState>();
  const spreadsheets = new Map<string, MockSpreadsheetState>();

  const driveMyDrive: MockFolderState = {
    id: 'my_drive_root',
    name: 'My Drive',
    trashed: false,
    folders: [],
    files: [],
  };
  folderById.set(driveMyDrive.id, driveMyDrive);

  const rpcCounts = { getFolderById: 0 };
  let mailQuota = 100;
  let mailSendError: Error | null = null;
  let effectiveUserEmail = 'owner@example.com';
  let lockBusy = false;
  let fetchHandler: (url: string) => { code: number; text: string } = () => ({
    code: 400,
    text: JSON.stringify({ error: 'unmocked_fetch' }),
  });

  function wrapSheet(sheetState: MockSheetState) {
    return {
      getName: () => sheetState.name,
      getLastRow: () => sheetState.rows.length,
      setFrozenRows: (n: number) => {
        sheetState.frozenRows = n;
      },
      getDataRange: () => ({
        getValues: () => sheetState.rows.map((r) => [...r]),
      }),
      getRange: (startRow: number, startCol: number, numRows: number, numCols: number) => ({
        setValues: (values: unknown[][]) => {
          for (let r = 0; r < numRows; r++) {
            const rowIdx = startRow - 1 + r;
            while (sheetState.rows.length <= rowIdx) {
              sheetState.rows.push([]);
            }
            const targetRow = sheetState.rows[rowIdx];
            for (let c = 0; c < numCols; c++) {
              targetRow[startCol - 1 + c] = values[r][c];
            }
          }
        },
        getValues: () => {
          const result: unknown[][] = [];
          for (let r = 0; r < numRows; r++) {
            const rowIdx = startRow - 1 + r;
            const srcRow = sheetState.rows[rowIdx] || [];
            const sliced: unknown[] = [];
            for (let c = 0; c < numCols; c++) {
              sliced.push(srcRow[startCol - 1 + c] ?? '');
            }
            result.push(sliced);
          }
          return result;
        },
      }),
    };
  }

  function wrapSpreadsheet(ssState: MockSpreadsheetState) {
    return {
      getId: () => ssState.id,
      getName: () => ssState.name,
      getSheets: () => ssState.sheets.map(wrapSheet),
      getSheetByName: (name: string) => {
        const found = ssState.sheets.find((s) => s.name === name);
        return found ? wrapSheet(found) : null;
      },
      insertSheet: (name: string) => {
        const created: MockSheetState = { name, rows: [], frozenRows: 0 };
        ssState.sheets.push(created);
        return wrapSheet(created);
      },
    };
  }

  function wrapFile(state: MockFileState) {
    return {
      getId: () => state.id,
      getName: () => state.name,
      setName: (name: string) => {
        state.name = name;
      },
      getMimeType: () => state.mimeType,
      getBlob: () => {
        if (state.mimeType === 'application/vnd.google-apps.spreadsheet') {
          throw new Error('Unexpected getBlob() on Google Spreadsheet (would convert to PDF)');
        }
        return createBlob(state.content, state.mimeType, state.name);
      },
      setContent: (next: string) => {
        state.content = next;
        state.lastUpdated = new Date(state.lastUpdated.getTime() + 1000);
      },
      getLastUpdated: () => state.lastUpdated,
      getSize: () => Buffer.byteLength(state.content, 'utf8'),
      isTrashed: () => state.trashed,
      setTrashed: (trashed: boolean) => {
        state.trashed = trashed;
      },
      setDescription: (desc: string) => {
        state.description = desc;
      },
      getDescription: () => state.description,
      getUrl: () => `https://drive.google.com/file/d/${state.id}/view`,
      makeCopy: (copyName: string, destFolderWrapped?: { getId: () => string }) => {
        const targetFolder = destFolderWrapped ? folderById.get(destFolderWrapped.getId()) || state.parentFolder : state.parentFolder;
        const copied: MockFileState = {
          id: nextId('file'),
          name: copyName,
          content: state.content,
          mimeType: state.mimeType,
          description: state.description,
          trashed: false,
          lastUpdated: new Date(Date.now() + idCounter * 10),
          parentFolder: targetFolder,
        };
        targetFolder.files.push(copied);
        fileById.set(copied.id, copied);
        return wrapFile(copied);
      },
      moveTo: (destFolderWrapped: { getId: () => string }) => {
        const destFolder = folderById.get(destFolderWrapped.getId());
        if (!destFolder) {
          throw new Error(`Destination folder not found: ${destFolderWrapped.getId()}`);
        }
        state.parentFolder.files = state.parentFolder.files.filter((f) => f.id !== state.id);
        state.parentFolder = destFolder;
        destFolder.files.push(state);
        return wrapFile(state);
      },
    };
  }

  function wrapFolder(state: MockFolderState) {
    return {
      getId: () => state.id,
      getName: () => state.name,
      isTrashed: () => state.trashed,
      getFolders: () => createIterator(state.folders.map(wrapFolder)),
      getFoldersByName: (name: string) =>
        createIterator(state.folders.filter((f) => f.name === name).map(wrapFolder)),
      createFolder: (name: string) => {
        const child: MockFolderState = {
          id: nextId('fld'),
          name,
          trashed: false,
          folders: [],
          files: [],
        };
        state.folders.push(child);
        folderById.set(child.id, child);
        return wrapFolder(child);
      },
      getFiles: () => createIterator(state.files.map(wrapFile)),
      getFilesByName: (name: string) =>
        createIterator(state.files.filter((f) => f.name === name).map(wrapFile)),
      createFile: (nameOrBlob: unknown, content?: string, mimeType?: string) => {
        if (typeof nameOrBlob === 'string') {
          const fileState: MockFileState = {
            id: nextId('file'),
            name: nameOrBlob,
            content: content ?? '',
            mimeType: mimeType ?? 'application/json',
            description: '',
            trashed: false,
            lastUpdated: new Date(Date.now() + idCounter * 10),
            parentFolder: state,
          };
          state.files.push(fileState);
          fileById.set(fileState.id, fileState);
          return wrapFile(fileState);
        }
        const blob = nameOrBlob as ReturnType<typeof createBlob>;
        const fileState: MockFileState = {
          id: nextId('file'),
          name: blob.getName(),
          content: blob.getDataAsString('UTF-8'),
          mimeType: blob.getContentType(),
          description: '',
          trashed: false,
          lastUpdated: new Date(Date.now() + idCounter * 10),
          parentFolder: state,
        };
        state.files.push(fileState);
        fileById.set(fileState.id, fileState);
        return wrapFile(fileState);
      },
    };
  }

  const g = globalThis as Record<string, unknown>;

  g.Logger = {
    log: (msg: unknown) => {
      logs.push(String(msg));
    },
  };

  const GAS_PROP_MAX_VALUE_BYTES = 9 * 1024;
  const GAS_PROP_MAX_TOTAL_BYTES = 500 * 1024;
  const GAS_CACHE_MAX_TTL_SEC = 21600;
  const GAS_CACHE_MAX_KEY_LEN = 250;
  const GAS_CACHE_MAX_VALUE_BYTES = 100 * 1024;

  g.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k: string) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
      setProperty: (k: string, v: string) => {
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
      tryLock: (_waitMs: number) => !lockBusy,
      waitLock: (_waitMs: number) => {
        if (lockBusy) {
          throw new Error('Lock timeout');
        }
      },
      releaseLock: () => {},
    }),
  };

  g.DriveApp = {
    getFolderById: (id: string) => {
      rpcCounts.getFolderById += 1;
      const f = folderById.get(id);
      if (!f) throw new Error(`Folder not found: ${id}`);
      return wrapFolder(f);
    },
    getFileById: (id: string) => {
      const file = fileById.get(id);
      if (!file) throw new Error(`File not found: ${id}`);
      return wrapFile(file);
    },
    getFoldersByName: (name: string) =>
      createIterator(rootFolders.filter((f) => f.name === name).map(wrapFolder)),
    createFolder: (name: string) => {
      const f: MockFolderState = {
        id: nextId('root'),
        name,
        trashed: false,
        folders: [],
        files: [],
      };
      rootFolders.push(f);
      folderById.set(f.id, f);
      return wrapFolder(f);
    },
  };

  g.SpreadsheetApp = {
    create: (name: string) => {
      const id = nextId('sheet');
      const ssState: MockSpreadsheetState = {
        id,
        name,
        sheets: [{ name: 'Sheet1', rows: [], frozenRows: 0 }],
      };
      spreadsheets.set(id, ssState);
      const driveFile: MockFileState = {
        id,
        name,
        content: '',
        mimeType: 'application/vnd.google-apps.spreadsheet',
        description: '',
        trashed: false,
        lastUpdated: new Date(Date.now() + idCounter * 10),
        parentFolder: driveMyDrive,
      };
      driveMyDrive.files.push(driveFile);
      fileById.set(id, driveFile);
      return wrapSpreadsheet(ssState);
    },
    openById: (id: string) => {
      const ss = spreadsheets.get(id);
      if (!ss) throw new Error(`Spreadsheet not found: ${id}`);
      return wrapSpreadsheet(ss);
    },
  };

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
      const yyyy = date.getUTCFullYear();
      const MM = pad(date.getUTCMonth() + 1);
      const dd = pad(date.getUTCDate());
      const HH = pad(date.getUTCHours());
      const mm = pad(date.getUTCMinutes());
      const ss = pad(date.getUTCSeconds());
      return fmt
        .replace('yyyy', String(yyyy))
        .replace('MM', MM)
        .replace('dd', dd)
        .replace('HH', HH)
        .replace('mm', mm)
        .replace('ss', ss);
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

  function findFolderByPath(pathSegments: string[]): MockFolderState | null {
    if (rootFolders.length === 0) return null;
    let current: MockFolderState | undefined = rootFolders[0];
    for (const seg of pathSegments) {
      current = current?.folders.find((f) => !f.trashed && f.name === seg);
      if (!current) return null;
    }
    return current ?? null;
  }

  baseResetRuntimeCache();

  return {
    props,
    cache,
    sentEmails,
    logs,
    triggers,
    rootFolders,
    spreadsheets,
    rpcCounts,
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
      lockBusy = isBusy;
    },
    setFetchHandler: (handler) => {
      fetchHandler = handler;
    },
    getRawFileContent: (pathSegments) => {
      const folder = findFolderByPath(pathSegments.slice(0, -1));
      const fileName = pathSegments[pathSegments.length - 1];
      const file = folder?.files.find((f) => !f.trashed && f.name === fileName);
      return file ? file.content : null;
    },
    listFolderFileNames: (pathSegments) => {
      const folder = findFolderByPath(pathSegments);
      return folder ? folder.files.filter((f) => !f.trashed).map((f) => f.name) : [];
    },
    setFileLastUpdated: (pathSegments, nextDate) => {
      const folder = findFolderByPath(pathSegments.slice(0, -1));
      const fileName = pathSegments[pathSegments.length - 1];
      const file = folder?.files.find((f) => !f.trashed && f.name === fileName);
      if (file) {
        file.lastUpdated = nextDate;
      }
    },
    getSpreadsheetByName: (name) => {
      for (const ss of spreadsheets.values()) {
        if (ss.name === name) return ss;
      }
      return null;
    },
    reset: () => {
      baseResetRuntimeCache();
    },
  };
}
