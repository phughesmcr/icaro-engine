/**
 * Instantiable Quake command system (`CommandSystem`) owning the command
 * buffer, tokenized command line, command/alias tables, built-in console
 * commands (`exec`, `echo`, `alias`, `cmdlist`, `stuffcmds`, `wait`, `cmd`),
 * and web-only trust enforcement for remote `svc_stufftext` and client
 * commands.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c; Quakespasm-Spiked Quake/cmd.c
 *
 * @module
 */

import { CLIENT_OK, SERVER_OK, type TrustFlags } from "../platform/trust.ts";
import { szPrint } from "../net/sizebuf.ts";
import { type SizeBufLike } from "../net/framing.ts";
import { msgWriteByte } from "../net/msg_write.ts";
import { ca_connected } from "../host/client_port.ts";
import { clc_stringcmd } from "../net/protocol/protocol_defs.ts";
import {
  type CmdAlias,
  type CmdExecutionContext,
  type CmdFunction,
  cmdIsReservedName,
  type CmdSource,
  type CmdState,
  createCmdState,
  srcClient,
  srcCommand,
  type XCommand,
} from "./cmd_state.ts";
import type { Client } from "../server/state.ts";
import { CommandLine } from "./cmd_args.ts";
import {
  type CbufMark,
  type CbufRunLine,
  CMD_MARK_CSQC,
  CMD_MARK_NONE,
  CMD_MARK_SERVER,
  CommandBuffer,
} from "./cbuf.ts";
import type { CvarRegistry } from "./cvar_registry.ts";

const MAX_ALIAS_NAME = 32;

/**
 * Not in id's C, QuakeSpasm, Ironwail or Quakespasm-Spiked, where `alias a a;
 * a`, or a config that execs itself, hangs the frame for good; FTEQW has only
 * a Shift+Ctrl+Alt chord that skips aliases while it is held. Icaro's own
 * limits: one outermost cbufExecute (one frame) expands at most this many
 * aliases and runs at most CMD_MAX_EXECS execs. Past either, the rest are
 * skipped with one warning, which ends the loop. Plain command lines are not
 * counted, so no config is cut short, and a `wait` loop
 * (`alias l "x; wait; l"`) gets a fresh count each frame.
 */
export const CMD_MAX_ALIAS_EXPANSIONS = 0x4000;
/** See CMD_MAX_ALIAS_EXPANSIONS: each self-exec reloads and prints its file. */
export const CMD_MAX_EXECS = 256;
// Web-only: how many names a blocked server line prints once each (per
// connection, or per page load for demos) before the rest go unprinted
const CMD_MAX_BLOCKED_NOTICES = 64;
// The longest command or cvar name a blocked notice prints
const BLOCKED_NAME_MAX = 32;

// What a remote server may run is the SERVER_OK flag (platform/trust.ts),
// declared where each command or cvar is defined with the stuffcmd that needs
// it. The flagged names come from the stuffcmd calls in id's rerelease QuakeC
// (quake-rerelease-qc: quakec, quakec_hipnotic, quakec_rogue, quakec_ctf,
// quakec_mg1, quakec_mg3) and the main mods' sources (Arcane Dimensions,
// Copper, Alkaline, progs_dump, LibreQuake), and the text the engine's own
// server stuffs. No bind, alias, exec, connect or file-writing command has
// it, nor any that changes state a disconnect can't undo (Arcane
// Dimensions' gl_texturemode toggle). Any cvar a server changes is neither
// saved nor kept after disconnect (CvarRegistry.restoreServerChanges).

/**
 * Web-only: pairs an exact-keyed Map on `CmdState` with a lowercased lookup
 * Map for O(1) case-insensitive matching. A later registration whose lowercased
 * name matches replaces the earlier, and deleting it restores the newest
 * remaining twin, matching WinQuake's prepended linked-list search.
 */
class CaseInsensitiveIndex<T extends { readonly name: string }> {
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
}

const NOOP_PRINTF = (): void => {};

/** Minimal client-host subset read by `CommandSystem.forwardToServer`. */
export interface CmdClientHost {
  /** Client static state carrying connection status, demo flag, and reliable send buffer. */
  readonly cls: {
    /** Connection state (`ca_connected` when ready to forward commands). */
    readonly state: number;
    /** True while playing back a recorded demo. */
    readonly demoplayback: boolean;
    /** Reliable client-to-server message buffer. */
    readonly message: SizeBufLike;
  };
}

