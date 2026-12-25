/**
 * Quake PACK (`.pak`) binary format records, validation, directory parsing,
 * Latin-1 string decoding, entity-lump CRC naming, and typed `PakError`.
 *
 * Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { assertNever } from "../platform/assert_never.ts";
import { crcBlock } from "../util/crc.ts";

/** Maximum number of directory entries permitted in a single `.pak` file (`common.c`). */
export const MAX_FILES_IN_PACK = 2048;

/** Directory entry count of id Software's original shareware/registered `id1/pak0.pak`. */
export const PAK0_COUNT = 339;

/** 16-bit CCITT CRC of id Software's original `id1/pak0.pak` directory. */
export const PAK0_CRC = 32981;

/**
 * Not in id's `common.c`. One-line file in a pak that names the game module
 * its content plays with (`comGameModuleName`). In the base's own `pak0.pak`
 * it also declares that the base is not id's data (`comBaseIsOwnData`).
 */
export const GAME_MODULE_FILE = "icaro-module.txt";

/**
 * Not in any engine. The listing of a game directory's loose files that a web
 * server answers at `<dir>/icaro-files.json`, as `{"files": [[name, size],
 * ...]}` with names relative to the directory: HTTP can't list a folder, and
 * without it a loose file that should replace a pak's would cost a request per
 * file. With `"allPaks": true` it also names every pak at the top of the
 * directory, and no other `pakN.pak` is asked for.
 * `src/platform/deno/serve_files.ts` `SERVE_LOOSE_LISTING` is the dev server's
 * copy.
 */
export const LOOSE_LISTING_FILE = "icaro-files.json";

/** The file in a game directory that names paks to mount below its
 * `pakN.pak` (`Quakespasm-Spiked` `comAddGameDirectory`). */
export const PAK_LIST_FILE = "pak.lst";

/**
 * `pathId` assigned to the base game directory's paks: every entry point
 * mounts the base first, and subsequent game directories receive higher IDs.
 */
export const BASE_PATH_ID = 1;

/** Progress callback for a pak load or fetch, receiving a fraction from `0` to `1`. */
export type ComProgress = (fraction: number) => void;

/** Validation failure codes returned by `validatePack`. */
type PakValidationCode =
  | "not_packfile"
  | "bad_directory"
  | "too_many_files"
  | "file_outside_pak";

/** Machine-readable error codes carried by `PakError`. */
export type PakErrorCode =
  | PakValidationCode
  | "unreadable"
  | "not_lazy"
  | "http_range"
  | "short_read"
  | "unexpected_eof";

/**
 * Typed error class thrown for `.pak` format violations, directory bounds
 * failures, and lazy byte-range read errors.
 */
export class PakError extends Error {
  /** Machine-readable failure classification. */
  readonly code: PakErrorCode;

  /** Creates a `PakError` with a structured `code` and human-readable `message`. */
  constructor(code: PakErrorCode, message: string) {
    super(message);
    this.name = "PakError";
    this.code = code;
  }
}

/**
 * Not in C: reads `e.message` for a caught value as plain JavaScript does:
 * a `null` or `undefined` value throws a `TypeError` (so a rejection with no
 * value still escapes the catch that reads it), and anything else without a
 * `message` property yields `undefined`.
 */
export function comErrorMessage(e: unknown): unknown {
  if (e === null || e === undefined) {
    throw new TypeError(
      "Cannot read properties of " + e + " (reading 'message')",
    );
  }
  return typeof e === "object" && "message" in e ? e.message : undefined;
}

/**
 * Not in C: reads a byte range of a lazily opened pak (`comFetchPak`). Deno
 * also reads one synchronously from disk via `readSync`.
 */
export interface PakReader {
  /** Asynchronously reads `len` bytes starting at byte offset `pos`. */
  read: (pos: number, len: number) => Promise<Uint8Array>;
  /** Synchronously reads `len` bytes (a file in Deno, a Blob in a Worker), or `null` when async-only. */
  readSync: ((pos: number, len: number) => Uint8Array) | null;
}

