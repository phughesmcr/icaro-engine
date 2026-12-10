/**
 * Instantiable console variable registry (`CvarRegistry`) and `cvar_t` class
 * with web-only `SERVER_OK` / `URL_SAFE` trust enforcement, overlay rollback,
 * and persistent settings storage.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import type { CvarDesc } from "../../platform/vid_state.ts";
import { SERVER_OK, type TrustFlags, URL_SAFE } from "../../platform/trust.ts";
import { Q_atof } from "../common/parse.ts";
import type { CommandLine } from "./cmd_args.ts";
import type { cmd_add_command_t, CmdExecutionContext } from "./cmd_state.ts";
import { createCvarState, type cvar_state_t } from "./cvar_state.ts";
import { Cvar_RegisterCommands, type CvarCommandOps } from "./cvar_cmds.ts";

export type { CvarDesc };

const NOOP_PRINTF = (): void => {};

// localStorage key prefix for saved cvars
const CVAR_STORAGE_PREFIX = "quake_cvar_";
const TRAILING_ZEROS = /(\.\d+?)0+$/;

/**
 * Web-only: who set a cvar's value last. Well-known sources plus any config
 * filename `exec` read it from ("default.cfg", "config.cfg", ...).
 */
export type CvarSource =
  | "code"
  | "stored"
  | "url"
  | "stuffcmd"
  | "console"
  | (string & Record<never, never>);

// Deviation (web-only): an archived cvar is also saved as it changes, so it is
// there at registration, and without a config (a page can close and never write
// one). The saved config runs later and wins for the cvars it lists. Each game
// directory has its own, as it has its own config
// (host.ts): one without a value reads the directory below's, down to id1's,
// whose keys are the ones from before there was one per directory.

/** The settings key of a directory's saved cvar; null is id1. */
export function Cvar_StorageKey(dir: string | null, name: string): string {
  return dir === null || dir === "id1" ?
    `${CVAR_STORAGE_PREFIX}${name}` :
    `${CVAR_STORAGE_PREFIX}${dir}/${name}`;
}

/**
 * Ironwail's cvarcallback-style tab completion: lists the cvar's values that
 * start with `partial` (`Cvar_SetCompletion`). The optional `add` callback
 * targets the active `TabCompleter` so isolated `ConsoleSystem` instances can
 * add matches without touching `defaultConsole`.
 */
export type cvar_completion_t = (
  variable: cvar_t,
  partial: string,
  add?: (name: string, partial: string, type: string | null) => void,
) => void;

/** Options for `Cvar_Set`, `Cvar_SetValue`, and `Cvar_Reset`. */
export interface CvarSetOptions {
  /** Override whether the change comes from a remote server. */
  fromServer?: boolean;
  /** Override the recorded `cvar_t.source` (ignored when `fromServer` is true). */
  source?: CvarSource;
}

/**
 * Console variable holding both string and parsed numeric representations
 * (WinQuake `cvar.h` `cvar_t`). Register every cvar via `Cvar_RegisterVariable`
 * before console commands run; plain `CvarDesc` descriptors are populated in
 * place so callers keep reading `.value` directly. Fields use `declare` so TS
 * emits no `defineProperty` initializers that alter hidden classes.
 */
