// Origin: Icaro; WinQuake/host_cmd.c; Ironwail Quake/progs.h
// The names saved games are stored under, shared by server/commands/save.ts, which writes
// them, and the platform code that exports, imports and autosaves them.
//
// Deviation: the references write a save into com_gamedir. Storage has no
// directories, so the key names the save's: the game directory, and the
// ?base= content it is over, when that isn't id's data. Icaro's base,
// LibreQuake and the rerelease have their own progs and maps, which another's
// save doesn't fit.
//
// A save directory is "id1" or <game> for id's data, <base> or <base>/<game>
// over another base (icaro, icaro/npc). Its key, named as the base's config
// is (host/startup.ts hostStorePrefix):
// - id1: quake_save_<slot>; <game>: quake_save:<game>:<slot>
// - <base>: <base>_save_<slot>; <base>/<game>: <base>_save:<game>:<slot>
// A slot name may hold ":" (and "/", autosave/<map>), a directory name never
// does, so the character after "_save" says which form a key is: "_" is the
// bottom directory's slot, ":" a game directory's. No base is named quake
// and no base's name has an underscore, so no base's key is another's, and
// none is a <base>_config, <base>_files_ or <base>_cvar_ key. Each base's
// name is reserved (COM_RESERVED_GAMEDIRS), so no mod's key is a base's; a
// new base must be added there too (tests/platform/save_names_test.ts).

import { COM_RESERVED_GAMEDIRS } from "./sys.ts";

// id's data's: quake_save_ and quake_save:, as quake_config is id's
const ID_BASE = "quake";
// the bottom directory's slots, and a game directory's, after <base>_save
const SLOT_MARK = "_";
const DIR_MARK = ":";
// <base>_save_ or <base>_save:, the base's name without an underscore
const SAVE_KEY = /^([a-z0-9]+)_save([_:])/;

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

/**
 * The save directory of game over the base base ("" for id's data): game,
 * or over another base the base, or base/game when game isn't id1
 */
export function saveDirOver(base: string, game: string): string {
  if (base === "") return game;
  return game === "id1" ? base : base + "/" + game;
}

/** The save directory of game over the running base */
export function saveDirOf(game: string): string {
  return saveDirOver(content, game);
}

/** The running game's save directory, "id1" for id's data with no mod */
export function saveDir(): string {
  return runningDir;
}

/**
 * Whether a save directory with no "/" is a base's own (icaro), not one of
 * id's data's: a base's name is reserved (COM_RESERVED_GAMEDIRS), so no game
 * directory has it. Any other name is a game directory's, even one
 * comGameDirIsValid refuses (a headless -game path's).
 */
function saveDirIsBase(dir: string): boolean {
  return dir !== "id1" && COM_RESERVED_GAMEDIRS.includes(dir);
}

/** The settings key of the save slot in the directory dir */
export function saveKey(slot: string, dir: string = runningDir): string {
  const slash = dir.indexOf("/");
  if (slash !== -1) {
    return dir.slice(0, slash) + "_save" + DIR_MARK + dir.slice(slash + 1) +
      DIR_MARK + slot;
  }
  if (dir === "id1") return ID_BASE + "_save" + SLOT_MARK + slot;
  if (saveDirIsBase(dir)) return dir + "_save" + SLOT_MARK + slot;
  return ID_BASE + "_save" + DIR_MARK + dir + DIR_MARK + slot;
}

/**
 * The directory and slot a settings key holds, or null if it isn't a save's:
 * only a key that saveKey gives for them (not quake_save:id1:<slot>)
 */
export function saveKeyParts(
  key: string,
): { dir: string; slot: string } | null {
  const m = SAVE_KEY.exec(key);
  if (m === null) return null;
  const base = m[1] === ID_BASE ? "" : m[1];
  const rest = key.slice(m[0].length);
  let parts: { dir: string; slot: string };
  if (m[2] === SLOT_MARK) {
    parts = { dir: base === "" ? "id1" : base, slot: rest };
  } else {
    const colon = rest.indexOf(DIR_MARK);
    if (colon <= 0) return null;
    const game = rest.slice(0, colon);
    parts = { dir: saveDirOver(base, game), slot: rest.slice(colon + 1) };
  }
  return saveKey(parts.slot, parts.dir) === key ? parts : null;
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
