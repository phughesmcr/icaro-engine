/**
 * Dynamic console variable (`cvar_t`) registration, lookup, mutation, archiving,
 * and command-line handling, with web-only `SERVER_OK` / `URL_SAFE` trust
 * enforcement and persistent settings storage.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";
import {
  Storage_GetSetting,
  Storage_HasSettings,
  Storage_SetSetting,
} from "../../platform/storage_port.ts";
import {
  storage_port,
  STORAGE_RegisterPort,
} from "../../platform/userdata_port.ts";
import { Q_atof } from "../sz.ts";
import { SERVER_OK, type TrustFlags, URL_SAFE } from "../../platform/trust.ts";
import { Con_DPrintf, Con_Printf } from "../com_args.ts";
import {
  Cmd_Argc,
  Cmd_Argv,
  Cmd_Exists,
  Cmd_FromServer,
  Cmd_TextSource,
} from "./cmd_args.ts";
import type { cmd_add_command_t, CmdExecutionContext } from "./cmd_state.ts";
import { cvar_state } from "./cvar_state.ts";
import { Cvar_RegisterCommands, type CvarCommandOps } from "./cvar_cmds.ts";

export type { CvarDesc, TrustFlags };

// Callback for broadcasting server cvar changes (injected to avoid circular deps)
let serverBroadcast: ((msg: string) => void) | null = null;

/** Registers or clears the callback used to broadcast `server`-flagged cvar changes to clients. */
export function Cvar_SetServerBroadcast(
  fn: ((msg: string) => void) | null,
): void {
  serverBroadcast = fn;
}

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

/** The settings key of a directory's saved cvar; null is id1 */
export function Cvar_StorageKey(dir: string | null, name: string): string {
  return dir === null || dir === "id1" ?
    `${CVAR_STORAGE_PREFIX}${name}` :
    `${CVAR_STORAGE_PREFIX}${dir}/${name}`;
}

/** Saves an archived cvar's string value under the active game directory's settings key. */
function Cvar_SaveToStorage(cvar: cvar_t): void {
  if (Storage_HasSettings() === false) return;

  const key = Cvar_StorageKey(storage_port.gameDirs()[0] ?? null, cvar.name);
  if (Storage_SetSetting(key, cvar.string) === false) {
    // storage might be full or disabled
    Con_Printf(
      `Warning: Could not save cvar ${cvar.name} to localStorage\n`,
    );
  }
}

/** Loads a saved cvar value from persistent settings, walking active game directories down to `id1`. */
function Cvar_LoadFromStorage(name: string): string | null {
  if (Storage_HasSettings() === false) return null;
  for (const dir of storage_port.gameDirs()) {
    const saved = Storage_GetSetting(Cvar_StorageKey(dir, name));
    if (saved !== null) return saved;
  }
  return Storage_GetSetting(Cvar_StorageKey(null, name));
}

/**
 * Ironwail's cvarcallback-style tab completion: lists the cvar's values that
 * start with partial (Cvar_SetCompletion).
 */
export type cvar_completion_t = (variable: cvar_t, partial: string) => void;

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
    this.string = string.length > 0 ? string : "";
    this.archive = archive;
    this.server = server;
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

// Told of a change to an autocvar cvar (pr_edict.ts, injected to avoid
// circular deps)
let autocvarChanged: ((variable: cvar_t) => void) | null = null;

/** Registers or clears the callback invoked when an `autocvar`-flagged cvar changes (`pr_edict.ts`). */
export function Cvar_SetAutocvarCallback(
  fn: ((variable: cvar_t) => void) | null,
): void {
  autocvarChanged = fn;
}

function Cvar_Changed(variable: cvar_t): void {
  if (variable.autocvar === true && autocvarChanged !== null) {
    autocvarChanged(variable);
  }
}

