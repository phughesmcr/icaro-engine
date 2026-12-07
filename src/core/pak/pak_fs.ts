/**
 * Instantiable Quake virtual filesystem (`PakFileSystem`) managing search
 * paths, O(1) per-pack directory indexes, game-directory `progs.dat`/
 * `csprogs.dat` overrides, lazy HTTP/disk/Blob pak mounting, and loose files,
 * with zero ambient singleton imports.
 *
 * Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/common.c; Ironwail Quake/host_cmd.c
 *
 * @module
 */

import { COM_SkipPath } from "../common/path.ts";
import {
  BASE_PATH_ID,
  COM_EntFileCRCName,
  COM_ErrorMessage,
  type com_file_t,
  type com_map_t,
  type com_progress_t,
  decodeLatin1,
  GAME_MODULE_FILE,
  isPack,
  loadPackFile,
  type LoadPackOptions,
  OLD_BASE_PAK_MARKER,
  type pack_t,
  type packfile_t,
  PakError,
  type PakErrorCode,
  type PakFileRead,
  pakValidationMessage,
  validatePack,
} from "./pak_format.ts";
import {
  COM_LAZY_PAK_SIZE,
  createFileReader,
  createRangeReader,
  isPakEntryDeferred,
  openBlobPak,
  openLazyPack,
  type PakFetchFn,
} from "./pak_readers.ts";

export type {
  com_file_t,
  com_map_t,
  com_progress_t,
  pack_t,
  PakErrorCode,
  PakFetchFn,
  PakFileRead,
};

/** Printf-style logging callback injected into `PakFileSystem`. */
export type PakPrintFn = (fmt: string, ...args: unknown[]) => void;

/** Mounted pak entry exposed by `PakFileSystem.mounts()`. */
export interface PakMountInfo {
  /** Mounted pak handle. */
  pack: pack_t;
  /** Source URL or filesystem path for `path` output, or `null`. */
  path: string | null;
  /** Search-path directory identifier (`0` for engine pak). */
  path_id: number;
}

/** Read-only snapshot of search paths and loose-file stores returned by `PakFileSystem.mounts()`. */
export interface PakMountsSnapshot {
  /** Mounted paks, highest search priority first. */
  packs: PakMountInfo[];
  /** Preloaded loose files keyed by lower-case virtual path. */
  loaded: ReadonlyMap<string, Uint8Array>;
  /** Browser-stored loose files keyed by lower-case URL. */
  stored: ReadonlyMap<string, Blob>;
}

/** Game directory descriptor returned by `PakFileSystem.modDirs()`. */
export interface PakModDir {
  /** Lower-case directory basename (e.g. `"copper"`). */
  name: string;
  /** Search-path directory identifier shared by that directory's paks. */
  path_id: number;
}

/** Dependencies and configuration hooks injected into `PakFileSystem`. */
export interface PakFileSystemOptions {
  /** Console printf sink (`Con_Printf`). Defaults to silent no-op. */
  conPrintf?: PakPrintFn;
  /** System stdout/log printf sink (`Sys_Printf`). Defaults to silent no-op. */
  sysPrintf?: PakPrintFn;
  /** Fatal error callback (`Sys_Error`). Defaults to throwing `PakError`. */
  fatalError?: (message: string, code: PakErrorCode) => never;
  /** HTTP fetch function. Defaults to calling `globalThis.fetch` dynamically. */
  fetchFn?: PakFetchFn;
  /** Takes an in-flight pak prefetch for `url`, if started (`Pak_TakePrefetched`). */
  takePrefetched?: (
    url: string,
    onProgress?: com_progress_t,
  ) => Promise<ArrayBuffer | null> | null;
  /** Reads a full HTTP response body with progress reporting (`Pak_ReadBody`). */
  readBody?: (
    response: Response,
    onProgress?: com_progress_t,
  ) => Promise<ArrayBuffer>;
  /** Returns true if `url` identifies the small base pak fetched without Range. */
  isBasePakUrl?: (url: string) => boolean;
  /** Validates a game directory name for `listGameDirs` (`COM_GameDirIsValid`). */
  isValidGameDir?: (name: string) => boolean;
  /** Reads the modified-data flag (`com_args_state.com_modified`). */
  getModified?: () => boolean;
  /** Sets the modified-data flag (`com_args_state.com_modified`). */
  setModified?: (modified: boolean) => void;
  /** Initial loose-file base paths (defaults to `["static/"]`). */
  looseFileBasePaths?: readonly string[];
  /** Initial byte threshold above which paks open lazily (defaults to `COM_LAZY_PAK_SIZE`). */
  lazyPakSize?: number;
  /** Initial player-stored paks keyed by lower-case URL. */
  userPaks?: Map<string, Blob>;
  /** Initial player-stored loose files keyed by lower-case URL. */
  userFiles?: Map<string, Blob>;
}

/** C: `searchpath_t` (only paks here; loose files are looked up by URL/path). */
interface SearchPathEntry {
  pack: pack_t | null;
  path: string | null;
  path_id: number;
}

interface GameDirEntry {
  dir: string;
  path_id: number;
}

interface PackIndexCache {
  filesRef: packfile_t[];
  length: number;
  index: Map<string, packfile_t>;
}

interface FoundPackEntry {
  pack: pack_t;
  file: packfile_t;
  path_id: number;
}

interface FetchPakResult {
  pack: pack_t | null;
  missing: boolean;
}

