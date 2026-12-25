/**
 * Console variable functions (`Cvar_*`) over `cvarState` and the `Cvar` class
 * with web-only `SERVER_OK` / `URL_SAFE` trust enforcement, overlay rollback,
 * and persistent settings storage.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import type { CvarDesc } from "../platform/cvar_desc.ts";
import { SERVER_OK, type TrustFlags, URL_SAFE } from "../platform/trust.ts";
import { qAtof } from "../util/tokenize.ts";
import { saveBase } from "../platform/save_names.ts";
import {
  storageGetSetting,
  storageHasSettings,
  storageListSettingKeys,
  storageSetSetting,
} from "../platform/ports/storage_port.ts";
import { storagePort } from "../platform/ports/userdata_port.ts";
import { type CmdExecutionContext, cmdState } from "./cmd_state.ts";
import { conDPrintf, conPrintf } from "./print.ts";
import { type CvarOverlay, cvarState } from "./cvar_state.ts";

// localStorage key prefix for id's data's saved cvars; another base's is
// <base>_cvar_, as its config is <base>_config (host.ts)
const CVAR_STORAGE_PREFIX = "quake_cvar_";
// A cvar a program registers as saved lives under its own prefix, so that its
// name can't reach an engine cvar's key or another setting's, and an engine
// cvar made later with that name doesn't read it: quake_progcvar_ and
// <base>_progcvar_.
const PROGRAM_STORAGE_PREFIX = "quake_progcvar_";
/** Saved cvars of programs alive at once (the program's registercvar) */
export const MAX_PROGRAM_CVARS = 64;
/** Settings keys of programs' cvars kept at once, over every game directory */
const MAX_PROGRAM_KEYS = 256;
/** The longest value of a program's cvar that is saved */
const MAX_PROGRAM_VALUE = 1024;
/** What a name a program may save is made of: no `/`, which the key's directory uses */
const PROGRAM_CVAR_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** A settings key of a program's saved cvar, in any base */
const PROGRAM_KEY = /^[a-z0-9]+_progcvar_/;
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
  | "localcmd"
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
  program = false,
): string {
  const prefix = program ?
    (base === "" ? PROGRAM_STORAGE_PREFIX : base + "_progcvar_") :
    (base === "" ? CVAR_STORAGE_PREFIX : base + "_cvar_");
  return dir === null || dir === "id1" ?
    `${prefix}${name}` :
    `${prefix}${dir}/${name}`;
}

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
  /**
   * Web-only: true for a cvar a program of the player's own registered as
   * saved (`registercvar`'s flag): kept in the settings under its own keys,
   * and not in the written config.
   */
  declare program: boolean;
  /** True when mirrored by a QuakeC `autocvar_*` global (Ironwail `CVAR_AUTOCVAR`). */
  declare autocvar: boolean;
  /**
   * Web-only: who set the value last. `"code"`: registration or a call (the
   * engine, the game, QuakeC, the menu, a dev tool). `"stored"`: the saved
   * setting registration read. `"url"`: a URL parameter. `"stuffcmd"`: a remote
   * server. `"localcmd"`: a cvar command the server's QuakeC queued.
   * `"console"`: one from no file (typed, a key bind, the command line, the
   * client's QuakeC). Otherwise the file `exec` read the command from:
   * `"default.cfg"`, `"config.cfg"`, `"autoexec.cfg"`, etc.
   */
  declare source: CvarSource;
  /** Previous `source` saved before a remote server overrode the cvar. */
  declare sourceBeforeServer: CvarSource;
  /**
   * Called after each change of the value, or null (cvarSetCallback).
   * @see QuakeSpasm Quake/cvar.h cvar_t callback
   */
  declare callback: ((variable: Cvar) => void) | null;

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
    this.program = false;
    this.source = "code";
    this.sourceBeforeServer = "code";
    this.callback = null;
  }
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
  if (variable.program === undefined) variable.program = false;
  if (variable.source === undefined) variable.source = "code";
  if (variable.sourceBeforeServer === undefined) {
    variable.sourceBeforeServer = "code";
  }
  if (variable.callback === undefined) variable.callback = null;
  return variable;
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

/** Registers or clears the callback used to broadcast `server`-flagged cvar changes to clients. */
export function cvarSetServerBroadcast(
  fn: ((msg: string) => void) | null,
): void {
  cvarState.serverBroadcast = fn;
}

