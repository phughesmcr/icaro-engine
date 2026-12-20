/**
 * Instantiable Quake command system (`CommandSystem`) owning the command
 * buffer, tokenized command line, command/alias tables, the `cmd` command
 * (the other built-ins are in `cmd_cmds.ts`), and web-only trust enforcement
 * for remote `svc_stufftext` and client commands.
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
  type CmdExecFilter,
  type CmdExecutionContext,
  type CmdFunction,
  type CmdSource,
  type CmdState,
  createCmdState,
  srcClient,
  srcCommand,
  type XCommand,
} from "./cmd_state.ts";
import {
  type CbufMark,
  type CbufRunLine,
  CMD_MARK_CSQC,
  CMD_MARK_NONE,
  CMD_MARK_SERVER,
} from "./cbuf.ts";
import {
  type CmdCommandOps,
  cmdListAllContaining,
  cmdRegisterBuiltins,
} from "./cmd_cmds.ts";
import {
  cvarCommand,
  cvarFindVar,
  cvarVariableString,
} from "./cvar_registry.ts";
import { cvarRegisterCommands } from "./cvar_cmds.ts";
import { cvarState } from "./cvar_state.ts";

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
// saved nor kept after disconnect (cvarRestoreServerChanges).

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

  values(): IterableIterator<T> {
    return this.#primary.values();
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

/**
 * Instantiable Quake command buffer, tokenizer, and command/alias execution
 * engine (`WinQuake/cmd.c`). Operates exclusively on its own `state` (which
 * holds the command line, buffer and execution context) and injected
 * printers without reading module globals.
 */
export class CommandSystem {
  /** Backing `CmdState` owned or wrapped by this command system. */
  readonly state: CmdState;
  readonly #cmdIndex: CaseInsensitiveIndex<CmdFunction>;
  readonly #aliasIndex: CaseInsensitiveIndex<CmdAlias>;
  #builtins: CmdCommandOps | null = null;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #safePrintf: (fmt: string, ...args: unknown[]) => void;
  readonly #dprintf: (fmt: string, ...args: unknown[]) => void;
  readonly #loadFileAsString: (path: string) => string | null;
  readonly #getClientHost: () => CmdClientHost | null;
  readonly #comArgs: CmdComArgsState;
  readonly #runBufferedLineBound: CbufRunLine;
  /** Creates a `CommandSystem` over a fresh or injected `CmdState`. */
  constructor(options: CommandSystemOptions = {}) {
    this.state = options.state ?? createCmdState();
    this.#printf = options.printf ?? NOOP_PRINTF;
    this.#safePrintf = options.safePrintf ?? this.#printf;
    this.#dprintf = options.dprintf ?? NOOP_PRINTF;
    this.#loadFileAsString = options.loadFileAsString ?? (() => null);
    this.#getClientHost = options.getClientHost ?? (() => null);
    this.#comArgs = options.comArgs ?? EMPTY_COM_ARGS;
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
    return this.state.execCtx.fromServer;
  }

  /**
   * Web-only: who the command running now came from, as `Cvar.source` records
   * it: `"stuffcmd"` for a remote server's, else the file `exec` read it from,
   * else `"console"`.
   */
  textSource(): string {
    return this.state.execCtx.fromServer ?
      "stuffcmd" :
      this.state.execCtx.textSource;
  }