/** Minimal command-line argument state read by `stuffcmds`. */
export interface CmdComArgsState {
  /** Number of process/URL arguments (`comArgv.length`). */
  readonly comArgc: number;
  /** Process/URL argument vector (`null`/`undefined` entries are skipped). */
  readonly comArgv: readonly (string | null | undefined)[];
}

const EMPTY_COM_ARGS: CmdComArgsState = {
  comArgc: 0,
  comArgv: [],
};

/** Rewrites script text loaded by `exec`; `text` is the file's contents, or null when missing. */
export type CmdExecFilter = (
  name: string,
  text: string | null,
) => string | null;

/** Construction options for `CommandSystem`. */
interface CommandSystemOptions {
  /** Backing command/alias state (defaults to a fresh isolated `CmdState`). */
  state?: CmdState;
  /** Output sink for command output and diagnostics (defaults to a no-op). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Output sink that never redraws the screen, for long lists (defaults to `printf`). */
  safePrintf?: (fmt: string, ...args: unknown[]) => void;
  /** Developer output sink for rejected remote/client commands (defaults to a no-op). */
  dprintf?: (fmt: string, ...args: unknown[]) => void;
  /** Loads a script file for `exec` (defaults to returning `null`). */
  loadFileAsString?: (path: string) => string | null;
  /** Returns the active client host for `forwardToServer` (defaults to returning `null`). */
  getClientHost?: () => CmdClientHost | null;
  /** Command-line arguments read by `stuffcmds` (defaults to an empty argument vector). */
  comArgs?: CmdComArgsState;
}

/** Options for `CommandSystem.reset`. */
interface CommandSystemResetOptions {
  /** When true, also clears registered commands, aliases, and `CLIENT_OK` names. */
  clearState?: boolean;
}

/** Mutable internal mirror of `CmdExecutionContext` reused as scratch state. */
interface MutableCmdExecutionContext {
  source: CmdSource;
  client: Client | null;
  textSource: string;
  fromServer: boolean;
  csqcUntrusted: boolean;
}

/**
 * Instantiable Quake command buffer, tokenizer, and command/alias execution
 * engine (`WinQuake/cmd.c`). Operates exclusively on its own `state`, `line`,
 * `cbuf`, and injected `CvarRegistry` without reading module globals.
 */
