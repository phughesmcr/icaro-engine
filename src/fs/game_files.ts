/**
 * Thin C-API facade for the Quake PACK virtual filesystem (`COM_*`), owning
 * `defaultPakFs` (`src/fs/virtual_fs.ts`) wired to `comArgsState`,
 * `pak_prefetch`, `sys`, and `userdata_port`.
 *
 * Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/common.c; Ironwail Quake/host_cmd.c; Quakespasm-Spiked Quake/common.c
 *
 * @module
 */

import { type PakFileRead } from "../platform/ports/audio_port.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  pakReadBody,
  pakTakePrefetched,
} from "../platform/pak_prefetch.ts";
import { comGameDirIsValid, sysError, sysPrintf } from "../platform/sys.ts";
import { comCheckParm } from "../console/args.ts";
import { comArgsState } from "../console/args_state.ts";
import { conPrintf } from "../console/print.ts";
import type { ComFile, ComMap, ComProgress, Pack } from "./pak_format.ts";
import { isPakEntryDeferred } from "./readers.ts";
import {
  PakFileSystem,
  type PakModDir,
  type PakMountsSnapshot,
} from "./virtual_fs.ts";

/** Where the app keeps Icaro's engine pak (`content/base/gen/engine_pak.js`). */
export const COM_ENGINE_PAK_URL: string = PAK_ENGINE_URL;

/** Returns true when `url` is Icaro's base pak, relative or on another origin. */
export function comIsBasePakURL(url: string): boolean {
  return url === PAK_BASE_URL || url.endsWith("/" + PAK_BASE_URL);
}

/**
 * Single default `PakFileSystem` instance backing the C-named `COM_*` facade
 * functions.
 */
export const defaultPakFs: PakFileSystem = new PakFileSystem({
  conPrintf,
  sysPrintf,
  fatalError: (message: string) => sysError(message),
  takePrefetched: pakTakePrefetched,
  readBody: pakReadBody,
  isBasePakUrl: comIsBasePakURL,
  isValidGameDir: comGameDirIsValid,
  getModified: () => comArgsState.comModified,
  setModified: (modified: boolean) => {
    comArgsState.comModified = modified;
  },
  wildPaks: () => comCheckParm("-nowildpaks") === 0,
});

/**
 * Parses an in-memory `.pak` buffer and returns a `Pack`. `loadPackFile` throws `PakError` on a bad pak, so it never returns null.
 * @see WinQuake/common.c COM_LoadPackFile
 */
export function comLoadPackFile(
  filename: string,
  buffer: ArrayBufferLike,
): Pack {
  return defaultPakFs.loadPackFile(filename, buffer);
}

/**
 * Mounts the game directory `dir` (without trailing slash) ahead of existing
 * search paths: its loose files, then its `pak0.pak`, `pak1.pak`, ...
 * (Quakespasm-Spiked `common.c` `COM_AddGameDirectory`). Returns the number of
 * paks; a directory with none is mounted too (see `comGameDirPathExists`).
 * @see Quakespasm-Spiked Quake/common.c COM_AddGameDirectory
 */
export function comAddGameDirectory(
  dir: string,
  onProgress?: ComProgress,
): Promise<number> {
  return defaultPakFs.addGameDirectory(dir, onProgress);
}

/**
 * Mounts Icaro's engine pak below every game directory (`pathId: 0`) without
 * altering `comModified` (`Ironwail` `COM_AddEnginePak`).
 * @see Ironwail Quake/common.c COM_AddEnginePak
 */
export function comAddEnginePak(url: string): Promise<boolean> {
  return defaultPakFs.addEnginePak(url);
}

/**
 * The mounted paks fetched whole, by URL: what a server Worker is given rather
 * than fetch them again. The player's own go to it as Blobs (`comUserPaks`).
 */
export function comFetchedPaks(): Map<string, ArrayBuffer> {
  const paks = new Map<string, ArrayBuffer>();
  const own = comUserPaks();
  for (const { pack, path } of comMounts().packs) {
    if (path === null || own.has(path.toLowerCase())) continue;
    // loadPackFile's buffer is the response's, never a SharedArrayBuffer
    if (pack.data !== null) paks.set(path, pack.data as ArrayBuffer);
  }
  return paks;
}