/** A pak reader that supports synchronous byte-range reads. */
export interface PakSyncReader extends PakReader {
  /** Synchronously reads `len` bytes starting at byte offset `pos`. */
  readSync: (pos: number, len: number) => Uint8Array;
}

/**
 * Single directory entry inside a `.pak` archive (`WinQuake/common.c`
 * `packfile_t`). Fields use `declare` to preserve V8 hidden-class layout.
 * @see WinQuake/common.c packfile_t
 */
export class Packfile {
  /** Lower-case virtual path inside the pak (up to 56 bytes on disk). */
  declare name: string;
  /** Byte offset of the entry payload within the pak file. */
  declare filepos: number;
  /** Byte length of the entry payload. */
  declare filelen: number;
  /** Entry bytes once fetched from a lazily opened pak, or `null`. */
  declare data: Uint8Array | null;
  /** Left for `ensureFile` by a page that opened the pak to hold little. */
  declare onDemand: boolean;

  /** Creates an empty directory entry record. */
  constructor() {
    this.name = "";
    this.filepos = 0;
    this.filelen = 0;
    this.data = null;
    this.onDemand = false;
  }
}

/**
 * Opened `.pak` archive handle, backed either
 * by an in-memory `ArrayBufferLike` (`data`) or a lazy `PakReader` (`reader`).
 * @see WinQuake/common.c pack_t
 */
export class Pack {
  /** Display filename of the pak (e.g. `"pak0.pak"`). */
  declare filename: string;
  /** Directory entries parsed from the pak. */
  declare files: Packfile[];
  /** Entire pak bytes in memory, or `null` when opened lazily. */
  declare data: ArrayBufferLike | null;
  /** Byte-range reader for a lazily opened pak, or `null` when loaded whole. */
  declare reader: PakReader | null;

  /** Creates an empty pak handle. */
  constructor() {
    this.filename = "";
    this.files = [];
    this.data = null;
    this.reader = null;
  }
}

/** Result returned by `comFindFile`: the entry bytes, byte length, and directory `pathId`. */
export interface ComFile {
  /** File bytes (may view directly into the owning pak buffer). */
  data: Uint8Array;
  /** File length in bytes. */
  size: number;
  /**
   * Search-path directory identifier, shared by a game directory's loose files
   * and its paks (`0` for the engine pak and loose files outside a game
   * directory).
   */
  pathId: number;
}

/** Map entry returned by `comListMaps`. */
export interface ComMap {
  /** Map base name without `maps/` prefix or `.bsp` extension. */
  name: string;
  /** True when the map exists only in the base game directory's paks. */
  base: boolean;
}

/** Optional hooks passed to `loadPackFile` and `loadPackDirectory`. */
export interface LoadPackOptions {
  /** Called when the loaded pak directory differs from id1's original `pak0.pak`. */
  onModified?: () => void;
  /** Optional console printf sink for `"Added packfile ..."` messages. */
  conPrintf?: (fmt: string, ...args: unknown[]) => void;
  /**
   * Optional fatal-error callback (wired to `sysError` by `src/fs/game_files.ts`).
   * When omitted, throws a `PakError` with the matching `code` and message.
   */
  fatalError?: (message: string, code: PakErrorCode) => never;
}

const LATIN1_CHUNK = 8192;

/**
 * Decodes raw bytes as exact Latin-1 (`0..255` byte value to UTF-16 code unit)
 * using chunked `String.fromCharCode`. Preserves high-bit Quake charset bytes
 * (`0x80..0xFF`) that UTF-8 `TextDecoder` would replace or corrupt.
 */
export function decodeLatin1(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return "";
  // apply, not a spread: it takes the array's elements without an iterator,
  // which is several times faster on a megabyte
  if (len <= LATIN1_CHUNK) {
    return String.fromCharCode.apply(null, bytes as unknown as number[]);
  }
  let out = "";
  for (let i = 0; i < len; i += LATIN1_CHUNK) {
    const end = i + LATIN1_CHUNK < len ? i + LATIN1_CHUNK : len;
    out += String.fromCharCode.apply(
      null,
      bytes.subarray(i, end) as unknown as number[],
    );
  }
  return out;
}