function normalizeCvarDesc(desc: CvarDesc): cvar_t {
  // web-only: a cvar defined as a plain CvarDesc becomes a cvar_t in place
  // (callers keep reading .value on the same object reference). Fill in every
  // field cvar_t requires that a plain CvarDesc may leave out.
  const variable = desc as cvar_t;
  if (variable.archive === undefined) variable.archive = false;
  if (variable.server === undefined) variable.server = false;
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

// cvar_vars is cvar_state's (cvar_state.ts)

/** Finds a registered cvar by exact name, or returns null (WinQuake `cvar.c`). */
export function Cvar_FindVar(var_name: string): cvar_t | null {
  return cvar_state.cvar_vars.get(var_name) ?? null;
}

/** Returns a cvar's numeric value, or 0 if not registered (WinQuake `cvar.c`). */
export function Cvar_VariableValue(var_name: string): number {
  const cvar = Cvar_FindVar(var_name);
  if (cvar === null) {
    return 0;
  }
  return Q_atof(cvar.string);
}

/** Returns a cvar's string value, or `""` if not registered (WinQuake `cvar.c`). */
export function Cvar_VariableString(var_name: string): string {
  const cvar = Cvar_FindVar(var_name);
  if (cvar === null) {
    return "";
  }
  return cvar.string;
}

/**
 * Returns the most recently registered cvar whose name starts with `partial`,
 * or null if none matches (WinQuake `cvar.c` `Cvar_CompleteVariable`).
 */
export function Cvar_CompleteVariable(partial: string): string | null {
  if (partial.length === 0) {
    return null;
  }

  // check variables (newest first, matching WinQuake's prepended list)
  let match: string | null = null;
  for (const name of cvar_state.cvar_vars.keys()) {
    if (name.startsWith(partial)) {
      match = name;
    }
  }

  return match;
}

/**
 * Ironwail: sets the function that lists a cvar's values for console tab
 * completion. It is called as func( var, partial ) and adds each value with
 * Con_AddToTabList. Not in id's cvar.c.
 */
export function Cvar_SetCompletion(
  variable: cvar_t,
  func: cvar_completion_t,
): void {
  variable.completion = func;
}

// Deviation (web-only, no C equivalent): the cvars a remote server changed
// through svc_stufftext (cmd.ts Cbuf_AddServerText), each with the value it
// had before. A server's value is used but never saved: Cvar_Set skips
// localStorage, Cvar_WriteVariables writes the player's value, and
// CL_Disconnect puts the player's values back. A change by the player drops
// the entry, so the player's own value is saved as usual.
const cvar_server_saved = new Map<string, string>();

// Web-only: the cvars a URL parameter set for this page load (src/app/main.ts,
// ?cfg.<cvar>= in url_config.ts), each with the player's value from before.
// As with a server's value, the URL's value is used but never saved, and a
// change by the player drops the entry. Unlike a server's, it stays after a
// disconnect: it lasts until the page is closed.
const cvar_url_saved = new Map<string, string>();

/** Web-only: puts back every cvar a remote server changed (CL_Disconnect) */
export function Cvar_RestoreServerChanges(): void {
  for (const [name, string] of cvar_server_saved) {
    // never null: a registered cvar stays registered (Cvar_Unlink relinks)
    const cvar = Cvar_FindVar(name);
    if (cvar === null) continue;
    const changed = cvar.string !== string;
    cvar.string = string;
    cvar.value = Q_atof(string);
    cvar.source = cvar.source_before_server;
    if (changed) Cvar_Changed(cvar);
  }

  cvar_server_saved.clear();
}

/**
 * Web-only: sets a cvar for a server that isn't the player's own, outside the
 * command buffer (a CSQC program's cvar_set): as its stuffed command would, so
 * only a SERVER_OK cvar, not saved and put back on disconnect.
 */
export function Cvar_SetFromServer(var_name: string, value: string): void {
  const cvar = Cvar_FindVar(var_name);
  if (cvar === null || (cvar.flags & SERVER_OK) === 0) {
    Con_DPrintf("Server tried to set %s\n", var_name);
    return;
  }

  Cvar_Set(var_name, value, { fromServer: true });
}

/**
 * Updates a registered cvar's string and parsed numeric value (WinQuake
 * `cvar.c` `Cvar_Set`). Broadcasts `server` cvars, persists `archive` cvars
 * unless set by a remote server, and notifies `autocvar` listeners.
 */
export function Cvar_Set(
  var_name: string,
  value: string,
  options?: CvarSetOptions,
): void {
  const cvar = Cvar_FindVar(var_name);
  if (cvar === null) {
    // Internal error: caller referenced an unregistered cvar
    Con_Printf(`Cvar_Set: variable ${var_name} not found\n`);
    return;
  }

  const changed = cvar.string !== value;

  const fromServer = options?.fromServer !== undefined ?
    options.fromServer :
    Cmd_FromServer();
  if (fromServer === true) {
    if (cvar_server_saved.has(cvar.name) === false) {
      cvar_server_saved.set(cvar.name, cvar.string);
      cvar.source_before_server = cvar.source;
    }
  } else {
    cvar_server_saved.delete(cvar.name);
    cvar_url_saved.delete(cvar.name);
  }

  cvar.string = value;
  cvar.value = Q_atof(cvar.string);
  cvar.source = fromServer ? "stuffcmd" : (options?.source ?? "code");

  if (cvar.server === true && changed) {
    if (serverBroadcast !== null) {
      serverBroadcast(`"${cvar.name}" changed to "${cvar.string}"\n`);
    }
  }

  // Save to localStorage if this cvar should be archived
  if (cvar.archive === true && changed && fromServer === false) {
    Cvar_SaveToStorage(cvar);
  }

  if (changed) Cvar_Changed(cvar);
}

/**
 * Web-only: sets a cvar for this page load without saving it (a URL
 * parameter's value; see cvar_url_saved). Only a cvar with the URL_SAFE
 * flag; any other is refused. The saved config keeps the value
 * the cvar had before, until the player changes the cvar themselves.
 */
export function Cvar_SetTransient(var_name: string, value: string): void {
  const cvar = Cvar_FindVar(var_name);
  if (cvar === null) {
    Con_Printf(`Cvar_SetTransient: variable ${var_name} not found\n`);
    return;
  }
  // only a URL_SAFE cvar (platform/trust.ts): a cvar without the flag is
  // refused even if url_config.ts passed its value
  if ((cvar.flags & URL_SAFE) === 0) {
    Con_Printf(`Cvar_SetTransient: ${var_name} is not URL_SAFE\n`);
    return;
  }

  if (cvar_url_saved.has(cvar.name) === false) {
    // a remote server's change is not the player's value either
    const server = cvar_server_saved.get(cvar.name);
    cvar_url_saved.set(cvar.name, server === undefined ? cvar.string : server);
  }
  cvar_server_saved.delete(cvar.name);
  const changed = cvar.string !== value;
  cvar.string = value;
  cvar.value = Q_atof(cvar.string);
  cvar.source = "url";
  if (changed) Cvar_Changed(cvar);
}

/**
 * Formats a numeric value cleanly (no `.0` on integers, no trailing fractional
 * zeros) and assigns it via `Cvar_Set` (QuakeSpasm / Ironwail `cvar.c`).
 */
export function Cvar_SetValue(
  var_name: string,
  value: number,
  options?: CvarSetOptions,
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
    Cvar_Set(var_name, String(Math.trunc(froundValue)), options);
  } else if (Number.isFinite(value) === true) {
    // never scientific notation, which Q_atof cannot parse
    Cvar_Set(var_name, value.toFixed(6).replace(TRAILING_ZEROS, "$1"), options);
  } else {
    Cvar_Set(var_name, String(value), options);
  }
}

