// Origin: Icaro
// LibreQuake's browser installer (web-only, no C source): download, resume,
// hash check, quota and the manifest. The pinned release, the paths its
// entries are stored under, and the unpacking are in
// src/platform/librequake_release.ts. LibreQuake
// (https://github.com/lavenderdotpet/LibreQuake) is a free replacement for
// id1's data: art and maps under the BSD 3-clause licence, QuakeC under the
// GPL-2. Its paks are too big for the client Worker's static assets (25 MiB
// a file), so a pinned release's zip is downloaded once, when a person asks
// for it on the intro page, checked against its SHA-256, unpacked with
// zip.js and kept in the browser's storage under the URLs ?base=librequake
// would fetch. docs/wiki/games.md#librequake covers the choices: hosting, full
// or lite, resume, quota and the CSP.
//
// zip.js is loaded with import() when a download is unpacked, so a page
// that never downloads never fetches it. Nothing here touches window,
// document or navigator at import time.

/// <reference lib="dom" />

import { isFiniteNumber, isJsonObject, parseJson } from "../json.ts";
import type { StorageStore } from "../ports/storage_port.ts";
// @ts-types="../zipjs.d.ts"
import type * as LQZipModule from "@zip.js/zip.js";
import {
  LQ_DOWNLOAD_BASE,
  lqExtract,
  type LQRelease,
  type LQZip,
  UD_LQ_PREFIX,
} from "../librequake_release.ts";
import {
  UD_LQ_MANIFEST,
  UD_LQ_PARTS,
  udErrorField,
  udOpenStore,
} from "./userdata.ts";

/** The manifest lqInstall writes once every file is unpacked */
interface LQManifest {
  readonly version: string;
  readonly variant: string;
  readonly sha256: string;
  readonly files: number;
}

/** A stored part of a download */
interface LQPart {
  readonly key: string;
  readonly offset: number;
  readonly size: number;
}

/** What LQError explains */
type LQErrorKind = "http" | "hash" | "quota";

/** The phase lqInstall's onProgress reports */
type LQPhase = "download" | "verify" | "unpack";

/** lqDownload's options */
interface LQDownloadOpts {
  readonly fetch?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((bytes: number, total: number) => void) | undefined;
  readonly url: string;
}

/** lqInstall's options; store, fetch, zip and freeSpace default to the browser's */
export interface LQInstallOpts {
  readonly store?: StorageStore | null;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly url?: string;
  readonly zip?: LQZip;
  readonly freeSpace?: () => Promise<number>;
  readonly onProgress?: (phase: LQPhase, done: number, total: number) => void;
}

/**
 * A download is kept in parts of this size, so a failed or cancelled one
 * resumes from its last whole part and memory holds one part at a time.
 */
export const LQ_PART_BYTES = 8 * 1024 * 1024;

/** An error the intro page explains: kind is "http", "hash" or "quota". */
export class LQError extends Error {
  declare kind: LQErrorKind;

  constructor(kind: LQErrorKind, message: string) {
    super(message);
    this.name = "LQError";
    this.kind = kind;
  }
}

/** The URL a release downloads from, resolved against base (the page). */
function lqDownloadURL(
  release: LQRelease,
  base: string | undefined,
): string {
  return new URL(LQ_DOWNLOAD_BASE + release.file, base).href;
}

/** The stored manifest, or null when there is none or it isn't whole. */
export async function lqInstalled(
  store: StorageStore | null,
): Promise<LQManifest | null> {
  if (store === null) return null;
  try {
    const blob = await store.get(UD_LQ_MANIFEST);
    if (blob === null) return null;
    const json = parseJson(await blob.text());
    if (!isJsonObject(json)) return null;
    const { version, variant, sha256, files } = json;
    if (
      typeof version !== "string" || typeof variant !== "string" ||
      typeof sha256 !== "string" || !isFiniteNumber(files)
    ) return null;
    return { version, variant, sha256, files };
  } catch {
    return null;
  }
}

// Store key of the part that starts at offset: sorted by name, the parts are
// in file order
function lqPartKey(release: LQRelease, offset: number): string {
  return UD_LQ_PARTS + release.variant + "-" + release.version + "/" +
    String(offset).padStart(12, "0");
}

/**
 * The stored parts of a release's download, in order, as { key, offset,
 * size }, and the bytes they hold. Parts that don't follow on from the ones
 * before (a gap or an overlap) end the list; they and anything after are
 * listed in stale for removal.
 */
