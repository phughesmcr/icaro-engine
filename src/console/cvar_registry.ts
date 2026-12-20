/**
 * Instantiable console variable registry (`CvarRegistry`) and `Cvar` class
 * with web-only `SERVER_OK` / `URL_SAFE` trust enforcement, overlay rollback,
 * and persistent settings storage.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import type { CvarDesc } from "../platform/vid_state.ts";
import { SERVER_OK, type TrustFlags, URL_SAFE } from "../platform/trust.ts";
import { qAtof } from "../util/tokenize.ts";
import type { CommandLine } from "./cmd_args.ts";
import type { CmdAddCommand, CmdExecutionContext } from "./cmd_state.ts";
import { createCvarState, type CvarState } from "./cvar_state.ts";
import { type CvarCommandOps, cvarRegisterCommands } from "./cvar_cmds.ts";

const NOOP_PRINTF = (): void => {};

// localStorage key prefix for id's data's saved cvars; another base's is
// <base>_cvar_, as its config is <base>_config (host.ts)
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
// one). The saved config runs later and wins for the cvars it lists. Each base
// and game directory has its own, as it has its own config (host.ts): one
// without a value reads the directory below's, down to its base's id1, whose
// keys carry no directory, and never another base's.

/**
 * The settings key of a directory's saved cvar; null is id1. base is the
 * ?base= content (saveBase), "" for id's data.
 */
export function cvarStorageKey(
  dir: string | null,
  name: string,
  base = "",
): string {
  const prefix = base === "" ? CVAR_STORAGE_PREFIX : base + "_cvar_";
  return dir === null || dir === "id1" ?
    `${prefix}${name}` :
    `${prefix}${dir}/${name}`;
}

/**
 * Ironwail's cvarcallback-style tab completion: lists the cvar's values that
 * start with `partial` (`cvarSetCompletion`). The optional `add` callback
 * targets the active `TabCompleter` so isolated `ConsoleSystem` instances can
 * add matches without touching `defaultConsole`.
 */
export type CvarCompletion = (
  variable: Cvar,
  partial: string,
  add?: (name: string, partial: string, type: string | null) => void,
) => void;

/** Options for `cvarSet`, `cvarSetValue`, and `cvarReset`. */
export interface CvarSetOptions {
  /** Override whether the change comes from a remote server. */
  fromServer?: boolean;
  /** Override the recorded `Cvar.source` (ignored when `fromServer` is true). */
  source?: CvarSource;
}

/**
 * Console variable holding both string and parsed numeric representations
 * (WinQuake `cvar.h`). Register every cvar via `Cvar_RegisterVariable`
 * before console commands run; plain `CvarDesc` descriptors are populated in
 * place so callers keep reading `.value` directly. Fields use `declare` so TS
 * emits no `defineProperty` initializers that alter hidden classes.
 * @see WinQuake/cvar.h cvar_t
 */
export class Cvar {
  /** Variable name as entered at the console and queried from QuakeC. */
  declare name: string;
  /** Current string representation of the variable. */
  declare string: string;
  /** When true, saved to `config.cfg` (and persisted in browser settings). */
  declare archive: boolean;
  /** When true, broadcasts changes to connected players. */
  declare server: boolean;
  /**
   * Read-only: only `cvarSetROM` changes it, silently otherwise.
   * @see QuakeSpasm Quake/cvar.h CVAR_ROM
   */
  declare rom: boolean;
  /** Web-only trust flags (`platform/trust.ts`: `SERVER_OK`, `URL_SAFE`). */
  declare flags: TrustFlags;
  /** Numeric value parsed from `string` via `qAtof`. */
  declare value: number;
  /**
   * Initial value restored by `reset`, captured at `Cvar_RegisterVariable` (QuakeSpasm).
   * @see QuakeSpasm Quake/cvar.h default_string
   */
  declare defaultString: string | null;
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
  declare sourceBeforeServer: CvarSource;
  /** Optional value tab-completion callback (`Cvar_SetCompletion`, Ironwail). */
  declare completion?: CvarCompletion;

  /** Constructs an unregistered `Cvar` with initial string, archive, server, and trust flags. */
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
    this.value = qAtof(this.string);
    this.defaultString = null;
    this.userdefined = false;
    this.seta = false;
    this.autocvar = false;
    this.source = "code";
    this.sourceBeforeServer = "code";
  }
}

/** Command-system hooks supplied to `CvarRegistry` so it reads no module globals. */
interface CvarRegistryHooks {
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
  /** Returns the running ?base= content's name, "" for id's data. */
  base(): string;
}

