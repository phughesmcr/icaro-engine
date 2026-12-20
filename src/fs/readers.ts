/**
 * Lazy pak byte-range readers (Deno disk seek, HTTP Range, Blob slice),
 * entry-deferral classification (`isPakEntryDeferred`), and coalesced eager
 * entry fetching (`openLazyPack`, `openBlobPak`).
 *
 * Origin: Icaro
 *
 * @module
 */

import {
  checkPackDirectory,
  comErrorMessage,
  type ComProgress,
  isPack,
  loadPackDirectory,
  loadPackFile,
  type LoadPackOptions,
  type Pack,
  type Packfile,
  PakError,
  type PakReader,
  type PakSyncReader,
} from "./pak_format.ts";

/** HTTP fetch function signature accepted by `createRangeReader` and `PakFileSystem`. */
export type PakFetchFn = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Default byte size threshold above which a pak opens lazily rather than being
 * read whole into memory (e.g. 2021 rerelease `pak0.pak` archives).
 */
export const COM_LAZY_PAK_SIZE = 64 * 1024 * 1024;

/**
 * A pak `.bsp` bigger than this is a map; one of this size or less is an item
 * model (QuakeSpasm/Ironwail host_cmd.c ExtraMaps_Init).
 */
export const MIN_MAP_SIZE = 32 * 1024;

// Coalesce eager entries closer together than this into one Range request.
const RANGE_GAP = 256 * 1024;

// Files the engine reads only on demand (music/, read when a track plays;
// .lit coloured lighting, .ent entity files and the rerelease's .nav bot
// graphs, fetched with their map by comEnsureFile; skybox .tga faces, fetched by skyLoadSkyBox; .md5mesh and
// .md5anim, fetched with their .mdl by modLoadMD5Replacement) or never
// (editor/KEX assets; archive/ is the source/tools tree in the rerelease ctf pak).
const DEFERRED_EXTENSIONS: readonly string[] = [
  ".lit",
  ".map",
  ".ent",
  ".png",
  ".tga",
  ".jpg",
  ".jpeg",
  ".pcx",
  ".md5mesh",
  ".md5anim",
  ".nav",
  ".fgd",
];

const DEFERRED_DIRS: readonly string[] = [
  "music/",
  "tactile/",
  "vault/",
  "archive/",
];

// Subdirectories of maps/ that hold playable maps (2021 rerelease id1 pak),
// so their .bsp files are deferred like top-level maps/*.bsp.
const DEFERRED_MAP_DIRS: readonly string[] = ["maps/test/", "maps/vault/"];

/**
 * Returns true when a lazily opened pak's entry is fetched only on demand via
 * `comEnsureFile` rather than eagerly at pak mount: maps larger than 32 KiB
 * (excluding `maps/b_*.bsp` item models and non-deferred subdirectories whose
 * `.bsp` files QuakeC `precache_model` may load synchronously), mapper texture
 * WADs under `gfx/`, `.lit`/`.ent` sidecars, and unread asset directories.
 */
export function isPakEntryDeferred(name: string, filelen: number): boolean {
  if (name.startsWith("maps/") && name.endsWith(".bsp")) {
    if (
      name.indexOf("/", "maps/".length) !== -1 &&
      !DEFERRED_MAP_DIRS.some((dir) => name.startsWith(dir))
    ) {
      return false;
    }
    return filelen > MIN_MAP_SIZE && name.startsWith("maps/b_") === false;
  }
  if (name.startsWith("gfx/") && name.endsWith(".wad")) {
    return true;
  }
  for (const dir of DEFERRED_DIRS) {
    if (name.startsWith(dir)) return true;
  }
  for (const ext of DEFERRED_EXTENSIONS) {
    if (name.endsWith(ext)) return true;
  }
  return false;
}

// Asked for by name during play, with no precache to wait for them
const RESIDENT = /^(sound\/misc\/|progs\/(bolt[23]?|beam)\.mdl$)/;

/** Whether `name` is a model's file, not counting brush models. */
export function isPakModel(name: string): boolean {
  return /\.(mdl|spr|iqm|md3)$/.test(name);
}

/**
 * Whether a page can do without an entry's bytes outside loading: sounds,
 * models and maps, which the client fetches with a map's precache list and
 * drops once decoded.
 */
function isPakEntryReleasable(name: string, filelen: number): boolean {
  if (RESIDENT.test(name)) return false;
  if (/\.(wav|ogg|opus|mp3|flac)$/.test(name) || isPakModel(name)) return true;
  return name.endsWith(".bsp") && isPakEntryDeferred(name, filelen);
}

/**
 * Creates a `PakSyncReader` over a file on disk under Deno. Each read
 * opens and closes the handle so no file descriptor stays open between reads.
 */