/** Returns true when `bytes` begins with the 4-byte `"PACK"` magic and has a 12-byte header. */
export function isPack(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  return bytes[0] === 0x50 && bytes[1] === 0x41 && bytes[2] === 0x43 &&
    bytes[3] === 0x4B;
}

/** Returns the human-readable description for a `PakValidationCode`. */
export function pakValidationMessage(code: PakValidationCode): string {
  switch (code) {
    case "not_packfile":
      return "not a packfile";
    case "bad_directory":
      return "a bad directory";
    case "too_many_files":
      return "too many files";
    case "file_outside_pak":
      return "a file outside the pak";
    default:
      return assertNever(code);
  }
}

/** Whether a directory entry's bytes reach outside a pak of `paksize` bytes. */
function entryOutsidePak(
  filepos: number,
  filelen: number,
  paksize: number,
): boolean {
  return filepos < 0 || filelen < 0 || filepos + filelen > paksize;
}

/**
 * Validates the header, directory bounds, entry count, and per-entry byte
 * ranges of `bytes`. Returns `null` when valid or a `PakValidationCode`.
 */
export function validatePack(bytes: Uint8Array): PakValidationCode | null {
  if (!isPack(bytes)) return "not_packfile";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  if (
    dirofs < 12 || dirlen < 0 || dirlen % 64 !== 0 ||
    dirofs + dirlen > bytes.byteLength
  ) {
    return "bad_directory";
  }
  if (dirlen / 64 > MAX_FILES_IN_PACK) return "too_many_files";
  for (let entry = dirofs; entry < dirofs + dirlen; entry += 64) {
    const filepos = view.getInt32(entry + 56, true);
    const filelen = view.getInt32(entry + 60, true);
    if (entryOutsidePak(filepos, filelen, bytes.byteLength)) {
      return "file_outside_pak";
    }
  }
  return null;
}

function reportFatal(
  message: string,
  code: PakErrorCode,
  options?: LoadPackOptions,
): never {
  if (options !== undefined && options.fatalError !== undefined) {
    options.fatalError(message, code);
  }
  throw new PakError(code, message);
}

/**
 * Directory-parsing half of `WinQuake/common.c` `COM_LoadPackFile`: builds a
 * `Pack` from raw 64-byte directory entries alone so lazily opened paks never
 * require the full archive in memory. Caller assigns `pack.data` or `pack.reader`.
 *
 * Given `paksize` (the whole pak's length in bytes), an entry whose bytes reach
 * outside the pak is dropped with a warning and the rest still mount.
 * Deviation: id's and QuakeSpasm's `COM_LoadPackFile` keep such an entry and
 * read short from it; here its view would throw on every lookup.
 */
export function loadPackDirectory(
  filename: string,
  dir: Uint8Array,
  options?: LoadPackOptions,
  paksize?: number,
): Pack {
  const dirlen = dir.byteLength;
  const view = new DataView(dir.buffer, dir.byteOffset, dirlen);
  const numpackfiles = Math.floor(dirlen / 64);

  if (numpackfiles > MAX_FILES_IN_PACK) {
    reportFatal(
      filename + " has too many files (" + numpackfiles + ")",
      "too_many_files",
      options,
    );
  }

  const pack = new Pack();
  pack.filename = filename;

  // QuakeSpasm Quake/common.c COM_LoadPackFile: warned and ignored, before
  // the CRC check marks the game modified. A mount stops its pakN loop here.
  if (numpackfiles === 0) {
    options?.conPrintf?.("WARNING: %s has no files, ignored\n", filename);
    return pack;
  }

  for (let i = 0; i < numpackfiles; i++) {
    const entryOffset = i * 64;
    const file = new Packfile();

    let nameEnd = 0;
    while (nameEnd < 56 && dir[entryOffset + nameEnd] !== 0) {
      nameEnd++;
    }
    file.name = decodeLatin1(
      dir.subarray(entryOffset, entryOffset + nameEnd),
    ).toLowerCase();
    file.filepos = view.getInt32(entryOffset + 56, true);
    file.filelen = view.getInt32(entryOffset + 60, true);

    if (
      paksize !== undefined &&
      entryOutsidePak(file.filepos, file.filelen, paksize)
    ) {
      if (options !== undefined && options.conPrintf !== undefined) {
        options.conPrintf(
          "Warning: %s: %s is outside the pak, skipped\n",
          filename,
          file.name,
        );
      }
      continue;
    }

    pack.files.push(file);
  }

  if (numpackfiles !== PAK0_COUNT || crcBlock(dir) !== PAK0_CRC) {
    if (options !== undefined && options.onModified !== undefined) {
      options.onModified();
    }
  }

  if (options !== undefined && options.conPrintf !== undefined) {
    options.conPrintf(
      "Added packfile " + filename + " (" + pack.files.length + " files)\n",
    );
  }

  return pack;
}

