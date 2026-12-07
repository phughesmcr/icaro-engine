// Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/common.c; Ironwail Quake/host_cmd.c
// PAK file loader -- new module for browser-based asset loading
// Quake stores all game data in pak0.pak (and optionally pak1.pak)
// PAK format: 4-byte magic "PACK", 4-byte directory offset, 4-byte directory length
// Directory entries: 56-byte filename + 4-byte offset + 4-byte length

import { Sys_Error, Sys_Printf } from "../platform/sys.ts";
import { STORAGE_RegisterPort } from "../platform/userdata_port.ts";
import {
  AUDIO_RegisterPort,
  type PakFileRead,
} from "../platform/audio_port.ts";
import { Con_Printf } from "./com_args.ts";
import { CRC_Init, CRC_ProcessByte, CRC_Value } from "./crc.ts";
import { COM_SkipPath } from "./sz.ts";
import { COM_GameDirIsValid } from "../platform/sys.ts";
import { com_args_state } from "./com_args_state.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
  Pak_ReadBody,
  Pak_TakePrefetched,
} from "../platform/pak_prefetch.ts";

const MAX_FILES_IN_PACK = 2048;

/**
 * Not in C: e.message for a caught value, read as plain JavaScript reads it:
 * a null or undefined value throws a TypeError (so a rejection with no value
 * still escapes the catch that reads it), anything else without a message
 * gives undefined.
 */
export function COM_ErrorMessage(e: unknown): unknown {
  if (e === null || e === undefined) {
    throw new TypeError(
      "Cannot read properties of " + e + " (reading 'message')",
    );
  }
  return typeof e === "object" && "message" in e ? e.message : undefined;
}

/** A pak load's progress, 0 to 1 */
export type com_progress_t = (fraction: number) => void;

// the shareware/registered id1 pak0.pak (common.c)
const PAK0_COUNT = 339;
const PAK0_CRC = 32981;

/**
 * Not in id's common.c. The one-line file in a pak that names the game module
 * its content plays with (COM_GameModuleName). In the base's own pak it also
 * says the base is not id's data (COM_BaseIsOwnData).
 */
export const GAME_MODULE_FILE = "icaro-module.txt";

/**
 * What marked Icaro's base pak before GAME_MODULE_FILE did. Still read, and
 * still in the pak (base/gen/build.js): the service worker (web/sw.js) answers
 * with a stored pak when the network is slow or gone, so this code can meet an
 * older pak, and an older client this one's.
 */
export const OLD_BASE_PAK_MARKER = "icaro-base.txt";

/**
 * The path_id of the base's paks: every entry point mounts the base first, and
 * a game directory's is larger. The base has it even when it has no pak
 * (LibreQuake's loose files), so a game directory never does.
 */
export const BASE_PATH_ID = 1;

class packfile_t {
  declare name: string;
  declare filepos: number;
  declare filelen: number;
  /** the entry's bytes, once fetched from a lazily opened pack */
  declare data: Uint8Array | null;

  constructor() {
    this.name = "";
    this.filepos = 0;
    this.filelen = 0;
    this.data = null; // Uint8Array, once fetched from a lazily opened pack
  }
}

/**
 * Not in C: reads a byte range of a lazily opened pak (COM_FetchPak). Deno
 * also reads one synchronously from disk.
 */
export interface pak_reader_t {
  read: (pos: number, len: number) => Promise<Uint8Array>;
  readSync: ((pos: number, len: number) => Uint8Array) | null;
}

/** A pak reader that also reads synchronously (Deno, from disk) */
interface pak_sync_reader_t extends pak_reader_t {
  readSync: (pos: number, len: number) => Uint8Array;
}

export class pack_t {
  declare filename: string;
  declare files: packfile_t[];
  /** the entire pak, or null when lazy */
  declare data: ArrayBufferLike | null;
  /** the reader of a lazily opened pak (see COM_FetchPak) */
  declare reader: pak_reader_t | null;

  constructor() {
    this.filename = "";
    this.files = []; // array of packfile_t
    this.data = null; // ArrayBuffer of the entire pak, or null when lazy
    this.reader = null; // pak_reader_t of a lazily opened pak (see COM_FetchPak)
  }
}

// Search paths
/**
 * C: searchpath_t (only paks here; loose files are looked up by URL). path is
 * the pak's URL or path, for `path`; null when the pack came with none.
 */
interface searchpath_t {
  pack: pack_t | null;
  path: string | null;
  path_id: number;
}

/** COM_FindFile's result: the file's bytes and its game directory */
export interface com_file_t {
  data: Uint8Array;
  size: number;
  path_id: number;
}

const com_searchpaths: searchpath_t[] = [];

// The directories COM_AddPakSequence was asked for, in order, each ending in
// '/'. The first is id1's (C: com_basedir/id1), whether or not it had a pak.
const com_gamedirs: { dir: string; path_id: number }[] = [];

// QuakeSpasm searchpath_t path_id: one per game directory, larger for the
// directories searched first. Mod_LoadLighting compares a .lit's with its map's.
let com_last_path_id = 0;

// Loaded packs
const loadedPacks: pack_t[] = [];

// Virtual files (for loose files not in pak)
const virtualFiles = new Map<string, Uint8Array>();

// The loose files that take a place in the search path, as in common.c, rather
// than after every pak: a mod ships these beside its pak (Copper), and
// SV_SpawnServer and CL_LoadCSProgs read them synchronously
const GAMEDIR_FILES = ["progs.dat", "csprogs.dat"];

// Those found, by name, from the last game directory that has it loose and
// not in its paks (COM_LoadGameDirFiles)
const gamedirFiles = new Map<string, com_file_t>();

// Entries of lazily opened paks already reported missing by COM_FindFile
const warnedUnfetched = new Set<string>();

// COM_EnsureFile's Range fetches in flight, by packfile_t
const pendingFetches = new Map<packfile_t, Promise<Uint8Array>>();

// Base path for on-demand loose file fetching
// Browser: 'static/' (relative URLs like 'static/maps/foo.bsp')
// Deno: '/opt/icaro-engine/static/' (absolute filesystem path)
// (several with COM_SetLooseFileBasePaths: game directory first)
let looseFileBasePaths = ["static/"];

/**
 * Takes an ArrayBuffer of the .pak file contents
 * Returns a pack_t or null
 */
export function COM_LoadPackFile(
  filename: string,
  buffer: ArrayBufferLike,
): pack_t | null {
  if (!isPack(new Uint8Array(buffer))) {
    Sys_Error(filename + " is not a packfile");
    return null;
  }

  const view = new DataView(buffer);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);

  const pack = COM_LoadPackDirectory(
    filename,
    new Uint8Array(buffer, dirofs, dirlen),
  );
  pack.data = buffer;
  return pack;
}

/**
 * The directory half of common.c COM_LoadPackFile: builds a pack_t from the
 * directory's bytes alone, so a lazily opened pak (see COM_FetchPak) never
 * needs the rest of the file in memory. The caller sets pack.data or
 * pack.reader.
 */
