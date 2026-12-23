/**
 * Instantiable Quake virtual filesystem (`PakFileSystem`) managing search
 * paths, O(1) per-pack directory indexes, game directories' loose files
 * (searched before their own paks, as in Quakespasm-Spiked), lazy
 * HTTP/disk/Blob pak mounting, and loose files outside a game directory, with
 * zero ambient singleton imports.
 *
 * Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/common.c; Ironwail Quake/host_cmd.c; Quakespasm-Spiked Quake/common.c
 *
 * @module
 */

import { comParse } from "../util/tokenize.ts";
import { comSkipPath } from "./path.ts";
import { kexNavFileName } from "./nav/kex_nav.ts";
import {
  BASE_PATH_ID,
  comEntFileCRCName,
  comErrorMessage,
  type ComFile,
  type ComMap,
  type ComProgress,
  decodeLatin1,
  GAME_MODULE_FILE,
  isPack,
  isPakFormatError,
  loadPackFile,
  type LoadPackOptions,
  LOOSE_LISTING_FILE,
  Pack,
  Packfile,
  PAK_LIST_FILE,
  PakError,
  type PakErrorCode,
  type PakReader,
  pakValidationMessage,
  validatePack,
} from "./pak_format.ts";
import { type PakFileRead } from "../platform/ports/audio_port.ts";
import { COM_GAMEDIR_NAME, sysIsFatalError } from "../platform/sys.ts";
import { ByteSource, isDiskNotFound, isFallbackPage } from "./byte_source.ts";
import {
  canReadBlobSync,
  COM_LAZY_PAK_SIZE,
  createFileReader,
  createRangeReader,
  fetchPakEntries,
  isPakEntryDeferred,
  isPakModel,
  MIN_MAP_SIZE,
  openBlobPak,
  openLazyPack,
  type PakFetchFn,
  readBlobSync,
} from "./readers.ts";

/** Printf-style logging callback injected into `PakFileSystem`. */
type PakPrintFn = (fmt: string, ...args: unknown[]) => void;

/** Mounted pak entry exposed by `PakFileSystem.mounts()`. */
interface PakMountInfo {
  /** Mounted pak handle. */
  pack: Pack;
  /** Source URL or filesystem path for `path` output, or `null`. */
  path: string | null;
  /** Search-path directory identifier (`0` for engine pak). */
  pathId: number;
}

/**
 * One element of the search path in `PakFileSystem.mounts()`: a pak, or a game
 * directory's loose files (`pack` `null`, `path` the directory with a trailing
 * `/`).
 */
interface PakSearchPathInfo {
  /** Mounted pak, or `null` for a game directory's loose files. */
  pack: Pack | null;
  /** The pak's URL or path, or the directory; `null` for a pak added without one. */
  path: string | null;
  /** Search-path directory identifier, shared by a directory and its paks. */
  pathId: number;
}

/** Read-only snapshot of search paths and loose-file stores returned by `PakFileSystem.mounts()`. */
export interface PakMountsSnapshot {
  /** Mounted paks, highest search priority first. */
  packs: PakMountInfo[];
  /** Paks and game directories in search order, first searched first. */
  searchpath: PakSearchPathInfo[];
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
  pathId: number;
}

/** Dependencies and configuration hooks injected into `PakFileSystem`. */
interface PakFileSystemOptions {
  /** Console printf sink (`conPrintf`). Defaults to silent no-op. */
  conPrintf?: PakPrintFn;
  /** System stdout/log printf sink (`sysPrintf`). Defaults to silent no-op. */
  sysPrintf?: PakPrintFn;
  /** Fatal error callback (`sysError`). Defaults to throwing `PakError`. */
  fatalError?: (message: string, code: PakErrorCode) => never;
  /** HTTP fetch function. Defaults to calling `globalThis.fetch` dynamically. */
  fetchFn?: PakFetchFn;
  /** Takes an in-flight pak prefetch for `url`, if started (`pakTakePrefetched`). */
  takePrefetched?: (
    url: string,
    onProgress?: ComProgress,
  ) => Promise<ArrayBuffer | null> | null;
  /** Reads a full HTTP response body with progress reporting (`pakReadBody`). */
  readBody?: (
    response: Response,
    onProgress?: ComProgress,
  ) => Promise<ArrayBuffer>;
  /** Returns true if `url` identifies the small base pak fetched without Range. */
  isBasePakUrl?: (url: string) => boolean;
  /** Validates a game directory name for `listGameDirs` (`comGameDirIsValid`). */
  isValidGameDir?: (name: string) => boolean;
  /** Reads the modified-data flag (`comArgsState.comModified`). */
  getModified?: () => boolean;
  /** Sets the modified-data flag (`comArgsState.comModified`). */
  setModified?: (modified: boolean) => void;
  /** Initial loose-file base paths (defaults to `["static/"]`). */
  looseFileBasePaths?: readonly string[];
  /** Initial byte threshold above which paks open lazily (defaults to `COM_LAZY_PAK_SIZE`). */
  lazyPakSize?: number;
  /** Initial player-stored paks keyed by lower-case URL. */
  userPaks?: Map<string, Blob>;
  /** Initial player-stored loose files keyed by lower-case URL. */
  userFiles?: Map<string, Blob>;
  /** Whether paks not named `pakN.pak` mount (`false` for `-nowildpaks`). */
  wildPaks?: () => boolean;
}

/**
 * A loose file of a game directory known without asking for it: named by the
 * web server's listing (`LOOSE_LISTING_FILE`), stored by the player, or
 * found by a probe.
 */
interface LooseEntry {
  /** Where it is read from: a URL, or the key of a stored file. */
  url: string;
  size: number;
  /** The player's stored copy, or `null` for one on the web server. */
  blob: Blob | null;
  /** Its bytes once read; `null` until then. */
  data: Uint8Array | null;
}

/**
 * @see Quakespasm-Spiked Quake/common.c COM_AddGameDirectory
 */
interface GameDirEntry {
  /** The directory, with a trailing `/`. */
  dir: string;
  pathId: number;
  /** Its loose files are on disk (Deno, a path rather than a URL): looked up with a stat. */
  disk: boolean;
  /** Loose files known by name (lower case); empty on disk. */
  files: Map<string, LooseEntry>;
  /** The web server answered `LOOSE_LISTING_FILE`, so `files` is complete. */
  listed: boolean;
}

/** A pak in the search path. */
interface PakSearchPath {
  kind: "pak";
  pack: Pack;
  path: string | null;
  pathId: number;
}

/** A game directory's loose files in the search path. */
interface GamedirSearchPath {
  kind: "gamedir";
  gamedir: GameDirEntry;
  path: string | null;
  pathId: number;
}

/**
 * C: `searchpath_t`, a pak or a game directory's loose files.
 * @see Quakespasm-Spiked Quake/common.c searchpath_t
 */
type SearchPathEntry = PakSearchPath | GamedirSearchPath;

/** A game directory's loose file that wins a lookup. */
interface FoundLooseEntry {
  kind: "gamedir";
  gamedir: GameDirEntry;
  /** Its entry, or `null` for a file found on disk (read at `path`). */
  entry: LooseEntry | null;
  path: string;
}

interface PackIndexCache {
  filesRef: Packfile[];
  length: number;
  index: Map<string, Packfile>;
}

/** A pak entry that wins a lookup. */
interface FoundPackEntry {
  kind: "pak";
  pack: Pack;
  file: Packfile;
  pathId: number;
}

interface FetchPakResult {
  pack: Pack | null;
  missing: boolean;
  /** Why a pak that is there could not be read, when it is not a pak. */
  reason?: string;
}

// Loose files asked for when a web server gives a game directory no listing
// (LOOSE_LISTING_FILE): svSpawnServer and clLoadCSProgs read them
// synchronously, and mods ship them beside their pak. Any other loose file is
// fetched only when no pak has it.
const UNLISTED_PROBES: readonly string[] = ["progs.dat", "csprogs.dat"];

// Listed loose files read only through comEnsureFile, beyond what a lazily
// opened pak defers (isPakEntryDeferred): demos (demo.ts clPlayDemoF).
const LOOSE_DEFERRED_EXTENSIONS: readonly string[] = [".dem"];

// How many folder entries one `allFiles` call reads from the disk
const DISK_LIST_BUDGET = 65536;

// How many listed loose files are fetched at once when a directory mounts
const LOOSE_FETCHES = 8;

// A name that could leave its directory on disk
const UNSAFE_LOOSE_NAME = /(^|[/\\])\.\.([/\\]|$)|^[/\\]|:/;

function noopPrint(_fmt: string, ..._args: unknown[]): void {}

/** The first `size` bytes of `data` in a buffer of their own. */
function copyBytes(data: Uint8Array, size: number): ArrayBuffer {
  const buf = new ArrayBuffer(size);
  new Uint8Array(buf).set(data.length === size ? data : data.subarray(0, size));
  return buf;
}

async function defaultReadBody(
  response: Response,
  onProgress?: ComProgress,
): Promise<ArrayBuffer> {
  const buffer = await response.arrayBuffer();
  if (onProgress !== undefined) onProgress(1);
  return buffer;
}

/** What a failed pak request says: its status, and its text when it has one. */
function httpFailure(response: Response): string {
  return "HTTP " + response.status +
    (response.statusText !== "" ? " " + response.statusText : "");
}

/** Whether `pack`'s entries are read synchronously (Deno, a Worker). */
function readsSync(pack: Pack): boolean {
  const reader = pack.reader;
  return reader !== null && reader.readSync !== null;
}

// The map a file of maps/ goes with: maps/<name>@<crc>.ent too
// (comEntFileCRCName)
function mapOf(name: string): string {
  return name.replace(/@[0-9a-f]{4}\.ent$|\.[^./]*$/, ".bsp");
}

/**
 * A loose file read only on request: what a lazily opened pak defers, and
 * demos.
 */
