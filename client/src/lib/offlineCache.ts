/**
 * @file offlineCache.ts
 * @description Keeps the last copy of what the phone showed (Board list, session headers, chat
 * windows) in IndexedDB, mirrored in memory. The app reads it before its first render, so pages
 * paint the saved copy at once and then fetch only what changed. Every storage call is guarded:
 * when IndexedDB is missing or blocked, the cache lives in memory for the tab and the app behaves
 * as before.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const DB_NAME = "ccam-offline";
const STORE = "kv";
/** Most entries kept; the least recently written are dropped past this. */
const MAX_ENTRIES = 80;
/** Writes are batched so a busy chat doesn't write on every poll. */
const FLUSH_MS = 800;

interface Entry {
  value: unknown;
  at: number;
}

const memory = new Map<string, Entry>();
const dirty = new Set<string>();
const removed = new Set<string>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let warmPromise: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Open the database once; null when IndexedDB can't be used here. */
function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/**
 * Load every saved entry into memory. Resolves after `timeoutMs` at the latest, so a slow or
 * broken storage never holds up the app; entries that arrive later are still used.
 */
export function warmOfflineCache(timeoutMs = 400): Promise<void> {
  if (!warmPromise) {
    warmPromise = (async () => {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE, "readonly");
          const store = tx.objectStore(STORE);
          const keysReq = store.getAllKeys();
          const valsReq = store.getAll();
          tx.oncomplete = () => {
            const keys = keysReq.result as string[];
            const vals = valsReq.result as Entry[];
            keys.forEach((key, i) => {
              // Something written during the load is newer than the saved copy.
              if (!memory.has(key) && !removed.has(key) && vals[i]) memory.set(key, vals[i]);
            });
            resolve();
          };
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    })();
  }
  return Promise.race([warmPromise, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

/** The saved value for `key`, or undefined. */
export function readOffline<T>(key: string): T | undefined {
  return memory.get(key)?.value as T | undefined;
}

/** Save `value` under `key` (memory now, IndexedDB shortly after). */
export function writeOffline(key: string, value: unknown): void {
  memory.set(key, { value, at: Date.now() });
  removed.delete(key);
  dirty.add(key);
  scheduleFlush();
}

/** Forget `key`. */
export function removeOffline(key: string): void {
  memory.delete(key);
  dirty.delete(key);
  removed.add(key);
  scheduleFlush();
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, FLUSH_MS);
}

/** Write pending changes and drop the oldest entries past the limit. */
async function flush(): Promise<void> {
  if (memory.size > MAX_ENTRIES) {
    const oldest = [...memory.entries()]
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, memory.size - MAX_ENTRIES);
    for (const [key] of oldest) removeOffline(key);
  }
  const db = await openDb();
  if (!db) {
    dirty.clear();
    removed.clear();
    return;
  }
  const puts = [...dirty];
  const dels = [...removed];
  dirty.clear();
  removed.clear();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    for (const key of puts) {
      const entry = memory.get(key);
      if (entry) store.put(entry, key);
    }
    for (const key of dels) store.delete(key);
  } catch {
    // Quota or a closed database: the memory copy still serves this tab.
  }
}

// Save pending writes when the phone puts the tab away (it may never come back).
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && (dirty.size || removed.size)) {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      void flush();
    }
  });
}

/** Tests only: clear memory and state between cases. */
export function __resetOfflineCacheForTests(): void {
  memory.clear();
  dirty.clear();
  removed.clear();
  dbPromise = null;
  warmPromise = null;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
}
