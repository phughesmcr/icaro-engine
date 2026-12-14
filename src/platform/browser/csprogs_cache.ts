// Origin: Icaro
/**
 * The IndexedDB driver of the downloaded-program cache (ports/csprogs_cache_port.ts).
 * FTE keeps these in `csprogsvers/<hash>.dat`; Icaro has no file system there,
 * so each is a record of its own database, keyed by hash and size, outside the
 * userdata store and the search path. Every failure reads as a miss.
 * @module
 */

import {
  CSPROGS_CACHE_KEEP,
  type CsprogsCachePort,
} from "../ports/csprogs_cache_port.ts";

const DB_NAME = "icaro-csprogs";
const STORE = "programs"; // key -> the program's bytes
const USED = "used"; // key -> when it was last used, so the bytes stay unread

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (dbPromise !== null) return dbPromise;
  dbPromise = (async () => {
    const idb = globalThis.indexedDB;
    if (idb === undefined || idb === null) return null;
    const req = idb.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
      req.result.createObjectStore(USED);
    };
    return await request(req);
  })().catch(() => null);
  return dbPromise;
}

/** The record's key: the hello's identity */
export function csprogsCacheKey(hash: number, size: number): string {
  return (hash >>> 0).toString(16).padStart(8, "0") + "-" + size;
}

async function get(hash: number, size: number): Promise<Uint8Array | null> {
  try {
    const db = await open();
    if (db === null) return null;
    const key = csprogsCacheKey(hash, size);
    const bytes = await request(
      db.transaction(STORE, "readonly").objectStore(STORE).get(key),
    ) as ArrayBuffer | undefined;
    if (!(bytes instanceof ArrayBuffer)) return null;
    // best effort: it was used now
    db.transaction(USED, "readwrite").objectStore(USED).put(Date.now(), key);
    return new Uint8Array(bytes);
  } catch {
    return null;
  }
}

async function put(
  hash: number,
  size: number,
  data: Uint8Array,
): Promise<void> {
  try {
    const db = await open();
    if (db === null) return;
    const key = csprogsCacheKey(hash, size);
    const tx = db.transaction([STORE, USED], "readwrite");
    tx.objectStore(STORE).put(data.slice().buffer, key);
    tx.objectStore(USED).put(Date.now(), key);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    // keep the most recently used
    const used = db.transaction(USED, "readonly").objectStore(USED);
    const keys = await request(used.getAllKeys());
    const times = await request(
      db.transaction(USED, "readonly").objectStore(USED).getAll(),
    ) as number[];
    const order = keys.map((k, i) => ({ key: k, used: times[i] }))
      .sort((a, b) => b.used - a.used);
    for (const old of order.slice(CSPROGS_CACHE_KEEP)) {
      const drop = db.transaction([STORE, USED], "readwrite");
      drop.objectStore(STORE).delete(old.key);
      drop.objectStore(USED).delete(old.key);
    }
  } catch {
    // an unfilled cache only costs the next download
  }
}

export const csprogsCacheDriver: CsprogsCachePort = { get, put };