/** Adds a loaded `Pack` to the front of the default search path. */
export function comAddPack(
  pack: Pack,
  pathId?: number,
  path: string | null = null,
): void {
  defaultPakFs.addPack(pack, pathId, path);
}

/**
 * Searches the search path for `filename`, returning `{ data, size, pathId }`
 * or `null`: each game directory's loose files, then its paks, the most
 * recently mounted directory first (Quakespasm-Spiked `comFindFile`).
 * @see WinQuake/common.c COM_FindFile
 */
export function comFindFile(filename: string): ComFile | null {
  return defaultPakFs.findFile(filename);
}

/**
 * Returns the winning `pathId` for `filename` (`Ironwail` `COM_FileExists`), or `-1` if absent.
 * @see Ironwail Quake/common.c COM_FileExists
 */
export function comFileExists(filename: string): number {
  return defaultPakFs.fileExists(filename);
}

/** Returns the game module name from the highest-priority `GAME_MODULE_FILE`, or `null`. */
export function comGameModuleName(): string | null {
  return defaultPakFs.gameModuleName();
}

/** Returns the running game's `csprogs.dat`, never another game module's, or `null`. */
export function comLoadCsprogs(): ArrayBuffer | null {
  return defaultPakFs.loadCsprogs();
}

/**
 * The game directory (lower case) whose own content holds the `csprogs.dat`
 * that wins, or `null` for none, one in memory, or one the player stored.
 */
export function comCsprogsGameDir(): string | null {
  return defaultPakFs.csprogsGameDir();
}

/** Returns true when the base `pak0.pak` (`BASE_PATH_ID`) declares its own game data. */
export function comBaseIsOwnData(): boolean {
  return defaultPakFs.baseIsOwnData();
}

/**
 * Whether game directory `gamedir`'s loose file `name` is known to be there
 * without asking for it: on disk, stored, or in the web server's listing.
 */
export function comGameDirHasLoose(gamedir: string, name: string): boolean {
  return defaultPakFs.gameDirHasLoose(gamedir, name);
}

/** Whether the web server listed game directory `gamedir`'s loose files. */
export function comGameDirListed(gamedir: string): boolean {
  return defaultPakFs.gameDirListed(gamedir);
}

/** Returns a reader for `name` inside `gamedir`'s paks, or `null` if absent. */
export function comGameDirPakFile(
  gamedir: string,
  name: string,
): PakFileRead | null {
  return defaultPakFs.gameDirPakFile(gamedir, name);
}

/**
 * Lists sorted unique base names in `dir` with extension `ext` larger than `minsize`.
 * @see Quakespasm-Spiked Quake/common.c COM_ListFiles
 */
export function comListFiles(
  dir: string,
  ext: string,
  minsize: number,
): string[] {
  return defaultPakFs.listFiles(dir, ext, minsize);
}

/** Returns the active game directory's name, or the base's (comBaseGameDirName) when no mod is mounted. */
export function comGameDirName(): string {
  return defaultPakFs.gameDirName();
}

/** The base's own game directory's name: `"id1"`, or `"icaro"` for Icaro's base */
export function comBaseGameDirName(): string {
  return defaultPakFs.baseGameDirName();
}

/** Returns mounted non-base game directories, highest priority first. */
export function comModDirs(): PakModDir[] {
  return defaultPakFs.modDirs();
}

/**
 * Calls `visit` with every file of the search path (see `PakFileSystem.allFiles`).
 * @see Quakespasm-Spiked Quake/common.c COM_ListAllFiles
 */
export function comAllFiles(
  visit: (
    name: string,
    size: number,
    gamedir: string,
    pack: string | null,
  ) => void,
  disk?: { folder: string; deep: boolean; accept: (name: string) => boolean },
): void {
  defaultPakFs.allFiles(visit, disk);
}

/**
 * The game directory and pak (`null`: a loose file) `filename` is found in.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_whichpack
 */