/** Construction options for `CvarRegistry`. */
interface CvarRegistryOptions {
  /** Backing cvar table state (defaults to a fresh isolated `CvarState`). */
  state?: CvarState;
  /** Command-system hooks for command/cvar overlap checks and console inspection. */
  hooks?: CvarRegistryHooks;
  /** Output sink for cvar diagnostics and command output (defaults to a no-op). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /**
   * Output sink for listings that must not redraw the screen (`Con_SafePrintf`:
   * `cvarlist`). Defaults to `printf`.
   */
  safePrintf?: (fmt: string, ...args: unknown[]) => void;
  /** Developer output sink for rejected server mutations (defaults to a no-op). */
  dprintf?: (fmt: string, ...args: unknown[]) => void;
  /** Persistent settings adapter for archived cvars (defaults to disabled storage). */
  storage?: CvarStorageAdapter | null;
}

/** Options for `CvarRegistry.reset`. */
interface CvarResetOptions {
  /** When true, also clears all registered cvars from `state.cvarVars`. */
  clearVars?: boolean;
}

function normalizeCvarDesc(desc: CvarDesc): Cvar {
  // web-only: a cvar defined as a plain CvarDesc becomes a Cvar in place
  // (callers keep reading .value on the same object reference). Fill in every
  // field Cvar requires that a plain CvarDesc may leave out.
  const variable = desc as Cvar;
  if (variable.archive === undefined) variable.archive = false;
  if (variable.server === undefined) variable.server = false;
  if (variable.rom === undefined) variable.rom = false;
  if (variable.flags === undefined) variable.flags = 0;
  if (variable.defaultString === undefined) {
    variable.defaultString = variable.string;
  }
  if (variable.userdefined === undefined) variable.userdefined = false;
  if (variable.seta === undefined) variable.seta = false;
  if (variable.autocvar === undefined) variable.autocvar = false;
  if (variable.source === undefined) variable.source = "code";
  if (variable.sourceBeforeServer === undefined) {
    variable.sourceBeforeServer = "code";
  }
  return variable;
}

/**
 * Web-only: what a cvar's value overlays hold, while one is over the player's.
 * A cvar has a record only while an overlay is active.
 */
interface CvarOverlay {
  /** The player's value: what `writeVariables` emits, whatever is shown. */
  player: string;
  /** A URL parameter's value is shown (or under a server's). */
  url: boolean;
  /** A remote server's change is shown: the value to put back on disconnect. */
  server: string | null;
  /** `setTemporary`'s value is shown: the value to put back. */
  temporary: string | null;
}

/**
 * The kinds of cvar write. `player` and `server` are `Cvar_Set`; `url` and
 * `temporary` lay a value over the player's; `endServer` and `endTemporary`
 * put an overlay's value back.
 */
type CvarWrite =
  | "player"
  | "server"
  | "url"
  | "temporary"
  | "endServer"
  | "endTemporary";

/**
 * Instantiable Quake console variable registry owning `CvarState`, remote
 * server and URL override maps, broadcast/autocvar callbacks, and storage
 * persistence (`WinQuake/cvar.c`).
 */
export class CvarRegistry {
  /** Backing `CvarState` table owned or wrapped by this registry. */
  readonly state: CvarState;
  // Deviation (web-only, no C equivalent): a record for each cvar a remote
  // server changed through svc_stufftext, a URL parameter set for this page
  // load, or setTemporary changed.
  readonly #overlays = new Map<string, CvarOverlay>();
  #serverBroadcast: ((msg: string) => void) | null = null;
  #autocvarChanged: ((variable: Cvar) => void) | null = null;
  #changeListener: ((variable: Cvar) => void) | null = null;
  #cmdExists: (name: string) => boolean;
  #getCmdLine: () => CommandLine | null;
  #isFromServer: () => boolean;
  #getTextSource: () => string;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #safePrintf: (fmt: string, ...args: unknown[]) => void;
  readonly #dprintf: (fmt: string, ...args: unknown[]) => void;
  readonly #storage: CvarStorageAdapter | null;

