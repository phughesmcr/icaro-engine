/**
 * Shared command state (`cmdState`), command/alias tables, and core command
 * types defined by `cmd.c` / `cmd.h`, collected onto one object with the
 * command line, the command buffer and the execution context. Imports only
 * types and the leaf modules `cbuf.ts` and `cmd_args.ts`, so `cmd.ts`, `cvar.ts`,
 * `console.ts`, and game modules can import it without altering module load
 * order or creating import cycles.
 *
 * Origin: WinQuake/cmd.c; WinQuake/cmd.h; Quakespasm-Spiked Quake/cmd.h
 *
 * @module
 */

import type { TrustFlags } from "../platform/trust.ts";
import type { Client } from "../server/state.ts";
import { CommandBuffer } from "./cbuf.ts";
import { CommandLine } from "./cmd_args.ts";

/**
 * Command came in over a net connection as a `clc_stringcmd` (WinQuake `cmd.h`).
 * @see WinQuake/cmd.h src_client
 */
export const srcClient = 0 as const;

/**
 * Command originated from the local command buffer (WinQuake `cmd.h`).
 * @see WinQuake/cmd.h src_command
 */
export const srcCommand = 1 as const;

/**
 * Origin of an executed command line (WinQuake `cmd.h`).
 * @see WinQuake/cmd.h cmd_source_t
 */
export type CmdSource = typeof srcClient | typeof srcCommand;

/**
 * Registered console command handler (WinQuake `cmd.h`). Handlers that need
 * to know where the command came from, or whose it is, read it from the
 * context, which stands in for C's `cmd_source` and `host_client` globals. A
 * handler must not keep the context past its call: it is reused.
 * @see WinQuake/cmd.h xcommand_t
 */
export type XCommand = (ctx: CmdExecutionContext) => void;

/** Signature of `cmdAddCommand`, passed to `CvarRegistry.registerCommands` to avoid an import cycle. */
export type CmdAddCommand = (
  cmdName: string,
  fn: XCommand | null,
  flags?: TrustFlags,
) => void;

/**
 * Registered console command entry (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c cmd_function_t
 */
export interface CmdFunction {
  /** Registered command name. */
  name: string;
  /** Handler invoked when the command runs, or null for marker-only commands. */
  fn: XCommand | null;
  /** Web-only trust flags (`platform/trust.ts`: `SERVER_OK`, `CLIENT_OK`). */
  flags: TrustFlags;
  /**
   * The client program's CSQC_ConsoleCommand is offered the line first, then
   * `fn` runs unless it took it. A null `fn` is a command only a program can
   * answer. Not for a line a client sent.
   * @see Quakespasm-Spiked Quake/cmd.h cmd_function_t.qcinterceptable
   */
  qcInterceptable: boolean;
}

/**
 * Command alias created by the `alias` command (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c cmdalias_t
 */
export interface CmdAlias {
  /** Alias name. */
  name: string;
  /** Command text expanded when the alias runs. */
  value: string;
}

/** Explicit execution context threaded through `cmdExecuteString` and `cvarCommand`. */
export interface CmdExecutionContext {
  /**
   * Whether the line came from a remote client (`srcClient`) or local buffer
   * (`srcCommand`).
   * @see WinQuake/cmd.c cmd_source
   */
  readonly source: CmdSource;
  /**
   * The client whose command this is, set when `source` is `srcClient` (the
   * server's `svExecuteUserCommand`) and null for the console and the
   * command buffer. A command a client's command runs (an alias, `exec`) has
   * none.
   * @see WinQuake/host.c host_client
   */
  readonly client: Client | null;
  /** File name or origin label recorded on cvar changes (`"console"`, `"default.cfg"`, etc.). */
  readonly textSource: string;
  /** Web-only: true when the line came from remote `svc_stufftext` or untrusted CSQC. */
  readonly fromServer: boolean;
  /** Web-only: true when the line came from an untrusted CSQC `localcmd` (may run `cmd`). */
  readonly csqcUntrusted: boolean;
}

/** Rewrites script text loaded by `exec`; `text` is the file's contents, or null when missing. */
export type CmdExecFilter = (
  name: string,
  text: string | null,
) => string | null;