// Loose files that occupy their game directory's place in the search path, as
// in common.c, rather than ranking after every pak: mods ship these beside
// their pak, and SV_SpawnServer / CL_LoadCSProgs read them synchronously.
const GAMEDIR_FILES: readonly string[] = ["progs.dat", "csprogs.dat"];

// QuakeSpasm/Ironwail host_cmd.c ExtraMaps_Init: pak entries of 32 KiB or less
// are item models, not maps.
const MIN_MAP_SIZE = 32 * 1024;

const DEFAULT_GAMEDIR_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,31}$/;

function noopPrint(_fmt: string, ..._args: unknown[]): void {}

async function defaultReadBody(
  response: Response,
  onProgress?: com_progress_t,
): Promise<ArrayBuffer> {
  const buffer = await response.arrayBuffer();
  if (onProgress !== undefined) onProgress(1);
  return buffer;
}

function diskFileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/**
 * Self-contained virtual filesystem owning search paths, O(1) per-pack
 * directory lookup maps, loose-file overrides, and lazy pak readers.
 */
export class PakFileSystem {
  readonly #searchpaths: SearchPathEntry[] = [];
  readonly #gamedirs: GameDirEntry[] = [];
  #lastPathId = 0;
  readonly #virtualFiles = new Map<string, Uint8Array>();
  readonly #gamedirFiles = new Map<string, com_file_t>();
  readonly #warnedUnfetched = new Set<string>();
  readonly #pendingFetches = new Map<packfile_t, Promise<Uint8Array>>();
  readonly #packIndexes = new WeakMap<pack_t, PackIndexCache>();
  #looseFileBasePaths: string[];
  #lazyPakSize: number;
  #userPaks: Map<string, Blob>;
  #userFiles: Map<string, Blob>;
  #modified = false;

