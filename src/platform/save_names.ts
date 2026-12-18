// Origin: Icaro; WinQuake/host_cmd.c; Ironwail Quake/progs.h
// The names saved games are stored under, shared by server/commands/save.ts, which writes
// them, and the platform code that exports, imports and autosaves them.
//
// Deviation: the references write a save into com_gamedir. Storage has no
// directories, so the key names the save's: the game directory, and the
// ?base= content it is over, when that isn't id's data. Icaro's base,
// LibreQuake and the rerelease have their own progs and maps, which another's
// save doesn't fit.

// id1's, as quake_config is; no other directory's key starts with it
const ID1_PREFIX = "quake_save_";
// another directory's: prefix + directory + ":" + slot. Neither a base nor a
// game directory has a ":" in its name, so no slot name can be read as one
const DIR_PREFIX = "quake_save:";

let content = ""; // the base's, "" for id's data
let gameDir = "id1";
let runningDir = "id1";

/** Sets the content base by its directory (urlCfgBaseDirs), before hostInit */
export function saveSetContent(basedir: string): void {
  content = basedir.startsWith("static/") ?
    basedir.slice("static/".length) :
    "";
  runningDir = saveDirOver(content, gameDir);
}

/** Sets the running game directory, null for none (hostInit) */
export function saveSetGameDir(name: string | null): void {
  gameDir = name ?? "id1";
  runningDir = saveDirOver(content, gameDir);
}

/** The running ?base= content's name (saveSetContent), "" for id's data */
export function saveBase(): string {
  return content;
}

/** The save directory of game over the base base, "" for id's data */
export function saveDirOver(base: string, game: string): string {
  return base === "" ? game : base + "/" + game;
}

/** The save directory of game over the running base */
export function saveDirOf(game: string): string {
  return saveDirOver(content, game);
}

/** The running game's save directory, "id1" for id's data with no mod */
export function saveDir(): string {
  return runningDir;
}

/** The settings key of the save slot in the directory dir */
export function saveKey(slot: string, dir: string = runningDir): string {
  return dir === "id1" ? ID1_PREFIX + slot : DIR_PREFIX + dir + ":" + slot;
}

/** The directory and slot a settings key holds, or null if it isn't a save's */
export function saveKeyParts(
  key: string,
): { dir: string; slot: string } | null {
  if (key.startsWith(ID1_PREFIX)) {
    return { dir: "id1", slot: key.slice(ID1_PREFIX.length) };
  }
  if (key.startsWith(DIR_PREFIX)) {
    const colon = key.indexOf(":", DIR_PREFIX.length);
    if (colon === -1) return null;
    return {
      dir: key.slice(DIR_PREFIX.length, colon),
      slot: key.slice(colon + 1),
    };
  }
  return null;
}

/** @see WinQuake/host_cmd.c SAVEGAME_VERSION */
export const SAVEGAME_VERSION = 5;

/**
 * The 2021 rerelease's save version: a version 5 save with the game
 * directory on the line after the version. Loaded, never written.
 * @see Ironwail Quake/progs.h SAVEGAME_VERSION_KEX
 */
export const SAVEGAME_VERSION_KEX = 6;

/** The save slot autosave.ts writes and offers to load */
export const AUTOSAVE_SLOT = "autosave";

/**
 * The folder of the periodic autosaves, one per map
 * @see Ironwail Quake/host.c Host_CheckAutosave
 */
export const AUTOSAVE_DIR = "autosave/";