/** Mutable internal mirror of `CmdExecutionContext` reused as scratch state. */
export interface MutableCmdExecutionContext {
  source: CmdSource;
  client: Client | null;
  textSource: string;
  fromServer: boolean;
  csqcUntrusted: boolean;
}

/** Shared command and alias tables plus web-only execution state (WinQuake `cmd.h` / `cmd.c`). */
export interface CmdState {
  /**
   * Aliases keyed by exact name (insertion order is oldest first).
   * @see WinQuake/cmd.c cmd_alias
   */
  cmdAlias: Map<string, CmdAlias>;
  /**
   * Registered commands keyed by exact name (insertion order is oldest first).
   * @see WinQuake/cmd.c cmd_functions
   */
  cmdFunctions: Map<string, CmdFunction>;
  /** Active tokenized command line (`cmdArgc`, `cmdArgv`, `cmdArgs`). */
  readonly line: CommandLine;
  /** Queued command buffer (`Cbuf_*`). */
  readonly cbuf: CommandBuffer;
  /**
   * Scratch context for the buffered line being run (Golden Rule #4:
   * pre-allocated; nested calls save and restore primitive fields on the JS
   * call stack).
   */
  readonly bufCtx: MutableCmdExecutionContext;
  /** The context of the command running now, handed to its handler. */
  readonly execCtx: MutableCmdExecutionContext;
  // Runaway alias and exec loops (CMD_MAX_ALIAS_EXPANSIONS): counted per
  // outermost cbufExecute, so a command that runs the buffer itself
  // (svLoadLastSave) doesn't reset the count
  /** Nesting depth of `cbufExecute`. */
  executeDepth: number;
  /** Alias expansions in the outermost `cbufExecute`. */
  aliasExpansions: number;
  /** `exec` calls in the outermost `cbufExecute`. */
  execs: number;
  /**
   * Web-only: names of `CLIENT_OK` commands in registration order, so
   * `svClientCommandAllowed` doesn't walk every command for each stringcmd.
   */
  readonly clientNames: string[];
  /** The game's fallback default.cfg (`GameManifest.defaultCfg`), from `cmdInit`. */
  gameDefaultCfg: string | null;
  /** Rewrites script text `exec` loads, or null. */
  execFilter: CmdExecFilter | null;
  /** The client program's CSQC_ConsoleCommand, or null. */
  qcConsoleHook: ((text: string) => boolean) | null;
  /**
   * Web-only: lowercased names whose blocked server line has printed its
   * notice, so each prints once (cleared on disconnect).
   */
  readonly blockedServerNames: Set<string>;
  /**
   * Web-only: lowercased names whose blocked demo line has printed its notice;
   * a looping demo's stay until the page reloads.
   */
  readonly blockedDemoNames: Set<string>;
}

function createContext(): MutableCmdExecutionContext {
  return {
    source: srcCommand,
    client: null,
    textSource: "console",
    fromServer: false,
    csqcUntrusted: false,
  };
}

/**
 * Whether `name` is reserved for the engine's own use (it starts with two
 * underscores): `cmdlist`, `apropos` and Tab completion leave it out.
 * @see Ironwail Quake/cmd.c Cmd_IsReservedName
 */
export function cmdIsReservedName(name: string): boolean {
  return name.charCodeAt(0) === 95 && name.charCodeAt(1) === 95; // '_'
}

/** Creates a fresh, empty `CmdState` instance for isolated console systems. */
export function createCmdState(): CmdState {
  return {
    cmdAlias: new Map(),
    cmdFunctions: new Map(),
    line: new CommandLine(),
    cbuf: new CommandBuffer(),
    bufCtx: createContext(),
    execCtx: createContext(),
    executeDepth: 0,
    aliasExpansions: 0,
    execs: 0,
    clientNames: [],
    gameDefaultCfg: null,
    execFilter: null,
    qcConsoleHook: null,
    blockedServerNames: new Set(),
    blockedDemoNames: new Set(),
  };
}

/** The command state (WinQuake cmd.h / cmd.c globals). */
export const cmdState: CmdState = createCmdState();