/** Registers or clears the callback invoked when an `autocvar`-flagged cvar changes (`progs_init.ts`). */
export function cvarSetAutocvarCallback(
  fn: ((variable: Cvar) => void) | null,
): void {
  cvarState.autocvarChanged = fn;
}

/**
 * Web-only: registers or clears the callback invoked when any cvar's value
 * changes (the server Worker's cvar mirror).
 */
export function cvarSetChangeListener(
  fn: ((variable: Cvar) => void) | null,
): void {
  cvarState.changeListener = fn;
}

/**
 * Web-only: who the command running now came from, as `Cvar.source` records it:
 * `"stuffcmd"` for a remote server's, else the file `exec` read it from.
 */
export function cvarTextSource(): string {
  return cmdState.execCtx.fromServer ? "stuffcmd" : cmdState.execCtx.textSource;
}

/**
 * Sets the function called after each change of variable's value, or null.
 * @see QuakeSpasm Quake/cvar.c Cvar_SetCallback
 */
export function cvarSetCallback(
  variable: Cvar,
  fn: ((variable: Cvar) => void) | null,
): void {
  variable.callback = fn;
}

function notifyChanged(variable: Cvar): void {
  if (variable.callback !== null) variable.callback(variable);
  if (variable.autocvar === true && cvarState.autocvarChanged !== null) {
    cvarState.autocvarChanged(variable);
  }
  if (cvarState.changeListener !== null) cvarState.changeListener(variable);
}

function saveToStorage(cvar: Cvar): void {
  if (storageHasSettings() === false) return;

  const program = cvar.program === true;
  const key = cvarStorageKey(
    storagePort.gameDirs()[0] ?? null,
    cvar.name,
    saveBase(),
    program,
  );
  if (program === true) {
    // a program's cvar may not fill the store
    if (cvar.string.length > MAX_PROGRAM_VALUE) {
      conPrintf(`Warning: ${cvar.name} is too long to save\n`);
      return;
    }
    if (storageGetSetting(key) === null) {
      let kept = 0;
      for (const k of storageListSettingKeys()) {
        if (PROGRAM_KEY.test(k) === true) kept++;
      }
      if (kept >= MAX_PROGRAM_KEYS) {
        conPrintf(`Warning: Could not save cvar ${cvar.name}, too many\n`);
        return;
      }
    }
  }
  if (storageSetSetting(key, cvar.string) === false) {
    // storage might be full or disabled
    conPrintf(
      `Warning: Could not save cvar ${cvar.name} to localStorage\n`,
    );
  }
}

function loadFromStorage(name: string, program = false): string | null {
  if (storageHasSettings() === false) return null;
  const base = saveBase();
  for (const dir of storagePort.gameDirs()) {
    const saved = storageGetSetting(cvarStorageKey(dir, name, base, program));
    if (saved !== null) return saved;
  }
  return storageGetSetting(cvarStorageKey(null, name, base, program));
}

/** Whether a settings key is a program's saved cvar (the server Worker passes these to the page). */
export function cvarIsProgramKey(key: string): boolean {
  return PROGRAM_KEY.test(key);
}

/** Finds a registered cvar by exact name, or returns null (WinQuake `cvar.c`). */
export function cvarFindVar(varName: string): Cvar | null {
  return cvarState.cvarVars.get(varName) ?? null;
}

/** Returns a cvar's numeric value, or 0 if not registered (WinQuake `cvar.c`). */
export function cvarVariableValue(varName: string): number {
  const cvar = cvarFindVar(varName);
  if (cvar === null) {
    return 0;
  }
  return qAtof(cvar.string);
}

/** Returns a cvar's string value, or `""` if not registered (WinQuake `cvar.c`). */
export function cvarVariableString(varName: string): string {
  const cvar = cvarFindVar(varName);
  if (cvar === null) {
    return "";
  }
  return cvar.string;
}

/**
 * Web-only: restores every cvar a remote server changed, and forgets which of
 * its blocked lines printed a notice (`clDisconnect`).
 */
export function cvarRestoreServerChanges(): void {
  for (const [name, overlay] of cvarState.overlays) {
    if (overlay.server === null) continue;
    const cvar = cvarFindVar(name);
    if (cvar === null) {
      cvarState.overlays.delete(name);
      continue;
    }
    write(cvar, overlay.server, "endServer", cvar.sourceBeforeServer);
  }
  cmdState.blockedServerNames.clear();
}