function COM_LoadPackDirectory(
  filename: string,
  dir: Uint8Array,
): pack_t {
  const dirlen = dir.byteLength;
  const view = new DataView(dir.buffer, dir.byteOffset, dirlen);

  const numpackfiles = Math.floor(dirlen / 64); // each dir entry is 64 bytes

  if (numpackfiles > MAX_FILES_IN_PACK) {
    Sys_Error(filename + " has too many files (" + numpackfiles + ")");
  }

  const pack = new pack_t();
  pack.filename = filename;

  for (let i = 0; i < numpackfiles; i++) {
    const entryOffset = i * 64;
    const file = new packfile_t();

    // Read filename (56 bytes, null terminated)
    let name = "";
    for (let j = 0; j < 56; j++) {
      const c = dir[entryOffset + j];
      if (c === 0) break;
      name += String.fromCharCode(c);
    }

    file.name = name.toLowerCase();
    file.filepos = view.getInt32(entryOffset + 56, true);
    file.filelen = view.getInt32(entryOffset + 60, true);

    pack.files.push(file);
  }

  if (numpackfiles !== PAK0_COUNT) {
    com_args_state.com_modified = true; // not the original file
  }

  // crc the directory to check for modifications
  let crc = CRC_Init();
  for (let i = 0; i < dirlen; i++) {
    crc = CRC_ProcessByte(crc, dir[i]);
  }
  if (crc !== PAK0_CRC) {
    com_args_state.com_modified = true;
  }

  Con_Printf("Added packfile " + filename + " (" + numpackfiles + " files)\n");

  loadedPacks.push(pack);

  return pack;
}

/**
 * Adds pak0.pak, pak1.pak... from dir (a URL or path, without a trailing
 * slash), searched before everything added so far, as common.c does for
 * <basedir>/rogue or hipnotic. Loose files in dir are looked up only if the
 * caller also passes dir to COM_SetLooseFileBasePaths. Returns the number of paks added.
 */
export function COM_AddGameDirectory(
  dir: string,
  onProgress?: com_progress_t,
): Promise<number> {
  return COM_AddPakSequence(dir + "/pak0.pak", onProgress);
}

/** Where the app keeps Icaro's engine pak (base/gen/engine_pak.js) */
export const COM_ENGINE_PAK_URL = PAK_ENGINE_URL;

// Why bytes can't be mounted as a pak, or null. COM_LoadPackFile and
// COM_LoadPackDirectory stop the game on some of these and trust the rest.
function COM_PackProblem(bytes: Uint8Array): string | null {
  if (!isPack(bytes)) return "not a packfile";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  if (
    dirofs < 12 || dirlen < 0 || dirlen % 64 !== 0 ||
    dirofs + dirlen > bytes.byteLength
  ) {
    return "a bad directory";
  }
  if (dirlen / 64 > MAX_FILES_IN_PACK) return "too many files";
  for (let entry = dirofs; entry < dirofs + dirlen; entry += 64) {
    const filepos = view.getInt32(entry + 56, true);
    const filelen = view.getInt32(entry + 60, true);
    if (filepos < 0 || filelen < 0 || filepos + filelen > bytes.byteLength) {
      return "a file outside the pak";
    }
  }
  return null;
}

/**
 * Ironwail common.c COM_AddEnginePak and QuakeSpasm's quakespasm.pak
 * (common.c COM_AddGameDirectory): mounts the engine's own pak, whose files
 * every game gets, leaving com_modified as it was.
 *
 * Deviations: it goes below every game directory, id1 included, where both put
 * theirs just above id1's pak0.pak (every name in Icaro's is under icaro/, so
 * the place costs nothing); it is no game directory, and its path_id is 0, so
 * id1's stays 1 (BASE_PATH_ID); and the exemption belongs to the url
 * the app passes, not to anything the pak holds.
 *
 * A missing or bad engine pak is a console warning, never a Sys_Error: returns
 * whether it was mounted.
 */
export async function COM_AddEnginePak(url: string): Promise<boolean> {
  try {
    // whole, without Range requests: it is small (under 256 KiB). The
    // launcher may have fetched it already (platform/pak_prefetch.ts)
    const prefetched = await Pak_TakePrefetched(url);
    let bytes: Uint8Array;
    if (prefetched !== null) {
      bytes = new Uint8Array(prefetched);
    } else if (typeof Deno !== "undefined" && !/^https?:/.test(url)) {
      bytes = await Deno.readFile(url);
    } else {
      const response = await fetch(url);
      if (!response.ok) throw new Error("HTTP " + response.status);
      bytes = new Uint8Array(await response.arrayBuffer());
    }

    const problem = COM_PackProblem(bytes);
    if (problem !== null) throw new Error(problem);

    const modified = com_args_state.com_modified;
    try {
      const pack = COM_LoadPackFile("engine.pak", bytes.slice().buffer);
      if (pack === null) return false;
      // last: below everything, whatever was added before
      com_searchpaths.push({ pack: pack, path: url, path_id: 0 });
    } finally {
      com_args_state.com_modified = modified;
    }
    return true;
  } catch (e) {
    Con_Printf(
      "Warning: Icaro's engine pak (%s) did not load: %s\n",
      url,
      COM_ErrorMessage(e),
    );
    return false;
  }
}

/**
 * Adds a loaded pack to the search path. Paks of one game directory share a
 * path_id (COM_AddPakSequence passes it); a pack added on its own gets a new one.
 */
export function COM_AddPack(
  pack: pack_t,
  path_id: number = ++com_last_path_id,
  path: string | null = null,
): void {
  com_searchpaths.unshift({ pack: pack, path: path, path_id: path_id });
}

/**
 * Searches through the path looking for a file.
 * Returns { data: Uint8Array, size: number, path_id: number } or null. path_id
 * is the QuakeSpasm one (see com_last_path_id); loose files, which are searched
 * after every pak, have 0, as has the engine pak (COM_AddEnginePak).
 *
 * progs.dat and csprogs.dat are the exception, searched as common.c does: a
 * game directory's paks, then its loose file, then the directory below. Such a
 * loose file has its directory's path_id.
 *
 * Deliberately not ported: common.c refuses loose files whose name has a
 * '/' or '\\' when !static_registered ("don't ever go beyond base"). Players
 * may add their own loose maps (static/maps/*.bsp) beside the shareware
 * pak0.pak, and that check would refuse every one of them.
 */
export function COM_FindFile(filename: string): com_file_t | null {
  const search = filename.toLowerCase();

  // Search through loaded packs (reverse order - last added has priority)
  const found = COM_FindPackFile(search);
  const loose = COM_FindGameDirFile(search, found);
  if (loose !== null) return loose;

  if (found !== null) {
    const pack = found.pack;
    const file = found.file;

    if (pack.data !== null) {
      const data = new Uint8Array(pack.data, file.filepos, file.filelen);
      return { data: data, size: file.filelen, path_id: found.path_id };
    }

    if (file.data !== null) {
      return { data: file.data, size: file.filelen, path_id: found.path_id };
    }

    // Deno reads a lazily opened pak synchronously from disk, once: the
    // map commands look a map up before loading it
    // (a pack with no data has a reader: COM_OpenLazyPack sets it)
    const reader = pack.reader;
    if (reader !== null && reader.readSync !== null) {
      file.data = reader.readSync(file.filepos, file.filelen);
      return { data: file.data, size: file.filelen, path_id: found.path_id };
    }

    // Browser: the entry is in the directory but not fetched yet. Stop
    // here rather than fall through to a lower-priority copy; the map
    // commands and the world model fetch it with COM_EnsureFile.
    if (
      !COM_PakEntryIsDeferred(file.name, file.filelen) &&
      !warnedUnfetched.has(search)
    ) {
      warnedUnfetched.add(search);
      Con_Printf(
        "Warning: %s is in %s but was not fetched\n",
        search,
        pack.filename,
      );
    }

    return null;
  }

  // Check virtual files (preloaded loose files)
  const data = virtualFiles.get(search);
  if (data !== undefined) {
    return { data: data, size: data.length, path_id: 0 };
  }

  return null;
}