/** Adds a freestanding variable to the variable list. */
export function Cvar_RegisterVariable(desc: CvarDesc): void {
  const variable = normalizeCvarDesc(desc);

  // first check to see if it has already been defined
  const existing = Cvar_FindVar(variable.name);
  if (existing !== null && existing.userdefined === true) {
    // Deviation from Quakespasm-Spiked, which refuses: a set or seta that
    // ran before the engine registered this cvar made a stand-in. The
    // engine's cvar replaces it and takes its value, so the code doesn't
    // keep reading an unlinked cvar.
    cvar_state.cvar_vars.delete(existing.name);
    variable.default_string = variable.string;
    variable.string = existing.string;
    if (existing.seta === true) {
      variable.archive = true;
      variable.seta = true;
    }
    variable.value = Q_atof(variable.string);
    variable.autocvar = existing.autocvar;
    variable.source = existing.source;
    variable.source_before_server = existing.source_before_server;
    cvar_state.cvar_vars.set(variable.name, variable);
    return;
  }
  if (existing !== null) {
    Con_Printf(`Can't register variable ${variable.name}, already defined\n`);
    return;
  }

  // check for overlap with a command
  if (Cmd_Exists(variable.name) === true) {
    Con_Printf(`Cvar_RegisterVariable: ${variable.name} is a command\n`);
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
    const savedValue = Cvar_LoadFromStorage(variable.name);
    if (savedValue !== null) {
      variable.string = savedValue;
      variable.source = "stored";
    }
  }

  // parse the value
  variable.value = Q_atof(variable.string);

  cvar_state.cvar_vars.set(variable.name, variable);
}

/**
 * Cvar_Create -- spike (Quakespasm-Spiked): creates a cvar if it does not
 * already exist, otherwise does nothing. Returns null if the name is a
 * command (Quakespasm-Spiked's callers don't check for that; this port's do).
 */