export function comFileOrigin(
  filename: string,
): { gamedir: string; pack: string | null } | null {
  return defaultPakFs.fileOrigin(filename);
}

/** Returns formatted `comPathF` search-path lines. */
export function comSearchPathLines(): string[] {
  return defaultPakFs.searchPathLines();
}

/** Returns a read-only snapshot of mounted paks and loose-file maps for dev tools. */
export function comMounts(): PakMountsSnapshot {
  return defaultPakFs.mounts();
}

/** Lists playable maps across mounted paks, virtual files, storage, and disk (`ExtraMaps_Init`). */
export function comListMaps(minSize?: number): ComMap[] {
  return defaultPakFs.listMaps(minSize);
}

/** Lists available game directories beside the base directory (`Modlist_Init`). */
export function comListGameDirs(): string[] {
  return defaultPakFs.listGameDirs();
}

/**
 * Whether `dir`, beside the base directory, is a game directory (`comGameDirPathExists`).
 * @see Ironwail Quake/common.c COM_GameDirExists
 */
export function comGameDirExists(dir: string): Promise<boolean> {
  return defaultPakFs.gameDirExists(dir);
}

/**
 * Whether `path` (no trailing slash) is a game directory, without mounting
 * it: on disk any directory; over HTTP one that answers its `pak0.pak`, its
 * listing of loose files or its `progs.dat`, or one the player stored a pak,
 * `progs.dat` or map in.
 */
export function comGameDirPathExists(path: string): Promise<boolean> {
  return defaultPakFs.gameDirPathExists(path);
}

/**
 * Where `filename` is found, without reading it: the pak, or the game
 * directory's loose file; `""` for a loose file in memory, `null` if absent.
 */
export function comFileSource(filename: string): string | null {
  return defaultPakFs.fileSource(filename);
}

/** Sets a single loose-file base path for on-demand fetching. */
export function comSetLooseFileBasePath(basePath: string): void {
  defaultPakFs.setLooseFileBasePath(basePath);
}

/** Sets the ordered list of loose-file base paths (highest priority first). */
export function comSetLooseFileBasePaths(basePaths: string[]): void {
  defaultPakFs.setLooseFileBasePaths(basePaths);
}

/** Returns a copy of the ordered loose-file base paths. */
export function comGetLooseFileBasePaths(): string[] {
  return defaultPakFs.getLooseFileBasePaths();
}

/** Ensures `filename` (plus map sidecars for `.bsp` maps) is loaded into memory. */
export function comEnsureFile(filename: string): Promise<boolean> {
  return defaultPakFs.ensureFile(filename);
}

/** See `PakFileSystem.ensureCompanion`. */
export function comEnsureCompanion(
  name: string,
  beside: string,
): Promise<void> {
  return defaultPakFs.ensureCompanion(name, beside);
}

/** The first `n` bytes of `filename` without fetching the rest; see `PakFileSystem.readHead`. */
export function comReadHead(
  filename: string,
  n: number,
): Promise<Uint8Array | null> {
  return defaultPakFs.readHead(filename, n);
}

/** Drops `filename`'s fetched bytes, if `comEnsureFile` can fetch them again. */
export function comReleaseFile(filename: string): void {
  defaultPakFs.releaseFile(filename);
}

/** Lets go of every map's fetched files but those of the map just loaded. */
export function comReleaseOtherMaps(filename: string): void {
  defaultPakFs.releaseOtherMaps(filename);
}

/** See `PakFileSystem.setOnDemandBlobs`: before the paks are mounted. */
export function comSetOnDemandBlobs(on: boolean): void {
  defaultPakFs.setOnDemandBlobs(on);
}

/** Whether `filename` is in a pak that `comEnsureFile` has yet to read it from. */
export function comFileUnfetched(filename: string): boolean {
  return defaultPakFs.isUnfetched(filename);
}

/** See `PakFileSystem.unfetchedSize`. */
export function comUnfetchedSize(filename: string): number {
  return defaultPakFs.unfetchedSize(filename);
}