/**
 * Ironwail common.c: is filename in the search path, and in which game
 * directory? Returns its path_id, or -1. Unlike COM_FindFile it counts a
 * lazily opened pak's entries that are not fetched yet, and it does not look
 * for loose files on the server.
 */
export function COM_FileExists(filename: string): number {
  const search = filename.toLowerCase();
  const found = COM_FindPackFile(search);
  const loose = COM_FindGameDirFile(search, found);
  if (loose !== null) return loose.path_id;
  if (found !== null) {
    return found.path_id;
  }
  return virtualFiles.has(search) ? 0 : -1;
}

// The loose file of gamedirFiles that is searched before found (the first pak
// entry of that name, or null), or null: one from a higher game directory. A
// directory's own paks beat its loose file.
function COM_FindGameDirFile(
  search: string,
  found: { path_id: number } | null,
): com_file_t | null {
  const loose = gamedirFiles.get(search);
  if (loose === undefined) return null;
  return found === null || loose.path_id > found.path_id ? loose : null;
}

// Not in id's common.c. The first entry named search (lower case) in the
// search path, as { pack, file, path_id }, or null.
function COM_FindPackFile(
  search: string,
): { pack: pack_t; file: packfile_t; path_id: number } | null {
  for (let i = 0; i < com_searchpaths.length; i++) {
    const pack = com_searchpaths[i].pack;
    if (pack === null) continue;

    for (let j = 0; j < pack.files.length; j++) {
      if (pack.files[j].name === search) {
        return {
          pack: pack,
          file: pack.files[j],
          path_id: com_searchpaths[i].path_id,
        };
      }
    }
  }

  return null;
}

/**
 * Not in id's common.c. The game module the mounted content names: the first
 * line of the first GAME_MODULE_FILE in the search path, in lower case, or null
 * without one. So a game directory's beats its base's. Paks only: asking a web
 * server for a loose one would be a 404 for every Quake game.
 */
export function COM_GameModuleName(): string | null {
  if (COM_FindPackFile(GAME_MODULE_FILE) === null) return null;
  const text = COM_LoadFileAsString(GAME_MODULE_FILE);
  return text === null ? null : text.trim().split(/\s*[\r\n]/)[0].toLowerCase();
}

/**
 * Not in id's common.c. Whether the base is a game's own rather than id's data,
 * which its first pak says by holding GAME_MODULE_FILE. Neither it nor a game
 * directory on it is then held to the registered version (COM_CheckRegistered).
 * The file in any other pak doesn't count, so a modified game on id's shareware
 * can't lift the check.
 */
export function COM_BaseIsOwnData(): boolean {
  // pak0 is the last of the base's: later paks go before it
  for (let i = com_searchpaths.length - 1; i >= 0; i--) {
    const { pack, path_id } = com_searchpaths[i];
    if (pack === null || path_id !== BASE_PATH_ID) continue;
    return pack.files.some((f) =>
      f.name === GAME_MODULE_FILE || f.name === OLD_BASE_PAK_MARKER
    );
  }
  return false;
}

/**
 * Not in id's common.c, where music is opened through the whole search path:
 * the entry name in the paks of one game directory (gamedir as given to
 * COM_AddGameDirectory), so cd_audio.ts can rank it against that directory's
 * loose files, or null. The function returned reads the entry into a new
 * buffer. A lazily opened pak's entry is not kept afterwards: music is large
 * and the player holds its own copy.
 */
export function COM_GameDirPakFile(
  gamedir: string,
  name: string,
): PakFileRead | null {
  const dir = gamedir + "/";
  const search = name.toLowerCase();

  for (const { pack, path_id } of com_searchpaths) {
    if (pack === null) continue;
    if (!com_gamedirs.some((g) => g.path_id === path_id && g.dir === dir)) {
      continue;
    }

    const file = pack.files.find((f) => f.name === search);
    if (file === undefined) continue;

    return async () => {
      if (pack.data !== null) {
        return new Uint8Array(
          new Uint8Array(pack.data, file.filepos, file.filelen),
        );
      }
      if (file.data !== null) return new Uint8Array(file.data);
      // a pack with no data has a reader: COM_OpenLazyPack sets it
      const reader = pack.reader;
      if (reader === null) throw new Error("not a lazily opened pak");
      return new Uint8Array(await reader.read(file.filepos, file.filelen));
    };
  }

  return null;
}

/**
 * Not in id's common.c. Returns the sorted, unique base names (no directory, no
 * extension) of the files directly in dir ('maps', or '' for the root) with the
 * given extension, from the loaded packs and the preloaded loose files. Files
 * of minsize bytes or fewer are skipped. Console tab completion uses it like
 * Ironwail's ExtraMaps_Init (maps over 32k, so not id's b_*.bsp item models;
 * LibreQuake's are up to 42k, so the size rule lists them) and DemoList_Init.
 */
export function COM_ListFiles(
  dir: string,
  ext: string,
  minsize: number,
): string[] {
  const prefix = dir.length > 0 ? dir.toLowerCase() + "/" : "";
  const suffix = "." + ext.toLowerCase();
  const names = new Set<string>();

  const add = (name: string, size: number) => {
    if (size <= minsize) return;
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) return;
    const base = name.substring(prefix.length, name.length - suffix.length);
    if (base.length === 0 || base.includes("/")) return; // no subdirectories
    names.add(base);
  };

  for (let i = 0; i < com_searchpaths.length; i++) {
    const pack = com_searchpaths[i].pack;
    if (!pack) continue;
    for (let j = 0; j < pack.files.length; j++) {
      add(pack.files[j].name, pack.files[j].filelen);
    }
  }

  for (const [name, data] of virtualFiles) {
    add(name, data.length);
  }

  return [...names].sort();
}

/**
 * Not in id's common.c. COM_SkipPath(com_gamedir): the name of the game
 * directory searched first, "id1" with no other added (the browser's own id1
 * directory is static/).
 */
export function COM_GameDirName(): string {
  if (com_gamedirs.length <= 1) return "id1";
  const dir = com_gamedirs[com_gamedirs.length - 1].dir;
  return COM_SkipPath(dir.replace(/\/$/, ""));
}

/**
 * Not in id's common.c: the game directories added after the base (id1), the
 * first searched first, each with its lower-case name and path_id. host.ts
 * keeps a saved config for each.
 */
export function COM_ModDirs(): { name: string; path_id: number }[] {
  return com_gamedirs.slice(1).reverse().map(({ dir, path_id }) => ({
    name: COM_SkipPath(dir.replace(/\/$/, "")).toLowerCase(),
    path_id,
  }));
}

/**
 * common.c COM_Path_f's lines: every pak, first searched first, then the
 * loose file directories, which this port searches after all paks (C searches
 * each game directory's loose files before the next directory's paks, as
 * COM_FindFile here does only for progs.dat and csprogs.dat).
 */