export function Cvar_Create(name: string, value: string): cvar_t | null {
  const existing = Cvar_FindVar(name);
  if (existing !== null) {
    return existing; // already exists.
  }
  if (Cmd_Exists(name) === true) {
    return null;
  }

  const newvar = new cvar_t(name, value);
  newvar.userdefined = true;
  Cvar_RegisterVariable(newvar);
  return newvar;
}

/** Handles variable inspection and changing from the console */
export function Cvar_Command(ctx?: CmdExecutionContext): boolean {
  const cvar = Cvar_FindVar(Cmd_Argv(0));
  if (cvar === null) {
    return false;
  }

  // perform a variable print or set. Ironwail adds the default.
  if (Cmd_Argc() === 1) {
    if (cvar.default_string !== null) {
      if (cvar.string === cvar.default_string) {
        Con_Printf(`"${cvar.name}" is "${cvar.string}" (default)\n`);
      } else {
        Con_Printf(
          `"${cvar.name}" is "${cvar.string}" (default: "${cvar.default_string}")\n`,
        );
      }
    } else {
      Con_Printf(`"${cvar.name}" is "${cvar.string}"\n`);
    }

    return true;
  }

  const fromServer = ctx !== undefined ? ctx.fromServer : Cmd_FromServer();
  const source = ctx !== undefined ? ctx.textSource : Cmd_TextSource();
  Cvar_Set(cvar.name, Cmd_Argv(1), { fromServer, source });
  return true;
}

/**
 * Writes lines containing "set variable value" for all variables
 * with the archive flag set to true.
 */
export function Cvar_WriteVariables(): string {
  const lines: string[] = [];
  // Newest first, matching WinQuake's prepended cvar_vars list
  const vars = Array.from(cvar_state.cvar_vars.values());
  for (let i = vars.length - 1; i >= 0; i--) {
    const cvar = vars[i];
    if (cvar.archive === true) {
      // Quakespasm-Spiked: a cvar made by set or seta exists only once seta
      // runs again
      const prefix = cvar.userdefined === true || cvar.seta === true ?
        "seta " :
        "";
      // neither a URL's value (Cvar_SetTransient) nor a remote server's
      // (Cvar_RestoreServerChanges) is saved. The URL's map comes first: a
      // server change after it recorded the URL's value as the old one.
      const saved = cvar_url_saved.get(cvar.name) ??
        cvar_server_saved.get(cvar.name);
      const string = saved === undefined ? cvar.string : saved;
      lines.push(`${prefix}${cvar.name} "${string}"\n`);
    }
  }

  return lines.join("");
}

/** Resets a cvar to its registered `default_string` (QuakeSpasm `cvar.c` `Cvar_Reset`). */
export function Cvar_Reset(name: string, options?: CvarSetOptions): void {
  const cvar = Cvar_FindVar(name);
  if (cvar === null) {
    Con_Printf(`variable "${name}" not found\n`);
  } else if (cvar.default_string !== null) {
    // default_string is set for every registered cvar
    Cvar_Set(cvar.name, cvar.default_string, options);
  }
}

/** Returns all registered cvars sorted lexicographically by name (matching Ironwail's list order). */
export function Cvar_SortedList(): cvar_t[] {
  return Array.from(cvar_state.cvar_vars.values()).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
}

const cvarCommandOps: CvarCommandOps = {
  findVar: Cvar_FindVar,
  variableValue: Cvar_VariableValue,
  set: Cvar_Set,
  setValue: Cvar_SetValue,
  create: Cvar_Create,
  reset: Cvar_Reset,
  sortedList: Cvar_SortedList,
  argc: Cmd_Argc,
  argv: Cmd_Argv,
  textSource: Cmd_TextSource,
  printf: Con_Printf,
};

/** Registers the cvar console commands (`cvarlist`, `toggle`, `cycle`, `inc`, `reset*`, `set`/`seta`, Ironwail `cvar.c`). */
export function Cvar_Init(addCommand: cmd_add_command_t): void {
  Cvar_RegisterCommands(addCommand, cvarCommandOps);
}

INPUT_RegisterPort({
  cvarFindVar: Cvar_FindVar,
  cvarRegisterVariable: Cvar_RegisterVariable,
  cvarSetValue: Cvar_SetValue,
});

STORAGE_RegisterPort({
  cvarWriteVariables: Cvar_WriteVariables,
});
