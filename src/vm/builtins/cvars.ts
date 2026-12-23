/**
 * The QuakeC builtins that read and set console variables (cvar, cvar_set,
 * cvar_string) and edit infostrings (infoadd, infoget).
 *
 * Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
 *
 * @module
 */

import { conDPrintf, conWarning } from "../../console/print.ts";
import { comBaseGameDirName, comModDirs } from "../../fs/game_files.ts";
import { OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_RETURN } from "../opcodes.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../progs.ts";
import { prGlobalString, prSetTempString } from "../progs_strings.ts";
import {
  cvarCreate,
  cvarCreateProgram,
  cvarFindVar,
  cvarSet,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { pfVarString } from "./core.ts";
import { MAXSTRINGLENGTH } from "./strings.ts";

/**
 * float cvar (string)
 * @see WinQuake/pr_cmds.c PF_cvar
 */
export function pfCvar(): void {
  const str = prGlobalString(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, cvarVariableValue(str));
}

/**
 * float cvar (string)
 * @see WinQuake/pr_cmds.c PF_cvar_set
 */
export function pfCvarSet(): void {
  const varName = prGlobalString(OFS_PARM0);
  const val = prGlobalString(OFS_PARM1);
  // Deviation from id, QuakeSpasm and Ironwail, whose Cvar_Set prints
  // "Cvar_Set: variable %s not found" on every failed QuakeC cvar_set: here
  // that is a developer message, as a QuakeC mod's mistake isn't the player's.
  // The console's set command still reports it (cvar_registry.ts).
  if (cvarFindVar(varName) === null) {
    conDPrintf("Cvar_Set: variable %s not found\n", varName);
    return;
  }
  cvarSet(varName, val);
}

/**
 * string(infostring old, string key, string value, ...) infoadd = #226: the
 * `\key\value` string with the key set, or dropped for an empty value
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infoadd
 */
export function pfInfoadd(): void {
  const info = prGlobalString(OFS_PARM0);
  const key = prGlobalString(OFS_PARM1);
  const value = pfVarString(2);
  if (key === "") {
    prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
    return;
  }

  // copy every other pair
  let out = "";
  let i = 0;
  while (i < info.length) {
    const start = i;
    if (info[i++] !== "\\") break;
    if (info.startsWith(key + "\\", i)) {
      i += key.length + 1;
      while (i < info.length && info[i] !== "\\") i++;
    } else {
      while (i < info.length && info[i] !== "\\") i++;
      if (info[i++] !== "\\") break;
      while (i < info.length && info[i] !== "\\") i++;
      if (out.length + (i - start) >= MAXSTRINGLENGTH) break;
      out += info.substring(start, i);
    }
  }

  if (i < info.length) {
    conWarning("PF_infoadd: invalid source info\n");
  } else if (value !== "") {
    if (key.includes("\\") || value.includes("\\")) {
      conWarning("PF_infoadd: invalid key/value\n");
    } else if (out.length + 2 + key.length + value.length >= MAXSTRINGLENGTH) {
      conWarning("PF_infoadd: length exceeds max\n");
    } else {
      out += "\\" + key + "\\" + value;
    }
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/**
 * string(infostring info, string key) infoget = #227
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infoget
 */
export function pfInfoget(): void {
  const info = prGlobalString(OFS_PARM0);
  const key = prGlobalString(OFS_PARM1);
  let i = 0;
  while (i < info.length) {
    if (info[i++] !== "\\") break;
    if (info.startsWith(key + "\\", i)) {
      i += key.length + 1;
      const end = info.indexOf("\\", i);
      const value = info.substring(i, end < 0 ? info.length : end);
      prSetGlobalInt(OFS_RETURN, prSetTempString(value));
      return;
    }
    while (i < info.length && info[i] !== "\\") i++;
    if (info[i++] !== "\\") break;
    while (i < info.length && info[i] !== "\\") i++;
  }
  prSetGlobalInt(OFS_RETURN, 0);
}

/**
 * string(string cvarname) cvar_string = #448. "game", which is no cvar, gives
 * the game directories, as `id1;mymod` (`icaro;mymod` over Icaro's base).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cvar_string
 */
export function pfCvarString(): void {
  const name = prGlobalString(OFS_PARM0);
  const variable = cvarFindVar(name);
  if (variable !== null) {
    prSetGlobalInt(OFS_RETURN, prSetTempString(variable.string));
  } else if (name === "game") {
    const dirs = comModDirs().map((dir) => dir.name).reverse();
    prSetGlobalInt(
      OFS_RETURN,
      prSetTempString([comBaseGameDirName(), ...dirs].join(";")),
    );
  } else {
    prSetGlobalInt(OFS_RETURN, 0);
  }
}

/**
 * string(string cvarname) cvar_defstring = #482
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cvar_defstring
 */
export function pfCvarDefstring(): void {
  const value = cvarFindVar(prGlobalString(OFS_PARM0))?.defaultString ?? null;
  prSetGlobalInt(OFS_RETURN, value === null ? 0 : prSetTempString(value));
}

/**
 * float(string cvarname) cvar_type = #495: 1 exists, 2 saved, 8 the engine's
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cvar_type
 */
export function pfCvarType(): void {
  const variable = cvarFindVar(prGlobalString(OFS_PARM0));
  let type = 0;
  if (variable !== null) {
    type = 1;
    if (
      variable.archive === true || variable.seta === true ||
      variable.program === true
    ) type |= 2;
    if (variable.userdefined !== true) type |= 8;
  }
  prSetGlobalFloat(OFS_RETURN, type);
}

/** DarkPlaces' registercvar flag for a saved cvar (FTEQW maps it to CVAR_ARCHIVE) */
const DP_CVAR_SAVE = 1 << 5;

/**
 * float(string name, string value, optional float flags) registercvar = #93:
 * 1 for a new cvar, 0 for one that exists (left as it is) or a name that can't
 * be one. `canSave` is whether this program may keep a setting: a program from
 * the player's own files, on a machine that has a player (cvarCreateProgram).
 * Deviations: of the DarkPlaces flags only 1<<5 (saved) is read; FTEQW's cheat
 * (1<<4), serverinfo (1<<8), userinfo (1<<9) and nounsafeexpand (1<<11), and
 * any other bit, are ignored without FTEQW's warning, so no cvar a program
 * makes is sent or protected. FTEQW reads the value only when there are more
 * than two arguments, which is not copied; Quakespasm-Spiked reads it from the
 * name's argument and returns nothing. A saved cvar the program may not keep,
 * or whose name or count is refused, is made as an unsaved one.
 * @see FTEQW engine/common/pr_bgcmd.c PF_registercvar
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_registercvar
 */
export function pfRegistercvarSaving(canSave: boolean): void {
  const name = prGlobalString(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, 0);
  if (name === "" || /[\s";]/.test(name)) return;
  if (cvarFindVar(name) !== null) return;
  const value = qcvm.prArgc > 1 ? prGlobalString(OFS_PARM1) : "";
  const flags = qcvm.prArgc > 2 ? Math.trunc(prGlobalFloat(OFS_PARM2)) : 0;
  let variable = null;
  if (canSave === true && (flags & DP_CVAR_SAVE) !== 0) {
    variable = cvarCreateProgram(name, value);
    if (variable === null) {
      conDPrintf("registercvar: can't save %s\n", name);
    }
  }
  variable ??= cvarCreate(name, value);
  if (variable !== null) prSetGlobalFloat(OFS_RETURN, 1);
}
