/**
 * Thin C-API facade for the Quake PACK virtual filesystem (`COM_*`), owning
 * `defaultPakFs` (`src/core/pak/pak_fs.ts`) wired to `com_args_state`,
 * `pak_prefetch`, `sys`, `audio_port`, and `userdata_port`.
 *
 * Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/common.c; Ironwail Quake/host_cmd.c
 *
 * @module
 */

import {
  AUDIO_RegisterPort,
  type PakFileRead,
} from "../../platform/ports/audio_port.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  Pak_ReadBody,
  Pak_TakePrefetched,
} from "../../platform/pak_prefetch.ts";
import {
  COM_GameDirIsValid,
  Sys_Error,
  Sys_Printf,
} from "../../platform/sys.ts";
import { STORAGE_RegisterPort } from "../../platform/ports/userdata_port.ts";
import { COM_CheckParm } from "../common/com_args.ts";
import { com_args_state } from "../common/com_args_state.ts";
import { Con_Printf } from "../common/con_print.ts";
import type {
  com_file_t,
  com_map_t,
  com_progress_t,
  pack_t,
} from "./pak_format.ts";
import { isPakEntryDeferred } from "./pak_readers.ts";
import {
  PakFileSystem,
  type PakModDir,
  type PakMountsSnapshot,
} from "./pak_fs.ts";

/** Where the app keeps Icaro's engine pak (`base/gen/engine_pak.js`). */
export const COM_ENGINE_PAK_URL: string = PAK_ENGINE_URL;

/** Returns true when `url` is Icaro's base pak, relative or on another origin. */
export function COM_IsBasePakURL(url: string): boolean {
  return url === PAK_BASE_URL || url.endsWith("/" + PAK_BASE_URL);
}

/**
 * Single default `PakFileSystem` instance backing the C-named `COM_*` facade
 * functions.
 */
export const defaultPakFs: PakFileSystem = new PakFileSystem({
  conPrintf: Con_Printf,
  sysPrintf: Sys_Printf,
  fatalError: (message: string) => Sys_Error(message),
  takePrefetched: Pak_TakePrefetched,
  readBody: Pak_ReadBody,
  isBasePakUrl: COM_IsBasePakURL,
  isValidGameDir: COM_GameDirIsValid,
  getModified: () => com_args_state.com_modified,
  setModified: (modified: boolean) => {
    com_args_state.com_modified = modified;
  },
  wildPaks: () => COM_CheckParm("-nowildpaks") === 0,
});

/** Parses an in-memory `.pak` buffer and returns a `pack_t` (or throws via `Sys_Error`). */
export function COM_LoadPackFile(
  filename: string,
  buffer: ArrayBufferLike,
): pack_t | null {
  return defaultPakFs.loadPackFile(filename, buffer);
}

/**
 * Mounts the game directory `dir` (without trailing slash) ahead of existing
 * search paths: its loose files, then its `pak0.pak`, `pak1.pak`, ...
 * (Quakespasm-Spiked `common.c` `COM_AddGameDirectory`). Returns the number of
 * paks; a directory with none is mounted too (see `COM_GameDirPathExists`).
 */
export function COM_AddGameDirectory(
  dir: string,
  onProgress?: com_progress_t,
): Promise<number> {
  return defaultPakFs.addGameDirectory(dir, onProgress);
}

/**
 * Mounts Icaro's engine pak below every game directory (`path_id: 0`) without
 * altering `com_modified` (`Ironwail` `COM_AddEnginePak`).
 */
export function COM_AddEnginePak(url: string): Promise<boolean> {
  return defaultPakFs.addEnginePak(url);
}

/** Adds a loaded `pack_t` to the front of the default search path. */
export function COM_AddPack(
  pack: pack_t,
  path_id?: number,
  path: string | null = null,
): void {
  defaultPakFs.addPack(pack, path_id, path);
}

/**
 * Searches the search path for `filename`, returning `{ data, size, path_id }`
 * or `null`: each game directory's loose files, then its paks, the most
 * recently mounted directory first (Quakespasm-Spiked `COM_FindFile`).
 */
export function COM_FindFile(filename: string): com_file_t | null {
  return defaultPakFs.findFile(filename);
}

