// Origin: WinQuake/common.c; WinQuake/common.h
// The command-line and registration globals common.c defines and common.h
// extern's: argv, the mission-pack flags, com_modified, com_cmdline and the
// "registered" / "cmdline" cvars. In C each is a plain global; here they are
// the fields of one object com_args.ts and common.ts own, under the C names, so
// the code still reads against the reference. COM_InitArgv (com_args.ts) writes
// the argv fields and the mission-pack flags; COM_Init and
// COM_CheckRegistered (common.ts) the cvars and static_registered; pak.ts
// com_modified.
//
// This module imports only types, so any module can import it without changing
// which modules load, or in which order. The object is plain data, every field
// initialised here in a fixed order and none behind an accessor: the menus
// read the mission-pack flags every frame.

import type { cvar_t } from "./cvar.ts";

export interface com_args_state_t {
  com_argc: number;
  /** the program's name first, as in C */
  com_argv: readonly string[];
  /** neither -rogue nor -hipnotic (or -quoth) */
  standard_quake: boolean;
  /** -rogue, or -game rogue */
  rogue: boolean;
  /** -hipnotic, -quoth, or -game hipnotic / quoth */
  hipnotic: boolean;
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
  standard_quake: true,
  rogue: false,
  hipnotic: false,
  com_modified: false,
  com_cmdline: "",
  registered: null,
  cmdline: null,
  static_registered: 1,
};
