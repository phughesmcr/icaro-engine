/**
 * Command-line and registration state defined by `common.c` / `common.h`:
 * `com_argc`, `com_argv`, `com_modified`, `com_cmdline`, `mission_pack`,
 * `static_registered`, and the `"registered"` / `"cmdline"` cvars.
 *
 * Imports only types so any module can import it without altering module load
 * order. Quake-specific pack flags (`rogue`, `hipnotic`, `standard_quake`) live
 * in `src/games/quake/content.ts`.
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

import type {
  cvar_completion_t,
  cvar_t,
  CvarSource,
  TrustFlags,
} from "../console/cvar.ts";
import type { GameContent } from "../game_module.ts";

export type { cvar_completion_t, cvar_t, CvarSource, GameContent, TrustFlags };

/** Command-line and registration globals (WinQuake `common.c` / `common.h`). */
export interface com_args_state_t {
  /** Number of entries in `com_argv`. */
  com_argc: number;
  /** Command-line arguments with the program name first, as in C. */
  com_argv: readonly string[];
  /** Active entry point's game content metadata, or null without any (`COM_SetContent`). */
  content: GameContent | null;
  /** True when one of the content's mission packs is active (C: `!standard_quake`). */
  mission_pack: boolean;
  /** Set by `COM_LoadPackFile` when a pak's directory is not id's `pak0`. */
  com_modified: boolean;
  /** `com_argv` joined with spaces, truncated to `CMDLINE_LENGTH - 1` characters. */
  com_cmdline: string;
  /** `"registered"` cvar, created by `COM_Init`. */
  registered: cvar_t | null;
  /** `"cmdline"` cvar, created by `COM_Init`. */
  cmdline: cvar_t | null;
  /** Startup registration flag set by `COM_CheckRegistered`. */
  static_registered: number;
}

/** Creates a fresh, default-initialised `com_args_state_t` instance. */
export function createComArgsState(): com_args_state_t {
  return {
    com_argc: 0,
    com_argv: [],
    content: null,
    mission_pack: false,
    com_modified: false,
    com_cmdline: "",
    registered: null,
    cmdline: null,
    static_registered: 1,
  };
}

/** The command-line state (WinQuake `common.c` globals). */
export const com_args_state: com_args_state_t = createComArgsState();