export function createFileReader(path: string): PakSyncReader {
  const readSync = (pos: number, len: number): Uint8Array => {
    const out = new Uint8Array(len);
    const f = Deno.openSync(path, { read: true });
    try {
      f.seekSync(pos, Deno.SeekMode.Start);
      let off = 0;
      while (off < len) {
        const n = f.readSync(out.subarray(off));
        if (n === null || n === 0) {
          throw new PakError("unexpected_eof", "unexpected end of " + path);
        }
        off += n;
      }
    } finally {
      f.close();
    }
    return out;
  };

  return {
    read: (pos: number, len: number) =>
      Promise.resolve().then(() => readSync(pos, len)),
    readSync,
  };
}

/**
 * Creates a `PakReader` backed by HTTP `Range` requests. When `fetchFn` is
 * omitted, calls `globalThis.fetch` dynamically on each request.
 */
export function createRangeReader(
  url: string,
  fetchFn?: PakFetchFn,
): PakReader {
  const read = async (pos: number, len: number): Promise<Uint8Array> => {
    if (len === 0) return new Uint8Array(0);
    const init: RequestInit = {
      headers: { Range: "bytes=" + pos + "-" + (pos + len - 1) },
    };
    const response = fetchFn !== undefined ?
      await fetchFn(url, init) :
      await globalThis.fetch(url, init);
    if (response.status !== 206) {
      if (response.body !== null) await response.body.cancel();
      throw new PakError(
        "http_range",
        "HTTP " + response.status + " for a byte range of " + url,
      );
    }

    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== len) {
      throw new PakError("short_read", "short byte range from " + url);
    }
    return data;
  };

  return { read, readSync: null };
}