/**
 * The directory checks of `COM_LoadPackFile` that need only the header: a
 * negative directory, one the pak can't hold, or more than `MAX_FILES_IN_PACK`
 * entries are fatal (`Sys_Error`). A lazy open runs them before it reads the
 * directory, so a corrupt header costs no allocation or download. `paksize`
 * is `undefined` where the pak's length isn't known.
 * @see QuakeSpasm Quake/common.c COM_LoadPackFile
 */
export function checkPackDirectory(
  filename: string,
  dirofs: number,
  dirlen: number,
  paksize: number | undefined,
  options?: LoadPackOptions,
): void {
  if (dirofs < 0 || dirlen < 0) {
    reportFatal(
      "Invalid packfile " + filename + " (dirlen: " + dirlen + ", dirofs: " +
        dirofs + ")",
      "bad_directory",
      options,
    );
  }
  if (paksize !== undefined && dirofs + dirlen > paksize) {
    reportFatal("Error reading " + filename, "bad_directory", options);
  }
  const numpackfiles = Math.floor(dirlen / 64);
  if (numpackfiles > MAX_FILES_IN_PACK) {
    reportFatal(
      filename + " has too many files (" + numpackfiles + ")",
      "too_many_files",
      options,
    );
  }
}

/**
 * Whether `e` is a `PakError` for a pak that is itself wrong (not a packfile,
 * a bad directory, too many files), which `Sys_Error`s in C, and not a read
 * that failed on the way (`short_read`, `http_range`, `unexpected_eof`).
 */
export function isPakFormatError(e: unknown): e is PakError {
  return e instanceof PakError && (
    e.code === "not_packfile" || e.code === "bad_directory" ||
    e.code === "too_many_files" || e.code === "file_outside_pak"
  );
}

/**
 * Parses an in-memory `.pak` `ArrayBufferLike` into a `Pack`
 * (`WinQuake/common.c` `COM_LoadPackFile`). Throws `PakError` (or invokes
 * `options.fatalError`) if the header magic is invalid, the directory lies
 * outside the pak (QuakeSpasm's checks) or file count exceeds
 * `MAX_FILES_IN_PACK`. Entries outside the pak are dropped
 * (`loadPackDirectory`).
 */
export function loadPackFile(
  filename: string,
  buffer: ArrayBufferLike,
  options?: LoadPackOptions,
): Pack {
  if (!isPack(new Uint8Array(buffer))) {
    reportFatal(filename + " is not a packfile", "not_packfile", options);
  }

  const view = new DataView(buffer);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  checkPackDirectory(filename, dirofs, dirlen, buffer.byteLength, options);

  const pack = loadPackDirectory(
    filename,
    new Uint8Array(buffer, dirofs, dirlen),
    options,
    buffer.byteLength,
  );
  pack.data = buffer;
  return pack;
}

/**
 * Not in id's `common.c`. Returns the CRC-qualified external entity filename
 * QuakeSpasm's `Mod_LoadEntities` tries before `maps/<name>.ent`: `basename`
 * (no extension), `@`, and the 16-bit CCITT CRC of `lump` excluding its final
 * NUL byte (`0` for an empty lump).
 */
export function comEntFileCRCName(
  basename: string,
  lump: Uint8Array,
): string {
  const crc = lump.length > 0 ? crcBlock(lump, 0, lump.length - 1) : 0;
  return basename + "@" + crc.toString(16).padStart(4, "0") + ".ent";
}