export async function lqParts(
  store: StorageStore,
  release: LQRelease,
): Promise<{ parts: LQPart[]; stale: LQPart[]; bytes: number }> {
  const prefix = lqPartKey(release, 0).slice(0, -12);
  const found = (await store.list())
    .filter((i) => i.key.startsWith(prefix))
    .map((i) => ({
      key: i.key,
      offset: Number(i.key.slice(prefix.length)),
      size: i.size,
    }))
    .sort((a, b) => a.offset - b.offset);
  const parts: LQPart[] = [];
  const stale: LQPart[] = [];
  let bytes = 0;
  for (const part of found) {
    if (stale.length === 0 && part.offset === bytes && part.size > 0) {
      parts.push(part);
      bytes += part.size;
    } else {
      stale.push(part);
    }
  }
  return { parts, stale, bytes };
}

// For cleanup: what stays behind mustn't replace the error, or the success,
// that the cleanup follows
function lqDiscard(store: StorageStore, key: string): Promise<void> {
  return store.remove(key).catch(() => {});
}

/** Removes every stored part of every LibreQuake download. */
async function lqRemoveParts(store: StorageStore): Promise<void> {
  for (const { key } of await store.list()) {
    if (key.startsWith(UD_LQ_PARTS)) await lqDiscard(store, key);
  }
}

function lqIsQuota(e: unknown): boolean {
  return udErrorField(e, "name") === "QuotaExceededError";
}

/**
 * Downloads a release's zip into the store in parts, resuming from the parts
 * already there with a Range request; a server that answers it with the
 * whole file (200) starts it over. Resolves to the zip as one Blob made of
 * the stored parts. opts: { fetch, signal, onProgress(bytes, total), url }.
 * Received bytes are stored before an error or a cancel is passed on, so
 * the next try resumes after them.
 */
export async function lqDownload(
  store: StorageStore,
  release: LQRelease,
  opts: LQDownloadOpts,
): Promise<Blob> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const onProgress = opts.onProgress ?? (() => {});

  let { parts, stale, bytes } = await lqParts(store, release);
  for (const part of stale) await store.remove(part.key);
  if (bytes > release.size) {
    for (const part of parts) await store.remove(part.key);
    parts = [];
    bytes = 0;
  }

  if (bytes < release.size) {
    const headers: Record<string, string> = bytes > 0 ?
      { Range: "bytes=" + bytes + "-" } :
      {};
    const response = await doFetch(opts.url, {
      headers,
      signal: opts.signal,
      cache: "no-store",
    });
    if (bytes > 0 && response.status === 200) {
      // Range ignored: this is the whole file, from the start
      for (const part of parts) await store.remove(part.key);
      parts = [];
      bytes = 0;
    } else if (bytes > 0 && response.status === 206) {
      // Content-Range is readable cross-origin only if the server exposes it
      const range = /^bytes (\d+)-/.exec(
        response.headers.get("content-range") ?? "",
      );
      if (range !== null && Number(range[1]) !== bytes) {
        await response.body?.cancel();
        throw new LQError("http", "the server resumed at the wrong place");
      }
    } else if (response.status !== 200) {
      await response.body?.cancel();
      throw new LQError(
        "http",
        response.status === 404 ?
          "the download isn't available from this site yet" :
          "the server answered " + response.status,
      );
    }

    onProgress(bytes, release.size);
    // a 200 or 206 answer to a GET has a body
    const reader = response.body!.getReader();
    let chunks: Uint8Array<ArrayBuffer>[] = [];
    let pending = 0;
    const flush = async () => {
      if (pending === 0) return;
      const key = lqPartKey(release, bytes);
      const blob = new Blob(chunks);
      chunks = [];
      const size = pending;
      pending = 0;
      await store.put(key, blob);
      parts.push({ key, offset: bytes, size });
      bytes += size;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        pending += value.length;
        if (bytes + pending > release.size) {
          throw new LQError("hash", "the download is larger than expected");
        }
        if (pending >= LQ_PART_BYTES) await flush();
        onProgress(bytes + pending, release.size);
      }
      await flush();
    } catch (e) {
      // keep what arrived, unless it is the overrun or storage is full
      if (e instanceof LQError === false && lqIsQuota(e) === false) {
        try {
          await flush();
        } catch {
          // the part is lost; the next try fetches it again
        }
      }
      reader.cancel().catch(() => {});
      // an overrun means the host serves another file: resuming would only
      // overrun again, so start from nothing next time
      if (e instanceof LQError && e.kind === "hash") {
        for (const part of parts) await lqDiscard(store, part.key);
      }
      if (lqIsQuota(e)) {
        throw new LQError(
          "quota",
          "this browser's storage for the site is full",
        );
      }
      throw e;
    }
  }

  if (bytes !== release.size) {
    throw new LQError(
      "http",
      "the download ended early (" + bytes + " of " + release.size +
        " bytes); try again to resume it",
    );
  }

  const blobs: Blob[] = [];
  for (const part of parts) {
    const blob = await store.get(part.key);
    if (blob === null) throw new LQError("http", "a stored part is missing");
    blobs.push(blob);
  }
  return new Blob(blobs);
}