  /** Creates a `CvarRegistry` backed by a fresh or injected `CvarState`. */
  constructor(options: CvarRegistryOptions = {}) {
    this.state = options.state ?? createCvarState();
    this.#cmdExists = options.hooks?.cmdExists ?? (() => false);
    this.#getCmdLine = options.hooks?.getCmdLine ?? (() => null);
    this.#isFromServer = options.hooks?.isFromServer ?? (() => false);
    this.#getTextSource = options.hooks?.getTextSource ?? (() => "console");
    this.#printf = options.printf ?? NOOP_PRINTF;
    this.#safePrintf = options.safePrintf ?? this.#printf;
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

  /** Registers or clears the callback invoked when an `autocvar`-flagged cvar changes (`edict.ts`). */
  setAutocvarCallback(fn: ((variable: Cvar) => void) | null): void {
    this.#autocvarChanged = fn;
  }

  /**
   * Web-only: registers or clears the callback invoked when any cvar's value
   * changes, which mirrors cvars between the page and a server Worker.
   */
  setChangeListener(fn: ((variable: Cvar) => void) | null): void {
    this.#changeListener = fn;
  }

  #notifyChanged(variable: Cvar): void {
    if (variable.autocvar === true && this.#autocvarChanged !== null) {
      this.#autocvarChanged(variable);
    }
    if (this.#changeListener !== null) this.#changeListener(variable);
  }

  #saveToStorage(cvar: Cvar): void {
    const storage = this.#storage;
    if (storage === null || storage.hasSettings() === false) return;

    const key = cvarStorageKey(
      storage.gameDirs()[0] ?? null,
      cvar.name,
      storage.base(),
    );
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
    const base = storage.base();
    for (const dir of storage.gameDirs()) {
      const saved = storage.getSetting(cvarStorageKey(dir, name, base));
      if (saved !== null) return saved;
    }
    return storage.getSetting(cvarStorageKey(null, name, base));
  }

  /** Finds a registered cvar by exact name, or returns null (WinQuake `cvar.c`). */
  findVar(varName: string): Cvar | null {
    return this.state.cvarVars.get(varName) ?? null;
  }

  /** Returns a cvar's numeric value, or 0 if not registered (WinQuake `cvar.c`). */
  variableValue(varName: string): number {
    const cvar = this.findVar(varName);
    if (cvar === null) {
      return 0;
    }
    return qAtof(cvar.string);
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
   * Ironwail: sets the function that lists a cvar's values for console tab
   * completion (`cvarSetCompletion`).
   */
  setCompletion(variable: Cvar, func: CvarCompletion): void {
    variable.completion = func;
  }

  /** Web-only: restores every cvar a remote server changed (`clDisconnect`). */
  restoreServerChanges(): void {
    for (const [name, overlay] of this.#overlays) {
      if (overlay.server === null) continue;
      const cvar = this.findVar(name);
      if (cvar === null) {
        this.#overlays.delete(name);
        continue;
      }
      this.#write(cvar, overlay.server, "endServer", cvar.sourceBeforeServer);
    }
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

    if (fromServer === true) {
      this.#write(cvar, value, "server", "stuffcmd");
    } else {
      this.#write(cvar, value, "player", source);
    }
  }

  /**
   * Every write to a cvar's value: it updates the shown value and the cvar's
   * overlay record, which keeps what `writeVariables` emits, and decides
   * whether to broadcast, save and notify. `source` is null where the cvar's
   * stays.
   */
  #write(
    cvar: Cvar,
    value: string,
    kind: CvarWrite,
    source: CvarSource | null,
  ): void {
    const name = cvar.name;
    let overlay = this.#overlays.get(name);
    let changed = cvar.string !== value;

    if (kind === "player" || kind === "server") {
      // any other write ends a temporary value: the player's comes back first
      if (overlay !== undefined && overlay.temporary !== null) {
        changed ||= overlay.temporary !== value;
        cvar.string = overlay.temporary;
        overlay.temporary = null;
      }
      if (kind === "player") {
        // the player's own write ends every overlay
        this.#overlays.delete(name);
      } else {
        overlay ??= this.#overlayOf(cvar);
        if (overlay.server === null) {
          overlay.server = cvar.string;
          cvar.sourceBeforeServer = cvar.source;
        }
      }
    } else if (kind === "url") {
      // a remote server's change is not the player's value either
      overlay ??= this.#overlayOf(cvar);
      overlay.url = true;
      overlay.server = null;
    } else if (kind === "temporary") {
      overlay ??= this.#overlayOf(cvar);
      overlay.temporary ??= cvar.string;
    } else if (overlay !== undefined) {
      // endServer, endTemporary
      if (kind === "endServer") overlay.server = null;
      overlay.temporary = null;
      if (overlay.url === false && overlay.server === null) {
        this.#overlays.delete(name);
      }
    }

    cvar.string = value;
    cvar.value = qAtof(cvar.string);
    if (source !== null) cvar.source = source;

    if (kind === "player" || kind === "server") {
      if (cvar.server === true && changed) {
        if (this.#serverBroadcast !== null) {
          this.#serverBroadcast(
            `"${cvar.name}" changed to "${cvar.string}"\n`,
          );
        }
      }

      // Save to localStorage if this cvar should be archived
      if (cvar.archive === true && changed && kind === "player") {
        this.#saveToStorage(cvar);
      }
    }