// In a browser's Workers only, and not in the DOM library's types
interface BlobSyncReader {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

function blobSyncReader(): (new () => BlobSyncReader) | undefined {
  return (globalThis as { FileReaderSync?: new () => BlobSyncReader })
    .FileReaderSync;
}

/** Whether this thread can read a `Blob` at once: a browser's Worker. */
export function canReadBlobSync(): boolean {
  return blobSyncReader() !== undefined;
}

/** Reads a whole `Blob` at once, where `canReadBlobSync`. */
export function readBlobSync(blob: Blob): Uint8Array {
  const Reader = blobSyncReader()!;
  return new Uint8Array(new Reader().readAsArrayBuffer(blob));
}

/**
 * Creates a `PakReader` over a browser `Blob` (such as a stored user pak),
 * slicing only the requested byte range on each read. It reads synchronously
 * too where `canReadBlobSync`.
 */
export function createBlobReader(blob: Blob): PakReader {
  const whole = (data: Uint8Array, len: number): Uint8Array => {
    if (data.length !== len) {
      throw new PakError("short_read", "short read");
    }
    return data;
  };
  const read = async (pos: number, len: number): Promise<Uint8Array> => {
    if (len === 0) return new Uint8Array(0);
    const part = blob.slice(pos, pos + len);
    return whole(new Uint8Array(await part.arrayBuffer()), len);
  };
  const readSync = (pos: number, len: number): Uint8Array =>
    whole(readBlobSync(blob.slice(pos, pos + len)), len);

  return { read, readSync: canReadBlobSync() ? readSync : null };
}

/** Options accepted by `openLazyPack`. */
interface OpenLazyPackOptions extends LoadPackOptions {
  /** Optional progress callback reporting eager-fetch completion (`0..1`). */
  onProgress?: ComProgress;
  /** Optional system log printf sink for summary fetch statistics. */
  sysPrintf?: (fmt: string, ...args: unknown[]) => void;
  /** The pak's size in bytes; entries reaching past it are dropped. */
  paksize?: number;
  /** Leave sounds and demos unfetched too: the host plays neither. */
  deferSounds?: boolean;
  /** Leave sounds, models and maps unfetched and hold no bytes between them. */
  onDemand?: boolean;
  /** With `onDemand`, fetch everything else, as for a pak read whole. */
  keepRest?: boolean;
}

/** Whether a host that plays no sounds or demos can leave `name` unfetched. */
function isSoundOrDemo(name: string): boolean {
  return /\.(wav|ogg|opus|mp3|flac|dem)$/.test(name);
}

/**
 * Fills each of `files`' `data`, coalescing entries within `RANGE_GAP` into one
 * read. With `copy` each gets bytes of its own, so that it can be let go alone.
 */
export async function fetchPakEntries(
  reader: PakReader,
  files: Packfile[],
  copy: boolean,
  onProgress?: ComProgress,
): Promise<{ bytes: number; requests: number }> {
  files.sort((a, b) => a.filepos - b.filepos);

  let total = 0;
  for (const f of files) total += f.filelen;

  let done = 0;
  let requests = 0;
  for (let i = 0; i < files.length;) {
    // One coalesced group: files[i .. j), each starting within RANGE_GAP of end
    const start = files[i].filepos;
    let end = start + files[i].filelen;
    let j = i + 1;
    while (j < files.length && files[j].filepos <= end + RANGE_GAP) {
      end = Math.max(end, files[j].filepos + files[j].filelen);
      j++;
    }

    const chunk = await reader.read(start, end - start);
    requests++;
    for (let k = i; k < j; k++) {
      const f = files[k];
      const at = f.filepos - start;
      // a view would hold the whole chunk, with what lies between
      f.data = copy ?
        chunk.slice(at, at + f.filelen) :
        chunk.subarray(at, at + f.filelen);
      done += f.filelen;
    }

    if (onProgress !== undefined && total > 0) onProgress(done / total);
    i = j;
  }

  return { bytes: done, requests };
}

/**
 * Builds a `Pack` from its 12-byte `header` and directory read through
 * `reader`. When `reader.readSync` is `null` (async-only readers), eagerly
 * fetches every non-deferred entry while coalescing nearby ranges within
 * `RANGE_GAP` into single requests.
 */
export async function openLazyPack(
  url: string,
  filename: string,
  reader: PakReader,
  header: Uint8Array,
  options?: OpenLazyPackOptions,
): Promise<Pack> {
  const view = new DataView(header.buffer, header.byteOffset, 12);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  // as COM_LoadPackFile: check the header before reading what it points at
  checkPackDirectory(
    filename,
    dirofs,
    dirlen,
    options !== undefined ? options.paksize : undefined,
    options,
  );

  const pack = loadPackDirectory(
    filename,
    await reader.read(dirofs, dirlen),
    options,
    options !== undefined ? options.paksize : undefined,
  );
  pack.reader = reader;

  const onProgress = options !== undefined ? options.onProgress : undefined;

  if (reader.readSync !== null && reader.readSync !== undefined) {
    if (onProgress !== undefined) onProgress(1);
    return pack;
  }

  const deferSounds = options !== undefined && options.deferSounds === true;
  const onDemand = options !== undefined && options.onDemand === true;
  const keepRest = onDemand && options!.keepRest === true;
  const files: Packfile[] = [];
  for (const f of pack.files) {
    if (onDemand && isPakEntryReleasable(f.name, f.filelen)) {
      f.onDemand = true;
      continue;
    }
    if (!keepRest && isPakEntryDeferred(f.name, f.filelen)) continue;
    if (deferSounds && isSoundOrDemo(f.name)) continue;
    if (f.filelen === 0) f.data = new Uint8Array(0);
    else files.push(f);
  }

  const { bytes: done, requests } = await fetchPakEntries(
    reader,
    files,
    onDemand,
    onProgress,
  );
  if (onProgress !== undefined) onProgress(1);

  if (options !== undefined && options.sysPrintf !== undefined) {
    options.sysPrintf(
      "Fetched %d of %d files from %s (%d bytes, %d requests)\n",
      files.length,
      pack.files.length,
      url,
      done,
      requests,
    );
  }
  return pack;
}

/** Options accepted by `openBlobPak`. */
interface OpenBlobPakOptions extends OpenLazyPackOptions {
  /** Threshold in bytes above which the Blob opens lazily (defaults to `COM_LAZY_PAK_SIZE`). */
  lazyPakSize?: number;
}

/**
 * Not in id's `common.c`. Opens a `.pak` stored in a `Blob` (whole when its
 * size is at most `lazyPakSize`, it can't be read synchronously and
 * `onDemand` isn't set, otherwise lazily through `createBlobReader`).
 * Returns `null` after logging via `options.conPrintf` when the Blob is not a
 * valid packfile or cannot be read.
 */
export async function openBlobPak(
  blob: Blob,
  filename: string,
  options?: OpenBlobPakOptions,
): Promise<Pack | null> {
  const lazyPakSize =
    options !== undefined && options.lazyPakSize !== undefined ?
      options.lazyPakSize :
      COM_LAZY_PAK_SIZE;
  try {
    const reader = createBlobReader(blob);
    const header = await reader.read(0, Math.min(12, blob.size));
    if (!isPack(header)) {
      if (options !== undefined && options.conPrintf !== undefined) {
        options.conPrintf("%s is not a packfile\n", filename);
      }
      return null;
    }

    const onDemand = options !== undefined && options.onDemand === true &&
      reader.readSync === null;
    if (reader.readSync !== null || blob.size > lazyPakSize || onDemand) {
      return await openLazyPack(filename, filename, reader, header, {
        ...options,
        onDemand,
        keepRest: blob.size <= lazyPakSize,
        paksize: blob.size,
      });
    }

    const buffer = await blob.arrayBuffer();
    if (options !== undefined && options.onProgress !== undefined) {
      options.onProgress(1);
    }
    return loadPackFile(filename, buffer, options);
  } catch (e) {
    if (options !== undefined && options.conPrintf !== undefined) {
      options.conPrintf(
        "Couldn't read %s: %s\n",
        filename,
        comErrorMessage(e),
      );
    }
    return null;
  }
}