export class cvar_t {
  /** Variable name as entered at the console and queried from QuakeC. */
  declare name: string;
  /** Current string representation of the variable. */
  declare string: string;
  /** When true, saved to `config.cfg` (and persisted in browser/desktop settings). */
  declare archive: boolean;
  /** When true, broadcasts changes to connected players. */
  declare server: boolean;
  /**
   * Read-only: only `Cvar_SetROM` changes it, silently otherwise.
   * @see QuakeSpasm Quake/cvar.h CVAR_ROM
   */
  declare rom: boolean;
  /** Web-only trust flags (`platform/trust.ts`: `SERVER_OK`, `URL_SAFE`). */
  declare flags: TrustFlags;
  /** Numeric value parsed from `string` via `Q_atof`. */
  declare value: number;
  /** Initial value restored by `reset`, captured at `Cvar_RegisterVariable` (QuakeSpasm). */
  declare default_string: string | null;
  /** True when created dynamically by `set` or `seta` (Quakespasm-Spiked `CVAR_USERDEFINED`). */
  declare userdefined: boolean;
  /** True when archived via `seta`, so config output writes `seta` (Quakespasm-Spiked `CVAR_SETA`). */
  declare seta: boolean;
  /** True when mirrored by a QuakeC `autocvar_*` global (Ironwail `CVAR_AUTOCVAR`). */
  declare autocvar: boolean;
  /**
   * Web-only: who set the value last. `"code"`: registration or a call (the
   * engine, the game, QuakeC, the menu, a dev tool). `"stored"`: the saved
   * setting registration read. `"url"`: a URL parameter. `"stuffcmd"`: a remote
   * server. `"console"`: a cvar command from no file (typed, a key bind, the
   * command line, `localcmd`). Otherwise the file `exec` read the command from:
   * `"default.cfg"`, `"config.cfg"`, `"autoexec.cfg"`, etc.
   */
  declare source: CvarSource;
  /** Previous `source` saved before a remote server overrode the cvar. */
  declare source_before_server: CvarSource;
  /** Optional value tab-completion callback (`Cvar_SetCompletion`, Ironwail). */
  declare completion?: cvar_completion_t;

  /** Constructs an unregistered `cvar_t` with initial string, archive, server, and trust flags. */
  constructor(
    name: string,
    string: string,
    archive = false,
    server = false,
    flags: TrustFlags = 0,
  ) {
    this.name = name;
    this.string = typeof string === "string" ? string : "";
    this.archive = archive;
    this.server = server;
    this.rom = false;
    this.flags = flags;
    this.value = Q_atof(this.string);
    this.default_string = null;
    this.userdefined = false;
    this.seta = false;
    this.autocvar = false;
    this.source = "code";
    this.source_before_server = "code";
  }
}

/** Command-system hooks supplied to `CvarRegistry` so it reads no module globals. */
export interface CvarRegistryHooks {
  /** Returns true if a command with the exact name `name` is registered. */
  cmdExists?: (name: string) => boolean;
  /** Returns the active tokenized command line, or null when unbound. */
  getCmdLine?: () => CommandLine | null;
  /** Returns whether the currently running command came from a remote server. */
  isFromServer?: () => boolean;
  /** Returns the origin label of the running command (`"stuffcmd"`, filename, or `"console"`). */
  getTextSource?: () => string;
}

/** Optional settings persistence adapter injected into `CvarRegistry`. */
export interface CvarStorageAdapter {
  /** Returns true when persistent settings storage is available. */
  hasSettings(): boolean;
  /** Reads a persisted setting value by key, or returns null when absent. */
  getSetting(key: string): string | null;
  /** Writes a persisted setting value, returning false if storage failed. */
  setSetting(key: string, value: string): boolean;
  /** Returns the active game directory search order (highest priority first). */
  gameDirs(): readonly string[];
}

/** Construction options for `CvarRegistry`. */
export interface CvarRegistryOptions {
  /** Backing cvar table state (defaults to a fresh isolated `cvar_state_t`). */
  state?: cvar_state_t;
  /** Command-system hooks for command/cvar overlap checks and console inspection. */
  hooks?: CvarRegistryHooks;
  /** Output sink for cvar diagnostics and command output (defaults to a no-op). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Developer output sink for rejected server mutations (defaults to a no-op). */
  dprintf?: (fmt: string, ...args: unknown[]) => void;
  /** Persistent settings adapter for archived cvars (defaults to disabled storage). */
  storage?: CvarStorageAdapter | null;
}

/** Options for `CvarRegistry.reset`. */
export interface CvarResetOptions {
  /** When true, also clears all registered cvars from `state.cvar_vars`. */
  clearVars?: boolean;
}