/**
 * Web-only: sets a cvar for a remote server outside the command buffer (CSQC
 * `cvar_set`), allowing only `SERVER_OK` cvars without persisting them.
 */
export function cvarSetFromServer(varName: string, value: string): void {
  const cvar = cvarFindVar(varName);
  if (cvar === null || (cvar.flags & SERVER_OK) === 0) {
    conDPrintf("Server tried to set %s\n", varName);
    return;
  }

  setInternal(varName, value, true, "stuffcmd");
}

function setInternal(
  varName: string,
  value: string,
  fromServer: boolean,
  source: CvarSource,
  writeRom = false,
): void {
  const cvar = cvarFindVar(varName);
  if (cvar === null) {
    // Internal error: caller referenced an unregistered cvar
    conPrintf(`Cvar_Set: variable ${varName} not found\n`);
    return;
  }
  if (cvar.rom && !writeRom) return;

  if (fromServer === true) {
    write(cvar, value, "server", "stuffcmd");
  } else {
    write(cvar, value, "player", source);
  }
}

/**
 * Every write to a cvar's value: it updates the shown value and the cvar's
 * overlay record, which keeps what `writeVariables` emits, and decides
 * whether to broadcast, save and notify. `source` is null where the cvar's
 * stays.
 */
function write(
  cvar: Cvar,
  value: string,
  kind: CvarWrite,
  source: CvarSource | null,
): void {
  const name = cvar.name;
  let overlay = cvarState.overlays.get(name);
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
      cvarState.overlays.delete(name);
    } else {
      overlay ??= overlayOf(cvar);
      if (overlay.server === null) {
        overlay.server = cvar.string;
        cvar.sourceBeforeServer = cvar.source;
      }
    }
  } else if (kind === "url") {
    // a remote server's change is not the player's value either
    overlay ??= overlayOf(cvar);
    overlay.url = true;
    overlay.server = null;
  } else if (kind === "temporary") {
    overlay ??= overlayOf(cvar);
    overlay.temporary ??= cvar.string;
  } else if (overlay !== undefined) {
    // endServer, endTemporary
    if (kind === "endServer") overlay.server = null;
    overlay.temporary = null;
    if (overlay.url === false && overlay.server === null) {
      cvarState.overlays.delete(name);
    }
  }

  cvar.string = value;
  cvar.value = qAtof(cvar.string);
  if (source !== null) cvar.source = source;

  if (kind === "player" || kind === "server") {
    if (cvar.server === true && changed) {
      if (cvarState.serverBroadcast !== null) {
        cvarState.serverBroadcast(
          `"${cvar.name}" changed to "${cvar.string}"\n`,
        );
      }
    }

    // Save to localStorage if this cvar should be archived
    if (
      (cvar.archive === true || cvar.program === true) && changed &&
      kind === "player"
    ) {
      saveToStorage(cvar);
    }
  }

  if (changed) notifyChanged(cvar);
}

/** A new overlay record: the value shown now is the player's. */
function overlayOf(cvar: Cvar): CvarOverlay {
  const overlay: CvarOverlay = {
    player: cvar.string,
    url: false,
    server: null,
    temporary: null,
  };
  cvarState.overlays.set(cvar.name, overlay);
  return overlay;
}

/**
 * Updates a registered cvar's string and parsed numeric value (WinQuake
 * `cvar.c` `Cvar_Set`). Broadcasts `server` cvars, persists `archive` cvars
 * unless set by a remote server, and notifies `autocvar` listeners.
 */
export function cvarSet(
  varName: string,
  value: string,
  options?: CvarSetOptions,
): void {
  const fromServer = options?.fromServer !== undefined ?
    options.fromServer :
    cmdState.execCtx.fromServer;
  const source = options?.source ?? "code";
  setInternal(varName, value, fromServer, source);
}

/**
 * Sets a cvar whether or not it is read-only: the engine's own writes.
 * @see QuakeSpasm Quake/cvar.c Cvar_SetROM
 */
export function cvarSetROM(varName: string, value: string): void {
  setInternal(varName, value, false, "code", true);
}

/**
 * Web-only: sets a `URL_SAFE` cvar for this page load without saving it
 * (`cvarSetTransient`).
 */
