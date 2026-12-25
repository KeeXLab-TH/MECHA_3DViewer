import type { ParsedStepModel } from '../types/step';

const DB_NAME = 'initial-3d-viewer-v2';
const DB_VERSION = 1;
const MAX_ENTRIES = 8;
const LAST_OPENED_STORAGE_KEY = 'initial-3d-viewer:last-opened';

export interface RecentEntry {
  key: string;
  name: string;
  size: number;
  savedAt: number;
  triangleCount: number;
  instancesCount: number;
  hasColors: boolean;
  thumbnail?: string;
}

export type LastOpenedTarget =
  | { type: 'recent'; key: string; name: string }
  | { type: 'prebaked'; id: string; name: string };

export function normalizeModelName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.(step|stp|s3dz)$/i, '');
}

export function makeCacheKey(fileName: string): string {
  return normalizeModelName(fileName) || fileName.trim().toLowerCase();
}

export function getLastOpened(): LastOpenedTarget | null {
  try {
    const raw = localStorage.getItem(LAST_OPENED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastOpenedTarget;
    if (parsed && (parsed.type === 'recent' || parsed.type === 'prebaked')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function setLastOpened(target: LastOpenedTarget | null): void {
  try {
    if (!target) {
      localStorage.removeItem(LAST_OPENED_STORAGE_KEY);
    } else {
      localStorage.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify(target));
    }
  } catch {
    // ignore storage restrictions
  }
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

export async function listRecent(): Promise<RecentEntry[]> {
  try {
    const db = await openDb();
    const all = (await reqToPromise(
      db.transaction('meta').objectStore('meta').getAll()
    )) as RecentEntry[];

    const sorted = all.sort((a, b) => b.savedAt - a.savedAt);
    const seenNames = new Set<string>();
    const unique: RecentEntry[] = [];
    const duplicateKeys: string[] = [];

    for (const entry of sorted) {
      const norm = normalizeModelName(entry.name);
      if (seenNames.has(norm)) {
        duplicateKeys.push(entry.key);
      } else {
        seenNames.add(norm);
        unique.push(entry);
      }
    }

    // Clean up any legacy duplicate-named entries automatically
    if (duplicateKeys.length > 0) {
      const tx = db.transaction(['meta', 'data'], 'readwrite');
      for (const k of duplicateKeys) {
        tx.objectStore('meta').delete(k);
        tx.objectStore('data').delete(k);
      }
      await txDone(tx);
    }

    db.close();
    return unique;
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

export async function putCached(
  key: string,
  model: ParsedStepModel,
  thumbnail?: string
): Promise<void> {
  const normName = normalizeModelName(model.displayName);
  setLastOpened({ type: 'recent', key, name: model.displayName });

  try {
    const db = await openDb();
    const existing = (await reqToPromise(
      db.transaction('meta').objectStore('meta').getAll()
    )) as RecentEntry[];

    // Remove any older entries with the same normalized file name (even if stored under a different legacy key)
    const sameNameKeys = new Set<string>();
    const others: RecentEntry[] = [];
    for (const entry of existing) {
      if (entry.key === key || normalizeModelName(entry.name) === normName) {
        if (entry.key !== key) sameNameKeys.add(entry.key);
      } else {
        others.push(entry);
      }
    }

    // Evict oldest entries beyond MAX_ENTRIES - 1 (leaving room for the newly saved model)
    const staleKeys = others
      .sort((a, b) => b.savedAt - a.savedAt)
      .slice(Math.max(0, MAX_ENTRIES - 1))
      .map((s) => s.key);

    const meta: RecentEntry = {
      key,
      name: model.displayName,
      size: model.fileSizeBytes,
      savedAt: Date.now(),
      triangleCount: model.metadata.triangleCount,
      instancesCount: model.metadata.instancesCount,
      hasColors: model.metadata.hasColors,
      ...(thumbnail ? { thumbnail } : {}),
    };

    const tx = db.transaction(['meta', 'data'], 'readwrite');
    const metaStore = tx.objectStore('meta');
    const dataStore = tx.objectStore('data');

    for (const oldKey of [...sameNameKeys, ...staleKeys]) {
      metaStore.delete(oldKey);
      dataStore.delete(oldKey);
    }

    metaStore.put(meta);
    dataStore.put(model, key);
    await txDone(tx);
    db.close();
  } catch {
    // Cache is best-effort (private mode / quota)
  }
}

export async function touchCached(key: string): Promise<void> {
  try {
    const db = await openDb();
    const existing = (await reqToPromise(
      db.transaction('meta').objectStore('meta').get(key)
    )) as RecentEntry | undefined;
    if (existing) {
      const updated: RecentEntry = { ...existing, savedAt: Date.now() };
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put(updated);
      await txDone(tx);
      setLastOpened({ type: 'recent', key: updated.key, name: updated.name });
    }
    db.close();
  } catch {
    // ignore
  }
}

export async function deleteCached(key: string): Promise<void> {
  try {
    const db = await openDb();
    const existing = (await reqToPromise(
      db.transaction('meta').objectStore('meta').get(key)
    )) as RecentEntry | undefined;
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('meta').delete(key);
    tx.objectStore('data').delete(key);
    await txDone(tx);
    db.close();

    const last = getLastOpened();
    if (
      last?.type === 'recent' &&
      (last.key === key ||
        (existing && normalizeModelName(last.name) === normalizeModelName(existing.name)))
    ) {
      setLastOpened(null);
    }
  } catch {
    // ignore
  }
}
