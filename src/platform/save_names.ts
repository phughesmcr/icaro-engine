// Origin: Icaro; WinQuake/host_cmd.c; Ironwail Quake/progs.h
// The names saved games are stored under, shared by server/commands/save.ts, which writes
// them, and the platform code that exports, imports and autosaves them.

/** The localStorage key prefix of a save slot (a server Worker's too) */
export const SAVE_STORAGE_PREFIX = "quake_save_";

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
