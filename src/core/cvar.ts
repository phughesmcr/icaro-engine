// Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
// dynamic variable tracking

import { INPUT_RegisterPort } from "../platform/input_port.ts";
import type { CvarDesc } from "../platform/vid_state.ts";
import {
  Storage_GetSetting,
  Storage_HasSettings,
  Storage_SetSetting,
} from "../platform/storage_port.ts";
import {
  storage_port,
  STORAGE_RegisterPort,
} from "../platform/userdata_port.ts";

// cvar_t variables are used to hold scalar or string variables that can be
// changed or displayed at the console or prog code as well as accessed directly
// in C code.
//
// it is sufficient to initialize a cvar_t with just the first two fields, or
// you can add a ,true flag for variables that you want saved to the configuration
// file when the game is quit:
//
// Cvars must be registered before use, or they will have a 0 value instead of
// the float interpretation of the string. Generally, all cvar_t declarations
// should be registered in the appropriate init function before any console
// commands are executed:
// Cvar_RegisterVariable(host_framerate);

import { Q_atof } from "./sz.ts";
import { SERVER_OK, URL_SAFE } from "../platform/trust.ts";
import { Con_DPrintf, Con_Printf } from "./com_args.ts";
import {
  Cmd_Argc,
  Cmd_Argv,
  Cmd_Exists,
  Cmd_FromServer,
  Cmd_TextSource,
} from "./cmd_args.ts";
import { cmd_state } from "./cmd_state.ts";
import { cvar_state } from "./cvar_state.ts";

// Callback for broadcasting server cvar changes (injected to avoid circular deps)
let _serverBroadcast: ((msg: string) => void) | null = null;

export function Cvar_SetServerBroadcast(fn: (msg: string) => void): void {
  _serverBroadcast = fn;
}

// localStorage key prefix for saved cvars
const CVAR_STORAGE_PREFIX = "quake_cvar_";

// Deviation (web-only): an archived cvar is also saved as it changes, so it is
// there at registration, and without a config (a page can close and never write
// one). The saved config runs later and wins for the cvars it lists. Each game
// directory has its own, as it has its own config
// (host.ts): one without a value reads the directory below's, down to id1's,
// whose keys are the ones from before there was one per directory.

/** The settings key of a directory's saved cvar; null is id1 */
export function Cvar_StorageKey(dir: string | null, name: string): string {
  return dir === null || dir === "id1" ?
    CVAR_STORAGE_PREFIX + name :
    CVAR_STORAGE_PREFIX + dir + "/" + name;
}

// Save a cvar to persistent settings, as the running game directory's
function Cvar_SaveToStorage(_var: cvar_t): void {
  if (Storage_HasSettings() === false) return;

  const key = Cvar_StorageKey(storage_port.gameDirs()[0] ?? null, _var.name);
  if (Storage_SetSetting(key, _var.string) === false) {
    // storage might be full or disabled
    Con_Printf(
      "Warning: Could not save cvar " + _var.name + " to localStorage\n",
    );
  }
}

// Load a cvar from persistent settings (returns null if not found)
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

/**
 * A console variable. Cvar_RegisterVariable also takes a plain CvarDesc
 * (platform/vid_state.ts), which becomes a cvar_t when it is registered. A
 * CvarDesc may leave out the optional fields below, and registration leaves
 * them out too: every reader takes a missing one as false (or no completion).
 * The fields are `declare`d (no emitted class fields), so the object's layout
 * is the one the constructor builds, as before it was typed.
 */