/** Returns the winning `path_id` for `filename` (`Ironwail` `COM_FileExists`), or `-1` if absent. */
export function COM_FileExists(filename: string): number {
  return defaultPakFs.fileExists(filename);
}

/** Returns the game module name from the highest-priority `GAME_MODULE_FILE`, or `null`. */
export function COM_GameModuleName(): string | null {
  return defaultPakFs.gameModuleName();
}

/** Returns true when the base `pak0.pak` (`BASE_PATH_ID`) declares its own game data. */
export function COM_BaseIsOwnData(): boolean {
  return defaultPakFs.baseIsOwnData();
}

/**
 * Whether game directory `gamedir`'s loose file `name` is known to be there
 * without asking for it: on disk, stored, or in the web server's listing.
 */
export function COM_GameDirHasLoose(gamedir: string, name: string): boolean {
  return defaultPakFs.gameDirHasLoose(gamedir, name);
}

/** Returns a reader for `name` inside `gamedir`'s paks, or `null` if absent. */
export function COM_GameDirPakFile(
  gamedir: string,
  name: string,
): PakFileRead | null {
  return defaultPakFs.gameDirPakFile(gamedir, name);
}

/** Lists sorted unique base names in `dir` with extension `ext` larger than `minsize`. */
export function COM_ListFiles(
  dir: string,
  ext: string,
  minsize: number,
): string[] {
  return defaultPakFs.listFiles(dir, ext, minsize);
}

/** Returns the active game directory's name, or `"id1"` when no mod is mounted. */
export function COM_GameDirName(): string {
  return defaultPakFs.gameDirName();
}

/** Returns mounted non-base game directories, highest priority first. */
export function COM_ModDirs(): PakModDir[] {
  return defaultPakFs.modDirs();
}

/** Returns formatted `COM_Path_f` search-path lines. */
export function COM_SearchPathLines(): string[] {
  return defaultPakFs.searchPathLines();
}

/** Returns a read-only snapshot of mounted paks and loose-file maps for dev tools. */
export function COM_Mounts(): PakMountsSnapshot {
  return defaultPakFs.mounts();
}

/** Lists playable maps across mounted paks, virtual files, storage, and disk (`ExtraMaps_Init`). */
export function COM_ListMaps(min_size?: number): com_map_t[] {
  return defaultPakFs.listMaps(min_size);
}

/** Returns `com_basedir` without a trailing slash, or `null` if unmounted. */
export function COM_BaseDirectory(): string | null {
  return defaultPakFs.baseDirectory();
}

/** Lists available game directories beside the base directory (`Modlist_Init`). */
export function COM_ListGameDirs(): string[] {
  return defaultPakFs.listGameDirs();
}

/** Whether `dir`, beside the base directory, is a game directory (`COM_GameDirPathExists`). */
export function COM_GameDirExists(dir: string): Promise<boolean> {
  return defaultPakFs.gameDirExists(dir);
}

/**
 * Whether `path` (no trailing slash) is a game directory, without mounting
 * it: on disk any directory; over HTTP one that answers its `pak0.pak`, its
 * listing of loose files or its `progs.dat`, or one the player stored a pak,
 * `progs.dat` or map in.
 */
export function COM_GameDirPathExists(path: string): Promise<boolean> {
  return defaultPakFs.gameDirPathExists(path);
}

/**
 * Where `filename` is found, without reading it: the pak, or the game
 * directory's loose file; `""` for a loose file in memory, `null` if absent.
 */
export function COM_FileSource(filename: string): string | null {
  return defaultPakFs.fileSource(filename);
}

/** Sets a single loose-file base path for on-demand fetching. */
export function COM_SetLooseFileBasePath(basePath: string): void {
  defaultPakFs.setLooseFileBasePath(basePath);
}

/** Sets the ordered list of loose-file base paths (highest priority first). */
export function COM_SetLooseFileBasePaths(basePaths: string[]): void {
  defaultPakFs.setLooseFileBasePaths(basePaths);
}

/** Returns a copy of the ordered loose-file base paths. */
export function COM_GetLooseFileBasePaths(): string[] {
  return defaultPakFs.getLooseFileBasePaths();
}