  /**
   * Inserts command text immediately after the current command, defaulting
   * `source` to the running command's text source (e.g. an alias expansion).
   */
  insertText(text: string, source = this.state.execCtx.textSource): void {
    this.state.cbuf.insertText(text, source, this.#runningMark());
  }

  /**
   * Adds command text at the end of the buffer. Called while a server's or
   * CSQC's line runs, the text keeps that line's mark, so a `SERVER_OK`
   * handler cannot queue text that runs as the player's.
   */
  addText(text: string, source = "console"): void {
    this.state.cbuf.addText(text, source, this.#runningMark());
  }

  /** The trust mark of the line running now: what text it queues must carry. */
  #runningMark(): CbufMark {
    if (this.state.execCtx.csqcUntrusted) return CMD_MARK_CSQC;
    return this.state.execCtx.fromServer ? CMD_MARK_SERVER : CMD_MARK_NONE;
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
    return this.state.clientNames;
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

    // No save and restore: executeString copies these fields before anything
    // nested runs, and the next line sets all of them again.
    this.state.bufCtx.source = srcCommand;
    this.state.bufCtx.textSource = source;
    this.state.bufCtx.fromServer = fromServer;
    this.state.bufCtx.csqcUntrusted = csqcUntrusted;
    this.executeString(line, srcCommand, this.state.bufCtx);
  }

  /** Executes queued commands from the command buffer (WinQuake `cmd.c` `Cbuf_Execute`). */
  cbufExecute(runLine: CbufRunLine = this.#runBufferedLineBound): void {
    if (this.state.executeDepth === 0) {
      this.state.aliasExpansions = 0;
      this.state.execs = 0;
    }
    this.state.executeDepth++;
    try {
      this.state.cbuf.execute(runLine);
    } finally {
      this.state.executeDepth--;
    }
  }

  /**
   * Registers the command system's built-in commands and cvar commands.
   * `defaultCfg` is the game's fallback `default.cfg` (`GameManifest.defaultCfg`),
   * run by `exec default.cfg` when no pak has one (Icaro addition to WinQuake `cmd.c`).
   */
  init(defaultCfg: string | null = null): void {
    this.state.gameDefaultCfg = defaultCfg;

    cmdRegisterBuiltins(
      (name, fn, flags) => this.addCommand(name, fn, flags),
      this.#builtinOps(),
    );
    this.addCommand("cmd", () => this.forwardToServer());

    // Ironwail calls Cvar_Init from Host_Init, after Cmd_Init. The room
    // server (apps/room-server/game_server.ts) calls cmdInit but not hostInit, so the
    // cvar commands are registered here to reach both.
    cvarRegisterCommands(
      (name, fn, flags) => this.addCommand(name, fn, flags),
      this.#safePrintf,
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
    if (cvarVariableString(cmdName).length > 0) {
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
    if ((flags & CLIENT_OK) !== 0) this.state.clientNames.push(cmdName);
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

    const cvar = cvarFindVar(lower);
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
    const prevCtxSource = this.state.execCtx.source;
    const prevCtxClient = this.state.execCtx.client;
    const prevCtxTextSource = this.state.execCtx.textSource;
    const prevCtxFromServer = this.state.execCtx.fromServer;
    const prevCtxCsqc = this.state.execCtx.csqcUntrusted;

    const resolvedSource = ctx?.source ?? src;
    const fromServer = ctx?.fromServer ?? this.state.execCtx.fromServer;
    const textSource = ctx?.textSource ?? this.state.execCtx.textSource;
    const csqcUntrusted = ctx?.csqcUntrusted ?? false;

    this.state.execCtx.source = resolvedSource;
    this.state.execCtx.client = ctx?.client ?? null;
    this.state.execCtx.textSource = textSource;
    this.state.execCtx.fromServer = fromServer;
    this.state.execCtx.csqcUntrusted = csqcUntrusted;

    try {
      this.state.line.tokenize(text);

      // execute the command line
      if (this.state.line.argc === 0) {
        return; // no tokens
      }

      const lower = this.state.line.argv(0).toLowerCase();

      // web-only: a remote server runs only the allowed commands, never an alias
      if (
        fromServer === true &&
        this.#untrustedMayRun(this.state.line.argv(0), csqcUntrusted) === false
      ) {
        this.#noteBlockedServerLine(this.state.line.argv(0), lower);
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
          const hook = this.state.qcConsoleHook;
          if (hook !== null && hook(text) === true) return;
          if (cmd.fn === null) {
            this.#printf(
              `gamecode not running, cannot "${this.state.line.argv(0)}"\n`,
            );
            return;
          }
        }
        if (cmd.fn !== null) cmd.fn(this.state.execCtx);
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
            this.state.executeDepth > 0 &&
            ++this.state.aliasExpansions > CMD_MAX_ALIAS_EXPANSIONS
          ) {
            if (this.state.aliasExpansions === CMD_MAX_ALIAS_EXPANSIONS + 1) {
              this.#printf(
                'More than %d aliases run in one frame: skipping "%s" and ' +
                  "the rest (alias loop?)\n",
                CMD_MAX_ALIAS_EXPANSIONS,
                this.state.line.argv(0),
              );
            }
            return;
          }
          this.insertText(alias.value);
          return;
        }
      }

