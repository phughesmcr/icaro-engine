/**
 * Command-line and registration state defined by `common.c` / `common.h`:
 * `comArgc`, `comArgv`, `comModified`, `comCmdLine`, `missionPack`,
 * `staticRegistered`, and the `"registered"` / `"cmdline"` cvars.
 *
 * Imports only types so any module can import it without altering module load
 * order. Quake-specific pack flags (`rogue`, `hipnotic`, `standard_quake`) live
 * in `src/games/quake/content.ts`.
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

import type { Cvar } from "../console/cvar_registry.ts";
import type { GameContent } from "../game/game_module.ts";

/** Command-line and registration globals (WinQuake `common.c` / `common.h`). */
export interface ComArgsState {
  /**
   * Number of entries in `comArgv`.
   * @see WinQuake/common.c com_argc
   */
  comArgc: number;
  /**
   * Command-line arguments with the program name first, as in C.
   * @see WinQuake/common.c com_argv
   */
  comArgv: readonly string[];
  /** Active entry point's game content metadata, or null without any (`comSetContent`). */
  content: GameContent | null;
  /** True when one of the content's mission packs is active (C: `!standard_quake`). */
  missionPack: boolean;
  /**
   * Set by `COM_LoadPackFile` when a pak's directory is not id's `pak0`.
   * @see WinQuake/common.c com_modified
   */
  comModified: boolean;
  /**
   * `comArgv` joined with spaces, truncated to `CMDLINE_LENGTH - 1` characters.
   * @see WinQuake/common.c com_cmdline
   */
  comCmdLine: string;
  /** `"registered"` cvar, created by `comInit`. */
  registered: Cvar | null;
  /** `"cmdline"` cvar, created by `comInit`. */
  cmdline: Cvar | null;
  /**
   * Startup registration flag set by `comCheckRegistered`.
   * @see WinQuake/common.c static_registered
   */
  staticRegistered: number;
}

/** Creates a fresh, default-initialised `ComArgsState` instance. */
export function createComArgsState(): ComArgsState {
  return {
    comArgc: 0,
    comArgv: [],
    content: null,
    missionPack: false,
    comModified: false,
    comCmdLine: "",
    registered: null,
    cmdline: null,
    staticRegistered: 1,
  };
}

/** The command-line state (WinQuake `common.c` globals). */
export const comArgsState: ComArgsState = createComArgsState();