export class cvar_t {
  declare name: string;
  declare string: string;
  /** set to true to cause it to be saved to vars.rc */
  declare archive?: boolean;
  /** notifies players when changed */
  declare server?: boolean;
  /** platform/trust.ts: SERVER_OK, URL_SAFE */
  declare flags: number;
  declare value: number;
  /** johnfitz: the value "reset" restores, set by Cvar_RegisterVariable */
  declare default_string: string | null;
  /** Quakespasm-Spiked's CVAR_USERDEFINED: made by set or seta (Cvar_Create) */
  declare userdefined?: boolean;
  /** Quakespasm-Spiked's CVAR_SETA: seta archived it, so the config says seta */
  declare seta?: boolean;
  /** Ironwail's CVAR_AUTOCVAR: a QuakeC autocvar_ global follows it */
  declare autocvar?: boolean;
  declare next: cvar_t | null;
  /**
   * Web-only: who set the value last. "code": registration or a call (the
   * engine, the game, QuakeC, the menu, a dev tool). "stored": the saved
   * setting registration read. "url": a URL parameter. "stuffcmd": a remote
   * server. "console": a cvar command from no file (typed, a key bind, the
   * command line, localcmd). Otherwise the file exec read the command from:
   * "default.cfg", "config.cfg", "autoexec.cfg", ... Always one of the
   * strings that exist already, so a set allocates none.
   */
  declare source?: string;
  /** the source from before a remote server's change */
  declare source_before_server?: string;
  /** Ironwail: console tab completion of values (Cvar_SetCompletion) */
  declare completion?: cvar_completion_t;

  constructor(
    name: string,
    string: string,
    archive = false,
    server = false,
    flags = 0,
  ) {
    this.name = name;
    this.string = string || "";
    this.archive = archive;
    this.server = server;
    this.flags = flags;
    this.value = Q_atof(this.string);
    this.default_string = null;
    this.userdefined = false;
    this.seta = false;
    this.autocvar = false;
    this.next = null;
    this.source = "code";
    this.source_before_server = "code";
  }
}

// Told of a change to an autocvar cvar (pr_edict.ts, injected to avoid
// circular deps)
let _autocvarChanged: ((variable: cvar_t) => void) | null = null;

export function Cvar_SetAutocvarCallback(
  fn: (variable: cvar_t) => void,
): void {
  _autocvarChanged = fn;
}

function Cvar_Changed(variable: cvar_t): void {
  if (variable.autocvar === true && _autocvarChanged !== null) {
    _autocvarChanged(variable);
  }
}

// cvar_vars is cvar_state's (cvar_state.ts)

// Name lookup for Cvar_FindVar, which runs for every console command and
// QuakeC cvar() call. C walks the cvar_vars list; this map holds the same
// cvars.
const cvar_map = new Map<string, cvar_t>();

export function Cvar_FindVar(var_name: string): cvar_t | null {
  const _var = cvar_map.get(var_name);
  return _var === undefined ? null : _var;
}

export function Cvar_VariableValue(var_name: string): number {
  const _var = Cvar_FindVar(var_name);
  if (!_var) {
    return 0;
  }
  return Q_atof(_var.string);
}

export function Cvar_VariableString(var_name: string): string {
  const _var = Cvar_FindVar(var_name);
  if (!_var) {
    return "";
  }
  return _var.string;
}

export function Cvar_CompleteVariable(partial: string): string | null {
  const len = partial.length;

  if (len === 0) {
    return null;
  }

  // check functions
  let _var = cvar_state.cvar_vars;
  while (_var) {
    if (_var.name.substring(0, len) === partial) {
      return _var.name;
    }
    _var = _var.next;
  }

  return null;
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
    const _var = Cvar_FindVar(name);
    if (_var === null) continue;
    const changed = _var.string !== string;
    _var.string = string;
    _var.value = Q_atof(string);
    _var.source = _var.source_before_server;
    if (changed) Cvar_Changed(_var);
  }

  cvar_server_saved.clear();
}

/**
 * Web-only: sets a cvar for a server that isn't the player's own, outside the
 * command buffer (a CSQC program's cvar_set): as its stuffed command would, so
 * only a SERVER_OK cvar, not saved and put back on disconnect.
 */
export function Cvar_SetFromServer(var_name: string, value: string): void {
  const _var = Cvar_FindVar(var_name);
  if (_var === null || (_var.flags & SERVER_OK) === 0) {
    Con_DPrintf("Server tried to set %s\n", var_name);
    return;
  }

  const was = cmd_state.cmd_server_text;
  cmd_state.cmd_server_text = true;
  try {
    Cvar_Set(var_name, value);
  } finally {
    cmd_state.cmd_server_text = was;
  }
}