export function cvarSetTransient(varName: string, value: string): void {
  const cvar = cvarFindVar(varName);
  if (cvar === null) {
    conPrintf(`Cvar_SetTransient: variable ${varName} not found\n`);
    return;
  }
  // only a URL_SAFE cvar (platform/trust.ts): a cvar without the flag is
  // refused even if url_config.ts passed its value
  if ((cvar.flags & URL_SAFE) === 0) {
    conPrintf(`Cvar_SetTransient: ${varName} is not URL_SAFE\n`);
    return;
  }

  write(cvar, value, "url", "url");
}

/**
 * Web-only: sets a cvar for a while (r_bench). Nothing saves the value, and
 * any other write ends it.
 */
export function cvarSetTemporary(varName: string, value: string): void {
  const cvar = cvarFindVar(varName);
  if (cvar === null || cvar.rom) return;
  write(cvar, value, "temporary", null);
}

/** Web-only: puts back what setTemporary changed, if it still holds. */
export function cvarRestoreTemporary(varName: string): void {
  const was = cvarState.overlays.get(varName)?.temporary ?? null;
  const cvar = cvarFindVar(varName);
  if (was === null || cvar === null) return;
  write(cvar, was, "endTemporary", null);
}

/** Whether setTemporary's value is still in the cvar. */
export function cvarHoldsTemporary(varName: string): boolean {
  return (cvarState.overlays.get(varName)?.temporary ?? null) !== null;
}

function setValueInternal(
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
    setInternal(
      varName,
      String(Math.trunc(froundValue)),
      fromServer,
      source,
    );
  } else if (Number.isFinite(value) === true) {
    // never scientific notation, which qAtof cannot parse
    setInternal(
      varName,
      value.toFixed(6).replace(TRAILING_ZEROS, "$1"),
      fromServer,
      source,
    );
  } else {
    setInternal(varName, String(value), fromServer, source);
  }
}

/**
 * Formats a numeric value cleanly (no `.0` on integers, no trailing
 * fractional zeros) and assigns it via `set` (QuakeSpasm / Ironwail `cvar.c`).
 */
export function cvarSetValue(
  varName: string,
  value: number,
  options?: CvarSetOptions,
): void {
  const fromServer = options?.fromServer !== undefined ?
    options.fromServer :
    cmdState.execCtx.fromServer;
  const source = options?.source ?? "code";
  setValueInternal(varName, value, fromServer, source);
}

/** Adds a freestanding variable to the variable registry (WinQuake `cvar.c`). */
export function cvarRegisterVariable(desc: CvarDesc): void {
  const variable = normalizeCvarDesc(desc);

  // first check to see if it has already been defined
  const existing = cvarFindVar(variable.name);
  if (existing !== null && existing.userdefined === true) {
    // Deviation from Quakespasm-Spiked, which refuses: a set or seta that
    // ran before the engine registered this cvar made a stand-in. The
    // engine's cvar replaces it and takes its value, so the code doesn't
    // keep reading an unlinked cvar.
    cvarState.cvarVars.delete(existing.name);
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
    cvarState.cvarVars.set(variable.name, variable);
    return;
  }
  if (existing !== null) {
    conPrintf(
      `Can't register variable ${variable.name}, already defined\n`,
    );
    return;
  }

  // check for overlap with a command
  if (cmdState.cmdFunctions.has(variable.name) === true) {
    conPrintf(`Cvar_RegisterVariable: ${variable.name} is a command\n`);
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
    const savedValue = loadFromStorage(variable.name);
    if (savedValue !== null) {
      variable.string = savedValue;
      variable.source = "stored";
    }
  } else if (variable.program === true) {
    const savedValue = loadFromStorage(variable.name, true);
    if (savedValue !== null && savedValue.length <= MAX_PROGRAM_VALUE) {
      variable.string = savedValue;
      variable.source = "stored";
    }
  }

  // parse the value
  variable.value = qAtof(variable.string);

  cvarState.cvarVars.set(variable.name, variable);
}

/**
 * Creates a user-defined cvar if it does not already exist, returning null if
 * the name is a registered command (Quakespasm-Spiked `Cvar_Create`).
 */
