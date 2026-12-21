import type { ParsedStepModel } from '../types/step';

const DB_NAME = 'initial-3d-viewer-v2';
const DB_VERSION = 1;
const MAX_ENTRIES = 6;

export interface RecentEntry {
  key: string;
  name: string;
  size: number;
  savedAt: number;
  triangleCount: number;
  instancesCount: number;
  hasColors: boolean;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('data')) db.createObjectStore('data');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function makeCacheKey(file: File, tolerance: number): string {
  return `${file.name}|${file.size}|${file.lastModified}|${tolerance}`;
}

export async function listRecent(): Promise<RecentEntry[]> {
  try {
    const db = await openDb();
    const all = (await reqToPromise(
      db.transaction('meta').objectStore('meta').getAll()
    )) as RecentEntry[];
    db.close();
    return all.sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export async function getCached(key: string): Promise<ParsedStepModel | null> {
  try {
    const db = await openDb();
    const data = await reqToPromise(db.transaction('data').objectStore('data').get(key));
    db.close();
    return (data as ParsedStepModel | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function putCached(key: string, model: ParsedStepModel): Promise<void> {
  try {
    const db = await openDb();
    const meta: RecentEntry = {
      key,
      name: model.displayName,
      size: model.fileSizeBytes,
      savedAt: Date.now(),
      triangleCount: model.metadata.triangleCount,
      instancesCount: model.metadata.instancesCount,
      hasColors: model.metadata.hasColors,
    };
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('meta').put(meta);
    tx.objectStore('data').put(model, key);
    await txDone(tx);

    // Keep only the newest MAX_ENTRIES models
    const all = (await reqToPromise(
      db.transaction('meta').objectStore('meta').getAll()
    )) as RecentEntry[];
    const stale = all.sort((a, b) => b.savedAt - a.savedAt).slice(MAX_ENTRIES);
    if (stale.length > 0) {
      const tx2 = db.transaction(['meta', 'data'], 'readwrite');
      for (const s of stale) {
        tx2.objectStore('meta').delete(s.key);
        tx2.objectStore('data').delete(s.key);
      }
      await txDone(tx2);
    }
    db.close();
  } catch {
    // Cache is best-effort (private mode / quota)
  }
}

export async function deleteCached(key: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('meta').delete(key);
    tx.objectStore('data').delete(key);
    await txDone(tx);
    db.close();
  } catch {
    // ignore
  }
}