/** Ensures `filename` (plus map sidecars for `.bsp` maps) is loaded into memory. */
export function COM_EnsureFile(filename: string): Promise<boolean> {
  return defaultPakFs.ensureFile(filename);
}

/** Registers an in-memory loose file outside any game directory, searched after all paks (`path_id: 0`). */
export function COM_AddVirtualFile(filename: string, data: Uint8Array): void {
  defaultPakFs.addVirtualFile(filename, data);
}

/** Fetches a loose file from `url` and caches it under `filename`. */
export function COM_PreloadLooseFile(
  filename: string,
  url: string,
): Promise<boolean> {
  return defaultPakFs.preloadLooseFile(filename, url);
}

/** Preloads top-level loose `*.cfg` files from every loose base path. */
export function COM_PreloadLooseConfigs(): Promise<number> {
  return defaultPakFs.preloadLooseConfigs();
}

/** Preloads loose `.bsp` maps from `basePath` (defaulting to `"static/maps/"`). */
export function COM_PreloadMaps(
  mapList: string[],
  basePath?: string,
): Promise<number> {
  return defaultPakFs.preloadMaps(mapList, basePath);
}

/** Loads `filename` from the VFS as a freshly copied `ArrayBuffer`, or `null`. */
export function COM_LoadFile(filename: string): ArrayBuffer | null {
  return defaultPakFs.loadFile(filename);
}

/** Loads `filename` from the VFS as an exact Latin-1 string, or `null`. */
export function COM_LoadFileAsString(filename: string): string | null {
  return defaultPakFs.loadFileAsString(filename);
}

/** Sets the byte size threshold above which paks open lazily. */
export function COM_SetLazyPakSize(size: number): void {
  defaultPakFs.setLazyPakSize(size);
}

/** Returns true when a lazy pak entry is deferred until `COM_EnsureFile`. */
export function COM_PakEntryIsDeferred(name: string, filelen: number): boolean {
  return isPakEntryDeferred(name, filelen);
}

/** Opens a `.pak` stored in a `Blob` (whole or lazily above `lazyPakSize`). */
export function COM_OpenBlobPak(
  blob: Blob,
  filename: string,
  onProgress?: com_progress_t,
): Promise<pack_t | null> {
  return defaultPakFs.openBlobPak(blob, filename, onProgress);
}

/** Sets player-stored paks keyed by lower-case URL. */
export function COM_SetUserPaks(paks: Map<string, Blob>): void {
  defaultPakFs.setUserPaks(paks);
}

/** Sets player-stored loose files keyed by lower-case URL. */
export function COM_SetUserFiles(files: Map<string, Blob>): void {
  defaultPakFs.setUserFiles(files);
}

/** The player-stored paks, keyed by lower-case URL (a server Worker's too). */
export function COM_UserPaks(): ReadonlyMap<string, Blob> {
  return defaultPakFs.userPaks;
}

/** The player-stored loose files, keyed by lower-case URL. */
export function COM_UserFiles(): ReadonlyMap<string, Blob> {
  return defaultPakFs.userFiles;
}

/** Fetches a `.pak` from disk (Deno) or HTTP (browser/URL). */
export function COM_FetchPak(
  url: string,
  filename: string,
  onProgress?: com_progress_t,
  optional = false,
): Promise<pack_t | null> {
  return defaultPakFs.fetchPak(url, filename, onProgress, optional);
}

/** Mounts `pak0Url`'s game directory: its loose files, then `pak0.pak`, `pak1.pak`, ... */
export function COM_AddPakSequence(
  pak0Url: string,
  onProgress?: com_progress_t,
): Promise<number> {
  return defaultPakFs.addPakSequence(pak0Url, onProgress);
}

AUDIO_RegisterPort({
  gameDirPakFile: COM_GameDirPakFile,
  gameDirHasLoose: COM_GameDirHasLoose,
});

STORAGE_RegisterPort({
  comAddVirtualFile: COM_AddVirtualFile,
  comSetUserFiles: COM_SetUserFiles,
  comSetUserPaks: COM_SetUserPaks,
});
