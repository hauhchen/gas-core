/**
 * @layer testing
 * @responsibility 提供記憶體版 DriveApp、SpreadsheetApp 與 Blob 模擬器（供 gas-core/testing 測試夾具內部組裝）
 * @sideEffects 無（純記憶體狀態，僅供 Node / Vitest 測試使用，嚴禁進入 GAS bundle）
 * @invariants 忠實攔截 Spreadsheet 呼叫 getBlob() 轉 PDF 雷區；支援故障注入（driveQuotaExceeded）與 RPC 計數
 */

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

export function toSignedBytes(buf: Buffer): number[] {
  return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
}

export function fromSignedBytes(bytes: number[]): Buffer {
  return Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b)));
}

export function createIterator<T>(items: T[]) {
  let idx = 0;
  return {
    hasNext: () => idx < items.length,
    next: () => items[idx++],
  };
}

export function createBlob(data: string | number[], mimeType = 'application/octet-stream', name = 'blob') {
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

export function createDriveAndSheetRuntime(isDriveQuotaExceeded: () => boolean) {
  let idCounter = 1;
  const nextId = (prefix: string) => `${prefix}_${String(idCounter++).padStart(10, '0')}`;

  const rootFolders: MockFolderState[] = [];
  const folderById = new Map<string, MockFolderState>();
  const fileById = new Map<string, MockFileState>();
  const spreadsheets = new Map<string, MockSpreadsheetState>();
  const rpcCounts = { getFolderById: 0 };

  const driveMyDrive: MockFolderState = {
    id: 'my_drive_root',
    name: 'My Drive',
    trashed: false,
    folders: [],
    files: [],
  };
  folderById.set(driveMyDrive.id, driveMyDrive);

  function assertDriveQuota(): void {
    if (isDriveQuotaExceeded()) {
      throw new Error('Service invoked too many times for one day: drive');
    }
  }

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
        assertDriveQuota();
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
        assertDriveQuota();
        const targetFolder = destFolderWrapped
          ? folderById.get(destFolderWrapped.getId()) || state.parentFolder
          : state.parentFolder;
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
        assertDriveQuota();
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
        assertDriveQuota();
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

  const DriveApp = {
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
      assertDriveQuota();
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

  const SpreadsheetApp = {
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

  function findFolderByPath(pathSegments: string[]): MockFolderState | null {
    if (rootFolders.length === 0) return null;
    let current: MockFolderState | undefined = rootFolders[0];
    for (const seg of pathSegments) {
      current = current?.folders.find((f) => !f.trashed && f.name === seg);
      if (!current) return null;
    }
    return current ?? null;
  }

  return {
    rootFolders,
    spreadsheets,
    rpcCounts,
    DriveApp,
    SpreadsheetApp,
    findFolderByPath,
  };
}