/**
 * Hex SHA-256 of a Blob. Web Crypto has no streaming digest, so the whole
 * zip is read into memory once (116 MB for full).
 */
export async function lqSha256(blob: Blob): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
  );
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Free space the browser will give this origin, or Infinity if it won't say
async function lqFreeSpace(): Promise<number> {
  try {
    const est = await globalThis.navigator.storage.estimate();
    if (typeof est.quota !== "number") return Infinity;
    return est.quota - (est.usage ?? 0);
  } catch {
    return Infinity;
  }
}

/**
 * Downloads, checks and unpacks a release, then writes the manifest that
 * makes udMountPaks mount it. opts: { store, fetch, signal, url, zip,
 * freeSpace, onProgress(phase, done, total) } with phase "download",
 * "verify" or "unpack"; store, fetch, zip and freeSpace default to the
 * browser's. Throws an LQError the intro page explains, or the fetch's
 * AbortError when cancelled. The download's parts stay for a resume unless
 * the zip fails its hash; unpacked files are removed if unpacking fails.
 */
export async function lqInstall(
  release: LQRelease,
  opts: LQInstallOpts = {},
): Promise<LQManifest> {
  const store = opts.store ?? await udOpenStore();
  if (store === null) {
    throw new LQError("quota", "this browser has no storage for game data");
  }
  const onProgress = opts.onProgress ?? (() => {});

  // the zip and its unpacked files sit side by side until the zip goes
  const { bytes } = await lqParts(store, release);
  const need = release.size - bytes + release.unpacked;
  const free = await (opts.freeSpace ?? lqFreeSpace)();
  if (need > free) {
    throw new LQError(
      "quota",
      "it needs " + Math.ceil(need / 1e6) + " MB of storage and this " +
        "browser offers the site " + Math.max(0, Math.floor(free / 1e6)) +
        " MB",
    );
  }

  const zipBlob = await lqDownload(store, release, {
    fetch: opts.fetch,
    signal: opts.signal,
    url: opts.url ?? lqDownloadURL(release, globalThis.location?.href),
    onProgress: (done, total) => onProgress("download", done, total),
  });

  onProgress("verify", 0, 1);
  const sha = await lqSha256(zipBlob);
  if (sha !== release.sha256) {
    await lqRemoveParts(store);
    throw new LQError(
      "hash",
      "the download doesn't match the pinned release (SHA-256 " + sha + ")",
    );
  }

  // the old install stops counting before its files are replaced
  await store.remove(UD_LQ_MANIFEST);
  const zip: typeof LQZipModule = opts.zip ?? await import("@zip.js/zip.js");
  let keys: string[];
  try {
    keys = await lqExtract(
      zipBlob,
      release,
      store,
      zip,
      (done, total) => onProgress("unpack", done, total),
    );
  } catch (e) {
    await lqRemoveFiles(store);
    if (lqIsQuota(e)) {
      throw new LQError(
        "quota",
        "this browser's storage for the site is full",
      );
    }
    throw e;
  }

  // files an older install had and this one doesn't
  const kept = new Set(keys);
  for (const { key } of await store.list()) {
    if (key.startsWith(UD_LQ_PREFIX) && kept.has(key) === false) {
      await store.remove(key);
    }
  }
  const manifest = {
    version: release.version,
    variant: release.variant,
    sha256: release.sha256,
    files: keys.length,
  };
  await store.put(
    UD_LQ_MANIFEST,
    new Blob([JSON.stringify(manifest)], { type: "application/json" }),
  );
  await lqRemoveParts(store);
  return manifest;
}

/** Removes LibreQuake's unpacked files and its manifest (manifest first). */
async function lqRemoveFiles(store: StorageStore): Promise<void> {
  await lqDiscard(store, UD_LQ_MANIFEST);
  for (const { key } of await store.list()) {
    if (key.startsWith(UD_LQ_PREFIX)) await lqDiscard(store, key);
  }
}