      // check cvars
      if (cvarCommand(this.state.execCtx) === false) {
        // Ironwail: a line the player typed (or bound, or an alias of theirs
        // ran) lists what contains the word. Ironwail tells a config's lines
        // by a marker command after them; a line here carries the file exec
        // read it from (textSource), which is "console" for everything else.
        if (textSource !== "console" || fromServer === true) {
          this.#printf(`Unknown command "${this.state.line.argv(0)}"\n`);
        } else {
          cmdListAllContaining(this.#builtinOps(), this.state.line.argv(0));
        }
      }
    } finally {
      this.state.execCtx.source = prevCtxSource;
      this.state.execCtx.client = prevCtxClient;
      this.state.execCtx.textSource = prevCtxTextSource;
      this.state.execCtx.fromServer = prevCtxFromServer;
      this.state.execCtx.csqcUntrusted = prevCtxCsqc;
    }
  }

  /**
   * Not in C: the client program's CSQC_ConsoleCommand, offered a
   * qcinterceptable command's line first (null for none). The hook may
   * tokenize, so a command that reads its arguments afterwards reads the
   * hook's.
   */
  setQcConsoleHook(hook: ((text: string) => boolean) | null): void {
    this.state.qcConsoleHook = hook;
  }

  /** Web-only: registers a filter (`host.ts`) that injects web defaults and saved configs into `exec`. */
  setExecFilter(filter: CmdExecFilter | null): void {
    this.state.execFilter = filter;
  }

  /**
   * Web-only: forgets which blocked server names have printed (on disconnect,
   * from `cvarRestoreServerChanges`), so the next server's print again. A
   * demo's are kept: each demo in a loop starts with a disconnect.
   */
  forgetBlockedServerNames(): void {
    this.state.blockedServerNames.clear();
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
      this.state.blockedDemoNames :
      this.state.blockedServerNames;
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
      this.#printf(`Can't "${this.state.line.argv(0)}", not connected\n`);
      return;
    }

    if (cls.demoplayback === true) {
      return; // not really connected
    }

    msgWriteByte(cls.message, clc_stringcmd);

    // If the command isn't "cmd", write the command name
    if (this.state.line.argv(0).toLowerCase() !== "cmd") {
      szPrint(cls.message, this.state.line.argv(0));
      szPrint(cls.message, " ");
    }

    // Write the arguments or just a newline
    const args = this.state.line.args;
    if (this.state.line.argc > 1 && args !== null) {
      szPrint(cls.message, args);
    } else {
      szPrint(cls.message, "\n");
    }
  }

  /** Resets the command buffer, tokenizer, execution state, and filter (optionally clearing registered commands and aliases). */
  reset(options?: CommandSystemResetOptions): void {
    this.state.cbuf.init();
    this.state.line.tokenize("");
    this.state.gameDefaultCfg = null;
    this.state.execFilter = null;
    this.state.bufCtx.source = srcCommand;
    this.state.bufCtx.client = null;
    this.state.bufCtx.textSource = "console";
    this.state.bufCtx.fromServer = false;
    this.state.bufCtx.csqcUntrusted = false;
    this.state.execCtx.source = srcCommand;
    this.state.execCtx.client = null;
    this.state.execCtx.textSource = "console";
    this.state.execCtx.fromServer = false;
    this.state.execCtx.csqcUntrusted = false;
    if (options?.clearState === true) {
      this.#cmdIndex.clear();
      this.#aliasIndex.clear();
      this.state.clientNames.length = 0;
      this.state.blockedServerNames.clear();
      this.state.blockedDemoNames.clear();
    }
  }

  /** Builds the operations the built-in commands in `cmd_cmds.ts` run on. */
  #builtinOps(): CmdCommandOps {
    this.#builtins ??= {
      argc: () => this.state.line.argc,
      argv: (arg) => this.state.line.argv(arg),
      printf: (fmt, ...args) => this.#printf(fmt, ...args),
      safePrintf: (fmt, ...args) => this.#safePrintf(fmt, ...args),
      wait: () => this.state.cbuf.wait(),
      insertText: (text, source) => this.state.cbuf.insertText(text, source),
      readScript: (file) => {
        let fileText = this.#loadFileAsString(file);
        // Ironwail: the 2021 re-release's id1/pak0.pak has no default.cfg, so run
        // the embedded one instead (the game module's default_cfg.ts)
        if (
          fileText === null && file === "default.cfg" &&
          this.state.gameDefaultCfg !== null
        ) {
          fileText = this.state.gameDefaultCfg;
        }
        if (this.state.execFilter !== null) {
          fileText = this.state.execFilter(file, fileText);
        }
        return fileText;
      },
      countExec: (file) => {
        // Not in C: a runaway exec loop ends (CMD_MAX_ALIAS_EXPANSIONS)
        if (this.state.executeDepth > 0 && ++this.state.execs > CMD_MAX_EXECS) {
          if (this.state.execs === CMD_MAX_EXECS + 1) {
            this.#printf(
              "More than %d execs run in one frame: skipping %s and the rest " +
                "(exec loop?)\n",
              CMD_MAX_EXECS,
              file,
            );
          }
          return false;
        }
        return true;
      },
      aliases: this.#aliasIndex,
      commandNames: () => this.state.cmdFunctions.keys(),
      cvars: () => cvarState.cvarVars.values(),
      comArgs: () => this.#comArgs,
    };
    return this.#builtins;
  }
}