export class CommandSystem {
  /** Backing `CmdState` owned or wrapped by this command system. */
  readonly state: CmdState;
  /** Active tokenized command line (`cmdArgc`, `cmdArgv`, `cmdArgs`). */
  readonly line: CommandLine;
  /** Queued command buffer (`Cbuf_*`). */
  readonly cbuf: CommandBuffer;
  readonly #cvars: CvarRegistry;
  readonly #cmdIndex: CaseInsensitiveIndex<CmdFunction>;
  readonly #aliasIndex: CaseInsensitiveIndex<CmdAlias>;
  // Web-only: names of CLIENT_OK commands in registration order, so
  // svClientCommandAllowed doesn't walk every command for each stringcmd
  readonly #clientNames: string[] = [];
  // The game's fallback default.cfg (GameManifest.defaultCfg), from init()
  #gameDefaultCfg: string | null = null;
  #execFilter: CmdExecFilter | null = null;
  #qcConsoleHook: ((text: string) => boolean) | null = null;
  // Web-only: lowercased names whose blocked server or demo line has printed
  // its notice, so each prints once (forgetBlockedServerNames clears the
  // server's on disconnect; a looping demo's stay until the page reloads)
  readonly #blockedServerNames = new Set<string>();
  readonly #blockedDemoNames = new Set<string>();
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #safePrintf: (fmt: string, ...args: unknown[]) => void;
  readonly #dprintf: (fmt: string, ...args: unknown[]) => void;
  readonly #loadFileAsString: (path: string) => string | null;
  readonly #getClientHost: () => CmdClientHost | null;
  readonly #comArgs: CmdComArgsState;
  readonly #runBufferedLineBound: CbufRunLine;
  // Runaway alias and exec loops (CMD_MAX_ALIAS_EXPANSIONS): counted per
  // outermost cbufExecute, so a command that runs the buffer itself
  // (svLoadLastSave) doesn't reset the count
  #executeDepth = 0;
  #aliasExpansions = 0;
  #execs = 0;
  // Golden Rule #4: pre-allocated scratch execution contexts; nested calls
  // save and restore primitive fields on the JS call stack.
  readonly #bufCtx: MutableCmdExecutionContext = {
    source: srcCommand,
    client: null,
    textSource: "console",
    fromServer: false,
    csqcUntrusted: false,
  };
  readonly #execCtx: MutableCmdExecutionContext = {
    source: srcCommand,
    client: null,
    textSource: "console",
    fromServer: false,
    csqcUntrusted: false,
  };

  /** Creates a `CommandSystem` wired to `cvars` and a fresh or injected `CmdState`. */
  constructor(cvars: CvarRegistry, options: CommandSystemOptions = {}) {
    this.#cvars = cvars;
    this.state = options.state ?? createCmdState();
    this.#printf = options.printf ?? NOOP_PRINTF;
    this.#safePrintf = options.safePrintf ?? this.#printf;
    this.#dprintf = options.dprintf ?? NOOP_PRINTF;
    this.#loadFileAsString = options.loadFileAsString ?? (() => null);
    this.#getClientHost = options.getClientHost ?? (() => null);
    this.#comArgs = options.comArgs ?? EMPTY_COM_ARGS;
    this.line = new CommandLine();
    this.cbuf = new CommandBuffer(undefined, this.#printf);
    this.#cmdIndex = new CaseInsensitiveIndex<CmdFunction>(
      this.state.cmdFunctions,
    );
    this.#aliasIndex = new CaseInsensitiveIndex<CmdAlias>(
      this.state.cmdAlias,
    );
    this.#runBufferedLineBound = (
      line: string,
      source: string,
      mark: CbufMark,
    ): void => {
      this.#runBufferedLine(line, source, mark);
    };
  }

  /** Web-only: whether the command running now came from a remote server. */
  fromServer(): boolean {
    return this.state.cmdServerText;
  }

  /**
   * Web-only: who the command running now came from, as `Cvar.source` records
   * it: `"stuffcmd"` for a remote server's, else the file `exec` read it from,
   * else `"console"`.
   */
  textSource(): string {
    return this.state.cmdServerText ? "stuffcmd" : this.state.cmdTextSource;
  }

  /**
   * Inserts command text immediately after the current command, defaulting
   * `source` to the running command's text source (e.g. an alias expansion).
   */
  insertText(text: string, source = this.state.cmdTextSource): void {
    this.cbuf.insertText(text, source, this.#runningMark());
  }

  /**
   * Adds command text at the end of the buffer. Called while a server's or
   * CSQC's line runs, the text keeps that line's mark, so a `SERVER_OK`
   * handler cannot queue text that runs as the player's.
   */
  addText(text: string, source = "console"): void {
    this.cbuf.addText(text, source, this.#runningMark());
  }

  /** The trust mark of the line running now: what text it queues must carry. */
  #runningMark(): CbufMark {
    if (this.#execCtx.csqcUntrusted) return CMD_MARK_CSQC;
    return this.#execCtx.fromServer ? CMD_MARK_SERVER : CMD_MARK_NONE;
  }

  /**
   * Web-only: whether a line from an untrusted origin (a server's, or CSQC's
   * with `csqcUntrusted`) may run `name`: a `SERVER_OK` command or cvar, or
   * CSQC's `cmd`, which asks the server (not the player) to run something.
   */
  #untrustedMayRun(name: string, csqcUntrusted: boolean): boolean {
    return this.serverMayRun(name) ||
      (csqcUntrusted && name.toLowerCase() === "cmd");
  }

  /**
   * Web-only: the names of the commands registered with `CLIENT_OK` (read-only;
   * `client_messages.ts` `svClientCommandAllowed` matches them as prefixes).
   */
  clientNames(): readonly string[] {
    return this.#clientNames;
  }

  #runBufferedLine(line: string, source: string, mark: CbufMark): void {
    let fromServer = false;
    let csqcUntrusted = false;
    switch (mark) {
      case CMD_MARK_NONE:
        break;
      case CMD_MARK_SERVER:
        fromServer = true;
        break;
      case CMD_MARK_CSQC:
        fromServer = true;
        csqcUntrusted = true;
        break;
      default: {
        const _exhaustive: never = mark;
        throw new Error(`Unexpected CbufMark: ${_exhaustive}`);
      }
    }

    const prevBufSource = this.#bufCtx.source;
    const prevBufTextSource = this.#bufCtx.textSource;
    const prevBufFromServer = this.#bufCtx.fromServer;
    const prevBufCsqc = this.#bufCtx.csqcUntrusted;
    this.#bufCtx.source = srcCommand;
    this.#bufCtx.textSource = source;
    this.#bufCtx.fromServer = fromServer;
    this.#bufCtx.csqcUntrusted = csqcUntrusted;
    try {
      this.executeString(line, srcCommand, this.#bufCtx);
    } finally {
      this.#bufCtx.source = prevBufSource;
      this.#bufCtx.textSource = prevBufTextSource;
      this.#bufCtx.fromServer = prevBufFromServer;
      this.#bufCtx.csqcUntrusted = prevBufCsqc;
    }
  }

  /** Executes queued commands from the command buffer (WinQuake `cmd.c` `Cbuf_Execute`). */
  cbufExecute(runLine: CbufRunLine = this.#runBufferedLineBound): void {
    if (this.#executeDepth === 0) {
      this.#aliasExpansions = 0;
      this.#execs = 0;
    }
    this.#executeDepth++;
    try {
      this.cbuf.execute(runLine);
    } finally {
      this.#executeDepth--;
    }
  }

  /**
   * Registers the command system's built-in commands and cvar commands.
   * `defaultCfg` is the game's fallback `default.cfg` (`GameManifest.defaultCfg`),
   * run by `exec default.cfg` when no pak has one (Icaro addition to WinQuake `cmd.c`).
   */
  init(defaultCfg: string | null = null): void {
    this.#gameDefaultCfg = defaultCfg;

    // register our commands
    this.addCommand("stuffcmds", () => this.#stuffCmds());
    this.addCommand("exec", () => this.#exec());
    this.addCommand("echo", () => this.#echo());
    this.addCommand("alias", () => this.#alias());
    this.addCommand("cmd", () => this.forwardToServer());
    this.addCommand("wait", () => this.#wait());

    // johnfitz / Ironwail
    this.addCommand("cmdlist", () => this.#list());
    this.addCommand("unalias", () => this.#unalias());
    this.addCommand("unaliasall", () => this.#unaliasAll());
    const apropos = (): void => this.#apropos();
    this.addCommand("apropos", apropos);
    this.addCommand("find", apropos);

    // Ironwail calls Cvar_Init from Host_Init, after Cmd_Init. The room
    // server (apps/room-server/game_server.ts) calls cmdInit but not hostInit, so the
    // cvar commands are registered here to reach both.
    this.#cvars.registerCommands((name, fn, flags) =>
      this.addCommand(name, fn, flags)
    );
  }

  /**
   * Registers a console command. `flags` (web-only, default 0: untrusted) says
   * who other than the player may run it (`SERVER_OK`, `CLIENT_OK`).
   */
  addCommand(
    cmdName: string,
    fn: XCommand | null,
    flags: TrustFlags = 0,
    qcInterceptable = false,
  ): void {
    // fail if the command is a variable name
    if (this.#cvars.variableString(cmdName).length > 0) {
      this.#printf(`Cmd_AddCommand: ${cmdName} already defined as a var\n`);
      return;
    }

    // fail if the command already exists
    if (this.#cmdIndex.has(cmdName) === true) {
      this.#printf(`Cmd_AddCommand: ${cmdName} already defined\n`);
      return;
    }

    const cmd: CmdFunction = {
      name: cmdName,
      fn,
      flags,
      qcInterceptable,
    };
    this.#cmdIndex.set(cmd);
    if ((flags & CLIENT_OK) !== 0) this.#clientNames.push(cmdName);
  }

  /**
   * Not in C: removes a command a CSQC program registered (`program.ts`). Only
   * removes flagless commands because `CLIENT_OK` names are listed apart.
   */
  removeCommand(cmdName: string): void {
    const cmd = this.#cmdIndex.get(cmdName);
    if (cmd === undefined || cmd.flags !== 0) return;
    this.#cmdIndex.delete(cmdName);
  }

  /** Returns true if a command with the exact name `cmdName` is registered (WinQuake `Cmd_Exists`). */
  exists(cmdName: string): boolean {
    return this.#cmdIndex.has(cmdName);
  }

  /**
   * Web-only: whether a remote server's stuffcmd may run `name`, a command or a
   * cvar (`SERVER_OK`). Commands match case-insensitively; cvars match lowercase.
   */
  serverMayRun(name: string): boolean {
    const lower = name.toLowerCase();
    const cmd = this.#cmdIndex.getByLower(lower);
    if (cmd !== undefined) return (cmd.flags & SERVER_OK) !== 0;

    const cvar = this.#cvars.findVar(lower);
    return cvar !== null && (cvar.flags & SERVER_OK) !== 0;
  }

  /**
   * Ironwail's `Cmd_FindCommand` (`cmd.c`): returns the command with this name,
   * matched case-insensitively, or null.
   */
  findCommand(cmdName: string): CmdFunction | null {
    return this.#cmdIndex.getByLower(cmdName.toLowerCase()) ?? null;
  }

  /**
   * Ironwail's `Cmd_AliasExists` (`cmd.c`): whether an alias has this name,
   * matched case-insensitively.
   */
  aliasExists(aliasName: string): boolean {
    return this.#aliasIndex.hasIgnoreCase(aliasName);
  }

  /**
   * Tokenizes and executes a single command line as a command, alias, or cvar
   * (WinQuake / QuakeSpasm `cmd.c` `Cmd_ExecuteString`).
   */
  executeString(
    text: string,
    src: CmdSource = srcCommand,
    ctx?: Partial<CmdExecutionContext>,
  ): void {
    const prevServerText = this.state.cmdServerText;
    const prevTextSource = this.state.cmdTextSource;

    const prevCtxSource = this.#execCtx.source;
    const prevCtxClient = this.#execCtx.client;
    const prevCtxTextSource = this.#execCtx.textSource;
    const prevCtxFromServer = this.#execCtx.fromServer;
    const prevCtxCsqc = this.#execCtx.csqcUntrusted;

    const resolvedSource = ctx?.source ?? src;
    const fromServer = ctx?.fromServer ?? this.state.cmdServerText;
    const textSource = ctx?.textSource ?? this.state.cmdTextSource;
    const csqcUntrusted = ctx?.csqcUntrusted ?? false;

    this.#execCtx.source = resolvedSource;
    this.#execCtx.client = ctx?.client ?? null;
    this.#execCtx.textSource = textSource;
    this.#execCtx.fromServer = fromServer;
    this.#execCtx.csqcUntrusted = csqcUntrusted;

    this.state.cmdServerText = fromServer;
    this.state.cmdTextSource = textSource;

    try {
      this.line.tokenize(text);

      // execute the command line
      if (this.line.argc === 0) {
        return; // no tokens
      }

      const lower = this.line.argv(0).toLowerCase();

      // web-only: a remote server runs only the allowed commands, never an alias
      if (
        fromServer === true &&
        this.#untrustedMayRun(this.line.argv(0), csqcUntrusted) === false
      ) {
        this.#noteBlockedServerLine(this.line.argv(0), lower);
        this.#dprintf("Server tried to %s\n", text);
        return;
      }

      // check functions
      const cmd = this.#cmdIndex.getByLower(lower);
      if (cmd !== undefined) {
        // Quakespasm-Spiked Cmd_ExecuteString: the client program takes
        // qcinterceptable commands before the engine does. A line a client
        // sent is the engine's own to run.
        if (cmd.qcInterceptable === true && resolvedSource !== srcClient) {
          const hook = this.#qcConsoleHook;
          if (hook !== null && hook(text) === true) return;
          if (cmd.fn === null) {
            this.#printf(
              `gamecode not running, cannot "${this.line.argv(0)}"\n`,
            );
            return;
          }
        }
        if (cmd.fn !== null) cmd.fn(this.#execCtx);
        return;
      }

      // QuakeSpasm (cmd.c Cmd_ExecuteString): a client's command never runs an
      // alias or sets a cvar. id's C does both, so a guest whose line passed
      // svClientCommandAllowed's prefix check ("say..." or "ban", which is no
      // command) could run the host's alias with the host's powers.
      if (resolvedSource === srcClient) {
        this.#dprintf("Client tried to %s\n", text);
        return;
      }

      // check alias. Not a repeat of the check above: serverMayRun lets
      // through any name that is a SERVER_OK cvar, and an alias may be named
      // like one (`alias r_skyfog ...`), so a server line must never get here.
      if (fromServer === false) {
        const alias = this.#aliasIndex.getByLower(lower);
        if (alias !== undefined) {
          // Not in C: a runaway alias loop ends (CMD_MAX_ALIAS_EXPANSIONS)
          if (
            this.#executeDepth > 0 &&
            ++this.#aliasExpansions > CMD_MAX_ALIAS_EXPANSIONS
          ) {
            if (this.#aliasExpansions === CMD_MAX_ALIAS_EXPANSIONS + 1) {
              this.#printf(
                'More than %d aliases run in one frame: skipping "%s" and ' +
                  "the rest (alias loop?)\n",
                CMD_MAX_ALIAS_EXPANSIONS,
                this.line.argv(0),
              );
            }
            return;
          }
          this.insertText(alias.value);
          return;
        }
      }

      // check cvars
      if (this.#cvars.command(this.#execCtx) === false) {
        // Ironwail: a line the player typed (or bound, or an alias of theirs
        // ran) lists what contains the word. Ironwail tells a config's lines
        // by a marker command after them; a line here carries the file exec
        // read it from (textSource), which is "console" for everything else.
        if (textSource !== "console" || fromServer === true) {
          this.#printf(`Unknown command "${this.line.argv(0)}"\n`);
        } else {
          this.#listAllContaining(this.line.argv(0));
        }
      }
    } finally {
      this.state.cmdServerText = prevServerText;
      this.state.cmdTextSource = prevTextSource;
      this.#execCtx.source = prevCtxSource;
      this.#execCtx.client = prevCtxClient;
      this.#execCtx.textSource = prevCtxTextSource;
      this.#execCtx.fromServer = prevCtxFromServer;
      this.#execCtx.csqcUntrusted = prevCtxCsqc;
    }
  }

  /**
   * Not in C: the client program's CSQC_ConsoleCommand, offered a
   * qcinterceptable command's line first (null for none). The hook may
   * tokenize, so a command that reads its arguments afterwards reads the
   * hook's.
   */
  setQcConsoleHook(hook: ((text: string) => boolean) | null): void {
    this.#qcConsoleHook = hook;
  }

  /** Web-only: registers a filter (`host.ts`) that injects web defaults and saved configs into `exec`. */
  setExecFilter(filter: CmdExecFilter | null): void {
    this.#execFilter = filter;
  }

  /**
   * Web-only: forgets which blocked server names have printed (on disconnect,
   * from `cvarRestoreServerChanges`), so the next server's print again. A
   * demo's are kept: each demo in a loop starts with a disconnect.
   */
  forgetBlockedServerNames(): void {
    this.#blockedServerNames.clear();
  }

  // Web-only: tells the player, once per name, that a server or demo line was
  // blocked. Only the name is printed, and only if it looks like one, so a
  // server's long text or control bytes never reach the console.
  #noteBlockedServerLine(name: string, lower: string): void {
    if (name.length > BLOCKED_NAME_MAX) return;
    for (let i = 0; i < name.length; i++) {
      const c = name.charCodeAt(i);
      if (c <= 0x20 || c >= 0x7f) return;
    }
    const demo = this.#getClientHost()?.cls.demoplayback === true;
    const seen = demo === true ?
      this.#blockedDemoNames :
      this.#blockedServerNames;
    if (seen.has(lower) || seen.size >= CMD_MAX_BLOCKED_NOTICES) return;
    seen.add(lower);
    this.#printf(
      '%s tried to run "%s", which Icaro doesn\'t allow from a server\n',
      demo === true ? "A demo" : "The server",
      name,
    );
  }

  /** Sends the entire command line over to the server (`cmdForwardToServer`). */
  forwardToServer(): void {
    // The client through the host's port (client_port.ts)
    const clhost = this.#getClientHost();
    if (clhost === null) {
      this.#printf("Cmd_ForwardToServer: client not initialized\n");
      return;
    }

    const cls = clhost.cls;
    if (cls.state !== ca_connected) {
      this.#printf(`Can't "${this.line.argv(0)}", not connected\n`);
      return;
    }

    if (cls.demoplayback === true) {
      return; // not really connected
    }

    msgWriteByte(cls.message, clc_stringcmd);

    // If the command isn't "cmd", write the command name
    if (this.line.argv(0).toLowerCase() !== "cmd") {
      szPrint(cls.message, this.line.argv(0));
      szPrint(cls.message, " ");
    }

    // Write the arguments or just a newline
    const args = this.line.args;
    if (this.line.argc > 1 && args !== null) {
      szPrint(cls.message, args);
    } else {
      szPrint(cls.message, "\n");
    }
  }

  /** Resets the command buffer, tokenizer, execution state, and filter (optionally clearing registered commands and aliases). */
  reset(options?: CommandSystemResetOptions): void {
    this.cbuf.init();
    this.line.tokenize("");
    this.#gameDefaultCfg = null;
    this.#execFilter = null;
    this.state.cmdServerText = false;
    this.state.cmdTextSource = "console";
    this.#bufCtx.source = srcCommand;
    this.#bufCtx.client = null;
    this.#bufCtx.textSource = "console";
    this.#bufCtx.fromServer = false;
    this.#bufCtx.csqcUntrusted = false;
    this.#execCtx.source = srcCommand;
    this.#execCtx.client = null;
    this.#execCtx.textSource = "console";
    this.#execCtx.fromServer = false;
    this.#execCtx.csqcUntrusted = false;
    if (options?.clearState === true) {
      this.#cmdIndex.clear();
      this.#aliasIndex.clear();
      this.#clientNames.length = 0;
      this.#blockedServerNames.clear();
      this.#blockedDemoNames.clear();
    }
  }

  /** Causes execution of the remainder of the command buffer to wait a frame (`wait`). */
  #wait(): void {
    this.cbuf.wait();
  }

  /** Executes a script file from the game data (`exec`). */
  #exec(): void {
    if (this.line.argc !== 2) {
      this.#printf("exec <filename> : execute a script file\n");
      return;
    }

    const file = this.line.argv(1);
    let fileText = this.#loadFileAsString(file);
    // Ironwail: the 2021 re-release's id1/pak0.pak has no default.cfg, so run
    // the embedded one instead (the game module's default_cfg.ts)
    if (
      fileText === null && file === "default.cfg" &&
      this.#gameDefaultCfg !== null
    ) {
      fileText = this.#gameDefaultCfg;
    }
    if (this.#execFilter !== null) {
      fileText = this.#execFilter(file, fileText);
    }
    if (fileText === null) {
      this.#printf(`couldn't exec ${file}\n`);
      return;
    }

    // Not in C: a runaway exec loop ends (CMD_MAX_ALIAS_EXPANSIONS)
    if (this.#executeDepth > 0 && ++this.#execs > CMD_MAX_EXECS) {
      if (this.#execs === CMD_MAX_EXECS + 1) {
        this.#printf(
          "More than %d execs run in one frame: skipping %s and the rest " +
            "(exec loop?)\n",
          CMD_MAX_EXECS,
          file,
        );
      }
      return;
    }

    this.#printf(`execing ${file}\n`);

    this.cbuf.insertText(fileText, file.toLowerCase());
  }

  /** Prints the rest of the command line to the console (`echo`). */
  #echo(): void {
    for (let i = 1; i < this.line.argc; i++) {
      this.#printf(`${this.line.argv(i)} `);
    }
    this.#printf("\n");
  }

  /** Creates, prints, or lists console aliases (`alias`). */
  #alias(): void {
    const argc = this.line.argc;
    if (argc === 1) {
      // Ironwail's listing, newest first
      const aliases = Array.from(this.state.cmdAlias.values());
      for (let i = aliases.length - 1; i >= 0; i--) {
        this.#printf("   %s: %s", aliases[i].name, aliases[i].value);
      }
      if (aliases.length > 0) {
        this.#printf("%i alias command(s)\n", aliases.length);
      } else {
        this.#printf("no alias commands found\n");
      }
      return;
    }

    // johnfitz: "alias name" prints that alias, in Ironwail's format. id's
    // C would set it to an empty string.
    if (argc === 2) {
      const alias = this.#aliasIndex.get(this.line.argv(1));
      if (alias !== undefined) {
        this.#printf("   %s: %s", alias.name, alias.value);
      }
      return;
    }

    const aliasName = this.line.argv(1);
    if (aliasName.length >= MAX_ALIAS_NAME) {
      this.#printf("Alias name is too long\n");
      return;
    }

    // copy the rest of the command line (keeping C's trailing space)
    const parts: string[] = [];
    for (let i = 2; i < argc; i++) {
      parts.push(this.line.argv(i));
    }
    const cmd = `${parts.join(" ")} \n`;

    // if the alias already exists, reuse it in place
    const existing = this.#aliasIndex.get(aliasName);
    if (existing !== undefined) {
      existing.value = cmd;
      return;
    }

    this.#aliasIndex.set({ name: aliasName, value: cmd });
  }

  /** Deletes a single console alias by name (`unalias`, QuakeSpasm `cmd.c`). */
  #unalias(): void {
    if (this.line.argc !== 2) {
      this.#printf("unalias <name> : delete alias\n");
      return;
    }

    const name = this.line.argv(1);
    if (this.#aliasIndex.delete(name) === true) {
      return;
    }

    this.#printf(`No alias named ${name}\n`);
  }

  /** Deletes all registered console aliases (`unaliasall`, QuakeSpasm `cmd.c`). */
  #unaliasAll(): void {
    this.#aliasIndex.clear();
  }

  /** Prints registered commands in alphabetical order, optionally filtered by prefix (`cmdlist`). */
  #list(): void {
    const partial = this.line.argc > 1 ? this.line.argv(1) : null;

    const names: string[] = [];
    for (const name of this.state.cmdFunctions.keys()) {
      if (cmdIsReservedName(name)) continue;
      if (partial === null || name.startsWith(partial)) {
        names.push(name);
      }
    }
    names.sort();

    for (const name of names) {
      this.#printf(`   ${name}\n`);
    }

    const suffix = partial !== null ? ` beginning with "${partial}"` : "";
    this.#printf(`${names.length} commands${suffix}\n`);
  }

  /** Lists all commands and cvars containing `substr`, ignoring case (Ironwail `Cmd_ListAllContaining`). */
  #listAllContaining(substr: string): void {
    const needle = substr.toLowerCase();
    let hits = 0;

    const names: string[] = [];
    for (const name of this.state.cmdFunctions.keys()) {
      if (cmdIsReservedName(name)) continue;
      if (name.toLowerCase().includes(needle)) {
        names.push(name);
      }
    }
    names.sort();
    for (const name of names) {
      hits++;
      this.#safePrintf(`   ${name}\n`);
    }

    const vars = [];
    for (const cvar of this.#cvars.state.cvarVars.values()) {
      if (cvar.name.toLowerCase().includes(needle)) {
        vars.push(cvar);
      }
    }
    vars.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const cvar of vars) {
      hits++;
      this.#safePrintf(`   ${cvar.name} (current value: "${cvar.string}")\n`);
    }

    const plural = hits === 1 ? "" : "s";
    if (hits === 0) {
      this.#safePrintf(`no cvars/commands contain '${substr}'\n`);
    } else {
      this.#safePrintf(
        `${hits} cvar${plural}/command${plural} containing '${substr}'\n`,
      );
    }
  }

  /** Searches commands and cvars for a substring (`apropos` / `find`, Ironwail `cmd.c`). */
  #apropos(): void {
    const substr = this.line.argv(1);
    if (substr === "") {
      this.#printf(
        `${
          this.line.argv(0)
        } <substring> : search through commands and cvars for the given substring\n`,
      );
      return;
    }

    this.#listAllContaining(substr);
  }

  /** Adds `+` command-line parameters as buffered script statements (`stuffcmds`). */
  #stuffCmds(): void {
    if (this.line.argc !== 1) {
      this.#printf("stuffcmds : execute command line parameters\n");
      return;
    }

    // build the combined string to parse from
    const args: string[] = [];
    for (let i = 1; i < this.#comArgs.comArgc; i++) {
      const arg = this.#comArgs.comArgv[i];
      if (arg === null || arg === undefined) {
        continue; // NEXTSTEP nulls out -NXHost
      }
      args.push(arg);
    }

    if (args.length === 0) {
      return;
    }

    const text = args.join(" ");

    // pull out the commands
    const cmds: string[] = [];
    const len = text.length;
    for (let i = 0; i < len - 1; i++) {
      if (text.charCodeAt(i) === 43) { // '+'
        i++;

        let j = i;
        while (j < len) {
          const ch = text.charCodeAt(j);
          if (ch === 43 || ch === 45) break; // '+' or '-'
          j++;
        }

        cmds.push(text.slice(i, j), "\n");
        i = j - 1;
      }
    }

    if (cmds.length > 0) {
      // the command line's, not quake.rc's, which runs stuffcmds
      this.cbuf.insertText(cmds.join(""), "console");
    }
  }
}