export function COM_SearchPathLines(): string[] {
  const lines: string[] = [];
  for (const search of com_searchpaths) {
    const pack = search.pack;
    if (pack === null) continue;
    lines.push(
      (search.path ?? pack.filename) + " (" + pack.files.length + " files)",
    );
  }
  for (const basePath of looseFileBasePaths) lines.push(basePath);
  return lines;
}

/**
 * Not in id's common.c: what the search path holds, for src/app/dev/files.ts.
 * packs is a copy of the search path, first searched first. loaded (the
 * preloaded loose files, by lower-case name) and stored (browser storage's, by
 * lower-case URL; COM_SetUserFiles) are the live maps. Read only.
 */
export function COM_Mounts(): {
  packs: { pack: pack_t; path: string | null; path_id: number }[];
  loaded: ReadonlyMap<string, Uint8Array>;
  stored: ReadonlyMap<string, Blob>;
} {
  const packs = [];
  for (const { pack, path, path_id } of com_searchpaths) {
    if (pack !== null) packs.push({ pack, path, path_id });
  }
  return { packs, loaded: virtualFiles, stored: com_userfiles };
}

/** A map the search path holds (COM_ListMaps) */
export interface com_map_t {
  name: string;
  /** only in id1's paks, which the map list leaves out */
  base: boolean;
}

// QuakeSpasm/Ironwail host_cmd.c ExtraMaps_Init: pak entries of 32k or less
// are item models, not maps
const MIN_MAP_SIZE = 32 * 1024;

/**
 * QuakeSpasm/Ironwail host_cmd.c ExtraMaps_Init: every map, sorted, from the
 * paks (directly in maps/, over 32k) and the loose files. Deviation: the loose
 * files that can be listed are the ones already loaded, the ones in the
 * browser's storage (COM_SetUserFiles) and, under Deno, those on disk. HTTP
 * has no directory listing, so a loose map only a web server has is missing.
 * min_size is for the developer tools, which want small maps too.
 */