export function Cvar_Set(var_name: string, value: string): void {
  const _var = Cvar_FindVar(var_name);
  if (!_var) {
    // there is an error in C code if this happens
    Con_Printf("Cvar_Set: variable " + var_name + " not found\n");
    return;
  }

  const changed = _var.string !== value;

  const fromServer = Cmd_FromServer();
  if (fromServer === true) {
    if (cvar_server_saved.has(_var.name) === false) {
      cvar_server_saved.set(_var.name, _var.string);
      _var.source_before_server = _var.source;
    }
  } else {
    cvar_server_saved.delete(_var.name);
    cvar_url_saved.delete(_var.name);
  }

  _var.string = value;
  _var.value = Q_atof(_var.string);
  // a cvar command names its own source afterwards (Cvar_FromCommand)
  _var.source = fromServer ? "stuffcmd" : "code";

  if (_var.server && changed) {
    if (_serverBroadcast != null) {
      _serverBroadcast(
        '"' + _var.name + '" changed to "' + _var.string + '"\n',
      );
    }
  }

  // Save to localStorage if this cvar should be archived
  if (_var.archive && changed && fromServer === false) {
    Cvar_SaveToStorage(_var);
  }

  if (changed) Cvar_Changed(_var);
}

/**
 * Web-only: sets a cvar for this page load without saving it (a URL
 * parameter's value; see cvar_url_saved). Only a cvar with the URL_SAFE
 * flag; any other is refused. The saved config keeps the value
 * the cvar had before, until the player changes the cvar themselves.
 */
export function Cvar_SetTransient(var_name: string, value: string): void {
  const _var = Cvar_FindVar(var_name);
  if (_var === null) {
    Con_Printf("Cvar_SetTransient: variable " + var_name + " not found\n");
    return;
  }
  // only a URL_SAFE cvar (platform/trust.ts): a cvar without the flag is
  // refused even if url_config.ts passed its value
  if ((_var.flags & URL_SAFE) === 0) {
    Con_Printf("Cvar_SetTransient: " + var_name + " is not URL_SAFE\n");
    return;
  }

  if (cvar_url_saved.has(_var.name) === false) {
    // a remote server's change is not the player's value either
    const server = cvar_server_saved.get(_var.name);
    cvar_url_saved.set(_var.name, server === undefined ? _var.string : server);
  }
  cvar_server_saved.delete(_var.name);
  const changed = _var.string !== value;
  _var.string = value;
  _var.value = Q_atof(_var.string);
  _var.source = "url";
  if (changed) Cvar_Changed(_var);
}

export function Cvar_SetValue(var_name: string, value: number): void {
  // As QuakeSpasm and Ironwail Cvar_SetValue, not id's va("%f"): an integer
  // has no decimals and a fraction no trailing zeros, so that a QuakeC that
  // prints the string (AD's scores: autocvar_skill) fits it. C's value is a
  // float, and (int) holds it only below 2^31.
  const f = Math.fround(value);
  if (f === Math.trunc(f) && Math.abs(f) < 0x80000000) {
    Cvar_Set(var_name, String(Math.trunc(f)));
  } else if (Number.isFinite(value) === true) {
    // never scientific notation, which Q_atof cannot parse
    Cvar_Set(var_name, value.toFixed(6).replace(/(\.\d+?)0+$/, "$1"));
  } else {
    Cvar_Set(var_name, String(value));
  }
}

