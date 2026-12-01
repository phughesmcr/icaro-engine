// Not in C. What a game supplies to the engine: docs/engine-interfaces.md 2.7,
// as amended by docs/architecture-plan.md "Phase 4, decided 2026-12-01".
// The entry points (main.js, server/game_server.js, server/headless_host.js)
// pass the game's module to the host, which hands each part to the engine
// code that uses it. Core never imports a game; src/games/quake/game.js is
// Quake's module.
//
// Phase 4A has the server half. The client half (createClient, GameClient)
// is step 4B's.

import type { cvar_t } from "./cvar.js";

/**
 * The game's part of the QuakeC VM profile (pr_profile in progs.js, G3): the
 * header CRC, builtins and extensions. The rest is the engine's: the field
 * layout (entvars_t and globalvars_t, the QuakeC ABI every Quake mod shares,
 * which progdefs.js registers until it moves to core) and the server calls
 * pr_edict.js and sv_move.ts make through server_context.ts. Differs from the
 * 2.7 sketch, as the Phase 4 decisions say.
 */
export interface ProgsProfile {
  /** progdefs.h PROGHEADER_CRC: the header CRC a progs.dat must carry */
  readonly headerCrc: number;
  /** pr_cmds.c: installs the builtin table (PR_Init) */
  initBuiltins(): void;
  /** Per-progs builtin setup after a progs.dat loads (PR_LoadProgs) */
  initProgsBuiltins(): void;
  /** pr_checkextension, registered by PR_Init when not null */
  readonly checkextensionCvar: cvar_t | null;
}

/** Lobby room options (room_rules.js); only the ones given are applied. */
export interface RoomOptions {
  coop?: number;
  teamplay?: number;
  skill?: number;
  fraglimit?: number;
  timelimit?: number;
}

/** The rules a multiplayer room applies before its map spawns. */
export interface RoomRules {
  /** Room_ApplyGameOptions */
  applyGameOptions(options: RoomOptions): void;
  /** Room_ExitRuleValues */
  exitRuleValues(options: RoomOptions): { noexit: number; samelevel: number };
  /** Room_ApplyExitRules */
  applyExitRules(options: RoomOptions): void;
}

/** Everything a game supplies to the engine's server and host. */
export interface GameModule {
  /** "quake" */
  readonly name: string;
  /** The game's QuakeC profile, given to PR_Init */
  readonly progs: ProgsProfile;
  /** default.cfg text for a pak that has none (cmd.js Cmd_Exec_f) */
  readonly defaultCfg: string | null;
  /** Lobby room rules, or null for a game without rooms */
  readonly roomRules: RoomRules | null;
  /**
   * Registers the game's console commands (Quake's give), called by
   * Host_InitCommands where the C registered them. Not in the 2.7 sketch.
   */
  initCommands(): void;
}
