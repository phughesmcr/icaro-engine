// Origin: Icaro; WinQuake/host_cmd.c
// The names saved games are stored under, shared by host_cmd.ts, which writes
// them, and the platform code that exports, imports and autosaves them.

/** The localStorage key prefix of a save slot (a server Worker's too) */
export const SAVE_STORAGE_PREFIX = "quake_save_";

/** @see WinQuake/host_cmd.c SAVEGAME_VERSION */
export const SAVEGAME_VERSION = 5;

/** The save slot autosave.ts writes and offers to load */
export const AUTOSAVE_SLOT = "autosave";