export function COM_ListMaps(min_size = MIN_MAP_SIZE): com_map_t[] {
  const maps = new Map<string, boolean>();
  // QuakeSpasm's ExtraMaps_Init never adds the base paks' maps, so a loose or
  // add-on map of the same name still counts as one
  const add = (filename: string, base: boolean) => {
    const match = /^maps\/([^/]+)\.bsp$/i.exec(filename);
    if (match !== null) {
      maps.set(match[1], base && (maps.get(match[1]) ?? true));
    }
  };

  const base_id = com_gamedirs.length > 0 ? com_gamedirs[0].path_id : -1;
  for (const search of com_searchpaths) {
    if (search.pack === null) continue;
    for (const file of search.pack.files) {
      if (file.filelen > min_size) {
        add(file.name, search.path_id === base_id);
      }
    }
  }

  for (const name of virtualFiles.keys()) add(name, false);

  for (const basePath of looseFileBasePaths) {
    const prefix = basePath.toLowerCase();
    for (const url of com_userfiles.keys()) {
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
    .sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1);
}

/**
 * C: com_basedir, the directory the game directories are in, without a
 * trailing slash: id1's directory without its "id1" ("static" itself holds
 * id1's paks in the browser). Null when no pak sequence was asked for.
 */
export function COM_BaseDirectory(): string | null {
  if (com_gamedirs.length === 0) return null;
  const dir = com_gamedirs[0].dir.replace(/\/$/, "");
  return dir.replace(/\/id1$/i, "");
}

// True when path is a file on disk (Deno)
function COM_DiskFileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/**
 * Ironwail/QuakeSpasm host_cmd.c Modlist_Init: the game directories beside
 * id1 that have a pak0.pak, sorted. Deviation: the ones that can be listed are
 * the mounted ones, those whose pak0.pak is in the browser's storage
 * (COM_SetUserPaks) and, under Deno, those on disk. A web server's other
 * directories can't be listed.
 */
export function COM_ListGameDirs(): string[] {
  const basedir = COM_BaseDirectory();
  if (basedir === null) return [];
  const prefix = (basedir + "/").toLowerCase();
  const dirs = new Map<string, string>(); // by lower-case name
  const add = (name: string) => {
    const lower = name.toLowerCase();
    if (COM_GameDirIsValid(name) && !dirs.has(lower)) dirs.set(lower, name);
  };

  for (let i = 1; i < com_gamedirs.length; i++) {
    const dir = com_gamedirs[i].dir.replace(/\/$/, "");
    if (dir.toLowerCase().startsWith(prefix)) {
      add(dir.substring(prefix.length));
    }
  }

  for (const url of com_userpaks.keys()) {
    if (!url.startsWith(prefix) || !url.endsWith("/pak0.pak")) continue;
    add(url.substring(prefix.length, url.length - "/pak0.pak".length));
  }

  if (typeof Deno !== "undefined") {
    try {
      for (const entry of Deno.readDirSync(basedir)) {
        const pak = basedir + "/" + entry.name;
        if (
          entry.isDirectory &&
          (COM_DiskFileExists(pak + "/pak0.pak") ||
            COM_DiskFileExists(pak + "/PAK0.PAK"))
        ) {
          add(entry.name);
        }
      }
    } catch {
      // no such directory
    }
  }

  return [...dirs.keys()].sort().map((lower) => dirs.get(lower)!);
}

/**
 * Not in id's common.c. Whether the game directory dir (a checked name) has a
 * pak0.pak that COM_AddGameDirectory would find, without loading it: `game`
 * asks before it switches. Tries both cases, as COM_AddPakSequence does.
 */
export async function COM_GameDirExists(dir: string): Promise<boolean> {
  const basedir = COM_BaseDirectory();
  if (basedir === null) return false;
  const path = basedir + "/" + dir + "/";
  if (com_userpaks.has((path + "pak0.pak").toLowerCase())) return true;

  for (const name of ["pak0.pak", "PAK0.PAK"]) {
    if (typeof Deno !== "undefined") {
      if (COM_DiskFileExists(path + name)) return true;
      continue;
    }
    try {
      const response = await fetch(path + name, {
        headers: { Range: "bytes=0-11" },
      });
      if (!response.ok || response.body === null) continue;
      // a web host may answer a missing file with its index.html
      const reader = response.body.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      if (value !== undefined && isPack(value)) return true;
    } catch {
      // unreachable: as missing
    }
  }

  return false;
}

/**
 * Sets the base path for on-demand loose file fetching.
 * Browser: 'static/' (default, uses relative URLs like 'static/maps/foo.bsp')
 * Deno: '/opt/icaro-engine/static/' (absolute filesystem path)
 */
export function COM_SetLooseFileBasePath(basePath: string): void {
  looseFileBasePaths = [basePath];
}

/**
 * Like COM_SetLooseFileBasePath, for several directories searched in order,
 * as common.c COM_FindFile searches each game directory's loose files: the
 * game directory (e.g. 'static/rerelease/mg1/') before id1's. Each path ends
 * in '/'.
 */
export function COM_SetLooseFileBasePaths(basePaths: string[]): void {
  looseFileBasePaths = basePaths.slice();
}

/** The loose-file base paths, highest priority first (cd_audio.ts music) */
export function COM_GetLooseFileBasePaths(): string[] {
  return looseFileBasePaths.slice();
}

/**
 * Checks if a file is available in pak or virtualFiles.
 * If not, attempts to fetch it on demand and cache it.
 * Returns a Promise<boolean>.
 *
 * For maps/<name>.bsp it also fetches maps/<name>.lit (see COM_EnsureLitFile)
 * and the map's external entity and visibility files (see COM_EnsureEntFiles
 * and COM_EnsureLooseMapFiles), without changing the result.
 */
export async function COM_EnsureFile(filename: string): Promise<boolean> {
  // The .lit fetch runs alongside the map's. Its failure is ignored (see
  // COM_EnsureLitFile), and the handler is attached now so that it cannot be
  // an unhandled rejection if the map's own load throws first.
  const lit = COM_EnsureLitFile(filename).catch(() => {});
  const ents = COM_EnsureEntFiles(filename).catch(() => {});
  const found = await COM_EnsureOneFile(filename);
  if (found) await COM_EnsureLooseMapFiles(filename).catch(() => {});
  await lit;
  await ents;
  return found;
}

/**
 * Not in id's common.c. The name QuakeSpasm's Mod_LoadEntities tries before
 * maps/<name>.ent: basename (no extension), '@' and the CRC of the BSP's entity
 * lump without its last byte (the NUL), 0 for an empty lump.
 */
export function COM_EntFileCRCName(
  basename: string,
  lump: Uint8Array,
): string {
  let crc = 0;
  if (lump.length > 0) {
    crc = CRC_Init();
    for (let i = 0; i < lump.length - 1; i++) {
      crc = CRC_ProcessByte(crc, lump[i]);
    }
    crc = CRC_Value(crc);
  }
  return basename + "@" + crc.toString(16).padStart(4, "0") + ".ent";
}

/**
 * Not in id's common.c. Lazily opened paks defer .ent entries, and
 * Mod_LoadEntities (mod_brush.ts) reads them synchronously, so fetch the ones
 * named for a map along with it: every CRC's, since the map may not be here
 * yet. (.vis entries are not deferred.)
 */
async function COM_EnsureEntFiles(filename: string): Promise<void> {
  const search = filename.toLowerCase();
  if (!search.startsWith("maps/") || !search.endsWith(".bsp")) return;

  const base = search.slice(0, -4);
  const names = new Set<string>();
  for (const { pack } of com_searchpaths) {
    if (pack === null) continue;
    for (const { name } of pack.files) {
      if (!name.endsWith(".ent")) continue;
      if (name === base + ".ent" || name.startsWith(base + "@")) {
        names.add(name);
      }
    }
  }

  await Promise.all([...names].map(COM_EnsureOneFile));
}

/**
 * Not in id's common.c. A loose map's loose .ent and .vis files, loaded with
 * it. As for .lit, they are looked for only when the map itself is loose: loose
 * files rank below every pak here (path_id 0), so Mod_LoadBrushModel would
 * ignore them beside a map from a pak. <gamedir>.vis is read from paks only.
 */
async function COM_EnsureLooseMapFiles(filename: string): Promise<void> {
  const search = filename.toLowerCase();
  if (!search.startsWith("maps/") || !search.endsWith(".bsp")) return;
  if (COM_FindPackFile(search) !== null) return;
  const map = virtualFiles.get(search);
  if (map === undefined || map.length < 12) return;

  // the entity lump is the header's first: int32 offset and length after
  // the version
  const view = new DataView(map.buffer, map.byteOffset, 12);
  const ofs = view.getInt32(4, true);
  const len = view.getInt32(8, true);
  const base = search.slice(0, -4);
  const names = [base + ".ent", base + ".vis"];
  if (ofs >= 0 && len >= 0 && ofs + len <= map.length) {
    names.push(COM_EntFileCRCName(base, map.subarray(ofs, ofs + len)));
  }

  await Promise.all(names.map(COM_EnsureLooseMapFile));
}

async function COM_EnsureLooseMapFile(name: string): Promise<void> {
  if (virtualFiles.has(name) || COM_FindPackFile(name) !== null) return;

  for (const basePath of looseFileBasePaths) {
    const url = basePath + name;
    // Few maps have these files, and HTTP has no directory listing, so a
    // browser doesn't ask the web host for them (every miss is a 404): it
    // reads those in its storage only. Deno also reads them from disk.
    if (
      typeof Deno === "undefined" && !com_userfiles.has(url.toLowerCase())
    ) {
      continue;
    }
    if (await COM_PreloadLooseFile(name, url)) return;
  }
}

/**
 * Not in id's common.c. Mod_LoadLighting (Ironwail) reads maps/<name>.lit
 * synchronously when it loads maps/<name>.bsp, and lazily opened paks defer
 * .lit entries, so fetch it along with the map. A .lit is looked for loose only
 * when the map itself is not in a pak, so maps in paks cost no extra request.
 * Failures are ignored: the map then loads with its mono lighting.
 */
async function COM_EnsureLitFile(filename: string): Promise<void> {
  const search = filename.toLowerCase();
  if (!search.startsWith("maps/") || !search.endsWith(".bsp")) {
    return;
  }

  const litname = search.slice(0, -4) + ".lit";
  const found = COM_FindPackFile(litname);
  if (found === null && COM_FindPackFile(search) !== null) {
    return;
  }

  // Deno reads it from disk when Mod_LoadLighting asks, if it asks (not on
  // a dedicated server)
  if (
    found !== null && found.pack.reader != null &&
    found.pack.reader.readSync !== null
  ) {
    return;
  }

  await COM_EnsureOneFile(litname);
}

/** COM_EnsureFile for one file */
async function COM_EnsureOneFile(filename: string): Promise<boolean> {
  // Already available in pak or virtualFiles?
  if (COM_FindFile(filename) !== null) {
    return true;
  }

  // In a lazily opened pak but not fetched yet: fetch just that entry
  const found = COM_FindPackFile(filename.toLowerCase());
  if (found !== null) {
    const file = found.file;
    try {
      // one fetch per entry, however many callers wait for it
      let pending = pendingFetches.get(file);
      if (pending === undefined) {
        // a null reader (a pack loaded whole) throws, as before, and the
        // catch below reports it
        const reader = found.pack.reader;
        if (reader === null) throw new Error("not a lazily opened pak");
        pending = reader.read(file.filepos, file.filelen);
        pendingFetches.set(file, pending);
      }

      try {
        file.data = await pending;
      } finally {
        pendingFetches.delete(file);
      }

      return true;
    } catch (e) {
      Con_Printf(
        "Failed to fetch %s from %s: %s\n",
        file.name,
        found.pack.filename,
        COM_ErrorMessage(e),
      );
      return false;
    }
  }

  // Construct URL from each base path + filename
  for (const basePath of looseFileBasePaths) {
    if (await COM_PreloadLooseFile(filename, basePath + filename)) return true;
  }

  return false;
}

/**
 * Not in id's common.c. Adds data (a Uint8Array) as a loose file, found by
 * COM_FindFile after every pak: a demo the player imported or recorded.
 */
export function COM_AddVirtualFile(filename: string, data: Uint8Array): void {
  virtualFiles.set(filename.toLowerCase(), data);
}

/**
 * Fetches a loose file from URL/path and adds it to virtualFiles.
 * Used for custom maps not included in pak files.
 */
export async function COM_PreloadLooseFile(
  filename: string,
  url: string,
): Promise<boolean> {
  const data = await COM_ReadLooseFile(url);
  if (data === null) return false;
  virtualFiles.set(filename.toLowerCase(), data);
  return true;
}

// The bytes of the loose file at url, or null. In Deno, reads from the
// filesystem; in the browser, uses fetch().
async function COM_ReadLooseFile(url: string): Promise<Uint8Array | null> {
  try {
    // a loose file in the browser's storage (see COM_SetUserFiles) first
    const user = com_userfiles.get(url.toLowerCase());
    if (user !== undefined) {
      return new Uint8Array(await user.arrayBuffer());
    }
    if (typeof Deno !== "undefined") {
      return await Deno.readFile(url);
    }
    const response = await fetch(url);
    if (!response.ok) return null;
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Not in id's common.c, which opens loose files when they are asked for. Reads
 * the loose GAMEDIR_FILES of the game directory dir (ending in '/'), whose paks
 * are mounted under path_id; a name one of them holds is not looked for. HTTP
 * has no directory listing, so a browser asks for each name.
 *
 * Deviation: over HTTP the base directory (id1) is asked only for what the
 * player stored, not the web host, so a plain visit makes no request that is
 * bound to miss.
 */
async function COM_LoadGameDirFiles(
  dir: string,
  path_id: number,
  base: boolean,
): Promise<void> {
  await Promise.all(GAMEDIR_FILES.map(async (name) => {
    const packed = com_searchpaths.some((s) =>
      s.path_id === path_id && s.pack !== null &&
      s.pack.files.some((f) => f.name === name)
    );
    if (packed === true) return;

    const url = dir + name;
    if (
      base === true && typeof Deno === "undefined" &&
      !com_userfiles.has(url.toLowerCase())
    ) {
      return;
    }

    const data = await COM_ReadLooseFile(url);
    // a host that answers a missing file with a page (200, HTML) has none
    if (data === null || data[0] === 0x3c /* '<' */) return;

    gamedirFiles.set(name, { data: data, size: data.length, path_id });
    Sys_Printf("Loaded " + url + " (" + data.length + " bytes)\n");
  }));
}

/**
 * Not in id's common.c, which opens loose files when they are asked for. exec
 * (cmd.ts Cmd_Exec_f) reads its script synchronously, as cmd.c does, so the
 * loose *.cfg files directly in each loose base path (LibreQuake's
 * style_*.cfg, zoom90.cfg, dev.cfg) are loaded before the first exec: listed
 * from the browser's storage (COM_SetUserFiles; HTTP has no directory
 * listing), or from disk under Deno. A name found in an earlier base path wins,
 * as COM_FindFile searches the game directory before id1. Returns the number
 * loaded.
 */
export async function COM_PreloadLooseConfigs(): Promise<number> {
  let loaded = 0;
  for (const basePath of looseFileBasePaths) {
    for (const name of await COM_LooseConfigNames(basePath)) {
      if (virtualFiles.has(name.toLowerCase())) continue;
      if (await COM_PreloadLooseFile(name, basePath + name)) loaded++;
    }
  }
  return loaded;
}

// The names of the *.cfg files directly in basePath, as COM_PreloadLooseConfigs
async function COM_LooseConfigNames(basePath: string): Promise<string[]> {
  const names: string[] = [];
  const prefix = basePath.toLowerCase();
  for (const url of com_userfiles.keys()) {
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

/**
 * Preloads loose map files from the static/maps/ directory.
 * basePath is optional - used by Deno server to specify absolute path.
 */
export async function COM_PreloadMaps(
  mapList: string[],
  basePath?: string,
): Promise<number> {
  let loaded = 0;

  // Default base path, or use provided one (for Deno server)
  const base = basePath || "static/maps/";

  for (const mapName of mapList) {
    const filename = "maps/" + mapName + ".bsp";
    const url = base + mapName + ".bsp";

    if (await COM_PreloadLooseFile(filename, url)) {
      loaded++;
    }
  }

  if (loaded > 0) {
    Sys_Printf("Preloaded %d custom maps\n", loaded);
  }

  return loaded;
}

/**
 * Loads a file from the pack system.
 * Returns an ArrayBuffer of the file contents, or null if not found.
 */
export function COM_LoadFile(filename: string): ArrayBuffer | null {
  const result = COM_FindFile(filename);
  if (!result) return null;

  // Return a copy of the data as an ArrayBuffer
  const buf = new ArrayBuffer(result.size);
  const dest = new Uint8Array(buf);
  dest.set(result.data);
  return buf;
}

/** Convenience: load a file and return it as a string */
export function COM_LoadFileAsString(filename: string): string | null {
  const result = COM_FindFile(filename);
  if (!result) return null;

  let str = "";
  for (let i = 0; i < result.size; i++) {
    str += String.fromCharCode(result.data[i]);
  }

  return str;
}

// True when bytes (a Uint8Array) start with the 'PACK' magic
function isPack(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  return bytes[0] === 0x50 && bytes[1] === 0x41 && bytes[2] === 0x43 &&
    bytes[3] === 0x4B;
}

/**
 * Lazy paks (not in id's common.c, which reads entries from an open file
 * handle). A pak bigger than com_lazypaksize, such as the 2021 rerelease's
 * id1/pak0.pak (221 MB) or mg1/pak0.pak (497 MB), is not read whole: only its
 * header and directory are, and entries are read through a pak_reader_t:
 *
 * 	read( filepos, filelen )     Promise<Uint8Array>
 * 	readSync( filepos, filelen ) Uint8Array, or null when only async reads work
 *
 * Deno reads from disk with a seek, synchronously, so COM_FindFile works as
 * before. The browser uses HTTP Range requests: at load it fetches every entry
 * the engine reads synchronously (see COM_PakEntryIsDeferred), and the rest,
 * mainly maps, when COM_EnsureFile asks for them (the map, changelevel and load
 * commands and the client's world model already do). Smaller paks, including
 * the shareware and registered id1 paks, still load whole.
 */
export const COM_LAZY_PAK_SIZE = 64 * 1024 * 1024;
let com_lazypaksize = COM_LAZY_PAK_SIZE;

// Set by COM_FetchPak when it returned null because the file does not exist
// (rather than not being a pak), so COM_AddPakSequence tries the upper-case name
let com_fetchmissing = false;

// Coalesce eager entries closer together than this into one Range request
const RANGE_GAP = 256 * 1024;

// Files the engine reads only on demand (music/, read when a track plays;
// .lit coloured lighting and .ent
// entity files, fetched with their map by COM_EnsureFile; skybox .tga faces,
// fetched by Sky_LoadSkyBox;
// .md5mesh and .md5anim, fetched with their .mdl by mod_alias.ts
// Mod_LoadMD5Replacement) or never (editor and KEX assets; archive/ is the
// source and tools tree, about 97 MB, in the re-release ctf pak)
const DEFERRED_EXTENSIONS = [
  ".lit",
  ".map",
  ".ent",
  ".png",
  ".tga",
  ".jpg",
  ".md5mesh",
  ".md5anim",
  ".nav",
  ".fgd",
];
const DEFERRED_DIRS = ["music/", "tactile/", "vault/", "archive/"];

// The subdirectories of maps/ that hold maps to play (the 2021 rerelease's
// id1 pak, 23 MB of test and old maps), so their .bsp files are deferred as
// maps/*.bsp are
const DEFERRED_MAP_DIRS = ["maps/test/", "maps/vault/"];

/** Sets the size above which COM_FetchPak opens a pak lazily (tests use it). */
export function COM_SetLazyPakSize(size: number): void {
  com_lazypaksize = size;
}

/**
 * True when a lazily opened pak's entry is fetched only on demand through
 * COM_EnsureFile rather than at load: maps bigger than 32k (as in
 * COM_ListFiles); the mapper texture wads in gfx/, .lit and .ent files
 * (fetched with their map), and file types and directories the engine never
 * reads.
 *
 * QuakeC's precache_model loads a brush model synchronously, and only running
 * QuakeC tells which it will ask for, so no .bsp that may be a model is
 * deferred, whatever its size: the b_*.bsp item models (LibreQuake's are up to
 * 42k), and any in a subdirectory of maps/ (Arcane Dimensions'
 * maps/ad_brk/rock25.bsp is 87k) other than DEFERRED_MAP_DIRS. By its name, a
 * brush model over 32k directly in maps/ that isn't a b_*.bsp is taken for a
 * map, and precaching it from a lazily opened pak fails without readSync.
 */
export function COM_PakEntryIsDeferred(name: string, filelen: number): boolean {
  if (name.startsWith("maps/") && name.endsWith(".bsp")) {
    if (
      name.indexOf("/", "maps/".length) !== -1 &&
      !DEFERRED_MAP_DIRS.some((dir) => name.startsWith(dir))
    ) {
      return false;
    }
    return filelen > 32 * 1024 && name.startsWith("maps/b_") === false;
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

// pak_reader_t over a file on disk (Deno). Each read opens the file, so no
// handle stays open between reads.
function COM_FileReader(path: string): pak_sync_reader_t {
  const readSync = (pos: number, len: number): Uint8Array => {
    const out = new Uint8Array(len);
    const f = Deno.openSync(path, { read: true });
    try {
      f.seekSync(pos, Deno.SeekMode.Start);
      let off = 0;
      while (off < len) {
        const n = f.readSync(out.subarray(off));
        if (n === null || n === 0) throw new Error("unexpected end of " + path);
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
    readSync: readSync,
  };
}

// pak_reader_t over HTTP Range requests (browser)
function COM_RangeReader(url: string): pak_reader_t {
  const read = async (pos: number, len: number): Promise<Uint8Array> => {
    if (len === 0) return new Uint8Array(0);
    const response = await fetch(url, {
      headers: { Range: "bytes=" + pos + "-" + (pos + len - 1) },
    });
    if (response.status !== 206) {
      if (response.body !== null) await response.body.cancel();
      throw new Error(
        "HTTP " + response.status + " for a byte range of " + url,
      );
    }

    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== len) throw new Error("short byte range from " + url);
    return data;
  };

  return { read: read, readSync: null };
}

// pak_reader_t over a Blob: a pak the player copied into the browser's
// storage (see src/platform/browser/userdata.ts). Blob.slice reads only the
// bytes asked for.
function COM_BlobReader(blob: Blob): pak_reader_t {
  const read = async (pos: number, len: number): Promise<Uint8Array> => {
    if (len === 0) return new Uint8Array(0);
    const data = new Uint8Array(
      await blob.slice(pos, pos + len).arrayBuffer(),
    );
    if (data.length !== len) throw new Error("short read");
    return data;
  };

  return { read: read, readSync: null };
}

/**
 * Not in id's common.c. Opens a pak held in a Blob, such as a File: whole when
 * it is at most com_lazypaksize, else lazily, as COM_FetchPak does for a URL.
 * Returns a Promise of the pack_t, or null (with a message) when the Blob is
 * not a pak or can't be read.
 */
export async function COM_OpenBlobPak(
  blob: Blob,
  filename: string,
  onProgress?: com_progress_t,
): Promise<pack_t | null> {
  try {
    const reader = COM_BlobReader(blob);
    const header = await reader.read(0, Math.min(12, blob.size));
    if (!isPack(header)) {
      Con_Printf("%s is not a packfile\n", filename);
      return null;
    }

    if (blob.size > com_lazypaksize) {
      return await COM_OpenLazyPack(
        filename,
        filename,
        reader,
        header,
        onProgress,
      );
    }

    const buffer = await blob.arrayBuffer();
    if (onProgress) onProgress(1);
    return COM_LoadPackFile(filename, buffer);
  } catch (e) {
    Con_Printf(
      "Couldn't read %s: %s\n",
      filename,
      COM_ErrorMessage(e),
    );
    return null;
  }
}

// Paks the player copied into the browser's storage, by the lower-case URL
// COM_AddPakSequence would otherwise fetch (src/platform/browser/userdata.ts
// UD_MountPaks)
let com_userpaks = new Map<string, Blob>();

/**
 * Not in id's common.c. Sets the player's own paks (a Map from lower-case URL,
 * such as "static/pak1.pak", to Blob). COM_AddPakSequence opens each in place
 * of fetching its URL, so registered data never has to be on the server.
 */
export function COM_SetUserPaks(paks: Map<string, Blob>): void {
  com_userpaks = paks;
}

// Loose files in the browser's storage, by lower-case URL, as com_userpaks
let com_userfiles = new Map<string, Blob>();

/**
 * Not in id's common.c. Sets loose files kept in the browser's storage (a Map
 * from lower-case URL, such as "static/librequake/id1/maps/lqdm1.bsp", to
 * Blob). COM_PreloadLooseFile reads one in place of fetching its URL.
 */
export function COM_SetUserFiles(files: Map<string, Blob>): void {
  com_userfiles = files;
}

/**
 * Builds a pack_t from header (the pak's first 12 bytes) and the directory read
 * through reader. Without readSync, also fetches every entry that is not
 * deferred, coalescing neighbours into few requests.
 */
async function COM_OpenLazyPack(
  url: string,
  filename: string,
  reader: pak_reader_t,
  header: Uint8Array,
  onProgress?: com_progress_t,
): Promise<pack_t> {
  const view = new DataView(header.buffer, header.byteOffset, 12);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);

  const pack = COM_LoadPackDirectory(
    filename,
    await reader.read(dirofs, dirlen),
  );
  pack.reader = reader;

  if (reader.readSync !== null) {
    if (onProgress) onProgress(1);
    return pack;
  }

  const files: packfile_t[] = [];
  for (const f of pack.files) {
    if (COM_PakEntryIsDeferred(f.name, f.filelen)) continue;
    if (f.filelen === 0) f.data = new Uint8Array(0);
    else files.push(f);
  }

  files.sort((a, b) => a.filepos - b.filepos);

  let total = 0;
  for (const f of files) total += f.filelen;

  let done = 0;
  let requests = 0;
  for (let i = 0; i < files.length;) {
    // one group: files[ i .. j ), each starting within RANGE_GAP of the last's end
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
      f.data = chunk.subarray(f.filepos - start, f.filepos - start + f.filelen);
      done += f.filelen;
    }

    if (onProgress && total > 0) onProgress(done / total);
    i = j;
  }

  if (onProgress) onProgress(1);

  Sys_Printf(
    "Fetched %d of %d files from %s (%d bytes, %d requests)\n",
    files.length,
    pack.files.length,
    url,
    done,
    requests,
  );
  return pack;
}

/** Whether url is Icaro's base pak, relative or on another origin */
export function COM_IsBasePakURL(url: string): boolean {
  return url === PAK_BASE_URL || url.endsWith("/" + PAK_BASE_URL);
}

/**
 * Fetches a .pak file and returns a Promise<pack_t>. A local path is read in
 * Deno; an http(s) URL, or any URL in the browser, is fetched. A pak bigger
 * than com_lazypaksize opens lazily (see COM_OpenLazyPack). In the browser
 * that needs a server that honours Range requests: one that ignores them
 * (python3 -m http.server does) answers the first, 12-byte request with the
 * whole pak, which then loads whole as before.
 * Icaro's base pak is asked for whole at once: it is always small, and a
 * browser sends Accept-Encoding: identity with Range, so asking for its size
 * first would bring it uncompressed. If the launcher has fetched it already,
 * those bytes are used.
 * With optional set, a missing file (Deno NotFound, HTTP 404, or a body that
 * is not a PACK, such as a web host's index.html fallback) returns null
 * without a message, as COM_AddGameDirectory stops quietly at the first
 * missing pakN.pak.
 */
export async function COM_FetchPak(
  url: string,
  filename: string,
  onProgress?: com_progress_t,
  optional = false,
): Promise<pack_t | null> {
  com_fetchmissing = false;

  if (!optional) Sys_Printf("Fetching " + url + "...\n");

  if (typeof Deno !== "undefined" && !/^https?:/.test(url)) {
    // Load from filesystem in Deno
    try {
      const size = Deno.statSync(url).size;
      if (size > com_lazypaksize) {
        const reader = COM_FileReader(url);
        const header = reader.readSync(0, 12);
        if (!isPack(header)) {
          if (optional) return null;
          Sys_Error(url + " is not a packfile");
          return null;
        }

        return await COM_OpenLazyPack(
          url,
          filename,
          reader,
          header,
          onProgress,
        );
      }

      const data = await Deno.readFile(url);
      if (optional && !isPack(data)) return null;
      if (onProgress) onProgress(1);
      return COM_LoadPackFile(filename, data.buffer);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) com_fetchmissing = true;
      if (!(optional && e instanceof Deno.errors.NotFound)) {
        Con_Printf(
          "Failed to load " + url + ": " +
            COM_ErrorMessage(e) + "\n",
        );
      }
      return null;
    }
  }

  const prefetched = Pak_TakePrefetched(url, onProgress);
  if (prefetched !== null) {
    const bytes = await prefetched;
    // null: it failed, so ask again below
    if (bytes !== null) {
      Sys_Printf("Loaded " + url + " (" + bytes.byteLength + " bytes)\n");
      return COM_LoadPackFile(filename || url, bytes);
    }
  }

  // Browser: ask for the header only, to learn the pak's size; Icaro's base
  // pak is asked for whole (see above)
  let response = await fetch(
    url,
    COM_IsBasePakURL(url) ? undefined : { headers: { Range: "bytes=0-11" } },
  );
  if (!response.ok) {
    // 416: an empty file, which has no byte 0
    if (response.status === 404) com_fetchmissing = true;
    if (!(optional && (response.status === 404 || response.status === 416))) {
      Con_Printf("Failed to fetch " + url + ": " + response.statusText + "\n");
    }
    return null;
  }

  if (response.status === 206) {
    const header = new Uint8Array(await response.arrayBuffer());
    if (!isPack(header)) {
      if (optional) return null;
      Sys_Error(url + " is not a packfile");
      return null;
    }

    const range = /\/(\d+)\s*$/.exec(
      response.headers.get("content-range") || "",
    );
    const size = range !== null ? parseInt(range[1], 10) : 0;
    if (range === null) {
      Con_Printf(
        "No pak size in the Content-Range of %s (cross-origin servers must expose it); loading it whole\n",
        url,
      );
    }
    if (size > com_lazypaksize) {
      try {
        return await COM_OpenLazyPack(
          url,
          filename || url,
          COM_RangeReader(url),
          header,
          onProgress,
        );
      } catch (e) {
        Con_Printf(
          "Failed to fetch " + url + ": " +
            COM_ErrorMessage(e) + "\n",
        );
        return null;
      }
    }

    // a small pak loads whole, as before
    response = await fetch(url);
    if (!response.ok) {
      Con_Printf("Failed to fetch " + url + ": " + response.statusText + "\n");
      return null;
    }
  }

  // 200: the whole pak, either asked for or because Range was ignored
  const buffer = await Pak_ReadBody(response, onProgress);

  if (optional && !isPack(new Uint8Array(buffer))) return null;

  Sys_Printf("Loaded " + url + " (" + buffer.byteLength + " bytes)\n");

  return COM_LoadPackFile(filename || url, buffer);
}

/**
 * Loads pak0.pak, pak1.pak, ... from the directory of pak0Url and adds each
 * one, stopping at the first missing file, as common.c COM_AddGameDirectory
 * does. Later paks are searched first, so pak1 (registered) overrides pak0.
 * pak0 is required; the rest are optional. Returns the number of paks added.
 * A pak the player added through the Game data panel (COM_SetUserPaks) is
 * tried first, and the server's copy only if there is none or it does not
 * open. Each server name is tried in lower case, then upper case (PAK1.PAK as
 * copied from a Windows install), since web servers and most file systems
 * other than macOS's are case-sensitive. A URL that does not end in pak0.pak
 * (in either case) is loaded on its own. onProgress runs from 0 to 1 for each
 * pak in turn, since the total size is not known in advance.
 * Then it reads the directory's loose progs.dat and csprogs.dat
 * (COM_LoadGameDirFiles).
 */
export async function COM_AddPakSequence(
  pak0Url: string,
  onProgress?: com_progress_t,
): Promise<number> {
  const match = /^(.*?)pak0\.pak$/i.exec(pak0Url);
  if (match === null) {
    const pak = await COM_FetchPak(pak0Url, "pak0.pak", onProgress);
    if (pak === null) return 0;
    COM_AddPack(pak);
    return 1;
  }

  const dir = match[1];
  const path_id = ++com_last_path_id;
  const base = com_gamedirs.length === 0;
  com_gamedirs.push({ dir, path_id });
  let count = 0;
  for (let i = 0;; i++) {
    const name = "pak" + i + ".pak";
    // the player's own copy first (see COM_SetUserPaks); one that doesn't
    // open falls back to the server's, so a bad copy can't stop the game
    const user = com_userpaks.get((dir + name).toLowerCase());
    let pak = user !== undefined ?
      await COM_OpenBlobPak(user, name, onProgress) :
      null;
    if (pak === null) {
      pak = await COM_FetchPak(dir + name, name, onProgress, true);
    }
    if (pak === null && com_fetchmissing === true) {
      pak = await COM_FetchPak(
        dir + name.toUpperCase(),
        name,
        onProgress,
        i > 0,
      );
    } else if (pak === null && i === 0) {
      Sys_Error(dir + name + " is not a packfile");
    }
    if (pak === null) break;
    COM_AddPack(pak, path_id, dir + name);
    count++;
  }

  // a directory with no pak0.pak is no game directory here (the callers stop)
  if (count > 0) await COM_LoadGameDirFiles(dir, path_id, base);

  return count;
}

AUDIO_RegisterPort({ gameDirPakFile: COM_GameDirPakFile });

STORAGE_RegisterPort({
  comAddVirtualFile: COM_AddVirtualFile,
  comSetUserFiles: COM_SetUserFiles,
  comSetUserPaks: COM_SetUserPaks,
});
