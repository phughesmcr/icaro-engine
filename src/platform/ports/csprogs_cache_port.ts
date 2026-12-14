// Origin: Icaro
/**
 * The cache of programs downloaded from servers (PR 21 of the full CSQC): a
 * core hook for csprogs_download.ts, and the driver that fills it
 * (platform/browser/csprogs_cache.ts). It holds a program by its identity and
 * never reaches the search path. Nothing here touches window, document or
 * navigator at import time.
 * @module
 */

export interface CsprogsCachePort {
  /** The cached program with this hash and size, or null (and on any error) */
  get: (hash: number, size: number) => Promise<Uint8Array | null>;
  /** Keeps the program, dropping the least recently used past CSPROGS_CACHE_KEEP */
  put: (hash: number, size: number, data: Uint8Array) => Promise<void>;
}

/** The programs the cache keeps (the design's 8) */
export const CSPROGS_CACHE_KEEP = 8;

export const csprogsCacheDefaults: Readonly<CsprogsCachePort> = Object.freeze({
  get: (_hash: number, _size: number) => Promise.resolve(null),
  put: (_hash: number, _size: number, _data: Uint8Array) => Promise.resolve(),
});

export const csprogsCachePort: CsprogsCachePort = { ...csprogsCacheDefaults };

/** Installs the whole port. */
export function csprogsCacheInstall(port: CsprogsCachePort): void {
  Object.assign(csprogsCachePort, port);
}