/** Drops what a map's precache fetched, once it is all decoded. */
export function comReleaseDecoded(): void {
  defaultPakFs.releaseDecoded();
}

/** See `PakFileSystem.keepModels`. */
export function comKeepModels(): Promise<void> | null {
  return defaultPakFs.keepModels();
}

/** Registers an in-memory loose file outside any game directory, searched after all paks (`pathId: 0`). */
export function comAddVirtualFile(filename: string, data: Uint8Array): void {
  defaultPakFs.addVirtualFile(filename, data);
}

/** Fetches a loose file from `url` and caches it under `filename`. */
export function comPreloadLooseFile(
  filename: string,
  url: string,
): Promise<boolean> {
  return defaultPakFs.preloadLooseFile(filename, url);
}

/** Preloads top-level loose `*.cfg` files from every loose base path. */
export function comPreloadLooseConfigs(): Promise<number> {
  return defaultPakFs.preloadLooseConfigs();
}

/** Preloads loose `.bsp` maps from `basePath` (defaulting to `"static/maps/"`). */
export function comPreloadMaps(
  mapList: string[],
  basePath?: string,
): Promise<number> {
  return defaultPakFs.preloadMaps(mapList, basePath);
}

/**
 * Loads `filename` from the VFS as a freshly copied `ArrayBuffer`, or `null`.
 * @see WinQuake/common.c COM_LoadFile
 */
export function comLoadFile(filename: string): ArrayBuffer | null {
  return defaultPakFs.loadFile(filename);
}

/** `comLoadFile` for a caller that frees the buffer; see `takeFile`. */
export function comTakeFile(filename: string): ArrayBuffer | null {
  return defaultPakFs.takeFile(filename);
}

/** Loads `filename` from the VFS as an exact Latin-1 string, or `null`. */
export function comLoadFileAsString(filename: string): string | null {
  return defaultPakFs.loadFileAsString(filename);
}

/** Sets the byte size threshold above which paks open lazily. */
export function comSetLazyPakSize(size: number): void {
  defaultPakFs.setLazyPakSize(size);
}

/** Leaves sounds and demos unfetched in paks opened lazily from now on. */
export function comSetDeferSounds(defer: boolean): void {
  defaultPakFs.setDeferSounds(defer);
}

/** Returns true when a lazy pak entry is deferred until `comEnsureFile`. */
export function comPakEntryIsDeferred(name: string, filelen: number): boolean {
  return isPakEntryDeferred(name, filelen);
}

/** Opens a `.pak` stored in a `Blob` (whole or lazily above `lazyPakSize`). */
export function comOpenBlobPak(
  blob: Blob,
  filename: string,
  onProgress?: ComProgress,
): Promise<Pack | null> {
  return defaultPakFs.openBlobPak(blob, filename, onProgress);
}

/** Sets player-stored paks keyed by lower-case URL. */
export function comSetUserPaks(paks: Map<string, Blob>): void {
  defaultPakFs.setUserPaks(paks);
}

/** Sets player-stored loose files keyed by lower-case URL. */
export function comSetUserFiles(files: Map<string, Blob>): void {
  defaultPakFs.setUserFiles(files);
}

/** The player-stored paks, keyed by lower-case URL (a server Worker's too). */
export function comUserPaks(): ReadonlyMap<string, Blob> {
  return defaultPakFs.userPaks;
}

/** The player-stored loose files, keyed by lower-case URL. */
export function comUserFiles(): ReadonlyMap<string, Blob> {
  return defaultPakFs.userFiles;
}

/** Fetches a `.pak` from disk (Deno) or HTTP (browser/URL). */
export function comFetchPak(
  url: string,
  filename: string,
  onProgress?: ComProgress,
  optional = false,
): Promise<Pack | null> {
  return defaultPakFs.fetchPak(url, filename, onProgress, optional);
}

/** Mounts `pak0Url`'s game directory: its loose files, then `pak0.pak`, `pak1.pak`, ... */
export function comAddPakSequence(
  pak0Url: string,
  onProgress?: ComProgress,
): Promise<number> {
  return defaultPakFs.addPakSequence(pak0Url, onProgress);
}