  readonly #conPrintf: PakPrintFn;
  readonly #sysPrintf: PakPrintFn;
  readonly #fatalErrorFn:
    | ((message: string, code: PakErrorCode) => never)
    | undefined;
  readonly #fetchFn: PakFetchFn | undefined;
  readonly #takePrefetched: (
    url: string,
    onProgress?: com_progress_t,
  ) => Promise<ArrayBuffer | null> | null;
  readonly #readBody: (
    response: Response,
    onProgress?: com_progress_t,
  ) => Promise<ArrayBuffer>;
  readonly #isBasePakUrl: (url: string) => boolean;
  readonly #isValidGameDir: (name: string) => boolean;
  readonly #getModifiedFn: (() => boolean) | undefined;
  readonly #setModifiedFn: ((modified: boolean) => void) | undefined;

  /** Constructs a new isolated `PakFileSystem` instance with optional hooks. */
  constructor(options: PakFileSystemOptions = {}) {
    this.#conPrintf = options.conPrintf !== undefined ?
      options.conPrintf :
      noopPrint;
    this.#sysPrintf = options.sysPrintf !== undefined ?
      options.sysPrintf :
      noopPrint;
    this.#fatalErrorFn = options.fatalError;
    this.#fetchFn = options.fetchFn;
    this.#takePrefetched = options.takePrefetched !== undefined ?
      options.takePrefetched :
      () => null;
    this.#readBody = options.readBody !== undefined ?
      options.readBody :
      defaultReadBody;
    this.#isBasePakUrl = options.isBasePakUrl !== undefined ?
      options.isBasePakUrl :
      () => false;
    this.#isValidGameDir = options.isValidGameDir !== undefined ?
      options.isValidGameDir :
      (name: string) => DEFAULT_GAMEDIR_PATTERN.test(name);
    this.#getModifiedFn = options.getModified;
    this.#setModifiedFn = options.setModified;
    this.#looseFileBasePaths = options.looseFileBasePaths !== undefined ?
      options.looseFileBasePaths.slice() :
      ["static/"];
    this.#lazyPakSize = options.lazyPakSize !== undefined ?
      options.lazyPakSize :
      COM_LAZY_PAK_SIZE;
    this.#userPaks = options.userPaks !== undefined ?
      options.userPaks :
      new Map<string, Blob>();
    this.#userFiles = options.userFiles !== undefined ?
      options.userFiles :
      new Map<string, Blob>();
  }

  #getModified(): boolean {
    return this.#getModifiedFn !== undefined ?
      this.#getModifiedFn() :
      this.#modified;
  }

  #setModified(value: boolean): void {
    if (this.#setModifiedFn !== undefined) {
      this.#setModifiedFn(value);
    } else {
      this.#modified = value;
    }
  }

  #fatalError(message: string, code: PakErrorCode): never {
    if (this.#fatalErrorFn !== undefined) {
      this.#fatalErrorFn(message, code);
    }
    throw new PakError(code, message);
  }

  #fetch(url: string, init?: RequestInit): Promise<Response> {
    if (this.#fetchFn !== undefined) {
      return this.#fetchFn(url, init);
    }
    return globalThis.fetch(url, init);
  }

  #loadPackOptions(): LoadPackOptions {
    return {
      onModified: () => this.#setModified(true),
      conPrintf: this.#conPrintf,
      fatalError: this.#fatalErrorFn,
    };
  }

  /**
   * Returns an O(1) lookup map for `pack.files` preserving first-entry-wins
   * duplicate semantics. Rebuilds automatically if a test replaces or resizes
   * `pack.files` after mounting.
   */
  #getPackIndex(pack: pack_t): Map<string, packfile_t> {
    const files = pack.files;
    const cached = this.#packIndexes.get(pack);
    if (
      cached !== undefined &&
      cached.filesRef === files &&
      cached.length === files.length
    ) {
      return cached.index;
    }

    const index = new Map<string, packfile_t>();
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!index.has(file.name)) {
        index.set(file.name, file);
      }
    }
    this.#packIndexes.set(pack, {
      filesRef: files,
      length: files.length,
      index,
    });
    return index;
  }

  #findPackFile(search: string): FoundPackEntry | null {
    for (let i = 0; i < this.#searchpaths.length; i++) {
      const entry = this.#searchpaths[i];
      const pack = entry.pack;
      if (pack === null) continue;

      const file = this.#getPackIndex(pack).get(search);
      if (file !== undefined) {
        return {
          pack,
          file,
          path_id: entry.path_id,
        };
      }
    }
    return null;
  }

  #findGameDirFile(
    search: string,
    found: { path_id: number } | null,
  ): com_file_t | null {
    const loose = this.#gamedirFiles.get(search);
    if (loose === undefined) return null;
    return found === null || loose.path_id > found.path_id ? loose : null;
  }

  /** Returns whether any non-original pak has been loaded into this instance. */
  get modified(): boolean {
    return this.#getModified();
  }

  /** Parses an in-memory `.pak` buffer using this filesystem's hooks. */
  loadPackFile(filename: string, buffer: ArrayBufferLike): pack_t {
    return loadPackFile(filename, buffer, this.#loadPackOptions());
  }

  /**
   * Adds `pak0.pak`, `pak1.pak`, ... from `dir` (without a trailing slash),
   * searched before everything added so far (`common.c` `COM_AddGameDirectory`).
   */
  addGameDirectory(
    dir: string,
    onProgress?: com_progress_t,
  ): Promise<number> {
    return this.addPakSequence(dir + "/pak0.pak", onProgress);
  }

  /**
   * Mounts the engine's own pak below every game directory (`path_id: 0`),
   * leaving `com_modified` unchanged (`Ironwail` `COM_AddEnginePak`). A missing
   * or invalid engine pak logs a warning and returns `false`.
   */
  async addEnginePak(url: string): Promise<boolean> {
    try {
      const prefetched = await this.#takePrefetched(url);
      let bytes: Uint8Array;
      if (prefetched !== null) {
        bytes = new Uint8Array(prefetched);
      } else if (typeof Deno !== "undefined" && !/^https?:/.test(url)) {
        bytes = await Deno.readFile(url);
      } else {
        const response = await this.#fetch(url);
        if (!response.ok) throw new Error("HTTP " + response.status);
        bytes = new Uint8Array(await response.arrayBuffer());
      }

      const problem = validatePack(bytes);
      if (problem !== null) {
        throw new PakError(problem, pakValidationMessage(problem));
      }

      const modified = this.#getModified();
      try {
        const pack = this.loadPackFile("engine.pak", bytes.slice().buffer);
        // Last: below everything, whatever was added before
        this.#searchpaths.push({ pack, path: url, path_id: 0 });
      } finally {
        this.#setModified(modified);
      }
      return true;
    } catch (e) {
      this.#conPrintf(
        "Warning: Icaro's engine pak (%s) did not load: %s\n",
        url,
        COM_ErrorMessage(e),
      );
      return false;
    }
  }

  /**
   * Adds a loaded `pack_t` to the front of the search path. Paks belonging to
   * the same game directory share a `path_id`; standalone paks receive a new ID.
   */
  addPack(
    pack: pack_t,
    path_id: number = ++this.#lastPathId,
    path: string | null = null,
  ): void {
    this.#searchpaths.unshift({ pack, path, path_id });
  }

  /**
   * Searches the mounted paks and loose-file stores for `filename`
   * (case-insensitive). Returns `{ data, size, path_id }` or `null`.
   *
   * `progs.dat` and `csprogs.dat` follow `common.c` priority (directory paks,
   * then that directory's loose copy, then lower directories). Other loose
   * files rank below all paks (`path_id: 0`).
   */
  findFile(filename: string): com_file_t | null {
    const search = filename.toLowerCase();

    const found = this.#findPackFile(search);
    const loose = this.#findGameDirFile(search, found);
    if (loose !== null) return loose;

    if (found !== null) {
      const pack = found.pack;
      const file = found.file;

      if (pack.data !== null && pack.data !== undefined) {
        const data = new Uint8Array(pack.data, file.filepos, file.filelen);
        return { data, size: file.filelen, path_id: found.path_id };
      }

      if (file.data !== null && file.data !== undefined) {
        return { data: file.data, size: file.filelen, path_id: found.path_id };
      }

      // Deno reads a lazily opened pak synchronously from disk once
      const reader = pack.reader;
      if (
        reader !== null &&
        reader !== undefined &&
        reader.readSync !== null &&
        reader.readSync !== undefined
      ) {
        file.data = reader.readSync(file.filepos, file.filelen);
        return { data: file.data, size: file.filelen, path_id: found.path_id };
      }

      // Browser: entry is in the directory but not fetched yet; do not fall
      // through to a lower-priority copy.
      if (
        !isPakEntryDeferred(file.name, file.filelen) &&
        !this.#warnedUnfetched.has(search)
      ) {
        this.#warnedUnfetched.add(search);
        this.#conPrintf(
          "Warning: %s is in %s but was not fetched\n",
          search,
          pack.filename ?? "",
        );
      }

      return null;
    }

    const data = this.#virtualFiles.get(search);
    if (data !== undefined) {
      return { data, size: data.length, path_id: 0 };
    }

    return null;
  }

  /**
   * Ironwail `common.c` `COM_FileExists`: returns the winning `path_id` for
   * `filename`, or `-1` if absent. Counts unfetched entries in lazily opened
   * paks without probing loose files over the network.
   */
  fileExists(filename: string): number {
    const search = filename.toLowerCase();
    const found = this.#findPackFile(search);
    const loose = this.#findGameDirFile(search, found);
    if (loose !== null) return loose.path_id;
    if (found !== null) return found.path_id;
    return this.#virtualFiles.has(search) ? 0 : -1;
  }

  /**
   * Not in id's `common.c`. Returns the lower-case game module name from the
   * first line of the highest-priority `GAME_MODULE_FILE` in the mounted paks,
   * or `null` if none exists.
   */
  gameModuleName(): string | null {
    if (this.#findPackFile(GAME_MODULE_FILE) === null) return null;
    const text = this.loadFileAsString(GAME_MODULE_FILE);
    return text === null ?
      null :
      text.trim().split(/\s*[\r\n]/)[0].toLowerCase();
  }

  /**
   * Not in id's `common.c`. Returns true when the base directory's first pak
   * (`pak0.pak`, the last entry with `path_id === BASE_PATH_ID`) holds
   * `GAME_MODULE_FILE` or `OLD_BASE_PAK_MARKER`, exempting that base and mods
   * on it from the id1 registered check.
   */
  baseIsOwnData(): boolean {
    // pak0 is the last of the base's: later paks are unshifted before it
    for (let i = this.#searchpaths.length - 1; i >= 0; i--) {
      const { pack, path_id } = this.#searchpaths[i];
      if (pack === null || path_id !== BASE_PATH_ID) continue;
      const index = this.#getPackIndex(pack);
      return index.has(GAME_MODULE_FILE) || index.has(OLD_BASE_PAK_MARKER);
    }
    return false;
  }

  /**
   * Returns a reader for `name` inside the paks of a single game directory
   * (`gamedir`), or `null` if absent, so audio code can rank pak tracks against
   * that directory's loose files without caching large tracks on `packfile_t`.
   */
  gameDirPakFile(gamedir: string, name: string): PakFileRead | null {
    const dir = gamedir + "/";
    const search = name.toLowerCase();

    for (const { pack, path_id } of this.#searchpaths) {
      if (pack === null) continue;
      if (!this.#gamedirs.some((g) => g.path_id === path_id && g.dir === dir)) {
        continue;
      }

      const file = this.#getPackIndex(pack).get(search);
      if (file === undefined) continue;

      return async () => {
        if (pack.data !== null && pack.data !== undefined) {
          return new Uint8Array(
            new Uint8Array(pack.data, file.filepos, file.filelen),
          );
        }
        if (file.data !== null && file.data !== undefined) {
          return new Uint8Array(file.data);
        }
        const reader = pack.reader;
        if (reader === null || reader === undefined) {
          throw new PakError("not_lazy", "not a lazily opened pak");
        }
        return new Uint8Array(await reader.read(file.filepos, file.filelen));
      };
    }

    return null;
  }

  /**
   * Returns sorted unique base names (no directory, no extension) of files
   * directly inside `dir` with extension `ext` and byte length strictly greater
   * than `minsize`, across mounted paks and preloaded virtual files.
   */
  listFiles(dir: string, ext: string, minsize: number): string[] {
    const prefix = dir.length > 0 ? dir.toLowerCase() + "/" : "";
    const suffix = "." + ext.toLowerCase();
    const names = new Set<string>();

    const add = (name: string, size: number) => {
      if (size <= minsize) return;
      if (!name.startsWith(prefix) || !name.endsWith(suffix)) return;
      const base = name.substring(prefix.length, name.length - suffix.length);
      if (base.length === 0 || base.includes("/")) return;
      names.add(base);
    };

    for (let i = 0; i < this.#searchpaths.length; i++) {
      const pack = this.#searchpaths[i].pack;
      if (pack === null) continue;
      for (let j = 0; j < pack.files.length; j++) {
        add(pack.files[j].name, pack.files[j].filelen);
      }
    }

    for (const [name, data] of this.#virtualFiles) {
      add(name, data.length);
    }

    return [...names].sort();
  }

  /** Returns the active game directory's basename, or `"id1"` when no mod is mounted. */
  gameDirName(): string {
    if (this.#gamedirs.length <= 1) return "id1";
    const dir = this.#gamedirs[this.#gamedirs.length - 1].dir;
    return COM_SkipPath(dir.replace(/\/$/, ""));
  }

  /** Returns mounted non-base game directories, highest priority first. */
  modDirs(): PakModDir[] {
    return this.#gamedirs.slice(1).reverse().map(({ dir, path_id }) => ({
      name: COM_SkipPath(dir.replace(/\/$/, "")).toLowerCase(),
      path_id,
    }));
  }

  /** Formats `COM_Path_f` search-path output lines (paks first, then loose directories). */
  searchPathLines(): string[] {
    const lines: string[] = [];
    for (const search of this.#searchpaths) {
      const pack = search.pack;
      if (pack === null) continue;
      const label = search.path !== null ? search.path : (pack.filename ?? "");
      lines.push(label + " (" + pack.files.length + " files)");
    }
    for (const basePath of this.#looseFileBasePaths) lines.push(basePath);
    return lines;
  }

  /** Returns a read-only view of mounted paks, preloaded loose files, and stored files. */
  mounts(): PakMountsSnapshot {
    const packs: PakMountInfo[] = [];
    for (const { pack, path, path_id } of this.#searchpaths) {
      if (pack !== null) packs.push({ pack, path, path_id });
    }
    return {
      packs,
      loaded: this.#virtualFiles,
      stored: this.#userFiles,
    };
  }

  /**
   * Lists every playable map across mounted paks (above `minSize`), virtual
   * files, browser storage, and Deno disk directories (`ExtraMaps_Init`).
   */
  listMaps(minSize: number = MIN_MAP_SIZE): com_map_t[] {
    const maps = new Map<string, boolean>();
    const add = (filename: string, base: boolean) => {
      const match = /^maps\/([^/]+)\.bsp$/i.exec(filename);
      if (match !== null) {
        const prev = maps.get(match[1]);
        maps.set(match[1], base && (prev !== undefined ? prev : true));
      }
    };

    const baseId = this.#gamedirs.length > 0 ? this.#gamedirs[0].path_id : -1;
    for (const search of this.#searchpaths) {
      if (search.pack === null) continue;
      for (const file of search.pack.files) {
        if (file.filelen > minSize) {
          add(file.name, search.path_id === baseId);
        }
      }
    }

    for (const name of this.#virtualFiles.keys()) add(name, false);

    for (const basePath of this.#looseFileBasePaths) {
      const prefix = basePath.toLowerCase();
      for (const url of this.#userFiles.keys()) {
        if (url.startsWith(prefix)) add(url.substring(prefix.length), false);
      }
      if (typeof Deno === "undefined") continue;
      try {
        for (const entry of Deno.readDirSync(basePath + "maps")) {
          if (entry.isFile) add("maps/" + entry.name, false);
        }
      } catch {
        // no such directory
      }
    }

    return [...maps]
      .map(([name, base]) => ({ name, base }))
      .sort((a, b) => {
        const la = a.name.toLowerCase();
        const lb = b.name.toLowerCase();
        return la < lb ? -1 : la > lb ? 1 : 0;
      });
  }

  /** Returns `com_basedir` without a trailing slash, or `null` if no pak sequence was mounted. */
  baseDirectory(): string | null {
    if (this.#gamedirs.length === 0) return null;
    const dir = this.#gamedirs[0].dir.replace(/\/$/, "");
    return dir.replace(/\/id1$/i, "");
  }

  /** Lists available game directories beside the base directory (`Modlist_Init`). */
  listGameDirs(): string[] {
    const basedir = this.baseDirectory();
    if (basedir === null) return [];
    const prefix = (basedir + "/").toLowerCase();
    const dirs = new Map<string, string>();
    const add = (name: string) => {
      const lower = name.toLowerCase();
      if (this.#isValidGameDir(name) && !dirs.has(lower)) {
        dirs.set(lower, name);
      }
    };

    for (let i = 1; i < this.#gamedirs.length; i++) {
      const dir = this.#gamedirs[i].dir.replace(/\/$/, "");
      if (dir.toLowerCase().startsWith(prefix)) {
        add(dir.substring(prefix.length));
      }
    }

    for (const url of this.#userPaks.keys()) {
      if (!url.startsWith(prefix) || !url.endsWith("/pak0.pak")) continue;
      add(url.substring(prefix.length, url.length - "/pak0.pak".length));
    }

    if (typeof Deno !== "undefined") {
      try {
        for (const entry of Deno.readDirSync(basedir)) {
          const pak = basedir + "/" + entry.name;
          if (
            entry.isDirectory &&
            (diskFileExists(pak + "/pak0.pak") ||
              diskFileExists(pak + "/PAK0.PAK"))
          ) {
            add(entry.name);
          }
        }
      } catch {
        // no such directory
      }
    }

    const keys = [...dirs.keys()].sort();
    const out: string[] = [];
    for (const lower of keys) {
      const name = dirs.get(lower);
      if (name !== undefined) out.push(name);
    }
    return out;
  }

  /** Probes whether `dir` has a mountable `pak0.pak` (or `PAK0.PAK`) without loading it. */
  async gameDirExists(dir: string): Promise<boolean> {
    const basedir = this.baseDirectory();
    if (basedir === null) return false;
    const path = basedir + "/" + dir + "/";
    if (this.#userPaks.has((path + "pak0.pak").toLowerCase())) return true;

    for (const name of ["pak0.pak", "PAK0.PAK"]) {
      if (typeof Deno !== "undefined") {
        if (diskFileExists(path + name)) return true;
        continue;
      }
      try {
        const response = await this.#fetch(path + name, {
          headers: { Range: "bytes=0-11" },
        });
        if (!response.ok || response.body === null) continue;
        const reader = response.body.getReader();
        const { value } = await reader.read();
        await reader.cancel();
        if (value !== undefined && isPack(value)) return true;
      } catch {
        // unreachable: treat as missing
      }
    }

    return false;
  }

  /** Replaces the loose-file base path list with a single directory `basePath`. */
  setLooseFileBasePath(basePath: string): void {
    this.#looseFileBasePaths = [basePath];
  }

  /** Sets the ordered list of loose-file base paths (highest priority first). */
  setLooseFileBasePaths(basePaths: readonly string[]): void {
    this.#looseFileBasePaths = basePaths.slice();
  }

  /** Returns a copy of the ordered loose-file base paths. */
  getLooseFileBasePaths(): string[] {
    return this.#looseFileBasePaths.slice();
  }

  /** Sets the byte size threshold above which paks open lazily. */
  setLazyPakSize(size: number): void {
    this.#lazyPakSize = size;
  }

  /** Sets the player's stored paks map (lower-case URL to `Blob`). */
  setUserPaks(paks: Map<string, Blob>): void {
    this.#userPaks = paks;
  }

  /** Sets the player's stored loose files map (lower-case URL to `Blob`). */
  setUserFiles(files: Map<string, Blob>): void {
    this.#userFiles = files;
  }

  /**
   * Ensures `filename` is synchronously readable via `findFile`, fetching
   * deferred lazy-pak entries or loose files on demand. For `maps/<name>.bsp`,
   * also fetches companion `.lit`, `.ent`, and `.vis` sidecars.
   */
  async ensureFile(filename: string): Promise<boolean> {
    // Attach error handlers immediately so companion failures never become
    // unhandled rejections if the map fetch itself throws first.
    const lit = this.#ensureLitFile(filename).catch(() => {});
    const ents = this.#ensureEntFiles(filename).catch(() => {});
    const found = await this.#ensureOneFile(filename);
    if (found) await this.#ensureLooseMapFiles(filename).catch(() => {});
    await lit;
    await ents;
    return found;
  }

  async #ensureEntFiles(filename: string): Promise<void> {
    const search = filename.toLowerCase();
    if (!search.startsWith("maps/") || !search.endsWith(".bsp")) return;

    const base = search.slice(0, -4);
    const names = new Set<string>();
    for (const { pack } of this.#searchpaths) {
      if (pack === null) continue;
      for (const { name } of pack.files) {
        if (!name.endsWith(".ent")) continue;
        if (name === base + ".ent" || name.startsWith(base + "@")) {
          names.add(name);
        }
      }
    }

    await Promise.all([...names].map((n) => this.#ensureOneFile(n)));
  }

  async #ensureLooseMapFiles(filename: string): Promise<void> {
    const search = filename.toLowerCase();
    if (!search.startsWith("maps/") || !search.endsWith(".bsp")) return;
    if (this.#findPackFile(search) !== null) return;
    const map = this.#virtualFiles.get(search);
    if (map === undefined || map.length < 12) return;

    const view = new DataView(map.buffer, map.byteOffset, 12);
    const ofs = view.getInt32(4, true);
    const len = view.getInt32(8, true);
    const base = search.slice(0, -4);
    const names = [base + ".ent", base + ".vis"];
    if (ofs >= 0 && len >= 0 && ofs + len <= map.length) {
      names.push(COM_EntFileCRCName(base, map.subarray(ofs, ofs + len)));
    }

    await Promise.all(names.map((n) => this.#ensureLooseMapFile(n)));
  }

  async #ensureLooseMapFile(name: string): Promise<void> {
    if (this.#virtualFiles.has(name) || this.#findPackFile(name) !== null) {
      return;
    }

    for (const basePath of this.#looseFileBasePaths) {
      const url = basePath + name;
      if (
        typeof Deno === "undefined" && !this.#userFiles.has(url.toLowerCase())
      ) {
        continue;
      }
      if (await this.preloadLooseFile(name, url)) return;
    }
  }

  async #ensureLitFile(filename: string): Promise<void> {
    const search = filename.toLowerCase();
    if (!search.startsWith("maps/") || !search.endsWith(".bsp")) {
      return;
    }

    const litname = search.slice(0, -4) + ".lit";
    const found = this.#findPackFile(litname);
    if (found === null && this.#findPackFile(search) !== null) {
      return;
    }

    // Deno reads lazily from disk when Mod_LoadLighting asks
    if (
      found !== null &&
      found.pack.reader !== null &&
      found.pack.reader !== undefined &&
      found.pack.reader.readSync !== null &&
      found.pack.reader.readSync !== undefined
    ) {
      return;
    }

    await this.#ensureOneFile(litname);
  }

  async #ensureOneFile(filename: string): Promise<boolean> {
    if (this.findFile(filename) !== null) {
      return true;
    }

    const found = this.#findPackFile(filename.toLowerCase());
    if (found !== null) {
      const file = found.file;
      try {
        let pending = this.#pendingFetches.get(file);
        if (pending === undefined) {
          const reader = found.pack.reader;
          if (reader === null || reader === undefined) {
            throw new PakError("not_lazy", "not a lazily opened pak");
          }
          pending = reader.read(file.filepos, file.filelen);
          this.#pendingFetches.set(file, pending);
        }

        try {
          file.data = await pending;
        } finally {
          this.#pendingFetches.delete(file);
        }

        return true;
      } catch (e) {
        this.#conPrintf(
          "Failed to fetch %s from %s: %s\n",
          file.name,
          found.pack.filename ?? "",
          COM_ErrorMessage(e),
        );
        return false;
      }
    }

    for (const basePath of this.#looseFileBasePaths) {
      if (await this.preloadLooseFile(filename, basePath + filename)) {
        return true;
      }
    }

    return false;
  }

  /** Registers an in-memory loose file, searched after every pak (`path_id: 0`). */
  addVirtualFile(filename: string, data: Uint8Array): void {
    this.#virtualFiles.set(filename.toLowerCase(), data);
  }

  /** Fetches a loose file from `url` and caches it under `filename` in virtual files. */
  async preloadLooseFile(filename: string, url: string): Promise<boolean> {
    const data = await this.#readLooseFile(url);
    if (data === null) return false;
    this.#virtualFiles.set(filename.toLowerCase(), data);
    return true;
  }

  async #readLooseFile(url: string): Promise<Uint8Array | null> {
    try {
      const user = this.#userFiles.get(url.toLowerCase());
      if (user !== undefined) {
        return new Uint8Array(await user.arrayBuffer());
      }
      if (typeof Deno !== "undefined") {
        return await Deno.readFile(url);
      }
      const response = await this.#fetch(url);
      if (!response.ok) return null;
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  async #loadGameDirFiles(
    dir: string,
    path_id: number,
    base: boolean,
  ): Promise<void> {
    await Promise.all(GAMEDIR_FILES.map(async (name) => {
      const packed = this.#searchpaths.some((s) =>
        s.path_id === path_id && s.pack !== null &&
        this.#getPackIndex(s.pack).has(name)
      );
      if (packed) return;

      const url = dir + name;
      if (
        base && typeof Deno === "undefined" &&
        !this.#userFiles.has(url.toLowerCase())
      ) {
        return;
      }

      const data = await this.#readLooseFile(url);
      // A host returning an HTML fallback page (200 OK) has no loose file
      if (data === null || data[0] === 0x3c /* '<' */) return;

      this.#gamedirFiles.set(name, { data, size: data.length, path_id });
      this.#sysPrintf("Loaded " + url + " (" + data.length + " bytes)\n");
    }));
  }

  /**
   * Preloads top-level loose `*.cfg` files from each loose base path (storage
   * or Deno disk) so synchronous `exec` finds them. Returns the count loaded.
   */
  async preloadLooseConfigs(): Promise<number> {
    let loaded = 0;
    for (const basePath of this.#looseFileBasePaths) {
      for (const name of await this.#looseConfigNames(basePath)) {
        if (this.#virtualFiles.has(name.toLowerCase())) continue;
        if (await this.preloadLooseFile(name, basePath + name)) loaded++;
      }
    }
    return loaded;
  }

  async #looseConfigNames(basePath: string): Promise<string[]> {
    const names: string[] = [];
    const prefix = basePath.toLowerCase();
    for (const url of this.#userFiles.keys()) {
      if (!url.startsWith(prefix) || !url.endsWith(".cfg")) continue;
      const name = url.substring(prefix.length);
      if (!name.includes("/")) names.push(name);
    }

    if (typeof Deno !== "undefined") {
      try {
        for await (const entry of Deno.readDir(basePath)) {
          if (entry.isFile && entry.name.toLowerCase().endsWith(".cfg")) {
            names.push(entry.name);
          }
        }
      } catch {
        // no such directory
      }
    }

    return names;
  }

  /** Preloads loose `.bsp` maps from `basePath` (defaulting to `"static/maps/"`). */
  async preloadMaps(mapList: string[], basePath?: string): Promise<number> {
    let loaded = 0;
    const base = basePath !== undefined && basePath.length > 0 ?
      basePath :
      "static/maps/";

    for (const mapName of mapList) {
      const filename = "maps/" + mapName + ".bsp";
      const url = base + mapName + ".bsp";
      if (await this.preloadLooseFile(filename, url)) {
        loaded++;
      }
    }

    if (loaded > 0) {
      this.#sysPrintf("Preloaded %d custom maps\n", loaded);
    }

    return loaded;
  }

  /** Loads `filename` from the VFS as a freshly copied `ArrayBuffer`, or `null` if missing. */
  loadFile(filename: string): ArrayBuffer | null {
    const result = this.findFile(filename);
    if (result === null) return null;

    const buf = new ArrayBuffer(result.size);
    const dest = new Uint8Array(buf);
    dest.set(
      result.data.length === result.size ?
        result.data :
        result.data.subarray(0, result.size),
    );
    return buf;
  }

  /**
   * Loads `filename` from the VFS as an exact Latin-1 string preserving raw
   * `0x80..0xFF` Quake charset bytes, or `null` if missing.
   */
  loadFileAsString(filename: string): string | null {
    const result = this.findFile(filename);
    if (result === null) return null;
    const bytes = result.data.length === result.size ?
      result.data :
      result.data.subarray(0, result.size);
    return decodeLatin1(bytes);
  }

  /** Opens a `.pak` stored in a `Blob` (whole or lazily above `lazyPakSize`). */
  openBlobPak(
    blob: Blob,
    filename: string,
    onProgress?: com_progress_t,
  ): Promise<pack_t | null> {
    return openBlobPak(blob, filename, {
      ...this.#loadPackOptions(),
      lazyPakSize: this.#lazyPakSize,
      onProgress,
      sysPrintf: this.#sysPrintf,
    });
  }

  /**
   * Fetches a `.pak` from disk (Deno) or HTTP (browser/URL), opening paks
   * larger than `lazyPakSize` lazily when supported.
   */
  async fetchPak(
    url: string,
    filename: string,
    onProgress?: com_progress_t,
    optional = false,
  ): Promise<pack_t | null> {
    const { pack } = await this.#fetchPakInternal(
      url,
      filename,
      onProgress,
      optional,
    );
    return pack;
  }

  async #fetchPakInternal(
    url: string,
    filename: string,
    onProgress?: com_progress_t,
    optional = false,
  ): Promise<FetchPakResult> {
    if (!optional) this.#sysPrintf("Fetching " + url + "...\n");

    const displayName = filename.length > 0 ? filename : url;

    if (typeof Deno !== "undefined" && !/^https?:/.test(url)) {
      try {
        const size = Deno.statSync(url).size;
        if (size > this.#lazyPakSize) {
          const reader = createFileReader(url);
          const header = reader.readSync(0, 12);
          if (!isPack(header)) {
            if (optional) return { pack: null, missing: false };
            this.#fatalError(url + " is not a packfile", "not_packfile");
          }

          const pack = await openLazyPack(url, filename, reader, header, {
            ...this.#loadPackOptions(),
            onProgress,
            sysPrintf: this.#sysPrintf,
          });
          return { pack, missing: false };
        }

        const data = await Deno.readFile(url);
        if (optional && !isPack(data)) return { pack: null, missing: false };
        if (onProgress !== undefined) onProgress(1);
        return {
          pack: this.loadPackFile(filename, data.buffer),
          missing: false,
        };
      } catch (e) {
        const isNotFound = e instanceof Deno.errors.NotFound;
        if (!(optional && isNotFound)) {
          this.#conPrintf(
            "Failed to load " + url + ": " + COM_ErrorMessage(e) + "\n",
          );
        }
        return { pack: null, missing: isNotFound };
      }
    }

    const prefetched = this.#takePrefetched(url, onProgress);
    if (prefetched !== null) {
      const bytes = await prefetched;
      if (bytes !== null) {
        this.#sysPrintf(
          "Loaded " + url + " (" + bytes.byteLength + " bytes)\n",
        );
        return {
          pack: this.loadPackFile(displayName, bytes),
          missing: false,
        };
      }
    }

    let response = await this.#fetch(
      url,
      this.#isBasePakUrl(url) ?
        undefined :
        { headers: { Range: "bytes=0-11" } },
    );
    if (!response.ok) {
      const missing = response.status === 404;
      if (
        !(optional && (response.status === 404 || response.status === 416))
      ) {
        this.#conPrintf(
          "Failed to fetch " + url + ": " + response.statusText + "\n",
        );
      }
      return { pack: null, missing };
    }

    if (response.status === 206) {
      const header = new Uint8Array(await response.arrayBuffer());
      if (!isPack(header)) {
        if (optional) return { pack: null, missing: false };
        this.#fatalError(url + " is not a packfile", "not_packfile");
      }

      const range = /\/(\d+)\s*$/.exec(
        response.headers.get("content-range") ?? "",
      );
      const size = range !== null ? parseInt(range[1], 10) : 0;
      if (range === null) {
        this.#conPrintf(
          "No pak size in the Content-Range of %s (cross-origin servers must expose it); loading it whole\n",
          url,
        );
      }
      if (size > this.#lazyPakSize) {
        try {
          const pack = await openLazyPack(
            url,
            displayName,
            createRangeReader(url, this.#fetchFn),
            header,
            {
              ...this.#loadPackOptions(),
              onProgress,
              sysPrintf: this.#sysPrintf,
            },
          );
          return { pack, missing: false };
        } catch (e) {
          this.#conPrintf(
            "Failed to fetch " + url + ": " + COM_ErrorMessage(e) + "\n",
          );
          return { pack: null, missing: false };
        }
      }

      response = await this.#fetch(url);
      if (!response.ok) {
        this.#conPrintf(
          "Failed to fetch " + url + ": " + response.statusText + "\n",
        );
        return { pack: null, missing: false };
      }
    }

    const buffer = await this.#readBody(response, onProgress);

    if (optional && !isPack(new Uint8Array(buffer))) {
      return { pack: null, missing: false };
    }

    this.#sysPrintf("Loaded " + url + " (" + buffer.byteLength + " bytes)\n");

    return {
      pack: this.loadPackFile(displayName, buffer),
      missing: false,
    };
  }

  /**
   * Loads `pak0.pak`, `pak1.pak`, ... from the directory of `pak0Url` (trying
   * stored user paks, lower-case, then upper-case names), mounts them under one
   * `path_id`, and reads that directory's loose `progs.dat`/`csprogs.dat`.
   */
  async addPakSequence(
    pak0Url: string,
    onProgress?: com_progress_t,
  ): Promise<number> {
    const match = /^(.*?)pak0\.pak$/i.exec(pak0Url);
    if (match === null) {
      const pak = await this.fetchPak(pak0Url, "pak0.pak", onProgress);
      if (pak === null) return 0;
      this.addPack(pak);
      return 1;
    }

    const dir = match[1];
    const path_id = ++this.#lastPathId;
    const base = this.#gamedirs.length === 0;
    this.#gamedirs.push({ dir, path_id });
    let count = 0;
    for (let i = 0;; i++) {
      const name = "pak" + i + ".pak";
      const user = this.#userPaks.get((dir + name).toLowerCase());
      let pak = user !== undefined ?
        await this.openBlobPak(user, name, onProgress) :
        null;
      let missing = false;
      if (pak === null) {
        const res = await this.#fetchPakInternal(
          dir + name,
          name,
          onProgress,
          true,
        );
        pak = res.pack;
        missing = res.missing;
      }
      if (pak === null && missing) {
        const upperRes = await this.#fetchPakInternal(
          dir + name.toUpperCase(),
          name,
          onProgress,
          i > 0,
        );
        pak = upperRes.pack;
      } else if (pak === null && i === 0) {
        this.#fatalError(dir + name + " is not a packfile", "not_packfile");
      }
      if (pak === null) break;
      this.addPack(pak, path_id, dir + name);
      count++;
    }

    // A directory with no pak0.pak is no game directory here (callers stop)
    if (count > 0) await this.#loadGameDirFiles(dir, path_id, base);

    return count;
  }
}
