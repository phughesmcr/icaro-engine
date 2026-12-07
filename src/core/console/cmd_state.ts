// Origin: WinQuake/cmd.c; WinQuake/cmd.h
// The command globals cmd.c defines and cmd.h extern's, and the command and
// alias tables console tab completion and dev tools inspect. In C each is a
// plain global; here they are the fields of one object cmd.ts owns, under the
// C names, so the code still reads against the reference.
//
// This module imports only types, so cmd.ts, cmd_args.ts, cvar.ts, console.ts
// and the game modules can all import it without changing which modules
// load, or in which order.

import type { TrustFlags } from "../../platform/trust.ts";

// Command source types (WinQuake cmd.h cmd_source_t)
export const src_client = 0 as const; // came in over a net connection as a clc_stringcmd
export const src_command = 1 as const; // from the command buffer
export type cmd_source_t = typeof src_client | typeof src_command;

/** cmd.h xcommand_t: a registered console command handler */
export type xcommand_t = () => void;

/** Signature of Cmd_AddCommand, passed into Cvar_Init to avoid an import cycle */
export type cmd_add_command_t = (
  cmd_name: string,
  fn: xcommand_t | null,
  flags?: TrustFlags,
) => void;

/** cmd.c cmd_function_t: a registered console command */
export interface cmd_function_t {
  name: string;
  fn: xcommand_t | null;
  /** web-only trust flags (platform/trust.ts SERVER_OK, CLIENT_OK) */
  flags: TrustFlags;
}

/** cmd.c cmdalias_t: an alias made by the "alias" command */
export interface cmdalias_t {
  name: string;
  value: string;
}

/** Explicit execution context threaded through `Cmd_ExecuteString` and `Cvar_Command`. */
export interface CmdExecutionContext {
  readonly source: cmd_source_t;
  readonly textSource: string;
  readonly fromServer: boolean;
  readonly csqcUntrusted: boolean;
}

export interface cmd_state_t {
  /** the aliases, keyed by exact name (insertion order = oldest first) */
  cmd_alias: Map<string, cmdalias_t>;
  /**
   * where the running command came from: src_client (0) or src_command (1)
   */
  cmd_source: cmd_source_t;
  /** the registered commands, keyed by exact name (insertion order = oldest first) */
  cmd_functions: Map<string, cmd_function_t>;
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
}

/** The command state (WinQuake cmd.h / cmd.c globals). */
export const cmd_state: cmd_state_t = {
  cmd_alias: new Map(),
  cmd_source: src_command,
  cmd_functions: new Map(),
  cmd_server_text: false,
  cmd_text_source: "console",
};