export function cvarCreate(name: string, value: string): Cvar | null {
  const existing = cvarFindVar(name);
  if (existing !== null) {
    return existing; // already exists.
  }
  if (cmdState.cmdFunctions.has(name) === true) {
    return null;
  }

  const newvar = new Cvar(name, value);
  newvar.userdefined = true;
  cvarRegisterVariable(newvar);
  return newvar;
}

/**
 * Web-only: creates a cvar a program of the player's own registers as saved
 * (`registercvar`'s flag). It is a user-defined cvar whose value is kept in
 * the settings per game directory, under keys of its own; a saved value
 * replaces `value` here. Null for a name that can't be saved (anything but
 * letters, digits and `_.-`, up to 64), a command, a cvar that exists, or when
 * `MAX_PROGRAM_CVARS` are alive.
 */
export function cvarCreateProgram(name: string, value: string): Cvar | null {
  if (PROGRAM_CVAR_NAME.test(name) === false) return null;
  if (cvarFindVar(name) !== null) return null;
  if (cmdState.cmdFunctions.has(name) === true) return null;
  let alive = 0;
  for (const cvar of cvarState.cvarVars.values()) {
    if (cvar.program === true) alive++;
  }
  if (alive >= MAX_PROGRAM_CVARS) return null;

  const newvar = new Cvar(name, value);
  newvar.userdefined = true;
  newvar.program = true;
  cvarRegisterVariable(newvar);
  // a server in a Worker tells the page, which has no other way to know it
  if (cvarState.changeListener !== null) cvarState.changeListener(newvar);
  return newvar;
}

/** Handles variable inspection and changing from the console (WinQuake `Cvar_Command`). */
export function cvarCommand(ctx?: CmdExecutionContext): boolean {
  const cmdLine = cmdState.line;

  const cvar = cvarFindVar(cmdLine.argv(0));
  if (cvar === null) {
    return false;
  }

  // perform a variable print or set. Ironwail adds the default.
  if (cmdLine.argc === 1) {
    if (cvar.defaultString !== null) {
      if (cvar.string === cvar.defaultString) {
        conPrintf(`"${cvar.name}" is "${cvar.string}" (default)\n`);
      } else {
        conPrintf(
          `"${cvar.name}" is "${cvar.string}" (default: "${cvar.defaultString}")\n`,
        );
      }
    } else {
      conPrintf(`"${cvar.name}" is "${cvar.string}"\n`);
    }

    return true;
  }

  const fromServer = ctx !== undefined ?
    ctx.fromServer :
    cmdState.execCtx.fromServer;
  const source = ctx !== undefined ? ctx.textSource : cvarTextSource();
  setInternal(cvar.name, cmdLine.argv(1), fromServer, source);
  return true;
}

/**
 * Writes lines containing archived variables (and `seta` prefixes for
 * user-defined/seta cvars), sorted by name as in QuakeSpasm and Ironwail,
 * whose cvar list is kept sorted (id's is newest first).
 * @see Ironwail Quake/cvar.c Cvar_WriteVariables
 */
export function cvarWriteVariables(): string {
  const lines: string[] = [];
  // strcmp order, not the locale's
  const vars = Array.from(cvarState.cvarVars.values()).sort((a, b) =>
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
      const string = cvarState.overlays.get(cvar.name)?.player ?? cvar.string;
      lines.push(`${prefix}${cvar.name} "${string}"\n`);
    }
  }

  return lines.join("");
}

function resetVariableInternal(
  name: string,
  fromServer: boolean,
  source: CvarSource,
): void {
  const cvar = cvarFindVar(name);
  if (cvar === null) {
    conPrintf(`variable "${name}" not found\n`);
  } else if (cvar.defaultString !== null) {
    // defaultString is set for every registered cvar
    setInternal(cvar.name, cvar.defaultString, fromServer, source);
  }
}

/** Resets a single cvar to its registered `default_string` (QuakeSpasm `Cvar_Reset`). */
export function cvarReset(name: string, options?: CvarSetOptions): void {
  const fromServer = options?.fromServer !== undefined ?
    options.fromServer :
    cmdState.execCtx.fromServer;
  const source = options?.source ?? "code";
  resetVariableInternal(name, fromServer, source);
}

/** Returns all registered cvars sorted lexicographically by name (matching Ironwail's list order). */
export function cvarSortedList(): Cvar[] {
  return Array.from(cvarState.cvarVars.values()).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
}