function isLooseDeferred(name: string, size: number): boolean {
  return isPakEntryDeferred(name, size) ||
    LOOSE_DEFERRED_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/** A `LOOSE_LISTING_FILE` body. */
interface LooseListing {
  /** `[name, size]` pairs. */
  files: [string, number][];
  /** `files` names every pak of the directory. */
  allPaks: boolean;
}

/**
 * The listing a `LOOSE_LISTING_FILE` body holds, or `null` when it isn't one
 * (a web server's page for a missing file, say).
 */
function parseLooseListing(text: string): LooseListing | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (json === null || typeof json !== "object" || !("files" in json)) {
    return null;
  }
  const files = json.files;
  if (!Array.isArray(files)) return null;
  const out: [string, number][] = [];
  for (const row of files) {
    if (
      Array.isArray(row) && typeof row[0] === "string" &&
      typeof row[1] === "number" && row[1] >= 0 &&
      !UNSAFE_LOOSE_NAME.test(row[0])
    ) {
      out.push([row[0], row[1]]);
    }
  }
  const allPaks = "allPaks" in json && json.allPaks === true;
  return { files: out, allPaks };
}

/**
 * The name and basedir of the base's own game directory, from its path:
 * `id1` and its parent for `.../id1/`; `icaro` and its parent for Icaro's
 * base, `.../icaro/icaro/` (an `icaro` that isn't in an `icaro` is a data
 * folder of that name); otherwise `id1` and the directory itself (id's data
 * in a browser is `static/`).
 * Deviation: in C the bottom directory is always basedir/GAMENAME, `id1`.
 * @see WinQuake/common.c COM_InitFilesystem
 */
function baseGameDir(dir: string): { name: string; basedir: string } {
  const path = dir.replace(/\/$/, "");
  const name = comSkipPath(path);
  const parent = path.length > name.length ?
    path.slice(0, path.length - name.length - 1) :
    "";
  const lower = name.toLowerCase();
  if (path.length === name.length) return { name: "id1", basedir: path };
  if (lower === "id1") return { name: "id1", basedir: parent };
  if (lower === "icaro" && comSkipPath(parent).toLowerCase() === "icaro") {
    return { name: "icaro", basedir: parent };
  }
  return { name: "id1", basedir: path };
}

/**
 * Self-contained virtual filesystem owning search paths, O(1) per-pack
 * directory lookup maps, loose-file overrides, and lazy pak readers.
 */
