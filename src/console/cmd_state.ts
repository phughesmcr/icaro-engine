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

/** Signature of `cmdAddCommand`, passed to `cvarRegisterCommands`. */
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

/**
 * Web-only: pairs an exact-keyed Map on `CmdState` with a lowercased lookup
 * Map for O(1) case-insensitive matching. A later registration whose lowercased
 * name matches replaces the earlier, and deleting it restores the newest
 * remaining twin, matching WinQuake's prepended linked-list search.
 */
export class CaseInsensitiveIndex<T extends { readonly name: string }> {
  readonly #primary: Map<string, T>;
  readonly #byLower = new Map<string, T>();

  constructor(primary: Map<string, T>) {
    this.#primary = primary;
    for (const entry of primary.values()) {
      this.#byLower.set(entry.name.toLowerCase(), entry);
    }
  }

  has(name: string): boolean {
    return this.#primary.has(name);
  }

  get(name: string): T | undefined {
    return this.#primary.get(name);
  }

  getByLower(lower: string): T | undefined {
    return this.#byLower.get(lower);
  }

  hasIgnoreCase(name: string): boolean {
    return this.#byLower.has(name.toLowerCase());
  }

  set(entry: T): void {
    this.#primary.set(entry.name, entry);
    this.#byLower.set(entry.name.toLowerCase(), entry);
  }

  delete(name: string): boolean {
    if (this.#primary.delete(name) === false) return false;
    const lower = name.toLowerCase();
    let found: T | null = null;
    for (const entry of this.#primary.values()) {
      if (entry.name.toLowerCase() === lower) found = entry;
    }
    if (found !== null) this.#byLower.set(lower, found);
    else this.#byLower.delete(lower);
    return true;
  }

  clear(): void {
    this.#primary.clear();
    this.#byLower.clear();
  }

  values(): IterableIterator<T> {
    return this.#primary.values();
  }
}

/**
 * The `textSource` of a line the server's QuakeC queued with `localcmd`; an
 * alias such a line runs keeps it.
 */
export const LOCALCMD_SOURCE = "localcmd";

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
  /** Case-insensitive lookup over `cmdFunctions` (the table's writer). */
  readonly cmdIndex: CaseInsensitiveIndex<CmdFunction>;
  /** Case-insensitive lookup over `cmdAlias` (the table's writer). */
  readonly aliasIndex: CaseInsensitiveIndex<CmdAlias>;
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
  /** Takes a `localcmd` line that nothing here answers to, or null. */
  localcmdHook: ((text: string) => void) | null;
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

/** Creates a fresh, empty `CmdState` instance (the shared one is created below). */
export function createCmdState(): CmdState {
  const cmdAlias = new Map<string, CmdAlias>();
  const cmdFunctions = new Map<string, CmdFunction>();
  return {
    cmdAlias,
    cmdFunctions,
    cmdIndex: new CaseInsensitiveIndex(cmdFunctions),
    aliasIndex: new CaseInsensitiveIndex(cmdAlias),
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
    localcmdHook: null,
    blockedServerNames: new Set(),
    blockedDemoNames: new Set(),
  };
}

/** The command state (WinQuake cmd.h / cmd.c globals). */
export const cmdState: CmdState = createCmdState();
