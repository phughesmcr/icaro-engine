// The command globals cmd.c defines and cmd.h extern's, and the two linked
// list heads console tab completion walks. In C each is a plain global; here
// they are the fields of one object cmd.js owns, under the C names, so the
// code still reads against the reference.
//
// This module imports nothing, so cvar.js and cmd.js (which import each
// other), console.js and the game modules can all import it without joining
// that cycle or changing which modules load, or in which order. The object is
// plain data, every field initialised here in a fixed order and none behind
// an accessor.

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
   * from cmd.js
   */
  cmd_source: number;
  /** the registered commands, newest first */
  cmd_functions: cmd_function_t | null;
}

/** The command state (WinQuake cmd.h / cmd.c globals). */
export const cmd_state: cmd_state_t = {
  cmd_alias: null,
  cmd_source: 1, // src_command (cmd.js); a literal, so nothing is imported
  cmd_functions: null,
};