export class PakFileSystem {
  #onDemandBlobs = false;
  #keepingModels: Promise<void> | null = null;
  readonly #searchpaths: SearchPathEntry[] = [];
  readonly #gamedirs: GameDirEntry[] = [];
  #lastPathId = 0;
  readonly #wildPaks: () => boolean;
  readonly #virtualFiles = new Map<string, Uint8Array>();
  readonly #warnedUnfetched = new Set<string>();
  readonly #pendingFetches = new Map<Packfile, Promise<Uint8Array>>();
  readonly #pendingLoose = new Map<LooseEntry, Promise<Uint8Array | null>>();
  // The reused results of a lookup (`#locate`, `#findPackFile`): the next
  // lookup overwrites them, so a caller copies the fields it needs before any
  // `await`. They are not allocated per call.
  readonly #foundLoose: FoundLooseEntry = {
    kind: "gamedir",
    gamedir: {
      dir: "",
      pathId: 0,
      disk: false,
      files: new Map(),
      listed: false,
    },
    entry: null,
    path: "",
  };
  readonly #packIndexes = new WeakMap<Pack, PackIndexCache>();
  readonly #foundScratch: FoundPackEntry = {
    kind: "pak",
    pack: new Pack(),
    file: new Packfile(),
    pathId: 0,
  };
  #looseFileBasePaths: string[];
  #lazyPakSize: number;
  #deferSounds = false;
  #userPaks: Map<string, Blob>;
  #userFiles: Map<string, Blob>;
  #modified = false;

  readonly #conPrintf: PakPrintFn;
  readonly #sysPrintf: PakPrintFn;
  readonly #fatalErrorFn:
    | ((message: string, code: PakErrorCode) => never)
    | undefined;
  readonly #packOptions: LoadPackOptions;
  readonly #fetchFn: PakFetchFn | undefined;
  readonly #bytes: ByteSource;
  readonly #takePrefetched: (
    url: string,
    onProgress?: ComProgress,
  ) => Promise<ArrayBuffer | null> | null;
  readonly #readBody: (
    response: Response,
    onProgress?: ComProgress,
  ) => Promise<ArrayBuffer>;
  readonly #isBasePakUrl: (url: string) => boolean;
  readonly #isValidGameDir: (name: string) => boolean;
  readonly #getModifiedFn: (() => boolean) | undefined;
  readonly #setModifiedFn: ((modified: boolean) => void) | undefined;

  /** Constructs a new isolated `PakFileSystem` instance with optional hooks. */
  constructor(options: PakFileSystemOptions = {}) {
    this.#conPrintf = options.conPrintf ?? noopPrint;
    this.#sysPrintf = options.sysPrintf ?? noopPrint;
    this.#fatalErrorFn = options.fatalError;
    this.#fetchFn = options.fetchFn;
    this.#bytes = new ByteSource(
      (url, init) => this.#fetch(url, init),
      (url) => this.#userFiles.get(url),
    );
    this.#takePrefetched = options.takePrefetched ?? (() => null);
    this.#readBody = options.readBody ?? defaultReadBody;
    this.#isBasePakUrl = options.isBasePakUrl ?? (() => false);
    this.#isValidGameDir = options.isValidGameDir ??
      ((name: string) => COM_GAMEDIR_NAME.test(name));
    this.#getModifiedFn = options.getModified;
    this.#setModifiedFn = options.setModified;
    this.#looseFileBasePaths = options.looseFileBasePaths?.slice() ??
      ["static/"];
    this.#lazyPakSize = options.lazyPakSize ?? COM_LAZY_PAK_SIZE;
    this.#userPaks = options.userPaks ?? new Map<string, Blob>();
    this.#userFiles = options.userFiles ?? new Map<string, Blob>();
    this.#wildPaks = options.wildPaks ?? (() => true);
    this.#packOptions = {
      onModified: () => this.#setModified(true),
      conPrintf: this.#conPrintf,
      fatalError: this.#fatalErrorFn,
    };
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

  /**
   * `#fetch` of a pak. A request that fails outright (offline, refused) is
   * not a missing pak, and is not Sys_Error either (C has no network), so it
   * still escapes, but with the pak's name.
   */
  async #fetchPak(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(url, init);
    } catch (e) {
      throw new Error(
        "Failed to fetch " + url + ": " + String(comErrorMessage(e)),
        { cause: e },
      );
    }
  }

  #fetch(url: string, init?: RequestInit): Promise<Response> {
    if (this.#fetchFn !== undefined) {
      return this.#fetchFn(url, init);
    }
    return globalThis.fetch(url, init);
  }

  /**
   * Returns an O(1) lookup map for `pack.files` preserving first-entry-wins
   * duplicate semantics. Rebuilds automatically if a test replaces or resizes
   * `pack.files` after mounting.
   */
  #getPackIndex(pack: Pack): Map<string, Packfile> {
    const files = pack.files;
    const cached = this.#packIndexes.get(pack);
    if (
      cached !== undefined &&
      cached.filesRef === files &&
      cached.length === files.length
    ) {
      return cached.index;
    }

    const index = new Map<string, Packfile>();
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

  /** The first pak in the search path with `search` (lower case), loose files aside. */
  #findPackFile(search: string, maxPathId = Infinity): FoundPackEntry | null {
    for (let i = 0; i < this.#searchpaths.length; i++) {
      const entry = this.#searchpaths[i];
      if (entry.kind !== "pak" || entry.pathId > maxPathId) continue;
      const file = this.#getPackIndex(entry.pack).get(search);
      if (file !== undefined) {
        this.#foundScratch.pack = entry.pack;
        this.#foundScratch.file = file;
        this.#foundScratch.pathId = entry.pathId;
        return this.#foundScratch;
      }
    }
    return null;
  }

  /**
   * Whether `gamedir` has the loose file `search` (lower case; `name` as asked
   * for, for the disk), filling `#foundLoose`.
   */
  #findLoose(gamedir: GameDirEntry, search: string, name: string): boolean {
    const entry = gamedir.files.get(search);
    if (entry !== undefined) {
      this.#foundLoose.gamedir = gamedir;
      this.#foundLoose.entry = entry;
      this.#foundLoose.path = entry.url;
      return true;
    }
    if (gamedir.disk === false || UNSAFE_LOOSE_NAME.test(name)) return false;
    const path = gamedir.dir + name;
    if (this.#bytes.stat(path)?.isFile !== true) return false;
    this.#foundLoose.gamedir = gamedir;
    this.#foundLoose.entry = null;
    this.#foundLoose.path = path;
    return true;
  }

  /**
   * The first place in the search path with `search` (lower case; `name` as
   * asked for, for the disk): a pak entry, a game directory's loose file, or
   * `null`. Each game directory's loose files come before its own paks.
   * @see Quakespasm-Spiked Quake/common.c COM_FindFile
   */
  #locate(
    search: string,
    name: string,
  ): FoundPackEntry | FoundLooseEntry | null {
    for (let i = 0; i < this.#searchpaths.length; i++) {
      const entry = this.#searchpaths[i];
      if (entry.kind === "gamedir") {
        if (this.#findLoose(entry.gamedir, search, name)) {
          return this.#foundLoose;
        }
        continue;
      }
      const file = this.#getPackIndex(entry.pack).get(search);
      if (file !== undefined) {
        this.#foundScratch.pack = entry.pack;
        this.#foundScratch.file = file;
        this.#foundScratch.pathId = entry.pathId;
        return this.#foundScratch;
      }
    }
    return null;
  }

  /** A found loose file's bytes, or `null` while a listed one isn't fetched. */
  #readFoundLoose(found: FoundLooseEntry, search: string): ComFile | null {
    const pathId = found.gamedir.pathId;
    const entry = found.entry;
    if (entry === null) {
      // On disk: read now, as C opens it, so a file written since is current
      const data = this.#bytes.readDiskSync(found.path);
      return data === null ? null : { data, size: data.length, pathId };
    }
    if (entry.data === null && entry.blob !== null && canReadBlobSync()) {
      try {
        entry.data = readBlobSync(entry.blob);
      } catch (e) {
        this.#conPrintf(
          "Couldn't read %s: %s\n",
          entry.url,
          comErrorMessage(e),
        );
      }
    }
    if (entry.data !== null) {
      return { data: entry.data, size: entry.data.length, pathId };
    }
    // Listed but not fetched yet: do not fall through to a lower copy
    if (
      !isLooseDeferred(search, entry.size) && !this.#warnedUnfetched.has(search)
    ) {
      this.#warnedUnfetched.add(search);
      this.#conPrintf(
        "Warning: %s is in %s but was not fetched\n",
        search,
        found.gamedir.dir,
      );
    }
    return null;
  }

  /** A pak entry's bytes, or `null` while a lazily opened pak's isn't fetched. */
  #readPackEntry(pack: Pack, file: Packfile): Uint8Array | null {
    if (pack.data !== null) {
      return new Uint8Array(pack.data, file.filepos, file.filelen);
    }
    if (file.data !== null) return file.data;
    // Deno and a browser's Worker read a lazily opened pak synchronously, and
    // keep the bytes until releaseOtherMaps
    const reader = pack.reader;
    if (reader !== null && reader.readSync !== null) {
      try {
        file.data = reader.readSync(file.filepos, file.filelen);
      } catch (e) {
        // the player's copy was replaced or removed since it was mounted
        this.#conPrintf(
          "Couldn't read %s from %s: %s\n",
          file.name,
          pack.filename,
          comErrorMessage(e),
        );
        return null;
      }
      return file.data;
    }
    return null;
  }

  /** Returns whether any non-original pak has been loaded into this instance. */
  get modified(): boolean {
    return this.#getModified();
  }

  /** Parses an in-memory `.pak` buffer using this filesystem's hooks. */
  loadPackFile(filename: string, buffer: ArrayBufferLike): Pack {
    return loadPackFile(filename, buffer, this.#packOptions);
  }

  /**
   * Mounts the game directory `dir` (without a trailing slash), searched
   * before everything added so far: see `addPakSequence`.
   * @see Quakespasm-Spiked Quake/common.c COM_AddGameDirectory
   */
  addGameDirectory(
    dir: string,
    onProgress?: ComProgress,
  ): Promise<number> {
    return this.addPakSequence(dir + "/pak0.pak", onProgress);
  }

  /**
   * Mounts the engine's own pak below every game directory (`pathId: 0`),
   * leaving `comModified` unchanged (`Ironwail` `COM_AddEnginePak`). A missing
   * or invalid engine pak logs a warning and returns `false`.
   */
  async addEnginePak(url: string): Promise<boolean> {
    try {
      const prefetched = await this.#takePrefetched(url);
      let bytes: Uint8Array;
      if (prefetched !== null) {
        bytes = new Uint8Array(prefetched);
      } else {
        bytes = await this.#bytes.readWhole(url);
      }

      const problem = validatePack(bytes);
      if (problem !== null) {
        throw new PakError(problem, pakValidationMessage(problem));
      }

      const modified = this.#getModified();
      try {
        // One-time copy at pak load (off the per-frame path) to detach an owned
        // ArrayBuffer from the caller's buffer.
        const pack = this.loadPackFile("engine.pak", bytes.slice().buffer);
        // Last: below everything, whatever was added before
        this.#searchpaths.push({ kind: "pak", pack, path: url, pathId: 0 });
      } finally {
        this.#setModified(modified);
      }
      return true;
    } catch (e) {
      this.#conPrintf(
        "Warning: Icaro's engine pak (%s) did not load: %s\n",
        url,
        comErrorMessage(e),
      );
      return false;
    }
  }

  /**
   * Adds a loaded `Pack` to the front of the search path. Paks belonging to
   * the same game directory share a `pathId`; standalone paks receive a new ID.
   */
  addPack(
    pack: Pack,
    pathId: number = ++this.#lastPathId,
    path: string | null = null,
  ): void {
    this.#searchpaths.unshift({ kind: "pak", pack, path, pathId });
  }

  /**
   * Searches the search path for `filename` (case-insensitive) and returns `{
   * data, size, pathId }` or `null`. As in Quakespasm-Spiked, each game
   * directory's loose files come before its own paks, and the directories
   * stack (a mod above `id1`). The engine pak and loose files outside a game
   * directory (`pathId: 0`) come last.
   * @see Quakespasm-Spiked Quake/common.c COM_FindFile
   */
  findFile(filename: string): ComFile | null {
    const search = filename.toLowerCase();

    const found = this.#locate(search, filename);
    if (found !== null && found.kind === "gamedir") {
      return this.#readFoundLoose(found, search);
    }

    if (found !== null) {
      const pack = found.pack;
      const file = found.file;
      const data = this.#readPackEntry(pack, file);
      if (data !== null) {
        return { data, size: file.filelen, pathId: found.pathId };
      }

      // Browser: entry is in the directory but not fetched yet; do not fall
      // through to a lower-priority copy.
      if (
        !file.onDemand && !isPakEntryDeferred(file.name, file.filelen) &&
        !this.#warnedUnfetched.has(search)
      ) {
        this.#warnedUnfetched.add(search);
        this.#conPrintf(
          "Warning: %s is in %s but was not fetched\n",
          search,
          pack.filename,
        );
      }

      return null;
    }

    const data = this.#virtualFiles.get(search);
    if (data !== undefined) {
      return { data, size: data.length, pathId: 0 };
    }

    return null;
  }

  /**
   * Ironwail `common.c` `COM_FileExists`: returns the winning `pathId` for
   * `filename`, or `-1` if absent. Counts unfetched entries in lazily opened
   * paks without probing loose files over the network.
   */
  fileExists(filename: string): number {
    const search = filename.toLowerCase();
    const found = this.#locate(search, filename);
    if (found !== null) {
      return found.kind === "gamedir" ? found.gamedir.pathId : found.pathId;
    }
    return this.#virtualFiles.has(search) ? 0 : -1;
  }

  /**
   * Not in id's `common.c`. Returns the lower-case game module name from the
   * first line of the highest-priority `GAME_MODULE_FILE` in the mounted paks,
   * or `null` if none exists. A loose copy is not read, so a game directory
   * without a pak plays with the module the paks below it name. `maxPathId`
   * leaves out the game directories above it.
   */
  gameModuleName(maxPathId = Infinity): string | null {
    const found = this.#findPackFile(GAME_MODULE_FILE, maxPathId);
    if (found === null) return null;
    const data = this.#readPackEntry(found.pack, found.file);
    if (data === null) return null;
    return decodeLatin1(data.subarray(0, found.file.filelen))
      .trim().split(/\s*[\r\n]/)[0].toLowerCase();
  }

  /**
   * Not in id's `common.c`. Returns the running game's `csprogs.dat`, or `null`.
   * One that belongs to another game module is passed over: content that names
   * its own module over Icaro's base doesn't get the base's HUD. Content
   * without a `GAME_MODULE_FILE` finds the file as it finds any other.
   */
  loadCsprogs(): ArrayBuffer | null {
    const pathId = this.fileExists("csprogs.dat");
    if (pathId < 0) return null;
    const owner = this.gameModuleName(pathId);
    if (owner !== null && owner !== this.gameModuleName()) return null;
    return this.loadFile("csprogs.dat");
  }

  /**
   * Not in id's `common.c`. The lower-case name of the game directory whose
   * own content holds the `csprogs.dat` that wins, or `null`: none, one in
   * memory or in a pak outside every game directory, and any a player stored
   * (a pak or loose file kept in this browser, which a link can't put there but
   * a player may have). A game directory named by a link holds only what the
   * site serves or the player stored, so this tells a page's own game's program
   * from an added one's.
   */
  csprogsGameDir(): string | null {
    const search = "csprogs.dat";
    const found = this.#locate(search, search);
    if (found === null) return null;
    if (found.kind === "gamedir") {
      if (found.entry !== null && found.entry.blob !== null) return null;
      return this.#gameDirNameOf(found.gamedir.pathId) || null;
    }
    for (const row of this.#searchpaths) {
      if (row.kind !== "pak" || row.pack !== found.pack) continue;
      if (row.path !== null && this.#userPaks.has(row.path.toLowerCase())) {
        return null;
      }
      return this.#gameDirNameOf(row.pathId) || null;
    }
    return null;
  }

  /**
   * Not in id's `common.c`. Returns true when the base directory's first pak
   * (`pak0.pak`, the last entry with `pathId === BASE_PATH_ID`) holds
   * `GAME_MODULE_FILE`, exempting that base and mods on it from the id1
   * registered check.
   */
  baseIsOwnData(): boolean {
    // pak0 is the last of the base's: later paks are unshifted before it
    for (let i = this.#searchpaths.length - 1; i >= 0; i--) {
      const search = this.#searchpaths[i];
      if (search.pathId !== BASE_PATH_ID || search.kind !== "pak") continue;
      return this.#getPackIndex(search.pack).has(GAME_MODULE_FILE);
    }
    return false;
  }

  /**
   * Returns a reader for `name` inside the paks of a single game directory
   * (`gamedir`), or `null` if absent, so audio code can rank pak tracks against
   * that directory's loose files without caching large tracks on `Packfile`.
   */
  gameDirPakFile(gamedir: string, name: string): PakFileRead | null {
    const dir = gamedir + "/";
    const search = name.toLowerCase();

    for (const row of this.#searchpaths) {
      if (row.kind !== "pak") continue;
      const { pack, pathId } = row;
      if (!this.#gamedirs.some((g) => g.pathId === pathId && g.dir === dir)) {
        continue;
      }

      const file = this.#getPackIndex(pack).get(search);
      if (file === undefined) continue;

      return async () => {
        if (pack.data !== null) {
          return new Uint8Array(
            new Uint8Array(pack.data, file.filepos, file.filelen),
          );
        }
        if (file.data !== null) return new Uint8Array(file.data);
        const reader = pack.reader;
        if (reader === null) {
          throw new PakError("not_lazy", "not a lazily opened pak");
        }
        return new Uint8Array(await reader.read(file.filepos, file.filelen));
      };
    }

    return null;
  }

  /**
   * Whether the web server listed the loose files of the mounted game
   * directory `gamedir` (no trailing slash): one `gameDirHasLoose` doesn't know
   * of there needn't be asked for.
   */
  gameDirListed(gamedir: string): boolean {
    const dir = this.#gameDirAt(gamedir + "/");
    return dir !== null && dir.listed;
  }

  /**
   * Whether the mounted game directory `gamedir` (no trailing slash) has the
   * loose file `name`, known without asking for it: on disk, stored by the
   * player, or in the web server's listing.
   */
  gameDirHasLoose(gamedir: string, name: string): boolean {
    const dir = this.#gameDirAt(gamedir + "/");
    return dir !== null && this.#findLoose(dir, name.toLowerCase(), name);
  }

  /**
   * Returns sorted unique base names (no directory, no extension) of files
   * directly inside `dir` with extension `ext` and byte length strictly greater
   * than `minsize`, across mounted paks, game directories' listed or stored
   * loose files, and preloaded virtual files.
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
      const row = this.#searchpaths[i];
      if (row.kind === "gamedir") {
        for (const [name, entry] of row.gamedir.files) add(name, entry.size);
        continue;
      }
      const pack = row.pack;
      for (let j = 0; j < pack.files.length; j++) {
        add(pack.files[j].name, pack.files[j].filelen);
      }
    }

    for (const [name, data] of this.#virtualFiles) {
      add(name, data.length);
    }

    return [...names].sort();
  }

  /** Returns the active game directory's basename, or the base's (baseGameDirName) when no mod is mounted. */
  gameDirName(): string {
    if (this.#gamedirs.length <= 1) return this.baseGameDirName();
    const dir = this.#gamedirs[this.#gamedirs.length - 1].dir;
    return comSkipPath(dir.replace(/\/$/, ""));
  }

  /** The base's own game directory's name: `"id1"`, or `"icaro"` for Icaro's base (baseGameDir) */
  baseGameDirName(): string {
    if (this.#gamedirs.length === 0) return "id1";
    return baseGameDir(this.#gamedirs[0].dir).name;
  }

  /** Returns mounted non-base game directories, highest priority first. */
  modDirs(): PakModDir[] {
    return this.#gamedirs.slice(1).reverse().map(({ dir, pathId }) => ({
      name: comSkipPath(dir.replace(/\/$/, "")).toLowerCase(),
      pathId,
    }));
  }

  /** The name of the game directory with `pathId`, lower case. */
  #gameDirNameOf(pathId: number): string {
    for (const gamedir of this.#gamedirs) {
      if (gamedir.pathId === pathId) {
        return comSkipPath(gamedir.dir.replace(/\/$/, "")).toLowerCase();
      }
    }
    return "";
  }

  /**
   * Calls `visit` with every file the search path holds, in search order and
   * without hiding a name a first one has: each game directory's loose files
   * that are known by name, then each pak's, then the files in memory (whose
   * game directory is `""`). A loose file on the Deno disk is listed only
   * with `disk`, which names the folder to look in (relative to each game
   * directory, `""` or ending in `/`, free of `.`, `..` and drive or
   * absolute forms) and takes the names to list, the pattern's; below it
   * goes only with `disk.deep`. It reads at most `DISK_LIST_BUDGET` folder
   * entries a call, leaves out symbolic links, and keeps what `files` has
   * to the one name.
   * @see Quakespasm-Spiked Quake/common.c COM_ListAllFiles
   */
  allFiles(
    visit: (
      name: string,
      size: number,
      gamedir: string,
      pack: string | null,
    ) => void,
    disk?: { folder: string; deep: boolean; accept: (name: string) => boolean },
  ): void {
    const budget = { left: DISK_LIST_BUDGET };
    const safeFolder = disk !== undefined && disk.folder.split("/").every(
      (part, i, parts) =>
        i === parts.length - 1 ?
          part === "" :
          part !== "" && part !== "." && part !== ".." &&
          !/[\\:]/.test(part),
    ) && (disk.folder === "" || disk.folder.endsWith("/"));
    for (const row of this.#searchpaths) {
      const dirName = this.#gameDirNameOf(row.pathId);
      if (row.kind === "gamedir") {
        for (const [name, entry] of row.gamedir.files) {
          visit(name, entry.size, dirName, null);
        }
        if (disk !== undefined && safeFolder && row.gamedir.disk) {
          const gamedir = row.gamedir;
          const inner = this.#innerLooseDirs(gamedir);
          const have = new Set(gamedir.files.keys());
          for (
            const [name, size] of this.#bytes.walk(
              gamedir.dir + disk.folder,
              (rel) => {
                const full = disk.folder + rel;
                return this.#isOwnLooseName(inner, full.toLowerCase()) &&
                  disk.accept(full);
              },
              budget,
              disk.deep,
            )
          ) {
            const full = disk.folder + name;
            const key = full.toLowerCase();
            if (have.has(key)) continue;
            have.add(key);
            visit(full, size, dirName, null);
          }
        }
        continue;
      }
      const packName = comSkipPath(row.pack.filename);
      for (const file of row.pack.files) {
        visit(file.name, file.filelen, dirName, packName);
      }
    }
    for (const [name, data] of this.#virtualFiles) {
      visit(name, data.length, "", null);
    }
  }

  /**
   * The game directory that has `filename`, and the pak (`null` for a loose
   * file) its entry is in, or `null` when it isn't found.
   * @see Quakespasm-Spiked Quake/pr_ext.c PF_whichpack
   */
  fileOrigin(
    filename: string,
  ): { gamedir: string; pack: string | null } | null {
    const found = this.#locate(filename.toLowerCase(), filename);
    if (found === null) {
      return this.#virtualFiles.has(filename.toLowerCase()) ?
        { gamedir: "", pack: null } :
        null;
    }
    if (found.kind === "gamedir") {
      return { gamedir: this.#gameDirNameOf(found.gamedir.pathId), pack: null };
    }
    return {
      gamedir: this.#gameDirNameOf(found.pathId),
      pack: comSkipPath(found.pack.filename),
    };
  }

  /**
   * Formats `comPathF` search-path output lines: game directories and paks
   * in search order, then the loose base paths outside a game directory.
   */
  searchPathLines(): string[] {
    const lines: string[] = [];
    for (const search of this.#searchpaths) {
      if (search.kind === "gamedir") {
        lines.push(search.path ?? "");
        continue;
      }
      const pack = search.pack;
      const label = search.path !== null ? search.path : pack.filename;
      lines.push(label + " (" + pack.files.length + " files)");
    }
    for (const basePath of this.#looseFileBasePaths) {
      if (this.#gameDirAt(basePath) === null) lines.push(basePath);
    }
    return lines;
  }

  /** Returns a read-only view of mounted paks, preloaded loose files, and stored files. */
  mounts(): PakMountsSnapshot {
    const packs: PakMountInfo[] = [];
    const searchpath: PakSearchPathInfo[] = [];
    for (const row of this.#searchpaths) {
      const { path, pathId } = row;
      if (row.kind === "gamedir") {
        searchpath.push({ pack: null, path, pathId });
        continue;
      }
      searchpath.push({ pack: row.pack, path, pathId });
      packs.push({ pack: row.pack, path, pathId });
    }
    return {
      packs,
      searchpath,
      loaded: this.#virtualFiles,
      stored: this.#userFiles,
    };
  }

  /**
   * Where `filename` is found, without reading it: a pak's path (or file
   * name), a game directory's loose file's URL or path, `""` for a loose
   * file in memory, or `null` when it isn't found.
   */
  fileSource(filename: string): string | null {
    const search = filename.toLowerCase();
    const found = this.#locate(search, filename);
    if (found !== null && found.kind === "gamedir") return found.path;
    if (found !== null) {
      for (const entry of this.#searchpaths) {
        if (entry.kind === "pak" && entry.pack === found.pack) {
          return entry.path ?? found.pack.filename;
        }
      }
    }
    return this.#virtualFiles.has(search) ? "" : null;
  }

  /** The mounted game directory whose directory is `basePath`, or `null`. */
  #gameDirAt(basePath: string): GameDirEntry | null {
    for (const gamedir of this.#gamedirs) {
      if (gamedir.dir === basePath) return gamedir;
    }
    return null;
  }

  /**
   * Lists every playable map across mounted paks (above `minSize`), virtual
   * files, browser storage, and Deno disk directories (`ExtraMaps_Init`).
   */
  listMaps(minSize: number = MIN_MAP_SIZE): ComMap[] {
    const maps = new Map<string, boolean>();
    const add = (filename: string, base: boolean) => {
      const match = /^maps\/([^/]+)\.bsp$/i.exec(filename);
      if (match !== null) {
        const prev = maps.get(match[1]);
        maps.set(match[1], base && (prev !== undefined ? prev : true));
      }
    };

    const baseId = this.#gamedirs.length > 0 ? this.#gamedirs[0].pathId : -1;
    for (const search of this.#searchpaths) {
      if (search.kind === "gamedir") {
        for (const name of search.gamedir.files.keys()) add(name, false);
        continue;
      }
      for (const file of search.pack.files) {
        if (file.filelen > minSize) {
          add(file.name, search.pathId === baseId);
        }
      }
    }

    for (const name of this.#virtualFiles.keys()) add(name, false);

    for (const basePath of this.#looseFileBasePaths) {
      const prefix = basePath.toLowerCase();
      for (const url of this.#userFiles.keys()) {
        if (url.startsWith(prefix)) add(url.substring(prefix.length), false);
      }
      for (const name of this.#bytes.list(basePath + "maps", "file")) {
        add("maps/" + name, false);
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
    return baseGameDir(this.#gamedirs[0].dir).basedir;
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

    // A game directory of stored loose files, by the files gameDirExists
    // looks for
    for (const url of this.#userFiles.keys()) {
      if (!url.startsWith(prefix)) continue;
      const match = /^([^/]+)\/(?:progs\.dat$|maps\/)/.exec(
        url.substring(prefix.length),
      );
      if (match !== null) add(match[1]);
    }

    // QuakeSpasm host_cmd.c Modlist_Init: any directory, "don't bother
    // testing for pak files / progs.dat"
    for (const name of this.#bytes.list(basedir, "dir")) add(name);

    const keys = [...dirs.keys()].sort();
    const out: string[] = [];
    for (const lower of keys) {
      const name = dirs.get(lower);
      if (name !== undefined) out.push(name);
    }
    return out;
  }

  /**
   * Whether `dir`, beside the base directory, is a game directory, without
   * mounting it (see `gameDirPathExists`).
   */
  gameDirExists(dir: string): Promise<boolean> {
    const basedir = this.baseDirectory();
    if (basedir === null) return Promise.resolve(false);
    return this.gameDirPathExists(basedir + "/" + dir);
  }

  /**
   * Whether `path` (no trailing slash) is a game directory, without mounting
   * it. A `pak0.pak` is not needed: on disk any directory is one, as
   * `comAddGameDirectory` adds a directory whatever it holds. A web server
   * can't list a folder, so there it must answer the directory's `pak0.pak`,
   * `LOOSE_LISTING_FILE` or `progs.dat`, or the player must have stored a
   * `pak0.pak`, a `progs.dat` or a map there: a mistyped name still doesn't
   * quietly play the directories below.
   * @see Quakespasm-Spiked Quake/common.c COM_AddGameDirectory
   */
  async gameDirPathExists(path: string): Promise<boolean> {
    const dir = path + "/";
    const lower = dir.toLowerCase();
    if (this.#userPaks.has(lower + "pak0.pak")) return true;
    for (const url of this.#userFiles.keys()) {
      if (
        url.startsWith(lower) &&
        /^(?:progs\.dat$|maps\/)/.test(url.substring(lower.length))
      ) {
        return true;
      }
    }

    if (this.#bytes.isDisk(dir)) {
      return this.#bytes.stat(path)?.isDirectory === true;
    }

    const mounted = this.#gameDirAt(dir);
    if (mounted !== null && mounted.listed) return true;

    // before the paks: a folder with a listing needs no pak asked for
    if (await this.#fetchLooseListing(dir) !== null) return true;
    for (const name of ["pak0.pak", "PAK0.PAK"]) {
      const head = await this.#probeHead(dir + name);
      if (head !== null && isPack(head)) return true;
    }
    const progs = await this.#probeHead(dir + "progs.dat");
    // A host returning a fallback page (200 OK) has no such file
    return progs !== null && !isFallbackPage(null, progs);
  }

  /** The first bytes of `url` (a Range request), or `null` if it fails. */
  async #probeHead(url: string): Promise<Uint8Array | null> {
    try {
      const response = await this.#fetch(url, {
        headers: { Range: "bytes=0-11" },
      });
      if (!response.ok || response.body === null) return null;
      const reader = response.body.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      return value !== undefined ? value : null;
    } catch {
      // unreachable: treat as missing
      return null;
    }
  }

  /**
   * The web server's listing of `dir`'s files (`LOOSE_LISTING_FILE`),
   * or `null` when it has none.
   */
  async #fetchLooseListing(dir: string): Promise<LooseListing | null> {
    try {
      const response = await this.#fetch(dir + LOOSE_LISTING_FILE);
      if (!response.ok) return null;
      return parseLooseListing(await response.text());
    } catch {
      return null;
    }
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

  /**
   * Whether paks opened lazily from now on leave sounds and demos unfetched,
   * for a host that plays neither.
   */
  setDeferSounds(defer: boolean): void {
    this.#deferSounds = defer;
  }

  /** Sets the player's stored paks map (lower-case URL to `Blob`). */
  setUserPaks(paks: Map<string, Blob>): void {
    this.#userPaks = paks;
  }

  /**
   * For a page that can't read a `Blob` synchronously and whose server runs
   * elsewhere: paks stored as Blobs, opened from now on, keep no sound, model
   * or map that `ensureFile` wasn't asked for, and `releaseDecoded` drops them.
   */
  setOnDemandBlobs(on: boolean): void {
    this.#onDemandBlobs = on;
  }

  /** Whether `filename` is in a pak whose bytes `ensureFile` has yet to read. */
  isUnfetched(filename: string): boolean {
    const found = this.#locate(filename.toLowerCase(), filename);
    if (found === null || found.kind === "gamedir") return false;
    const { pack, file } = found;
    const reader = pack.reader;
    return reader !== null && reader.readSync === null && file.data === null;
  }

  /**
   * The size of a file the search path has but `findFile` can't read yet, in
   * a pak or listed loose: `ensureFile` has to fetch it first. Else -1.
   */
  unfetchedSize(filename: string): number {
    const found = this.#locate(filename.toLowerCase(), filename);
    if (found === null) return -1;
    if (found.kind === "gamedir") {
      const entry = found.entry;
      return entry !== null && entry.data === null &&
          (entry.blob === null || !canReadBlobSync()) ?
        entry.size :
        -1;
    }
    const { pack, file } = found;
    const reader = pack.reader;
    return reader !== null && reader.readSync === null && file.data === null ?
      file.filelen :
      -1;
  }

  /**
   * Not in C: the first `n` bytes of `filename` (all of it if shorter), or
   * `null`: from the bytes already read, else one ranged read of its pak
   * entry or loose file (a server that ignores the range sends the whole
   * file, which is kept). The texture arrays are sized from the headers of
   * replacement images before their pixels are fetched.
   */
  async readHead(filename: string, n: number): Promise<Uint8Array | null> {
    const search = filename.toLowerCase();
    const found = this.#locate(search, filename);
    if (found === null) return null;
    if (found.kind === "pak") {
      // copied out: #locate's result is reused by the next lookup
      const pack = found.pack;
      const file = found.file;
      const data = this.#readPackEntry(pack, file);
      if (data !== null) return data.subarray(0, n);
      const reader = pack.reader;
      if (reader === null) return null;
      // all of it, if that is all there is to read
      if (file.filelen <= n) {
        if (!await this.#ensureOneFile(filename)) return null;
        return this.findFile(filename)?.data.subarray(0, n) ?? null;
      }
      try {
        return await reader.read(file.filepos, Math.min(n, file.filelen));
      } catch {
        return null;
      }
    }

    const entry = found.entry;
    if (entry === null) {
      return this.#readFoundLoose(found, search)?.data.subarray(0, n) ?? null;
    }
    if (entry.data !== null) return entry.data.subarray(0, n);
    try {
      if (entry.blob !== null) {
        return new Uint8Array(await entry.blob.slice(0, n).arrayBuffer());
      }
      if (n <= 0 || entry.size <= n) {
        return (await this.#fetchLooseEntry(entry))?.subarray(0, n) ?? null;
      }
      const response = await this.#fetch(entry.url, {
        headers: { Range: "bytes=0-" + (n - 1) },
      });
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.status !== 206 && entry.data === null) entry.data = bytes;
      return bytes.subarray(0, n);
    } catch {
      return null;
    }
  }

  /**
   * Drops the bytes of on-demand sounds, models and maps, and of the map
   * sidecars `ensureFile` fetches again (`.lit`, `.ent`, `.nav`). A `.vis`
   * isn't one of those: it is read when the pak is mounted, nothing fetches it
   * again, and the next load of its map needs it.
   */
  releaseDecoded(): void {
    for (const row of this.#searchpaths) {
      if (row.kind !== "pak") continue;
      for (const file of row.pack.files) {
        if (file.data === null) continue;
        if (file.onDemand) {
          file.data = null;
          continue;
        }
        if (!isPakEntryDeferred(file.name, file.filelen)) continue;
        const map = file.name.startsWith("maps/") ? mapOf(file.name) : null;
        if (map === null) continue;
        const found = this.#locate(map, map);
        if (found !== null && found.kind === "pak" && found.file.onDemand) {
          file.data = null;
        }
      }
    }
  }

  /**
   * Fetches every on-demand model and keeps it: a CSQC program precaches
   * models the server never listed, and reads them at once. Returns null when
   * there is none left to wait for.
   */
  keepModels(): Promise<void> | null {
    if (this.#keepingModels !== null) return this.#keepingModels;
    const wanted: [PakReader, Packfile[]][] = [];
    for (const row of this.#searchpaths) {
      if (row.kind !== "pak") continue;
      const pack = row.pack;
      const reader = pack.reader;
      if (reader === null) continue;
      const models = pack.files.filter((f) => f.onDemand && isPakModel(f.name));
      if (models.length === 0) continue;
      // before the reads: a level's releaseDecoded leaves them alone, and a
      // pak that can't be read is not tried again
      for (const file of models) file.onDemand = false;
      wanted.push([reader, models]);
    }
    if (wanted.length === 0) return null;
    this.#keepingModels = this.#readKeptModels(wanted);
    return this.#keepingModels;
  }

  async #readKeptModels(wanted: [PakReader, Packfile[]][]): Promise<void> {
    try {
      for (const [reader, models] of wanted) {
        await fetchPakEntries(reader, models, true);
      }
    } catch (e) {
      this.#conPrintf("Couldn't read the models: %s\n", comErrorMessage(e));
    } finally {
      this.#keepingModels = null;
    }
  }

  /** Sets the player's stored loose files map (lower-case URL to `Blob`). */
  setUserFiles(files: Map<string, Blob>): void {
    this.#userFiles = files;
  }

  /** The player's stored paks, as setUserPaks set them. */
  get userPaks(): ReadonlyMap<string, Blob> {
    return this.#userPaks;
  }

  /** The player's stored loose files, as setUserFiles set them. */
  get userFiles(): ReadonlyMap<string, Blob> {
    return this.#userFiles;
  }

  /**
   * Drops the bytes `ensureFile` fetched for `filename`, which the next
   * `ensureFile` fetches again. Only for a file that is fetched on demand
   * (`isLooseDeferred`): nothing else looks for it without asking first. A
   * file of a pak read whole, or in no game directory, stays.
   */
  releaseFile(filename: string): void {
    const entry = this.#fetchedOnDemand(filename);
    if (entry !== null) entry.data = null;
  }

  /** The entry of `filename` if `ensureFile` is what fetches it, or null. */
  #fetchedOnDemand(filename: string): Packfile | LooseEntry | null {
    const search = filename.toLowerCase();
    const found = this.#locate(search, filename);
    if (found === null) return null;
    if (found.kind === "gamedir") {
      const entry = found.entry;
      return entry !== null && isLooseDeferred(search, entry.size) ?
        entry :
        null;
    }
    const { pack, file } = found;
    return pack.reader !== null &&
        (file.onDemand || isPakEntryDeferred(file.name, file.filelen)) ?
      file :
      null;
  }

  /**
   * Lets go of every map's fetched files but those of `filename`
   * (`maps/<name>.bsp`), which the host has just loaded. They are fetched
   * again when asked for, as `releaseFile`'s are. A map that stays readable
   * keeps its `.ent` and `.lit` too: `changelevel` fetches nothing for it.
   * Where files are read synchronously every one goes, as any is read again.
   */
  releaseOtherMaps(filename: string): void {
    const loaded = filename.toLowerCase();
    const release = (name: string, entry: Packfile | LooseEntry) => {
      if (entry.data === null || !name.startsWith("maps/")) return;
      const map = mapOf(name);
      if (map !== loaded && this.#fetchedOnDemand(map) !== null) {
        this.releaseFile(name);
      }
    };
    for (const row of this.#searchpaths) {
      if (row.kind !== "pak") continue;
      const pack = row.pack;
      const sync = readsSync(pack);
      for (const file of pack.files) {
        if (sync) file.data = null;
        else release(file.name, file);
      }
    }
    const blobs = canReadBlobSync();
    for (const gamedir of this.#gamedirs) {
      for (const [name, entry] of gamedir.files) {
        if (blobs && entry.blob !== null) entry.data = null;
        else release(name, entry);
      }
    }
  }

  /**
   * Ensures `filename` is synchronously readable via `findFile`, fetching
   * deferred lazy-pak entries or loose files on demand. For `maps/<name>.bsp`,
   * also fetches companion `.lit`, `.ent`, and `.vis` sidecars, and the 2021
   * rerelease's `bots/navigation/<name>.nav`.
   */
  async ensureFile(filename: string): Promise<boolean> {
    // Attach error handlers immediately so companion failures never become
    // unhandled rejections if the map fetch itself throws first.
    const lit = this.#ensureLitFile(filename).catch(() => {});
    const ents = this.#ensureEntFiles(filename).catch(() => {});
    const nav = this.#ensureNavFile(filename).catch(() => {});
    const found = await this.#ensureOneFile(filename);
    if (found) await this.#ensureLooseMapFiles(filename).catch(() => {});
    await lit;
    await ents;
    await nav;
    return found;
  }

  /**
   * Fetches a map's `.nav` graph with it, so `svLoadNav` finds it at spawn.
   * Only a copy the search path knows (a pak entry, a listed or stored loose
   * file): nothing is probed over HTTP, as most maps have none. Not in C.
   */
  async #ensureNavFile(filename: string): Promise<void> {
    const navname = kexNavFileName(filename);
    if (navname === null) return;
    await this.#ensureCompanion(navname, null);
  }

  /**
   * Fetches `name`, an optional file that goes with `beside` (a skybox's wind
   * file and one of its faces), as a map's `.lit` goes with its map.
   */
  ensureCompanion(name: string, beside: string): Promise<void> {
    return this.#ensureCompanion(name, beside.toLowerCase());
  }

  /**
   * Fetches a map's companion `name` (`.lit`, `.nav`): a loose winner on disk
   * and a pak winner read synchronously are read when asked for, and anything
   * else is fetched. With no copy known, `probeBesideMap` (the map's name)
   * has `name` asked for over HTTP unless the map is in a pak; `null` asks for
   * nothing.
   */
  async #ensureCompanion(
    name: string,
    probeBesideMap: string | null,
  ): Promise<void> {
    const found = this.#locate(name.toLowerCase(), name);
    if (found === null) {
      if (probeBesideMap !== null && !this.#isInPak(probeBesideMap)) {
        await this.#ensureOneFile(name);
      }
      return;
    }
    if (found.kind === "gamedir") {
      if (found.entry === null) return; // read from disk when asked for
    } else if (readsSync(found.pack)) {
      return;
    }
    await this.#ensureOneFile(name);
  }

  /**
   * Fetches a map's `.ent` overrides (`<name>.ent` and every `<name>@<crc>.ent`:
   * the CRC of the map's entity lump isn't known before the map is read) that
   * a pak holds or a game directory's listing or stored files name, each one's
   * winning copy in search order. `.ent` is deferred, so nothing else reads
   * them, and `loadExternalEntities` takes the `@<crc>` copy over the plain one
   * wherever each is. Not in C.
   * @see Quakespasm-Spiked Quake/gl_model.c Mod_LoadEntities
   */
  async #ensureEntFiles(filename: string): Promise<void> {
    const search = filename.toLowerCase();
    if (!search.startsWith("maps/") || !search.endsWith(".bsp")) return;

    const base = search.slice(0, -4);
    const names = new Set<string>();
    const add = (name: string) => {
      if (!name.endsWith(".ent")) return;
      if (name === base + ".ent" || name.startsWith(base + "@")) {
        names.add(name);
      }
    };
    for (const row of this.#searchpaths) {
      if (row.kind !== "pak") continue;
      for (const { name } of row.pack.files) add(name);
    }
    for (const gamedir of this.#gamedirs) {
      for (const name of gamedir.files.keys()) add(name);
    }

    await Promise.all([...names].map((n) => this.#ensureOneFile(n)));
  }

  /** Whether the winning copy of `search` is a pak entry. */
  #isInPak(search: string): boolean {
    const found = this.#locate(search, search);
    return found !== null && found.kind === "pak";
  }

  async #ensureLooseMapFiles(filename: string): Promise<void> {
    const search = filename.toLowerCase();
    if (!search.startsWith("maps/") || !search.endsWith(".bsp")) return;
    if (this.#isInPak(search)) return;
    const file = this.findFile(search);
    if (file === null || file.size < 12) return;
    const map = file.data;

    const view = new DataView(map.buffer, map.byteOffset, 12);
    const ofs = view.getInt32(4, true);
    const len = view.getInt32(8, true);
    const base = search.slice(0, -4);
    const names = [base + ".ent", base + ".vis"];
    if (ofs >= 0 && len >= 0 && ofs + len <= file.size) {
      names.push(comEntFileCRCName(base, map.subarray(ofs, ofs + len)));
    }

    await Promise.all(names.map((n) => this.#ensureLooseMapFile(n)));
  }

  async #ensureLooseMapFile(name: string): Promise<void> {
    if (this.fileExists(name) >= 0) {
      await this.#ensureOneFile(name);
      return;
    }

    // Unlisted: only what costs no request (disk, the player's storage)
    for (const basePath of this.#looseFileBasePaths) {
      const gamedir = this.#gameDirAt(basePath);
      if (gamedir !== null && (gamedir.listed || gamedir.disk)) continue;
      const url = basePath + name;
      if (
        !this.#bytes.isDisk(url) && !this.#userFiles.has(url.toLowerCase())
      ) {
        continue;
      }
      if (await this.#probeLoose(basePath, name)) return;
    }
  }

  /**
   * Fetches a map's `.lit` with it. A loose `.lit` beside a map in a pak is
   * used, as in Quakespasm-Spiked: one the listing names or on disk. Without
   * a listing, a `.lit` is looked for over HTTP only beside a loose map.
   * @see Quakespasm-Spiked Quake/gl_model.c Mod_LoadLighting
   */
  async #ensureLitFile(filename: string): Promise<void> {
    const search = filename.toLowerCase();
    if (!search.startsWith("maps/") || !search.endsWith(".bsp")) {
      return;
    }

    await this.#ensureCompanion(search.slice(0, -4) + ".lit", search);
  }

  /** Reads a game directory's listed or stored loose file, once. */
  async #fetchLooseEntry(entry: LooseEntry): Promise<Uint8Array | null> {
    if (entry.data !== null) return entry.data;
    let pending = this.#pendingLoose.get(entry);
    if (pending === undefined) {
      pending = entry.blob !== null ?
        entry.blob.arrayBuffer().then((b) => new Uint8Array(b), () => null) :
        this.#readLooseFile(entry.url);
      this.#pendingLoose.set(entry, pending);
    }
    try {
      const data = await pending;
      if (data !== null) entry.data = data;
      return data;
    } finally {
      this.#pendingLoose.delete(entry);
    }
  }

  /**
   * Looks for `name` under `basePath`, without a listing: a mounted game
   * directory keeps it with its loose files (its `pathId`), any other
   * base path as a virtual file (`pathId: 0`).
   */
  async #probeLoose(basePath: string, name: string): Promise<boolean> {
    if (UNSAFE_LOOSE_NAME.test(name)) return false;
    const gamedir = this.#gameDirAt(basePath);
    if (gamedir === null) {
      return await this.preloadLooseFile(name, basePath + name, true);
    }
    const url = basePath + name;
    const data = await this.#readLooseFile(url, true);
    if (data === null) return false;
    gamedir.files.set(name.toLowerCase(), {
      url,
      size: data.length,
      blob: null,
      data,
    });
    return true;
  }

  /**
   * Reads `filename`'s winning copy in search order: a loose file, a pak entry
   * (fetched if its pak is read lazily), or a virtual file; else asks the loose
   * base paths for it. The search path is walked once.
   */
  async #ensureOneFile(filename: string): Promise<boolean> {
    // A name a map or QuakeC builds (`maps/<level>.bsp`) must not read beside
    // the data directory: it is joined onto a base path to probe it
    if (UNSAFE_LOOSE_NAME.test(filename)) return false;
    const search = filename.toLowerCase();
    const found = this.#locate(search, filename);
    if (found !== null && found.kind === "gamedir") {
      if (found.entry === null) return true;
      const entry = found.entry;
      const dir = found.gamedir.dir;
      if (await this.#fetchLooseEntry(entry) !== null) return true;
      this.#conPrintf("Failed to fetch %s from %s\n", filename, dir);
      return false;
    }

    if (found !== null) {
      // copied out: #locate's result is reused by the next lookup
      const pack = found.pack;
      const file = found.file;
      if (this.#readPackEntry(pack, file) !== null) return true;
      try {
        let pending = this.#pendingFetches.get(file);
        if (pending === undefined) {
          const reader = pack.reader;
          if (reader === null) {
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
          pack.filename,
          comErrorMessage(e),
        );
        return false;
      }
    }

    if (this.#virtualFiles.has(search)) return true;

    // In no pak and no listing: ask each loose base path whose files aren't
    // already known (a listed or on-disk game directory's are)
    for (const basePath of this.#looseFileBasePaths) {
      const gamedir = this.#gameDirAt(basePath);
      if (gamedir !== null && (gamedir.listed || gamedir.disk)) continue;
      if (await this.#probeLoose(basePath, filename)) return true;
    }

    return false;
  }

  /**
   * Registers an in-memory loose file outside any game directory, searched
   * after every pak (`pathId: 0`).
   */
  addVirtualFile(filename: string, data: Uint8Array): void {
    this.#virtualFiles.set(filename.toLowerCase(), data);
  }

  /**
   * Fetches a loose file from `url` and caches it under `filename` in virtual
   * files. `probe` says the name is a guess (no listing names it), so a web
   * server's fallback page doesn't count (`isFallbackPage`).
   */
  async preloadLooseFile(
    filename: string,
    url: string,
    probe = false,
  ): Promise<boolean> {
    const data = await this.#readLooseFile(url, probe);
    if (data === null) return false;
    this.#virtualFiles.set(filename.toLowerCase(), data);
    return true;
  }

  /**
   * Reads a loose file: the player's stored copy, the disk's, or the web
   * server's. With `probe`, a web server's fallback page is no file
   * (`isFallbackPage`); a stored or disk file is real whatever it holds.
   */
  #readLooseFile(url: string, probe = false): Promise<Uint8Array | null> {
    return this.#bytes.read(url, probe);
  }

  /**
   * Learns which loose files a game directory over HTTP has, without asking
   * for each: the player's stored files under it, and the web server's
   * listing (`LOOSE_LISTING_FILE`). Then reads those a synchronous lookup may
   * want now, as a lazily opened pak does its entries (`isLooseDeferred`
   * says which wait for `comEnsureFile`). Without a listing, the loose
   * `progs.dat` and `csprogs.dat` are asked for (not the base's: Icaro's own
   * host has none), and other loose files only when no pak has them. On disk
   * only the player's stored files are read: `#findLoose` looks for the rest.
   */
  async #loadLooseFiles(
    gamedir: GameDirEntry,
    base: boolean,
    listing: [string, number][] | null,
  ): Promise<void> {
    await this.#collectLooseFiles(gamedir, base, listing);
    await this.#fetchLooseEagerly(gamedir);
    if (gamedir.files.size > 0) {
      this.#sysPrintf(
        "%d loose file(s) in %s\n",
        gamedir.files.size,
        gamedir.dir,
      );
    }
  }

  /** Whether a loose `name` (lower case) belongs to the directory with `inner`. */
  #isOwnLooseName(inner: Set<string>, name: string): boolean {
    return !inner.has(name.split("/")[0]) && name !== LOOSE_LISTING_FILE &&
      // mounted, or read, by addPakSequence
      name !== PAK_LIST_FILE && !name.endsWith(".pak");
  }

  /**
   * The first path segments under `gamedir`'s URL that belong to another game
   * directory or base inside it (static/ is id1's, static/<game>/ another
   * game's), which keeps its own files: one mounted, or one the player stored
   * a pak, a progs.dat or a map in.
   */
  #innerLooseDirs(gamedir: GameDirEntry): Set<string> {
    const prefix = gamedir.dir.toLowerCase();
    const inner = new Set<string>();
    for (const g of this.#gamedirs) {
      const other = g.dir.toLowerCase();
      if (g !== gamedir && other.startsWith(prefix)) {
        inner.add(other.substring(prefix.length).split("/")[0]);
      }
    }
    for (const url of [...this.#userPaks.keys(), ...this.#userFiles.keys()]) {
      if (!url.startsWith(prefix)) continue;
      const match = /^([^/]+)\/(?:.*\.pak$|progs\.dat$|maps\/)/.exec(
        url.substring(prefix.length),
      );
      if (match !== null) inner.add(match[1]);
    }
    return inner;
  }

  /**
   * Fills `gamedir.files` with the names of its loose files: the player's
   * stored files, then the web server's listing or, without one, the probes.
   */
  async #collectLooseFiles(
    gamedir: GameDirEntry,
    base: boolean,
    listing: [string, number][] | null,
  ): Promise<void> {
    const dir = gamedir.dir;
    const prefix = dir.toLowerCase();
    const inner = this.#innerLooseDirs(gamedir);
    const mine = (name: string) => this.#isOwnLooseName(inner, name);

    for (const [url, blob] of this.#userFiles) {
      if (!url.startsWith(prefix)) continue;
      const name = url.substring(prefix.length);
      if (!mine(name)) continue;
      gamedir.files.set(name, { url, size: blob.size, blob, data: null });
    }

    if (listing !== null) {
      gamedir.listed = true;
      for (const [file, size] of listing) {
        const name = file.toLowerCase();
        if (!mine(name) || gamedir.files.has(name)) continue;
        gamedir.files.set(name, {
          url: dir + file,
          size,
          blob: null,
          data: null,
        });
      }
    } else if (!base && !gamedir.disk) {
      await Promise.all(UNLISTED_PROBES.map(async (name) => {
        if (gamedir.files.has(name)) return;
        const url = dir + name;
        const data = await this.#readLooseFile(url, true);
        if (data === null) return;
        gamedir.files.set(name, { url, size: data.length, blob: null, data });
      }));
    }
  }

  /**
   * Reads the files of `gamedir` that a synchronous lookup may want now, up
   * to `LOOSE_FETCHES` at once; one that fails is dropped.
   */
  async #fetchLooseEagerly(gamedir: GameDirEntry): Promise<void> {
    const eager = [...gamedir.files]
      .filter(([name, entry]) =>
        entry.data === null && !isLooseDeferred(name, entry.size) &&
        (entry.blob === null || canReadBlobSync() === false)
      );
    let next = 0;
    const worker = async () => {
      while (next < eager.length) {
        const [name, entry] = eager[next++];
        if (await this.#fetchLooseEntry(entry) === null) {
          gamedir.files.delete(name);
          this.#conPrintf("Failed to fetch %s\n", entry.url);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(LOOSE_FETCHES, eager.length) }, worker),
    );
  }

  /**
   * Preloads top-level loose `*.cfg` files from each loose base path (storage
   * or Deno disk) so synchronous `exec` finds them. Returns the count loaded.
   */
  async preloadLooseConfigs(): Promise<number> {
    let loaded = 0;
    for (const basePath of this.#looseFileBasePaths) {
      for (const name of this.#looseConfigNames(basePath)) {
        if (this.#virtualFiles.has(name.toLowerCase())) continue;
        if (await this.preloadLooseFile(name, basePath + name)) loaded++;
      }
    }
    return loaded;
  }

  #looseConfigNames(basePath: string): string[] {
    const names: string[] = [];
    const prefix = basePath.toLowerCase();
    for (const url of this.#userFiles.keys()) {
      if (!url.startsWith(prefix) || !url.endsWith(".cfg")) continue;
      const name = url.substring(prefix.length);
      if (!name.includes("/")) names.push(name);
    }

    for (const name of this.#bytes.list(basePath, "file")) {
      if (name.toLowerCase().endsWith(".cfg")) names.push(name);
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
      if (await this.preloadLooseFile(filename, url, true)) {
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
    return result === null ? null : copyBytes(result.data, result.size);
  }

  /**
   * `loadFile` for a caller that frees the buffer once it has read it: the
   * bytes of a file that `ensureFile` can fetch again are handed over instead
   * of copied, so a map isn't held twice while it loads.
   */
  takeFile(filename: string): ArrayBuffer | null {
    const result = this.findFile(filename);
    if (result === null) return null;
    const { data, size } = result;
    const { buffer } = data;
    const owned = buffer instanceof ArrayBuffer && data.byteOffset === 0 &&
      data.byteLength === size && buffer.byteLength === size;
    if (!owned) return copyBytes(data, size);
    const entry = this.#fetchedOnDemand(filename);
    // only where the next read needs no fetch, or ensureFile is asked anyway
    if (
      entry === null || entry.data !== data ||
      !this.#droppable(filename, entry)
    ) {
      return copyBytes(data, size);
    }
    entry.data = null;
    return buffer;
  }

  /**
   * Whether `entry`'s bytes can go right after a read: a later one reads them
   * synchronously, or `releaseDecoded` would have dropped them anyway, so
   * whoever wants them again already calls `ensureFile`.
   */
  #droppable(filename: string, entry: Packfile | LooseEntry): boolean {
    const found = this.#locate(filename.toLowerCase(), filename);
    if (found === null) return false;
    if (found.kind === "gamedir") {
      return (entry as LooseEntry).blob !== null && canReadBlobSync();
    }
    return (entry as Packfile).onDemand === true || readsSync(found.pack);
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
    onProgress?: ComProgress,
  ): Promise<Pack | null> {
    return openBlobPak(blob, filename, {
      ...this.#packOptions,
      lazyPakSize: this.#lazyPakSize,
      deferSounds: this.#deferSounds,
      onDemand: this.#onDemandBlobs,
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
    onProgress?: ComProgress,
    optional = false,
  ): Promise<Pack | null> {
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
    onProgress?: ComProgress,
    optional = false,
  ): Promise<FetchPakResult> {
    if (!optional) this.#sysPrintf("Fetching " + url + "...\n");

    if (this.#bytes.isDisk(url)) {
      return await this.#fetchPakDisk(url, filename, onProgress, optional);
    }

    const displayName = filename.length > 0 ? filename : url;

    const prefetched = await this.#fetchPakPrefetched(
      url,
      displayName,
      onProgress,
    );
    if (prefetched !== null) return prefetched;

    let response = await this.#fetchPak(
      url,
      this.#isBasePakUrl(url) ?
        undefined :
        { headers: { Range: "bytes=0-11" } },
    );
    if (!response.ok) {
      const missing = response.status === 404;
      const reason = httpFailure(response);
      if (
        !(optional && (response.status === 404 || response.status === 416))
      ) {
        this.#conPrintf("Failed to fetch " + url + ": " + reason + "\n");
      }
      return { pack: null, missing, reason: missing ? undefined : reason };
    }

    if (response.status === 206) {
      const ranged = await this.#fetchPakRanged(
        url,
        displayName,
        response,
        onProgress,
        optional,
      );
      if (!(ranged instanceof Response)) return ranged;
      response = ranged;
    }

    return await this.#fetchPakWhole(
      url,
      displayName,
      response,
      onProgress,
      optional,
    );
  }

  /** A pak on disk (Deno): lazily above `lazyPakSize`, else read whole. */
  async #fetchPakDisk(
    url: string,
    filename: string,
    onProgress: ComProgress | undefined,
    optional: boolean,
  ): Promise<FetchPakResult> {
    try {
      const size = this.#bytes.diskSize(url);
      if (size > this.#lazyPakSize) {
        const reader = createFileReader(url);
        const header = reader.readSync(0, 12);
        if (!isPack(header)) {
          if (optional) return { pack: null, missing: false };
          this.#fatalError(url + " is not a packfile", "not_packfile");
        }

        const pack = await openLazyPack(url, filename, reader, header, {
          ...this.#packOptions,
          onProgress,
          sysPrintf: this.#sysPrintf,
          paksize: size,
        });
        return { pack, missing: false };
      }

      const data = await this.#bytes.readWhole(url);
      if (optional && !isPack(data)) return { pack: null, missing: false };
      if (onProgress !== undefined) onProgress(1);
      return {
        pack: this.loadPackFile(filename, data.buffer),
        missing: false,
      };
    } catch (e) {
      // As Sys_Error in C: a pak that is itself wrong ends the load, here
      // as there, whatever its number
      if (sysIsFatalError(e) || isPakFormatError(e)) throw e;
      const isNotFound = isDiskNotFound(e);
      const reason = String(comErrorMessage(e));
      if (!(optional && isNotFound)) {
        this.#conPrintf("Failed to load " + url + ": " + reason + "\n");
      }
      return { pack: null, missing: isNotFound, reason };
    }
  }

  /** A pak the page fetched ahead of the load, or `null` if there is none. */
  async #fetchPakPrefetched(
    url: string,
    displayName: string,
    onProgress: ComProgress | undefined,
  ): Promise<FetchPakResult | null> {
    const prefetched = this.#takePrefetched(url, onProgress);
    if (prefetched === null) return null;
    const bytes = await prefetched;
    if (bytes === null) return null;
    this.#sysPrintf("Loaded " + url + " (" + bytes.byteLength + " bytes)\n");
    return { pack: this.loadPackFile(displayName, bytes), missing: false };
  }

  /**
   * A pak whose first 12 bytes came by HTTP Range (`response`, a 206): opened
   * lazily above `lazyPakSize`, else the `Response` to read it whole from.
   */
  async #fetchPakRanged(
    url: string,
    displayName: string,
    response: Response,
    onProgress: ComProgress | undefined,
    optional: boolean,
  ): Promise<FetchPakResult | Response> {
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
            ...this.#packOptions,
            deferSounds: this.#deferSounds,
            onProgress,
            sysPrintf: this.#sysPrintf,
            paksize: size,
          },
        );
        return { pack, missing: false };
      } catch (e) {
        if (sysIsFatalError(e) || isPakFormatError(e)) throw e;
        const reason = String(comErrorMessage(e));
        this.#conPrintf("Failed to fetch " + url + ": " + reason + "\n");
        return { pack: null, missing: false, reason };
      }
    }

    const whole = await this.#fetchPak(url);
    if (!whole.ok) {
      const reason = httpFailure(whole);
      this.#conPrintf("Failed to fetch " + url + ": " + reason + "\n");
      return { pack: null, missing: false, reason };
    }
    return whole;
  }

  /** A pak read whole from the body of `response`. */
  async #fetchPakWhole(
    url: string,
    displayName: string,
    response: Response,
    onProgress: ComProgress | undefined,
    optional: boolean,
  ): Promise<FetchPakResult> {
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
   * Mounts the game directory of `pak0Url`, each pak above the ones before:
   * those its `pak.lst` names, its `pak0.pak`, `pak1.pak`, ... (trying stored
   * user paks, lower-case, then upper-case names), then every other `*.pak`
   * unless `-nowildpaks`, then the directory's loose files, all under one
   * `pathId`. A pak with no files is ignored and ends the `pakN` run, which
   * for Icaro's base is `pak0.pak` alone.
   * `pak.lst` and other names are seen only where the folder can be listed
   * (disk, stored files, a host with an icaro-files.json). A listing with
   * `allPaks` rules out every other `pakN.pak`, which isn't asked for, but for
   * Icaro's base pak. Returns the number
   * of paks; a directory with none is still mounted, as in C (callers check
   * that it exists, `gameDirPathExists`). A URL not named `pak0.pak` is
   * mounted alone, as a pak of its own.
   * @see Quakespasm-Spiked Quake/common.c COM_AddGameDirectory
   */
  async addPakSequence(
    pak0Url: string,
    onProgress?: ComProgress,
  ): Promise<number> {
    const match = /^(.*?)pak0\.pak$/i.exec(pak0Url);
    if (match === null) {
      const pak = await this.fetchPak(pak0Url, "pak0.pak", onProgress);
      if (pak === null) return 0;
      this.addPack(pak);
      return 1;
    }

    const dir = match[1];
    const pathId = ++this.#lastPathId;
    const base = this.#gamedirs.length === 0;
    const gamedir: GameDirEntry = {
      dir,
      pathId,
      disk: this.#bytes.isDisk(dir),
      files: new Map(),
      listed: false,
    };
    this.#gamedirs.push(gamedir);

    const reply = gamedir.disk ? null : await this.#fetchLooseListing(dir);
    const listing = reply?.files ?? null;
    const names = this.#topLevelNames(dir, listing);
    // the only paks the web server has, when its listing says it names them all
    const listed = reply?.allPaks === true ?
      new Set(reply.files.map(([name]) => name.toLowerCase())) :
      null;
    const mounted = new Set<string>();
    let count = 0;
    const mount = (pak: Pack, name: string) => {
      this.addPack(pak, pathId, dir + name);
      mounted.add(name.toLowerCase());
      count++;
    };
    // a pak named by pak.lst or found in the folder; none that fails to load
    const mountNamed = async (name: string) => {
      if (mounted.has(name.toLowerCase())) return;
      const user = this.#userPaks.get((dir + name).toLowerCase());
      let pak = user !== undefined ?
        await this.openBlobPak(user, name, onProgress) :
        null;
      pak ??= (await this.#fetchPakInternal(dir + name, name, onProgress, true))
        .pack;
      if (pak !== null && pak.files.length > 0) mount(pak, name);
    };

    const list = names.find((n) => n.toLowerCase() === PAK_LIST_FILE);
    if (list !== undefined) {
      let data = await this.#readPakList(dir + list);
      // "any reordering of paks should be frowned upon"
      if (data !== null) this.#setModified(true);
      const state = { comToken: "" };
      while (data !== null) {
        data = comParse(data, state);
        const name = state.comToken;
        if (name === "" || /[/\\:]/.test(name)) continue;
        await mountNamed(name);
      }
    }

    for (let i = 0;; i++) {
      const name = "pak" + i + ".pak";
      if (mounted.has(name)) continue;
      const user = this.#userPaks.get((dir + name).toLowerCase());
      let pak = user !== undefined ?
        await this.openBlobPak(user, name, onProgress) :
        null;
      let missing = false;
      let reason: string | undefined;
      // the dev server builds the base pak in memory, so no listing names it
      if (
        pak === null && listed !== null && !listed.has(name) &&
        !this.#isBasePakUrl(dir + name)
      ) {
        break;
      }
      if (pak === null) {
        const res = await this.#fetchPakInternal(
          dir + name,
          name,
          onProgress,
          true,
        );
        pak = res.pack;
        missing = res.missing;
        reason = res.reason;
      }
      // Upper case is how a Windows install of id's data may be named.
      // Icaro builds its own base pak, always lower case: a server that has
      // none must not answer with an older one on a case-insensitive disk.
      if (pak === null && missing && !this.#isBasePakUrl(dir + name)) {
        const upperRes = await this.#fetchPakInternal(
          dir + name.toUpperCase(),
          name,
          onProgress,
          true,
        );
        pak = upperRes.pack;
      } else if (pak === null && !missing && i === 0) {
        // Deviation: C's COM_LoadPackFile skips a pak it can't open, and
        // Sys_Errors only for one that is not a pak. A server's 403 or 5xx or
        // a read error is neither "missing" nor a pak, so it is fatal for
        // pak0 as before (a transient error must not mount an empty game),
        // but says what happened.
        if (reason !== undefined) {
          this.#fatalError(
            "Couldn't load " + dir + name + ": " + reason,
            "unreadable",
          );
        }
        this.#fatalError(dir + name + " is not a packfile", "not_packfile");
      }
      if (pak === null || pak.files.length === 0) break;
      mount(pak, name);
      // the base is one pak: no request to find that out
      if (this.#isBasePakUrl(dir + name)) break;
    }

    if (this.#wildPaks()) {
      // QuakeSpasm-Spiked takes them in the folder's own order; sorted here,
      // so every platform mounts them alike
      const wild = names.filter((n) => /\.pak$/i.test(n)).sort((a, b) =>
        a.toLowerCase() < b.toLowerCase() ? -1 : 1
      );
      for (const name of wild) await mountNamed(name);
    }

    // "spike -- moved this last": the directory goes above its own paks
    this.#searchpaths.unshift({ kind: "gamedir", gamedir, path: dir, pathId });
    await this.#loadLooseFiles(gamedir, base, listing);

    return count;
  }

  /** The file names at the top of `dir` that can be listed. */
  #topLevelNames(
    dir: string,
    listing: [string, number][] | null,
  ): string[] {
    const names = new Set<string>();
    for (const name of this.#bytes.list(dir === "" ? "." : dir, "notdir")) {
      names.add(name);
    }
    for (const [name] of listing ?? []) {
      if (!name.includes("/")) names.add(name);
    }
    const prefix = dir.toLowerCase();
    for (const url of [...this.#userPaks.keys(), ...this.#userFiles.keys()]) {
      if (!url.startsWith(prefix)) continue;
      const name = url.substring(prefix.length);
      if (!name.includes("/")) names.add(name);
    }
    return [...names];
  }

  /** The text of a `pak.lst`, or `null` when it can't be read. */
  #readPakList(url: string): Promise<string | null> {
    return this.#bytes.readText(url);
  }
}
