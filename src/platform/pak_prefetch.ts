// Origin: Icaro
// Icaro's own two paks over HTTP (web-only, no C source): their URLs, the
// progress of a pak's download, and the fetch the launcher starts before a
// person presses Play (docs/design/intro-design-2026-12.md, "Making Play
// fast"). The launcher (platform/browser/intro.ts, the entry chunk) starts it
// and the engine's loaders (core/pak/pak.ts) take the bytes, so this module imports
// nothing. Which paks may be fetched, and when, is the launcher's to decide.

/** Icaro's base pak as the browser asks for it (?base=icaro's pak0.pak) */
export const PAK_BASE_URL = "static/icaro/id1/pak0.pak";
/** Icaro's engine pak as the browser asks for it */
export const PAK_ENGINE_URL = "static/icaro/engine.pak";

/** A download's progress, from 0 to 1 */
export type Pak_Progress = (fraction: number) => void;

interface Pak_Pending {
  readonly done: Promise<ArrayBuffer | null>;
  fraction: number;
  listener: Pak_Progress | null;
}

// started and not yet taken, by URL
const pending = new Map<string, Pak_Pending>();
// every URL that has arrived, taken or not (Pak_OnPrefetched)
const arrived = new Set<string>();
let onArrived: ((url: string) => void) | null = null;

function Pak_IsPack(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[0] === 0x50 && bytes[1] === 0x41 &&
    bytes[2] === 0x43 && bytes[3] === 0x4b; // "PACK"
}

// Where a pak's directory ends, from its first 12 bytes: the size of a pak
// whose directory is last, as Icaro's and id's are. 0 when not a pak.
function Pak_DirectoryEnd(header: Uint8Array): number {
  if (Pak_IsPack(header) === false) return 0;
  const view = new DataView(header.buffer, header.byteOffset, 12);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  return dirofs >= 12 && dirlen >= 0 ? dirofs + dirlen : 0;
}

/**
 * Reads a pak's whole response, reporting progress as it arrives. The bytes
 * read are the decoded ones, so Content-Length measures them only when the
 * response is not compressed; a compressed one gives the compressed size, or
 * none at all, and the pak's own header gives the size instead.
 */
export async function Pak_ReadBody(
  response: Response,
  onProgress?: Pak_Progress,
): Promise<ArrayBuffer> {
  if (onProgress === undefined || response.body === null) {
    const buffer = await response.arrayBuffer();
    if (onProgress !== undefined) onProgress(1);
    return buffer;
  }

  const encoding = response.headers.get("content-encoding");
  const length = Number(response.headers.get("content-length"));
  let total = (encoding === null || encoding === "identity") && length > 0 ?
    length :
    0;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const header = new Uint8Array(12);
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    if (received < header.length) {
      header.set(value.subarray(0, header.length - received), received);
    }
    chunks.push(value);
    received += value.length;
    if (total === 0 && received >= header.length) {
      total = Pak_DirectoryEnd(header);
    }
    // 1 is reported once, when the body has ended
    if (total > 0 && received < total) onProgress(received / total);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  onProgress(1);
  return bytes.buffer;
}

/**
 * Starts fetching url, whole and without Range so it can come compressed, and
 * holds the bytes for Pak_TakePrefetched. Never rejects: a failure, or an
 * answer that is not a pak, leaves the loader to ask for it again.
 */
export function Pak_Prefetch(url: string): void {
  if (pending.has(url) || arrived.has(url)) return;

  const entry: Pak_Pending = {
    fraction: 0,
    listener: null,
    done: (async () => {
      try {
        const response = await fetch(url);
        if (response.status !== 200) {
          await response.body?.cancel();
          return null;
        }
        const buffer = await Pak_ReadBody(response, (fraction) => {
          entry.fraction = fraction;
          entry.listener?.(fraction);
        });
        if (Pak_IsPack(new Uint8Array(buffer)) === false) return null;
        arrived.add(url);
        onArrived?.(url);
        return buffer;
      } catch {
        return null;
      }
    })(),
  };
  pending.set(url, entry);
}

/**
 * The prefetch of url, to be used once: null when none was started, else a
 * promise of its bytes, or of null when it failed. onProgress follows the rest
 * of the same download.
 */
export function Pak_TakePrefetched(
  url: string,
  onProgress?: Pak_Progress,
): Promise<ArrayBuffer | null> | null {
  const entry = pending.get(url);
  if (entry === undefined) return null;
  pending.delete(url);
  if (onProgress !== undefined) {
    entry.listener = onProgress;
    if (entry.fraction > 0) onProgress(entry.fraction);
  }
  return entry.done;
}

/**
 * Calls listener with each URL whose prefetch has arrived, or does later:
 * src/app/main.ts has the service worker store them. One listener.
 */
export function Pak_OnPrefetched(listener: (url: string) => void): void {
  onArrived = listener;
  for (const url of arrived) listener(url);
}

/** Drops whatever was prefetched and not taken, and forgets what arrived. */
export function Pak_ForgetPrefetched(): void {
  pending.clear();
  arrived.clear();
  onArrived = null;
}

/** Frees the bytes of prefetches the loaders had no use for. */
export function Pak_DropPrefetched(): void {
  pending.clear();
}