    if (changed) this.#notifyChanged(cvar);
  }

  /** A new overlay record: the value shown now is the player's. */
  #overlayOf(cvar: Cvar): CvarOverlay {
    const overlay: CvarOverlay = {
      player: cvar.string,
      url: false,
      server: null,
      temporary: null,
    };
    this.#overlays.set(cvar.name, overlay);
    return overlay;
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
   * (`cvarSetTransient`).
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

    this.#write(cvar, value, "url", "url");
  }

  /**
   * Web-only: sets a cvar for a while (r_bench). Nothing saves the value, and
   * any other write ends it.
   */
  setTemporary(varName: string, value: string): void {
    const cvar = this.findVar(varName);
    if (cvar === null || cvar.rom) return;
    this.#write(cvar, value, "temporary", null);
  }

  /** Web-only: puts back what setTemporary changed, if it still holds. */
  restoreTemporary(varName: string): void {
    const was = this.#overlays.get(varName)?.temporary ?? null;
    const cvar = this.findVar(varName);
    if (was === null || cvar === null) return;
    this.#write(cvar, was, "endTemporary", null);
  }

  /** Whether setTemporary's value is still in the cvar. */
  holdsTemporary(varName: string): boolean {
    return (this.#overlays.get(varName)?.temporary ?? null) !== null;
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
      // never scientific notation, which qAtof cannot parse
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
      this.state.cvarVars.delete(existing.name);
      variable.defaultString = variable.string;
      if (!variable.rom) variable.string = existing.string;
      if (existing.seta === true) {
        variable.archive = true;
        variable.seta = true;
      }
      variable.value = qAtof(variable.string);
      variable.autocvar = existing.autocvar;
      variable.source = existing.source;
      variable.sourceBeforeServer = existing.sourceBeforeServer;
      this.state.cvarVars.set(variable.name, variable);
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
    // values set before hostInit ends (default.cfg) as the default; this
    // port runs its configs after init, so the default is the value the code
    // registers, taken before a saved value replaces it.
    variable.defaultString = variable.string;
    variable.source = "code";
    variable.sourceBeforeServer = "code";

    // Check for saved value in localStorage (for archived cvars)
    if (variable.archive === true) {
      const savedValue = this.#loadFromStorage(variable.name);
      if (savedValue !== null) {
        variable.string = savedValue;
        variable.source = "stored";
      }
    }

    // parse the value
    variable.value = qAtof(variable.string);

    this.state.cvarVars.set(variable.name, variable);
  }

  /**
   * Creates a user-defined cvar if it does not already exist, returning null if
   * the name is a registered command (Quakespasm-Spiked `Cvar_Create`).
   */
  create(name: string, value: string): Cvar | null {
    const existing = this.findVar(name);
    if (existing !== null) {
      return existing; // already exists.
    }
    if (this.#cmdExists(name) === true) {
      return null;
    }

    const newvar = new Cvar(name, value);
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
      if (cvar.defaultString !== null) {
        if (cvar.string === cvar.defaultString) {
          this.#printf(`"${cvar.name}" is "${cvar.string}" (default)\n`);
        } else {
          this.#printf(
            `"${cvar.name}" is "${cvar.string}" (default: "${cvar.defaultString}")\n`,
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
    const vars = Array.from(this.state.cvarVars.values()).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const cvar of vars) {
      if (cvar.archive === true) {
        // Quakespasm-Spiked: a cvar made by set or seta exists only once seta
        // runs again
        const prefix = cvar.userdefined === true || cvar.seta === true ?
          "seta " :
          "";
        // neither a URL's value (cvarSetTransient), a remote server's
        // (cvarRestoreServerChanges) nor a temporary one is saved
        const string = this.#overlays.get(cvar.name)?.player ?? cvar.string;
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
    } else if (cvar.defaultString !== null) {
      // defaultString is set for every registered cvar
      this.#setInternal(cvar.name, cvar.defaultString, fromServer, source);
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
  sortedList(): Cvar[] {
    return Array.from(this.state.cvarVars.values()).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
  }

  /** Registers the cvar console commands (`cvarlist`, `toggle`, `cycle`, `inc`, `reset*`, `set`/`seta`, Ironwail `cvar.c`). */
  registerCommands(addCommand: CmdAddCommand): void {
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
      safePrintf: (fmt, ...args) => this.#safePrintf(fmt, ...args),
    };
    cvarRegisterCommands(addCommand, ops);
  }

  /** Clears server/URL overlays and callbacks, and optionally empties `state.cvarVars`. */
  reset(options?: CvarResetOptions): void {
    this.#overlays.clear();
    this.#serverBroadcast = null;
    this.#autocvarChanged = null;
    if (options?.clearVars === true) {
      this.state.cvarVars.clear();
    }
  }
}