function normalizeCvarDesc(desc: CvarDesc): cvar_t {
  // web-only: a cvar defined as a plain CvarDesc becomes a cvar_t in place
  // (callers keep reading .value on the same object reference). Fill in every
  // field cvar_t requires that a plain CvarDesc may leave out.
  const variable = desc as cvar_t;
  if (variable.archive === undefined) variable.archive = false;
  if (variable.server === undefined) variable.server = false;
  if (variable.rom === undefined) variable.rom = false;
  if (variable.flags === undefined) variable.flags = 0;
  if (variable.default_string === undefined) {
    variable.default_string = variable.string;
  }
  if (variable.userdefined === undefined) variable.userdefined = false;
  if (variable.seta === undefined) variable.seta = false;
  if (variable.autocvar === undefined) variable.autocvar = false;
  if (variable.source === undefined) variable.source = "code";
  if (variable.source_before_server === undefined) {
    variable.source_before_server = "code";
  }
  return variable;
}

/**
 * Instantiable Quake console variable registry owning `cvar_state_t`, remote
 * server and URL override maps, broadcast/autocvar callbacks, and storage
 * persistence (`WinQuake/cvar.c`).
 */
export class CvarRegistry {
  /** Backing `cvar_state_t` table owned or wrapped by this registry. */
  readonly state: cvar_state_t;
  // Deviation (web-only, no C equivalent): cvars a remote server changed
  // through svc_stufftext, each with the value it had before.
  readonly #serverSaved = new Map<string, string>();
  // Web-only: cvars a URL parameter set for this page load, each with the
  // player's value from before.
  readonly #urlSaved = new Map<string, string>();
  #serverBroadcast: ((msg: string) => void) | null = null;
  #autocvarChanged: ((variable: cvar_t) => void) | null = null;
  #changeListener: ((variable: cvar_t) => void) | null = null;
  #cmdExists: (name: string) => boolean;
  #getCmdLine: () => CommandLine | null;
  #isFromServer: () => boolean;
  #getTextSource: () => string;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #dprintf: (fmt: string, ...args: unknown[]) => void;
  readonly #storage: CvarStorageAdapter | null;

  /** Creates a `CvarRegistry` backed by a fresh or injected `cvar_state_t`. */
  constructor(options: CvarRegistryOptions = {}) {
    this.state = options.state ?? createCvarState();
    this.#cmdExists = options.hooks?.cmdExists ?? (() => false);
    this.#getCmdLine = options.hooks?.getCmdLine ?? (() => null);
    this.#isFromServer = options.hooks?.isFromServer ?? (() => false);
    this.#getTextSource = options.hooks?.getTextSource ?? (() => "console");
    this.#printf = options.printf ?? NOOP_PRINTF;
    this.#dprintf = options.dprintf ?? NOOP_PRINTF;
    this.#storage = options.storage ?? null;
  }

  /** Replaces any provided command-system hooks on this registry. */
  setHooks(hooks: CvarRegistryHooks): void {
    if (hooks.cmdExists !== undefined) this.#cmdExists = hooks.cmdExists;
    if (hooks.getCmdLine !== undefined) this.#getCmdLine = hooks.getCmdLine;
    if (hooks.isFromServer !== undefined) {
      this.#isFromServer = hooks.isFromServer;
    }
    if (hooks.getTextSource !== undefined) {
      this.#getTextSource = hooks.getTextSource;
    }
  }

  /** Registers or clears the callback used to broadcast `server`-flagged cvar changes to clients. */
  setServerBroadcast(fn: ((msg: string) => void) | null): void {
    this.#serverBroadcast = fn;
  }

  /** Registers or clears the callback invoked when an `autocvar`-flagged cvar changes (`pr_edict.ts`). */
  setAutocvarCallback(fn: ((variable: cvar_t) => void) | null): void {
    this.#autocvarChanged = fn;
  }

  /**
   * Web-only: registers or clears the callback invoked when any cvar's value
   * changes, which mirrors cvars between the page and a server Worker
   * (docs/design/server-worker.md).
   */
  setChangeListener(fn: ((variable: cvar_t) => void) | null): void {
    this.#changeListener = fn;
  }