/** Adds a freestanding variable to the variable list. */
export function Cvar_RegisterVariable(desc: CvarDesc): void {
  // web-only: a cvar defined as a plain CvarDesc becomes a cvar_t here: the
  // fields below fill in what cvar_t requires and a CvarDesc may leave out.
  // Its trust flags default to untrusted (platform/trust.ts).
  const variable = desc as cvar_t;
  if (variable.flags === undefined) variable.flags = 0;

  // first check to see if it has already been defined
  const existing = Cvar_FindVar(variable.name);
  if (existing !== null && existing.userdefined === true) {
    // Deviation from Quakespasm-Spiked, which refuses: a set or seta that
    // ran before the engine registered this cvar made a stand-in. The
    // engine's cvar replaces it and takes its value, so the code doesn't
    // keep reading an unlinked cvar.
    Cvar_Unlink(existing);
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
    Cvar_Link(variable);
    return;
  }
  if (existing !== null) {
    Con_Printf(
      "Can't register variable " + variable.name + ", already defined\n",
    );
    return;
  }

  // check for overlap with a command
  if (Cmd_Exists(variable.name)) {
    Con_Printf("Cvar_RegisterVariable: " + variable.name + " is a command\n");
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
  if (variable.archive) {
    const savedValue = Cvar_LoadFromStorage(variable.name);
    if (savedValue !== null) {
      variable.string = savedValue;
      variable.source = "stored";
    }
  }

  // parse the value
  variable.value = Q_atof(variable.string);

  Cvar_Link(variable);
}

// link the variable in
function Cvar_Link(variable: cvar_t): void {
  variable.next = cvar_state.cvar_vars;
  cvar_state.cvar_vars = variable;
  cvar_map.set(variable.name, variable);
}

function Cvar_Unlink(variable: cvar_t): void {
  if (cvar_state.cvar_vars === variable) {
    cvar_state.cvar_vars = variable.next;
  } else {
    let prev = cvar_state.cvar_vars;
    while (prev !== null && prev.next !== variable) {
      prev = prev.next;
    }
    if (prev !== null) prev.next = variable.next;
  }
  variable.next = null;
  cvar_map.delete(variable.name);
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
  if (Cmd_Exists(name)) {
    return null;
  }

  const newvar = new cvar_t(name, value);
  newvar.userdefined = true;
  Cvar_RegisterVariable(newvar);
  return newvar;
}

/**
 * Cvar_Set_f -- spike (Quakespasm-Spiked): the set and seta commands. Both
 * create the cvar if it is missing; seta also archives it. Takes a name and
 * a value only, as Quakespasm-Spiked does. Its setfl is not ported: the
 * userinfo and serverinfo flags it sets don't exist here.
 */
function Cvar_Set_f(): void {
  // q2: set name value flags
  // dp: set name value description
  // fte: set name some freeform value with spaces or whatever //description
  // to avoid politics, its easier to just stick with name+value only.
  const varname = Cmd_Argv(1);
  const varvalue = Cmd_Argv(2);
  if (Cmd_Argc() < 3) {
    Con_Printf(Cmd_Argv(0) + " <cvar> <value>\n");
    return;
  }
  if (Cmd_Argc() > 3) {
    // dp conflicts with fte/q2. play safe
    Con_Printf(
      "Warning: " + Cmd_Argv(0) + ' "' + varname +
        '" command with extra args\n',
    );
    return;
  }

  const _var = Cvar_Create(varname, varvalue);
  if (_var === null) {
    Con_Printf(Cmd_Argv(0) + ': "' + varname + '" is a command\n');
    return;
  }
  if (Cmd_Argv(0).toLowerCase() === "seta") {
    _var.archive = true;
    _var.seta = true;
  }
  Cvar_Set(_var.name, varvalue);
  Cvar_FromCommand(_var.name);
}

/**
 * Web-only: the running cvar command set this cvar (cvar_t.source). Only the
 * cvar commands say so: a set by code while another command runs (a map's
 * QuakeC cvar_set) stays "code".
 */
function Cvar_FromCommand(name: string): void {
  const _var = Cvar_FindVar(name);
  if (_var !== null) _var.source = Cmd_TextSource();
}

/** Handles variable inspection and changing from the console */
export function Cvar_Command(): boolean {
  const v = Cvar_FindVar(Cmd_Argv(0));
  if (!v) {
    return false;
  }

  // perform a variable print or set. Ironwail adds the default.
  if (Cmd_Argc() === 1) {
    if (v.default_string !== null) {
      if (v.string === v.default_string) {
        Con_Printf('"' + v.name + '" is "' + v.string + '" (default)\n');
      } else {
        Con_Printf(
          '"' + v.name + '" is "' + v.string + '" (default: "' +
            v.default_string + '")\n',
        );
      }
    } else {
      Con_Printf('"' + v.name + '" is "' + v.string + '"\n');
    }

    return true;
  }

  Cvar_Set(v.name, Cmd_Argv(1));
  Cvar_FromCommand(v.name);
  return true;
}

/**
 * Writes lines containing "set variable value" for all variables
 * with the archive flag set to true.
 */
export function Cvar_WriteVariables(): string {
  const lines: string[] = [];
  let _var = cvar_state.cvar_vars;
  while (_var) {
    if (_var.archive) {
      // Quakespasm-Spiked: a cvar made by set or seta exists only once seta
      // runs again
      const prefix = _var.userdefined === true || _var.seta === true ?
        "seta " :
        "";
      // neither a URL's value (Cvar_SetTransient) nor a remote server's
      // (Cvar_RestoreServerChanges) is saved. The URL's map comes first: a
      // server change after it recorded the URL's value as the old one.
      const saved = cvar_url_saved.get(_var.name) ??
        cvar_server_saved.get(_var.name);
      const string = saved === undefined ? _var.string : saved;
      lines.push(prefix + _var.name + ' "' + string + '"\n');
    }
    _var = _var.next;
  }

  return lines.join("");
}

// Cvar_Reset -- johnfitz
export function Cvar_Reset(name: string): void {
  const _var = Cvar_FindVar(name);
  if (_var === null) {
    Con_Printf('variable "' + name + '" not found\n');
  } else if (_var.default_string !== null) {
    // default_string is set for every registered cvar
    Cvar_Set(_var.name, _var.default_string);
  }
}

// cvar_vars sorted by name: Ironwail keeps its list in that order
function Cvar_SortedList(): cvar_t[] {
  const list: cvar_t[] = [];
  for (let _var = cvar_state.cvar_vars; _var !== null; _var = _var.next) {
    list.push(_var);
  }
  return list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// Cvar_List_f -- johnfitz
function Cvar_List_f(): void {
  const partial = Cmd_Argc() > 1 ? Cmd_Argv(1) : null;

  let count = 0;
  for (const _var of Cvar_SortedList()) {
    if (partial !== null && _var.name.startsWith(partial) !== true) {
      continue;
    }
    Con_Printf(
      (_var.archive ? "*" : " ") + (_var.server ? "s" : " ") +
        " " + _var.name + ' "' + _var.string + '"\n',
    );
    count++;
  }

  Con_Printf(
    count + " cvars" +
      (partial !== null ? ' beginning with "' + partial + '"' : "") + "\n",
  );
}

// Cvar_Inc_f -- johnfitz
function Cvar_Inc_f(): void {
  switch (Cmd_Argc()) {
    default:
    case 1:
      Con_Printf("inc <cvar> [amount] : increment cvar\n");
      break;
    case 2:
      Cvar_SetValue(Cmd_Argv(1), Cvar_VariableValue(Cmd_Argv(1)) + 1);
      Cvar_FromCommand(Cmd_Argv(1));
      break;
    case 3:
      Cvar_SetValue(
        Cmd_Argv(1),
        Cvar_VariableValue(Cmd_Argv(1)) + Q_atof(Cmd_Argv(2)),
      );
      Cvar_FromCommand(Cmd_Argv(1));
      break;
  }
}

// Cvar_Toggle_f -- johnfitz
function Cvar_Toggle_f(): void {
  switch (Cmd_Argc()) {
    default:
    case 1:
      Con_Printf("toggle <cvar> : toggle cvar\n");
      break;
    case 2:
      if (Cvar_VariableValue(Cmd_Argv(1)) !== 0) {
        Cvar_Set(Cmd_Argv(1), "0");
      } else {
        Cvar_Set(Cmd_Argv(1), "1");
      }
      Cvar_FromCommand(Cmd_Argv(1));
      break;
  }
}

// Cvar_HasValue
//
// Ironwail: a value that reads as a number (sscanf "%f") matches the cvar's
// value, anything else its string. Compared as floats, as C does. Unlike
// sscanf, this doesn't read inf, nan or hex as numbers; those compare as
// strings.
const CVAR_FLOAT_PREFIX = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/;

function Cvar_HasValue(_var: cvar_t, value: string): boolean {
  const m = CVAR_FLOAT_PREFIX.exec(value);
  if (m !== null) {
    return Math.fround(parseFloat(m[0])) === Math.fround(_var.value);
  }
  return value === _var.string;
}

// Cvar_Cycle_f -- johnfitz
//
// cycle and cycleback
function Cvar_Cycle_f(): void {
  const argc = Cmd_Argc();
  if (argc < 3) {
    Con_Printf(
      Cmd_Argv(0) +
        " <cvar> <value list>: cycle cvar through a list of values\n",
    );
    return;
  }

  const _var = Cvar_FindVar(Cmd_Argv(1));
  if (_var === null) {
    Con_Printf('Cvar "' + Cmd_Argv(1) + '" not found\n');
    return;
  }

  // loop through the args until you find one that matches the current cvar value.
  // yes, this will get stuck on a list that contains the same value twice.
  // it's not worth dealing with, and i'm not even sure it can be dealt with.
  let i;
  if (Cmd_Argv(0).toLowerCase() === "cycle") { // forward
    for (i = 2; i < argc; i++) {
      if (Cvar_HasValue(_var, Cmd_Argv(i))) {
        break;
      }
    }
    if (++i >= argc) {
      i = 2;
    }
  } else { // backward
    for (i = argc - 1; i >= 2; i--) {
      if (Cvar_HasValue(_var, Cmd_Argv(i))) {
        break;
      }
    }
    if (--i < 2) {
      i = argc - 1;
    }
  }

  Cvar_Set(_var.name, Cmd_Argv(i));
  Cvar_FromCommand(_var.name);
}

// Cvar_Reset_f -- johnfitz
function Cvar_Reset_f(): void {
  switch (Cmd_Argc()) {
    default:
    case 1:
      Con_Printf("reset <cvar> : reset cvar to default\n");
      break;
    case 2:
      Cvar_Reset(Cmd_Argv(1));
      Cvar_FromCommand(Cmd_Argv(1));
      break;
  }
}

// Cvar_ResetAll_f -- johnfitz
function Cvar_ResetAll_f(): void {
  for (const _var of Cvar_SortedList()) {
    Cvar_Reset(_var.name);
    Cvar_FromCommand(_var.name);
  }
}

// Cvar_ResetCfg_f -- QuakeSpasm
//
// Resets the archived cvars, the ones a config saves
function Cvar_ResetCfg_f(): void {
  for (const _var of Cvar_SortedList()) {
    if (_var.archive) {
      Cvar_Reset(_var.name);
      Cvar_FromCommand(_var.name);
    }
  }
}

// Cvar_Init -- johnfitz
//
// Registers the cvar commands (Ironwail; id's cvar.c has none)
export function Cvar_Init(): void {
  cmd_state.Cmd_AddCommand("cvarlist", Cvar_List_f);
  cmd_state.Cmd_AddCommand("toggle", Cvar_Toggle_f);
  cmd_state.Cmd_AddCommand("cycle", Cvar_Cycle_f);
  cmd_state.Cmd_AddCommand("cycleback", Cvar_Cycle_f);
  cmd_state.Cmd_AddCommand("inc", Cvar_Inc_f);
  cmd_state.Cmd_AddCommand("reset", Cvar_Reset_f);
  cmd_state.Cmd_AddCommand("resetall", Cvar_ResetAll_f);
  cmd_state.Cmd_AddCommand("resetcfg", Cvar_ResetCfg_f);
  cmd_state.Cmd_AddCommand("set", Cvar_Set_f); // Quakespasm-Spiked
  cmd_state.Cmd_AddCommand("seta", Cvar_Set_f); // Quakespasm-Spiked
}

INPUT_RegisterPort({
  cvarFindVar: Cvar_FindVar,
  cvarRegisterVariable: Cvar_RegisterVariable,
  cvarSetValue: Cvar_SetValue,
});

STORAGE_RegisterPort({
  cvarWriteVariables: Cvar_WriteVariables,
});
