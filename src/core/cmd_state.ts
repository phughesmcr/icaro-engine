// Origin: WinQuake/cmd.c; WinQuake/cmd.h
// The command globals cmd.c defines and cmd.h extern's, and the two linked
// list heads console tab completion walks. In C each is a plain global; here
// they are the fields of one object cmd.ts owns, under the C names, so the
// code still reads against the reference.
//
// This module imports nothing, so cmd.ts, cmd_args.ts, cvar.ts, console.ts
// and the game modules can all import it without changing which modules
// load, or in which order. The object is plain data, every field initialised
// here in a fixed order and none behind an accessor, except one call slot
// (Cmd_AddCommand) that Cmd_Init fills.

/** cmd.c cmd_function_t: a registered console command */
export interface cmd_function_t {
  name: string;
  fn: (() => void) | null;
  /** web-only trust flags (platform/trust.ts SERVER_OK, CLIENT_OK) */
  flags: number;
  next: cmd_function_t | null;
}

/** cmd.c cmdalias_t: an alias made by the "alias" command */
export interface cmdalias_t {
  name: string;
  value: string;
  next: cmdalias_t | null;
}

export interface cmd_state_t {
  /** the aliases, newest first */
  cmd_alias: cmdalias_t | null;
  /**
   * where the running command came from: src_client (0) or src_command (1),
   * from cmd.ts
   */
  cmd_source: number;
  /** the registered commands, newest first */
  cmd_functions: cmd_function_t | null;
  /**
   * Web-only: set while a command from Cbuf_AddServerText runs (cmd.ts);
   * Cmd_FromServer (cmd_args.ts) returns it
   */
  cmd_server_text: boolean;
  /**
   * Web-only: where the running command's text came from: the file exec read
   * it from, or "console" (cmd.ts); Cmd_TextSource (cmd_args.ts) returns it
   */
  cmd_text_source: string;
  /**
   * cmd.c Cmd_AddCommand, for cvar.c's Cvar_Init (cvar.ts doesn't import
   * cmd.ts, which imports it); set by Cmd_Init before it calls Cvar_Init
   */
  Cmd_AddCommand: (
    cmd_name: string,
    fn: (() => void) | null,
    flags?: number,
  ) => void;
}

function Cmd_NotInitialised(): void {
  throw new Error("Cmd_AddCommand: Cmd_Init has not run");
}

/** The command state (WinQuake cmd.h / cmd.c globals). */
export const cmd_state: cmd_state_t = {
  cmd_alias: null,
  cmd_source: 1, // src_command (cmd.ts); a literal, so nothing is imported
  cmd_functions: null,
  cmd_server_text: false,
  cmd_text_source: "console",
  Cmd_AddCommand: Cmd_NotInitialised,
};
