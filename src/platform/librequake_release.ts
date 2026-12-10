// Origin: Icaro
// The pinned LibreQuake release and how a verified zip is unpacked
// (web-only, no C source). Shared by the browser installer
// (src/platform/browser/librequake.ts), which downloads, resumes, checks
// and installs, and by gamedata/fetch_data.js. This file imports nothing
// from src/platform/browser/, and nothing here touches window, document or
// navigator at import time.

import type { StorageStore } from "./ports/storage_port.ts";
// @ts-types="./zipjs.d.ts"
import type * as LQ_ZipModule from "@zip.js/zip.js";

/** Store keys of LibreQuake's files: the URLs ?base=librequake fetches. */
export const UD_LQ_PREFIX = "static/librequake/id1/";

/** A pinned release (LQ_RELEASES) */
export interface LQ_Release {
  readonly variant: string;
  readonly version: string;
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
  readonly unpacked: number;
  readonly root: string;
}

/** The zip.js module LQ_Extract unpacks with */
export type LQ_Zip = typeof LQ_ZipModule;

/**
 * Where the release zips are served from: the one setting to change when the
 * hosting moves (docs/librequake-content.md, "Hosting"). GitHub's release
 * downloads can't be read cross-origin (their redirect has no CORS headers),
 * so they are served from this site's own origin, at a path the client
 * Worker's static assets don't hold, or from any https: host that sends CORS
 * headers for this origin. Relative to the page.
 */
export const LQ_DOWNLOAD_BASE = "static/librequake/v0.09-beta/";

/**
 * The pinned releases: full (all five episodes and the deathmatch maps) and
 * lite (episode 0 only). size and sha256 are the zip's; unpacked is what the
 * stored files take; root is the folder inside the zip that holds id1.
 */
export const LQ_RELEASES = Object.freeze({
  full: Object.freeze({
    variant: "full",
    version: "v0.09-beta",
    file: "full.zip",
    size: 115678161,
    sha256: "623e463b35811216244f9ba15e0c45abc1765288650b5e3d36a899b35e4bcf3d",
    unpacked: 248939038,
    root: "full/id1/",
  }),
  lite: Object.freeze({
    variant: "lite",
    version: "v0.09-beta",
    file: "lite.zip",
    size: 55987573,
    sha256: "428e736b2f01d953e09a08c60bee975bdc4a0ac2219e97fa095c8af41754da83",
    unpacked: 79089126,
    root: "lite/id1/",
  }),
});

// Files in the zip that aren't kept: the project's branding images (logos
// and store art, 3.6 MB). Its licence texts in docs/ are kept.
const LQ_SKIP_PREFIX = "docs/branding/";

// A stored path: lower-case segments of letters, digits, _ . -, none starting
// with a dot, so a name can't climb out of the prefix
const LQ_SAFE_PATH = /^[a-z0-9_-][a-z0-9_.-]*(\/[a-z0-9_-][a-z0-9_.-]*)*$/;

/**
 * The path a zip entry is stored under (below UD_LQ_PREFIX), or null when it
 * isn't kept: outside the release's id1 folder, a folder, branding, or a
 * name that isn't a plain relative path.
 */
export function LQ_EntryPath(
  name: string,
  release: LQ_Release,
): string | null {
  if (name.startsWith(release.root) === false) return null;
  const rel = name.slice(release.root.length).toLowerCase();
  if (rel === "" || rel.endsWith("/")) return null;
  if (rel.startsWith(LQ_SKIP_PREFIX)) return null;
  if (LQ_SAFE_PATH.test(rel) === false) return null;
  return rel;
}

/**
 * Unpacks a verified release zip into the store: each kept entry (see
 * LQ_EntryPath) under UD_LQ_PREFIX. zip is the zip.js module. Returns the
 * stored keys. Workers are off: the CSP's worker-src allows only this
 * origin, and the browser's own DecompressionStream inflates on the page.
 */
export async function LQ_Extract(
  blob: Blob,
  release: LQ_Release,
  store: StorageStore,
  zip: LQ_Zip,
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  zip.configure({ useWebWorkers: false });
  const reader = new zip.ZipReader(new zip.BlobReader(blob));
  const keys: string[] = [];
  try {
    const entries = (await reader.getEntries()).filter((e) =>
      e.directory === false && LQ_EntryPath(e.filename, release) !== null
    );
    const total = entries.reduce((n, e) => n + e.uncompressedSize, 0);
    let done = 0;
    for (const entry of entries) {
      const key = UD_LQ_PREFIX + LQ_EntryPath(entry.filename, release);
      // a pak at a time in memory: BlobWriter keeps the entry as one Blob
      const data = await entry.getData(new zip.BlobWriter());
      await store.put(key, data);
      keys.push(key);
      done += entry.uncompressedSize;
      if (onProgress !== undefined) onProgress(done, total);
    }
  } finally {
    await reader.close();
  }
  return keys;
}
