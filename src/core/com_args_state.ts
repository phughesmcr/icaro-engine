// Origin: WinQuake/common.c; WinQuake/common.h
// The command-line and registration globals common.c defines and common.h
// extern's: argv, com_modified, com_cmdline and the
// "registered" / "cmdline" cvars. In C each is a plain global; here they are
// the fields of one object com_args.ts and common.ts own, under the C names, so
// the code still reads against the reference. COM_InitArgv (com_args.ts) writes
// the argv fields and mission_pack; COM_SetContent content; COM_Init and
// COM_CheckRegistered (common.ts) the cvars and static_registered; pak.ts
// com_modified.
//
// This module imports only types, so any module can import it without changing
// which modules load, or in which order. The object is plain data, every field
// initialised here in a fixed order and none behind an accessor: the server and
// the client read mission_pack every frame. C's rogue, hipnotic and
// standard_quake are Quake's (src/games/quake/content.ts).

import type { cvar_t } from "./console/cvar.ts";
import type { GameContent } from "./game_module.ts";

export interface com_args_state_t {
  com_argc: number;
  /** the program's name first, as in C */
  com_argv: readonly string[];
  /** the entry point's content, or null without any (COM_SetContent) */
  content: GameContent | null;
  /** one of the content's mission packs is on (C: !standard_quake) */
  mission_pack: boolean;
  /** set by COM_LoadPackFile when a pak's directory isn't id's pak0 */
  com_modified: boolean;
  /** argv joined with spaces, at most CMDLINE_LENGTH - 1 characters */
  com_cmdline: string;
  /** cvar_t "registered", created by COM_Init */
  registered: cvar_t | null;
  /** cvar_t "cmdline", created by COM_Init */
  cmdline: cvar_t | null;
  /** only for startup check, then set (COM_CheckRegistered) */
  static_registered: number;
}

/** The command-line state (WinQuake common.c globals). */
export const com_args_state: com_args_state_t = {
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
