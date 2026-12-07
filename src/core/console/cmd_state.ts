/**
 * Shared command state (`cmd_state`), command/alias tables, and core command
 * types defined by `cmd.c` / `cmd.h`, collected onto one object under their C
 * names. Imports only types so `cmd.ts`, `cmd_args.ts`, `cvar.ts`, `console.ts`,
 * and game modules can import it without altering module load order or creating
 * import cycles.
 *
 * Origin: WinQuake/cmd.c; WinQuake/cmd.h
 *
 * @module
 */

import type { TrustFlags } from "../../platform/trust.ts";

export type { TrustFlags };

/** Command came in over a net connection as a `clc_stringcmd` (WinQuake `cmd.h`). */
export const src_client = 0 as const;

/** Command originated from the local command buffer (WinQuake `cmd.h`). */
export const src_command = 1 as const;

/** Origin of an executed command line (WinQuake `cmd.h` `cmd_source_t`). */
export type cmd_source_t = typeof src_client | typeof src_command;

/** Registered console command handler (WinQuake `cmd.h` `xcommand_t`). */
export type xcommand_t = () => void;

/** Signature of `Cmd_AddCommand`, passed into `Cvar_Init` to avoid an import cycle. */
export type cmd_add_command_t = (
  cmd_name: string,
  fn: xcommand_t | null,
  flags?: TrustFlags,
) => void;

/** Registered console command entry (WinQuake `cmd.c` `cmd_function_t`). */
export interface cmd_function_t {
  /** Registered command name. */
  name: string;
  /** Handler invoked when the command runs, or null for marker-only commands. */
  fn: xcommand_t | null;
  /** Web-only trust flags (`platform/trust.ts`: `SERVER_OK`, `CLIENT_OK`). */
  flags: TrustFlags;
}

/** Command alias created by the `alias` command (WinQuake `cmd.c` `cmdalias_t`). */
export interface cmdalias_t {
  /** Alias name. */
  name: string;
  /** Command text expanded when the alias runs. */
  value: string;
}

/** Explicit execution context threaded through `Cmd_ExecuteString` and `Cvar_Command`. */
export interface CmdExecutionContext {
  /** Whether the line came from a remote client (`src_client`) or local buffer (`src_command`). */
  readonly source: cmd_source_t;
  /** File name or origin label recorded on cvar changes (`"console"`, `"default.cfg"`, etc.). */
  readonly textSource: string;
  /** Web-only: true when the line came from remote `svc_stufftext` or untrusted CSQC. */
  readonly fromServer: boolean;
  /** Web-only: true when the line came from an untrusted CSQC `localcmd` (may run `cmd`). */
  readonly csqcUntrusted: boolean;
}

/** Shared command and alias tables plus current execution source (WinQuake `cmd.h` / `cmd.c`). */
export interface cmd_state_t {
  /** Aliases keyed by exact name (insertion order is oldest first). */
  cmd_alias: Map<string, cmdalias_t>;
  /** Where the running command came from: `src_client` (0) or `src_command` (1). */
  cmd_source: cmd_source_t;
  /** Registered commands keyed by exact name (insertion order is oldest first). */
  cmd_functions: Map<string, cmd_function_t>;
  /**
   * Web-only: true while a command from `Cbuf_AddServerText` runs (`cmd.ts`);
   * `Cmd_FromServer` (`cmd_args.ts`) reads it.
   */
  cmd_server_text: boolean;
  /**
   * Web-only: origin of the running command's text (the `exec` file name or `"console"`).
   * `Cmd_TextSource` (`cmd_args.ts`) reads it.
   */
  cmd_text_source: string;
}

/** Creates a fresh, empty `cmd_state_t` instance for isolated console systems. */
export function createCmdState(): cmd_state_t {
  return {
    cmd_alias: new Map(),
    cmd_source: src_command,
    cmd_functions: new Map(),
    cmd_server_text: false,
    cmd_text_source: "console",
  };
}

/** The command state (WinQuake cmd.h / cmd.c globals). */
export const cmd_state: cmd_state_t = createCmdState();