  #notifyChanged(variable: cvar_t): void {
    if (variable.autocvar === true && this.#autocvarChanged !== null) {
      this.#autocvarChanged(variable);
    }
    if (this.#changeListener !== null) this.#changeListener(variable);
  }

  #saveToStorage(cvar: cvar_t): void {
    const storage = this.#storage;
    if (storage === null || storage.hasSettings() === false) return;

    const key = Cvar_StorageKey(storage.gameDirs()[0] ?? null, cvar.name);
    if (storage.setSetting(key, cvar.string) === false) {
      // storage might be full or disabled
      this.#printf(
        `Warning: Could not save cvar ${cvar.name} to localStorage\n`,
      );
    }
  }

  #loadFromStorage(name: string): string | null {
    const storage = this.#storage;
    if (storage === null || storage.hasSettings() === false) return null;
    for (const dir of storage.gameDirs()) {
      const saved = storage.getSetting(Cvar_StorageKey(dir, name));
      if (saved !== null) return saved;
    }
    return storage.getSetting(Cvar_StorageKey(null, name));
  }

  /** Finds a registered cvar by exact name, or returns null (WinQuake `cvar.c`). */
  findVar(varName: string): cvar_t | null {
    return this.state.cvar_vars.get(varName) ?? null;
  }

  /** Returns a cvar's numeric value, or 0 if not registered (WinQuake `cvar.c`). */
  variableValue(varName: string): number {
    const cvar = this.findVar(varName);
    if (cvar === null) {
      return 0;
    }
    return Q_atof(cvar.string);
  }

  /** Returns a cvar's string value, or `""` if not registered (WinQuake `cvar.c`). */
  variableString(varName: string): string {
    const cvar = this.findVar(varName);
    if (cvar === null) {
      return "";
    }
    return cvar.string;
  }

  /**
   * Returns the most recently registered cvar whose name starts with `partial`,
   * or null if none matches (WinQuake `cvar.c` `Cvar_CompleteVariable`).
   */
  completeVariable(partial: string): string | null {
    if (partial.length === 0) {
      return null;
    }

    // check variables (newest first, matching WinQuake's prepended list)
    let match: string | null = null;
    for (const name of this.state.cvar_vars.keys()) {
      if (name.startsWith(partial)) {
        match = name;
      }
    }

    return match;
  }

  /**
   * Ironwail: sets the function that lists a cvar's values for console tab
   * completion (`Cvar_SetCompletion`).
   */
  setCompletion(variable: cvar_t, func: cvar_completion_t): void {
    variable.completion = func;
  }

  /** Web-only: restores every cvar a remote server changed (`CL_Disconnect`). */
  restoreServerChanges(): void {
    for (const [name, string] of this.#serverSaved) {
      const cvar = this.findVar(name);
      if (cvar === null) continue;
      const changed = cvar.string !== string;
      cvar.string = string;
      cvar.value = Q_atof(string);
      cvar.source = cvar.source_before_server;
      if (changed) this.#notifyChanged(cvar);
    }

    this.#serverSaved.clear();
  }

  /**
   * Web-only: sets a cvar for a remote server outside the command buffer (CSQC
   * `cvar_set`), allowing only `SERVER_OK` cvars without persisting them.
   */
  setFromServer(varName: string, value: string): void {
    const cvar = this.findVar(varName);
    if (cvar === null || (cvar.flags & SERVER_OK) === 0) {
      this.#dprintf("Server tried to set %s\n", varName);
      return;
    }

    this.#setInternal(varName, value, true, "stuffcmd");
  }

  #setInternal(
    varName: string,
    value: string,
    fromServer: boolean,
    source: CvarSource,
    writeRom = false,
  ): void {
    const cvar = this.findVar(varName);
    if (cvar === null) {
      // Internal error: caller referenced an unregistered cvar
      this.#printf(`Cvar_Set: variable ${varName} not found\n`);
      return;
    }
    if (cvar.rom && !writeRom) return;

    const changed = cvar.string !== value;

    if (fromServer === true) {
      if (this.#serverSaved.has(cvar.name) === false) {
        this.#serverSaved.set(cvar.name, cvar.string);
        cvar.source_before_server = cvar.source;
      }
    } else {
      this.#serverSaved.delete(cvar.name);
      this.#urlSaved.delete(cvar.name);
    }

    cvar.string = value;
    cvar.value = Q_atof(cvar.string);
    cvar.source = fromServer ? "stuffcmd" : source;

    if (cvar.server === true && changed) {
      if (this.#serverBroadcast !== null) {
        this.#serverBroadcast(`"${cvar.name}" changed to "${cvar.string}"\n`);
      }
    }

    // Save to localStorage if this cvar should be archived
    if (cvar.archive === true && changed && fromServer === false) {
      this.#saveToStorage(cvar);
    }

    if (changed) this.#notifyChanged(cvar);
  }

  /**
   * Updates a registered cvar's string and parsed numeric value (WinQuake
   * `cvar.c` `Cvar_Set`). Broadcasts `server` cvars, persists `archive` cvars
   * unless set by a remote server, and notifies `autocvar` listeners.
   */
  set(varName: string, value: string, options?: CvarSetOptions): void {
    const fromServer = options?.fromServer !== undefined ?
      options.fromServer :
      this.#isFromServer();
    const source = options?.source ?? "code";
    this.#setInternal(varName, value, fromServer, source);
  }

  /**
   * Sets a cvar whether or not it is read-only: the engine's own writes.
   * @see QuakeSpasm Quake/cvar.c Cvar_SetROM
   */
  setRom(varName: string, value: string): void {
    this.#setInternal(varName, value, false, "code", true);
  }

  /**
   * Web-only: sets a `URL_SAFE` cvar for this page load without saving it
   * (`Cvar_SetTransient`).
   */
  setTransient(varName: string, value: string): void {
    const cvar = this.findVar(varName);
    if (cvar === null) {
      this.#printf(`Cvar_SetTransient: variable ${varName} not found\n`);
      return;
    }
    // only a URL_SAFE cvar (platform/trust.ts): a cvar without the flag is
    // refused even if url_config.ts passed its value
    if ((cvar.flags & URL_SAFE) === 0) {
      this.#printf(`Cvar_SetTransient: ${varName} is not URL_SAFE\n`);
      return;
    }

    if (this.#urlSaved.has(cvar.name) === false) {
      // a remote server's change is not the player's value either
      const server = this.#serverSaved.get(cvar.name);
      this.#urlSaved.set(
        cvar.name,
        server === undefined ? cvar.string : server,
      );
    }
    this.#serverSaved.delete(cvar.name);
    const changed = cvar.string !== value;
    cvar.string = value;
    cvar.value = Q_atof(cvar.string);
    cvar.source = "url";
    if (changed) this.#notifyChanged(cvar);
  }

  #setValueInternal(
    varName: string,
    value: number,
    fromServer: boolean,
    source: CvarSource,
  ): void {
    // As QuakeSpasm and Ironwail Cvar_SetValue, not id's va("%f"): an integer
    // has no decimals and a fraction no trailing zeros, so that a QuakeC that
    // prints the string (AD's scores: autocvar_skill) fits it. C's value is a
    // float, and (int) holds it only below 2^31.
    const froundValue = Math.fround(value);
    if (
      froundValue === Math.trunc(froundValue) &&
      Math.abs(froundValue) < 0x80000000
    ) {
      this.#setInternal(
        varName,
        String(Math.trunc(froundValue)),
        fromServer,
        source,
      );
    } else if (Number.isFinite(value) === true) {
      // never scientific notation, which Q_atof cannot parse
      this.#setInternal(
        varName,
        value.toFixed(6).replace(TRAILING_ZEROS, "$1"),
        fromServer,
        source,
      );
    } else {
      this.#setInternal(varName, String(value), fromServer, source);
    }
  }

  /**
   * Formats a numeric value cleanly (no `.0` on integers, no trailing
   * fractional zeros) and assigns it via `set` (QuakeSpasm / Ironwail `cvar.c`).
   */
  setValue(varName: string, value: number, options?: CvarSetOptions): void {
    const fromServer = options?.fromServer !== undefined ?
      options.fromServer :
      this.#isFromServer();
    const source = options?.source ?? "code";
    this.#setValueInternal(varName, value, fromServer, source);
  }

  /** Adds a freestanding variable to the variable registry (WinQuake `cvar.c`). */
  registerVariable(desc: CvarDesc): void {
    const variable = normalizeCvarDesc(desc);

    // first check to see if it has already been defined
    const existing = this.findVar(variable.name);
    if (existing !== null && existing.userdefined === true) {
      // Deviation from Quakespasm-Spiked, which refuses: a set or seta that
      // ran before the engine registered this cvar made a stand-in. The
      // engine's cvar replaces it and takes its value, so the code doesn't
      // keep reading an unlinked cvar.
      this.state.cvar_vars.delete(existing.name);
      variable.default_string = variable.string;
      if (!variable.rom) variable.string = existing.string;
      if (existing.seta === true) {
        variable.archive = true;
        variable.seta = true;
      }
      variable.value = Q_atof(variable.string);
      variable.autocvar = existing.autocvar;
      variable.source = existing.source;
      variable.source_before_server = existing.source_before_server;
      this.state.cvar_vars.set(variable.name, variable);
      return;
    }
    if (existing !== null) {
      this.#printf(
        `Can't register variable ${variable.name}, already defined\n`,
      );
      return;
    }

    // check for overlap with a command
    if (this.#cmdExists(variable.name) === true) {
      this.#printf(`Cvar_RegisterVariable: ${variable.name} is a command\n`);
      return;
    }

    // johnfitz: keep the initial value for "reset". Ironwail also takes
    // values set before Host_Init ends (default.cfg) as the default; this
    // port runs its configs after init, so the default is the value the code
    // registers, taken before a saved value replaces it.
    variable.default_string = variable.string;
    variable.source = "code";
    variable.source_before_server = "code";

    // Check for saved value in localStorage (for archived cvars)
    if (variable.archive === true) {
      const savedValue = this.#loadFromStorage(variable.name);
      if (savedValue !== null) {
        variable.string = savedValue;
        variable.source = "stored";
      }
    }

    // parse the value
    variable.value = Q_atof(variable.string);

    this.state.cvar_vars.set(variable.name, variable);
  }

  /**
   * Creates a user-defined cvar if it does not already exist, returning null if
   * the name is a registered command (Quakespasm-Spiked `Cvar_Create`).
   */
  create(name: string, value: string): cvar_t | null {
    const existing = this.findVar(name);
    if (existing !== null) {
      return existing; // already exists.
    }
    if (this.#cmdExists(name) === true) {
      return null;
    }

    const newvar = new cvar_t(name, value);
    newvar.userdefined = true;
    this.registerVariable(newvar);
    return newvar;
  }

  /** Handles variable inspection and changing from the console (WinQuake `Cvar_Command`). */
  command(ctx?: CmdExecutionContext): boolean {
    const cmdLine = this.#getCmdLine();
    if (cmdLine === null) {
      return false;
    }

    const cvar = this.findVar(cmdLine.argv(0));
    if (cvar === null) {
      return false;
    }

    // perform a variable print or set. Ironwail adds the default.
    if (cmdLine.argc === 1) {
      if (cvar.default_string !== null) {
        if (cvar.string === cvar.default_string) {
          this.#printf(`"${cvar.name}" is "${cvar.string}" (default)\n`);
        } else {
          this.#printf(
            `"${cvar.name}" is "${cvar.string}" (default: "${cvar.default_string}")\n`,
          );
        }
      } else {
        this.#printf(`"${cvar.name}" is "${cvar.string}"\n`);
      }

      return true;
    }

    const fromServer = ctx !== undefined ?
      ctx.fromServer :
      this.#isFromServer();
    const source = ctx !== undefined ? ctx.textSource : this.#getTextSource();
    this.#setInternal(cvar.name, cmdLine.argv(1), fromServer, source);
    return true;
  }

  /**
   * Writes lines containing archived variables (and `seta` prefixes for
   * user-defined/seta cvars), sorted by name as in QuakeSpasm and Ironwail,
   * whose cvar list is kept sorted (id's is newest first).
   * @see Ironwail Quake/cvar.c Cvar_WriteVariables
   */
  writeVariables(): string {
    const lines: string[] = [];
    // strcmp order, not the locale's
    const vars = Array.from(this.state.cvar_vars.values()).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const cvar of vars) {
      if (cvar.archive === true) {
        // Quakespasm-Spiked: a cvar made by set or seta exists only once seta
        // runs again
        const prefix = cvar.userdefined === true || cvar.seta === true ?
          "seta " :
          "";
        // neither a URL's value (Cvar_SetTransient) nor a remote server's
        // (Cvar_RestoreServerChanges) is saved. The URL's map comes first: a
        // server change after it recorded the URL's value as the old one.
        const saved = this.#urlSaved.get(cvar.name) ??
          this.#serverSaved.get(cvar.name);
        const string = saved === undefined ? cvar.string : saved;
        lines.push(`${prefix}${cvar.name} "${string}"\n`);
      }
    }

    return lines.join("");
  }

  #resetVariableInternal(
    name: string,
    fromServer: boolean,
    source: CvarSource,
  ): void {
    const cvar = this.findVar(name);
    if (cvar === null) {
      this.#printf(`variable "${name}" not found\n`);
    } else if (cvar.default_string !== null) {
      // default_string is set for every registered cvar
      this.#setInternal(cvar.name, cvar.default_string, fromServer, source);
    }
  }

  /** Resets a single cvar to its registered `default_string` (QuakeSpasm `Cvar_Reset`). */
  resetVariable(name: string, options?: CvarSetOptions): void {
    const fromServer = options?.fromServer !== undefined ?
      options.fromServer :
      this.#isFromServer();
    const source = options?.source ?? "code";
    this.#resetVariableInternal(name, fromServer, source);
  }

  /** Returns all registered cvars sorted lexicographically by name (matching Ironwail's list order). */
  sortedList(): cvar_t[] {
    return Array.from(this.state.cvar_vars.values()).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
  }

  /** Registers the cvar console commands (`cvarlist`, `toggle`, `cycle`, `inc`, `reset*`, `set`/`seta`, Ironwail `cvar.c`). */
  registerCommands(addCommand: cmd_add_command_t): void {
    const ops: CvarCommandOps = {
      findVar: (name) => this.findVar(name),
      variableValue: (name) => this.variableValue(name),
      set: (name, value, source) =>
        this.#setInternal(
          name,
          value,
          this.#isFromServer(),
          source ?? "code",
        ),
      setValue: (name, value, source) =>
        this.#setValueInternal(
          name,
          value,
          this.#isFromServer(),
          source ?? "code",
        ),
      create: (name, value) => this.create(name, value),
      reset: (name, source) =>
        this.#resetVariableInternal(
          name,
          this.#isFromServer(),
          source ?? "code",
        ),
      sortedList: () => this.sortedList(),
      argc: () => this.#getCmdLine()?.argc ?? 0,
      argv: (arg) => this.#getCmdLine()?.argv(arg) ?? "",
      textSource: () => this.#getTextSource(),
      printf: (fmt, ...args) => this.#printf(fmt, ...args),
    };
    Cvar_RegisterCommands(addCommand, ops);
  }

  /** Clears server/URL overlays and callbacks, and optionally empties `state.cvar_vars`. */
  reset(options?: CvarResetOptions): void {
    this.#serverSaved.clear();
    this.#urlSaved.clear();
    this.#serverBroadcast = null;
    this.#autocvarChanged = null;
    if (options?.clearVars === true) {
      this.state.cvar_vars.clear();
    }
  }
}
