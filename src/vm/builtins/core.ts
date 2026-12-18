/**
 * The QuakeC builtins Ironwail (3fa96fe) gives to both its server and client
 * VMs (PF_BOTH in pr_builtindefs), with what they need. None of them acts on
 * the world or on clients; what they keep (tokens, temp and zoned strings) and
 * the edicts etos numbers are the active VM's (progs_state.ts). The builtin
 * table and the server-only builtins are in src/server/builtins/server_builtins.ts, which
 * the client may not import.
 *
 * Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Ironwail Quake/pr_exec.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/common.c
 *
 * @module
 */

import { ComParser, scanComToken } from "../../util/tokenize.ts";
import { conDPrintf, conPrintf, conWarning } from "../../console/print.ts";
import { comBaseGameDirName, comModDirs } from "../../fs/game_files.ts";
import {
  locFormat,
  locGetString,
  locHasPlaceholders,
} from "../../console/loc.ts";
import {
  crossProduct,
  M_PI,
  vectorCopy,
  vectorNormalize,
} from "../../sim/mathlib.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../opcodes.ts";
import {
  prGlobalEdictNum,
  prGlobalFloat,
  prGlobalInt,
  prGlobalString,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
  prUnzoneString,
  prZoneString,
  STRINGTEMP_LENGTH,
} from "../progs.ts";
import { pfSprintfInternal, qFloatToInt } from "../qc_sprintf.ts";
import { prRunError } from "../exec.ts";
import { formatFloat32Fixed, pfFormat51f } from "../value_print.ts";
import {
  cbufAddText,
  cmdAliasExists,
  cmdFindCommand,
} from "../../console/cmd.ts";
import {
  cvarCreate,
  cvarFindVar,
  cvarSet,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { clQcvm, prGlobalStruct, qcvm } from "../progs_state.ts";
import {
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
} from "../../net/protocol/protocol_defs.ts";
import { sysRandom } from "../../platform/sys.ts";

/** Ironwail's MAX_BUILTINS: the size of a builtin table. */
export const MAX_BUILTINS = 1280;

// BUILT-IN FUNCTIONS

// Ironwail pr_cmds.c PF_GetStringArg: argument idx after the format string,
// localized
/** @see QuakeSpasm Quake/pr_cmds.c PF_GetStringArg */
function pfGetStringArg(idx: number, offset: number): string {
  idx += offset;
  if (idx < 0 || idx >= qcvm.prArgc) {
    return "";
  }
  return locGetString(prGlobalString(OFS_PARM0 + idx * 3));
}

// Ironwail's PF_VarString: resolves 2021 rerelease "$key" strings, and fills
// "{}"/"{N}" placeholders in a localized format string with the arguments that
// follow it. With no localization loaded it only concatenates, as WinQuake.
/** @see WinQuake/pr_cmds.c PF_VarString */
export function pfVarString(first: number): string {
  if (first >= qcvm.prArgc) {
    return "";
  }

  const format = locGetString(prGlobalString(OFS_PARM0 + first * 3));
  if (locHasPlaceholders(format)) {
    return locFormat(format, pfGetStringArg, first + 1);
  }

  // Use array.join() instead of string concatenation to avoid O(n²) allocations
  const parts = [format];
  for (let i = first + 1; i < qcvm.prArgc; i++) {
    parts.push(locGetString(prGlobalString(OFS_PARM0 + i * 3)));
  }

  return parts.join("");
}

/**
 * vector normalize(vector)
 * @see WinQuake/pr_cmds.c PF_normalize
 */
export function pfNormalize(): void {
  const value1 = prGlobalVector(OFS_PARM0);

  let len = value1[0] * value1[0] + value1[1] * value1[1] +
    value1[2] * value1[2];
  len = Math.sqrt(len);

  const ret = prGlobalVector(OFS_RETURN);
  if (len === 0) {
    ret[0] = ret[1] = ret[2] = 0;
  } else {
    len = 1 / len;
    ret[0] = value1[0] * len;
    ret[1] = value1[1] * len;
    ret[2] = value1[2] * len;
  }
}

/**
 * scalar vlen(vector)
 * @see WinQuake/pr_cmds.c PF_vlen
 */
export function pfVlen(): void {
  const value1 = prGlobalVector(OFS_PARM0);

  let len = value1[0] * value1[0] + value1[1] * value1[1] +
    value1[2] * value1[2];
  len = Math.sqrt(len);

  prSetGlobalFloat(OFS_RETURN, len);
}

/**
 * float vectoyaw(vector)
 * @see WinQuake/pr_cmds.c PF_vectoyaw
 */
export function pfVectoyaw(): void {
  const value1 = prGlobalVector(OFS_PARM0);
  let yaw;

  if (value1[1] === 0 && value1[0] === 0) {
    yaw = 0;
  } else {
    yaw = (Math.atan2(value1[1], value1[0]) * 180 / M_PI) | 0;
    if (yaw < 0) {
      yaw += 360;
    }
  }

  prSetGlobalFloat(OFS_RETURN, yaw);
}

/**
 * vector(vector fwd, optional vector up) vectoangles = #51
 *
 * One argument is id's builtin: whole degrees in 0..360. With `up` (Dp
 * extension DP_QC_VECTOANGLES_WITH_ROLL) it is Quakespasm-Spiked's, which
 * gives roll too. Deviation: Quakespasm-Spiked gives one argument its new
 * form as well (untruncated, -180..180); QuakeSpasm and Ironwail don't.
 * @see WinQuake/pr_cmds.c PF_vectoangles
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_ext_vectoangles
 */
export function pfVectoangles(): void {
  const value1 = prGlobalVector(OFS_PARM0);
  let yaw, pitch;

  if (qcvm.prArgc >= 2) {
    pfVectorAnglesUp(
      value1,
      prGlobalVector(OFS_PARM1),
      prGlobalVector(OFS_RETURN),
    );
    return;
  }

  if (value1[1] === 0 && value1[0] === 0) {
    yaw = 0;
    if (value1[2] > 0) {
      pitch = 90;
    } else {
      pitch = 270;
    }
  } else {
    yaw = (Math.atan2(value1[1], value1[0]) * 180 / M_PI) | 0;
    if (yaw < 0) {
      yaw += 360;
    }

    const forward = Math.sqrt(value1[0] * value1[0] + value1[1] * value1[1]);
    pitch = (Math.atan2(value1[2], forward) * 180 / M_PI) | 0;
    if (pitch < 0) {
      pitch += 360;
    }
  }

  prSetGlobalFloat(OFS_RETURN, pitch);
  prSetGlobalFloat(OFS_RETURN + 1, yaw);
  prSetGlobalFloat(OFS_RETURN + 2, 0);
}

// Quakespasm-Spiked's VectorAngles, with the pitch negated as
// PF_ext_vectoangles does for models
function pfVectorAnglesUp(
  forward: Float32Array,
  up: Float32Array,
  angles: Float32Array,
): void {
  const toDegrees = 180 / M_PI;
  const x = forward[0], y = forward[1], z = forward[2];
  const upx = up[0], upy = up[1], upz = up[2];
  if (x === 0 && y === 0) {
    // straight up or down
    const s = z > 0 ? -1 : 1;
    angles[0] = z > 0 ? 90 : -90;
    angles[1] = Math.atan2(s * upy, s * upx) * toDegrees;
    angles[2] = 0;
    return;
  }
  const pitch = -Math.atan2(z, Math.sqrt(x * x + y * y));
  const yaw = Math.atan2(y, x);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const left = upx * -sy + upy * cy;
  const above = upx * sp * cy + upy * sp * sy + upz * cp;
  angles[0] = -pitch * toDegrees;
  angles[1] = yaw * toDegrees;
  angles[2] = -Math.atan2(left, above) * toDegrees;
}

// pfRandom
//
// Returns a number from 0<= num < 1
//
// random()
/** @see WinQuake/pr_cmds.c PF_random */
export function pfRandom(): void {
  // The C returns ( rand() & 0x7fff ) / (float)0x7fff; sysRandom keeps the
  // port's 0 <= num < 1 and can be seeded (see sysSetRandomSeed)
  prSetGlobalFloat(OFS_RETURN, sysRandom());
}

/**
 * break()
 * @see WinQuake/pr_cmds.c PF_break
 */
export function pfBreak(): void {
  conPrintf("break statement\n");
  // In C this dumps to debugger; in JS we just log
  // deno-lint-ignore no-debugger
  debugger;
}

/**
 * Sends text to the server's command buffer
 *
 * localcmd (string)
 * @see WinQuake/pr_cmds.c PF_localcmd
 */
export function pfLocalcmd(): void {
  const str = prGlobalString(OFS_PARM0);
  cbufAddText(str);
}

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

/** @see WinQuake/pr_cmds.c PF_dprint */
export function pfDprint(): void {
  conDPrintf("%s", pfVarString(0));
}

/**
 * 1 brings back id's "%5.1f" for ftos and vtos; 0 (the default) prints as
 * FTEQW (`ftos`, `vtos`). Deviation from FTEQW, whose cvar changes only
 * ftos: here it changes vtos too, as id's vtos is "%5.1f" as well.
 * @see FTEQW engine/common/pr_bgcmd.c pr_brokenfloatconvert
 */
export const pr_brokenfloatconvert = new Cvar("pr_brokenfloatconvert", "0");

/**
 * Prints a float32 (given by its bits) with as many decimals as its exponent
 * can hold, trailing zeros trimmed: 0.25 gives "0.25", 0.1 gives
 * "0.100000001", 1e10 gives "10000000000", and infinity and nan "1.#INF" and
 * "1.#NAN" (with their sign).
 * @see FTEQW engine/common/common.c Q_ftoa
 */
export function floatToString(bits: number): string {
  const sign = bits < 0 ? "-" : "";
  const biased = (bits >>> 23) & 0xff;
  if (biased === 0xff) { // 255 (NaN/Infinity bits)
    return sign + ((bits & 0x7fffff) === 0 ? "1.#INF" : "1.#NAN");
  }

  // convert base 2 to base 10, in float as the C
  let exp = -(biased - 127);
  exp = Math.trunc(Math.fround(exp * Math.fround(0.30102999957)));
  exp += 8;

  if (exp <= 0) return formatFloat32Fixed(bits, 0);
  const str = formatFloat32Fixed(bits, exp);
  // find last significant digit and trim
  let lsig = -1;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0x31 && c <= 0x39) lsig = i; // '1'-'9'
    else if (c === 0x2e) lsig = i - 1; // '.'
  }
  return str.slice(0, lsig + 1);
}

/**
 * ftos: an integer as "%d" (as id), anything else with FTEQW's Q_ftoa
 * (floatToString), or id's "%5.1f" with pr_brokenfloatconvert. Deviation
 * from id, which prints "%5.1f".
 * @see FTEQW engine/common/pr_bgcmd.c PF_ftos
 * @see WinQuake/pr_cmds.c PF_ftos
 */
export function pfFtos(): void {
  const v = prGlobalFloat(OFS_PARM0);
  let str;

  // C's v == (int)v; x86 gives INT_MIN for a float out of int's range
  if (v === (v | 0)) {
    str = String(v | 0); // %d
  } else if (pr_brokenfloatconvert.value !== 0) {
    str = pfFormat51f(v); // %5.1f
  } else {
    str = floatToString(prGlobalInt(OFS_PARM0));
  }

  // Write into the next pr_string_temp buffer (see prSetTempString)
  const ofs = prSetTempString(str);
  prSetGlobalInt(OFS_RETURN, ofs);
}

/** @see WinQuake/pr_cmds.c PF_fabs */
export function pfFabs(): void {
  const v = prGlobalFloat(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, Math.abs(v));
}

/**
 * vtos: "'%f %f %f'" as FTEQW, or id's "'%5.1f %5.1f %5.1f'" with
 * pr_brokenfloatconvert (FTEQW's vtos ignores it). Deviation from id.
 * @see FTEQW engine/common/pr_bgcmd.c PF_vtos
 * @see WinQuake/pr_cmds.c PF_vtos
 */
export function pfVtos(): void {
  let str;
  if (pr_brokenfloatconvert.value !== 0) {
    const v = prGlobalVector(OFS_PARM0);
    str = "'" + pfFormat51f(v[0]) + " " + pfFormat51f(v[1]) + " " +
      pfFormat51f(v[2]) + "'";
  } else {
    str = "'" + formatFloat32Fixed(prGlobalInt(OFS_PARM0), 6) + " " +
      formatFloat32Fixed(prGlobalInt(OFS_PARM0 + 1), 6) + " " +
      formatFloat32Fixed(prGlobalInt(OFS_PARM0 + 2), 6) + "'";
  }

  // Write into the next pr_string_temp buffer (see prSetTempString)
  const ofs = prSetTempString(str);
  prSetGlobalInt(OFS_RETURN, ofs);
}

/** @see WinQuake/pr_cmds.c PF_traceon */
export function pfTraceon(): void {
  qcvm.prTrace = true;
}

/** @see WinQuake/pr_cmds.c PF_traceoff */
export function pfTraceoff(): void {
  qcvm.prTrace = false;
}

/** @see WinQuake/pr_cmds.c PF_rint */
export function pfRint(): void {
  const f = prGlobalFloat(OFS_PARM0);
  if (f > 0) {
    prSetGlobalFloat(OFS_RETURN, (f + 0.5) | 0);
  } else {
    prSetGlobalFloat(OFS_RETURN, (f - 0.5) | 0);
  }
}

/** @see WinQuake/pr_cmds.c PF_floor */
export function pfFloor(): void {
  prSetGlobalFloat(OFS_RETURN, Math.floor(prGlobalFloat(OFS_PARM0)));
}

/** @see WinQuake/pr_cmds.c PF_ceil */
export function pfCeil(): void {
  prSetGlobalFloat(OFS_RETURN, Math.ceil(prGlobalFloat(OFS_PARM0)));
}

// Ironwail's Con_Warning and Con_DWarning
function pfWarning(msg: string): void {
  conPrintf("%s", "Warning: " + msg);
}

function pfDWarning(msg: string): void {
  conDPrintf("%s", "Warning: " + msg);
}

// C's atof: like parseFloat, but 0 where nothing parses
function pfAtof(s: string): number {
  const f = parseFloat(s);
  return Number.isNaN(f) ? 0 : f;
}

/**
 * spike - enables qc extensions. if 0 then they're ALL BLOCKED! Mods read it
 * with cvar("pr_checkextension") before calling checkextension (Ironwail's
 * pr_cmds.c; registered by PR_Init).
 */
export const pr_checkextension = new Cvar("pr_checkextension", "1");

/**
 * FTEQW's: at 1 a progs' SV_PlayerPhysics is not looked up, so its players
 * get the pmove step and prediction. Read as the progs loads, each level, as
 * FTEQW latches it; FTEQW's builds without legacy support default it to 1.
 * @see FTEQW engine/server/pr_cmds.c pr_no_playerphysics
 */
export const pr_no_playerphysics = new Cvar("pr_no_playerphysics", "0");

/**
 * The extension names Ironwail knows (progs.h QCEXTENSIONS_ALL, in its order;
 * pr_exec.c pr_extnames). Index 0 is the standard instruction set. The
 * builtin table tags each extension builtin with one of these. checkextension
 * answers from `prQcextensions` (the server) or `prClientQcextensions`, not from this list.
 */
export const prExtnames = [
  "STD_QC",
  "FRIK_FILE",
  "FTE_STRINGS",
  "FTE_QC_CHECKCOMMAND",
  "DP_QC_ETOS",
  "DP_QC_MINMAXBOUND",
  "DP_QC_SINCOSSQRTPOW",
  "DP_QC_ASINACOSATANATAN2TAN",
  "DP_QC_VECTORVECTORS",
  "DP_QC_STRING_CASE_FUNCTIONS",
  "DP_QC_SPRINTF",
  "DP_QC_TOKENIZE_CONSOLE",
  "DP_QC_STRFTIME",
  "KRIMZON_SV_PARSECLIENTCOMMAND",
];

/** When checkextension may offer an extension, beyond its builtins existing */
type QcExtensionGate =
  /** always */
  | 0
  /** not to the 2021 rerelease's progs (Quakespasm-Spiked PR_NotQEX) */
  | 1
  /** when entities carry alpha (PR_Can_Ent_Alpha) */
  | 2
  /** when entities carry scale (PR_Can_Ent_Scale) */
  | 3
  /** while the rerelease's effect bits are translated (PR_Can_EX_EXTENDED_EF) */
  | 4;

/** One extension checkextension offers */
interface QcExtension {
  readonly name: string;
  /** Builtin numbers it promises: each must be bound in the asking VM */
  readonly builtins: readonly number[];
  readonly gate: QcExtensionGate;
  /** Its blocking cvar, `pr_ext_<name>` in lower case */
  readonly cvar: string;
}

function qcExtension(
  name: string,
  builtins: readonly number[],
  gate: QcExtensionGate = 0,
): QcExtension {
  return { name, builtins, gate, cvar: "pr_ext_" + name.toLowerCase() };
}

/**
 * The extensions checkextension offers: Quakespasm-Spiked's list, less every
 * name Icaro can't keep the whole promise of (FTEQW's QSG_Extensions gives
 * each name's builtins). Not offered: `DP_QC_TOKENIZE_CONSOLE` (no
 * argv_start_index or argv_end_index),
 * `DP_SV_ROTATINGBMODEL` (see pfCheckextension), and the names whose
 * builtins, fields or engine features aren't ported.
 * @see Quakespasm-Spiked Quake/pr_ext.c qcextensions
 * @see FTEQW engine/common/pr_bgcmd.c QSG_Extensions
 */
export const prQcextensions: readonly QcExtension[] = [
  qcExtension("DP_CON_SET", []),
  qcExtension("DP_CON_SETA", []),
  qcExtension("DP_EF_NOSHADOW", []),
  qcExtension("DP_EF_BLUE", []),
  qcExtension("DP_EF_RED", []),
  qcExtension("DP_INPUTBUTTONS", []),
  qcExtension("DP_ENT_ALPHA", [], 2),
  qcExtension("DP_ENT_SCALE", [], 3),
  qcExtension("DP_ENT_TRAILEFFECTNUM", []),
  qcExtension("DP_QC_AUTOCVARS", []),
  qcExtension("DP_QC_ASINACOSATANATAN2TAN", [471, 472, 473, 474, 475]),
  qcExtension("DP_QC_CVAR_DEFSTRING", [482]),
  qcExtension("DP_QC_CVAR_STRING", [448]),
  qcExtension("DP_QC_CVAR_TYPE", [495]),
  qcExtension("DP_QC_ETOS", [65]),
  qcExtension("DP_QC_GETSURFACE", [434, 435, 436, 437, 438, 439]),
  qcExtension("DP_QC_MINMAXBOUND", [94, 95, 96], 1),
  qcExtension("DP_QC_MULTIPLETEMPSTRINGS", []),
  qcExtension("DP_QC_RANDOMVEC", [91], 1),
  qcExtension("DP_QC_SINCOSSQRTPOW", [60, 61, 62, 97], 1),
  qcExtension("DP_QC_SPRINTF", [627]),
  qcExtension("DP_QC_STRFTIME", [478]),
  qcExtension("DP_QC_STRING_CASE_FUNCTIONS", [480, 481]),
  qcExtension("DP_QC_STRINGCOLORFUNCTIONS", [476, 477]),
  qcExtension("DP_QC_STRREPLACE", [484, 485]),
  qcExtension("DP_QC_TOKENIZEBYSEPARATOR", [479]),
  qcExtension("DP_QC_TRACETOSS", [64]),
  qcExtension("DP_QC_VECTOANGLES_WITH_ROLL", [51]),
  qcExtension("DP_QC_VECTORVECTORS", [432]),
  qcExtension("DP_SV_CUSTOMIZEENTITYFORCLIENT", []),
  qcExtension("DP_SV_DRAWONLYTOCLIENT", []),
  qcExtension("DP_SV_NODRAWTOCLIENT", []),
  qcExtension("DP_SV_SETCOLOR", [401]),
  qcExtension("DP_SV_SPAWNFUNC_PREFIX", []),
  // drawn by the scripted particles, once r_particledesc names a config
  qcExtension("DP_TE_PARTICLERAIN", [409]),
  qcExtension("DP_TE_PARTICLESNOW", [410]),
  // FTEQW lists multicast and clientstat for EXT_CSQC, and Quakespasm-Spiked's
  // globalstat is the one EXT_CSQC_1 adds
  qcExtension("EXT_CSQC", [82, 232]),
  qcExtension("EXT_CSQC_1", [82, 232, 233]),
  qcExtension("EX_EXTENDED_EF", [], 4),
  qcExtension(
    "FRIK_FILE",
    [81, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119],
    1,
  ),
  qcExtension("FTE_MEMALLOC", [384, 385, 386, 387, 388, 389, 390]),
  qcExtension("FTE_MULTITHREADED", [210, 211, 212]),
  qcExtension("FTE_PART_NAMESPACES", []),
  qcExtension("FTE_PART_NAMESPACE_EFFECTINFO", []),
  qcExtension("FTE_QC_CHECKCOMMAND", [294]),
  qcExtension("FTE_QC_CROSSPRODUCT", []),
  qcExtension("FTE_QC_INFOKEY", [80, 81], 1),
  qcExtension("FTE_QC_INTCONV", [259, 260, 261, 262]),
  qcExtension(
    "FTE_STRINGS",
    [221, 222, 223, 224, 225, 226, 227, 228, 229, 230],
    1,
  ),
  qcExtension("FTE_SV_POINTPARTICLES", [335, 336, 337]),
  qcExtension("KRIMZON_SV_PARSECLIENTCOMMAND", [440, 441, 442]),
];

/**
 * The extensions the client program's checkextension offers: the server's
 * list and the names only the client has the builtins of. A name is offered
 * only while every builtin it lists is bound in the asking VM, so the
 * server's names the client program doesn't bind answer 0 there. As in FTEQW,
 * whose CSQC answers from its own list.
 * @see FTEQW engine/common/pr_bgcmd.c QSG_Extensions
 */
export const prClientQcextensions: readonly QcExtension[] = [
  // the client's EXT_CSQC names promise its own builtins, not the server's
  ...prQcextensions.filter((e) => !e.name.startsWith("EXT_CSQC")),
  qcExtension("EXT_CSQC", [300, 301, 302, 303, 304]),
  qcExtension("EXT_CSQC_1", [300, 301, 302, 303, 304, 371]),
  qcExtension("DP_GFX_FONTS", [356, 357]),
  qcExtension("FTE_QC_CUSTOMSKINS", [376, 377, 378, 379]),
  // the client's common builtins (shared.ts)
  qcExtension("DP_QC_STRINGBUFFERS", [
    460,
    461,
    462,
    463,
    464,
    465,
    466,
    467,
    468,
    469,
  ]),
  qcExtension("DP_QC_CRC16", [494]),
  qcExtension("DP_QC_URI_ESCAPE", [510, 511]),
  // the client's file builtins (files.ts)
  qcExtension("DP_QC_FS_SEARCH", [444, 445, 446, 447]),
  qcExtension("DP_QC_FS_SEARCH_PACKFILE", [444, 445, 446, 447]),
  qcExtension("DP_QC_WHICHPACK", [503]),
  // the server list (host_cache.ts)
  qcExtension(
    "FTE_CSQC_SERVERBROWSER",
    [611, 612, 615, 616, 617, 618, 619, 620, 621, 622, 623, 624],
  ),
  // the program's own consoles (console.ts)
  qcExtension("FTE_CSQC_ALTCONSOLES", [391, 392, 393, 394]),
];

const prQcextensionIndex = new Map<string, QcExtension>(
  prQcextensions.map((e) => [e.name, e]),
);
const prClientQcextensionIndex = new Map<string, QcExtension>(
  prClientQcextensions.map((e) => [e.name, e]),
);

function prExtensionGateOpen(gate: QcExtensionGate): boolean {
  switch (gate) {
    case 0:
      return true;
    case 1:
      return qcvm.qexProgs === false;
    case 2:
      return qcvm.protocol !== PROTOCOL_VERSION;
    case 3:
      return qcvm.protocol === PROTOCOL_RMQ ||
        qcvm.protocol === PROTOCOL_ICARO;
    case 4:
      return qcvm.brokenEffects;
  }
}

/**
 * float(string extname) checkextension = #99
 *
 * As Quakespasm-Spiked, for the names in `prQcextensions` (the client's
 * program: `prClientQcextensions`): true when the
 * name's gate is open (not the rerelease's progs; entities that carry alpha
 * or scale), every builtin it promises is bound in the asking VM (the
 * client's has fewer), and its `pr_ext_<name>` cvar, made on the first
 * question, isn't 0. Every other name is false. Ironwail answered only
 * FTE_QC_CHECKCOMMAND, to keep Arcane Dimensions 1.42 off its broken DP path;
 * Icaro targets the latest Arcane Dimensions instead.
 *
 * Asking for DP_SV_ROTATINGBMODEL lets the progs' pushers rotate
 * (`qcvm.rotatingBmodel`, SV_Physics_Pusher), as in Quakespasm-Spiked, whose
 * PR_CanPushRotate records the question. Deviation: the answer stays false,
 * where Quakespasm-Spiked says true, because world.ts doesn't clip against
 * a rotated brush model (Quakespasm-Spiked's world.c does), so a mod that
 * trusts it would get rotating doors that collide unrotated.
 *
 * Asking for DP_EF_RED or DP_EF_BLUE says the progs means those lights by
 * bits 128 and 64, so the server stops translating the rerelease's bits.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkextension
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_CanPushRotate
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_Can_EF_Red_Blue
 * @see Ironwail Quake/pr_cmds.c PF_checkextension
 */
export function pfCheckextension(): void {
  const name = prGlobalString(OFS_PARM0);
  if (name === "DP_SV_ROTATINGBMODEL") {
    qcvm.rotatingBmodel = true;
  }
  if (name === "DP_EF_RED" || name === "DP_EF_BLUE") {
    qcvm.brokenEffects = false;
  }
  prSetGlobalFloat(OFS_RETURN, prOffersExtension(name) ? 1 : 0);
}

function prOffersExtension(name: string): boolean {
  const ext = (qcvm === clQcvm ? prClientQcextensionIndex : prQcextensionIndex)
    .get(name);
  if (ext === undefined || prExtensionGateOpen(ext.gate) === false) {
    return false;
  }
  for (const n of ext.builtins) {
    const b = qcvm.prBuiltins[n];
    if (b === undefined || b === pfFixme) return false;
  }
  const v = cvarCreate(ext.cvar, "1");
  return v === null || v.value !== 0;
}

// maths stuff
/** @see Ironwail Quake/pr_cmds.c PF_Sin */
export function pfSin(): void {
  prSetGlobalFloat(OFS_RETURN, Math.sin(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_Cos */
export function pfCos(): void {
  prSetGlobalFloat(OFS_RETURN, Math.cos(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_Sqrt */
export function pfSqrt(): void {
  prSetGlobalFloat(OFS_RETURN, Math.sqrt(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_asin */
export function pfAsin(): void {
  prSetGlobalFloat(OFS_RETURN, Math.asin(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_acos */
export function pfAcos(): void {
  prSetGlobalFloat(OFS_RETURN, Math.acos(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_tan */
export function pfTan(): void {
  prSetGlobalFloat(OFS_RETURN, Math.tan(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_atan */
export function pfAtan(): void {
  prSetGlobalFloat(OFS_RETURN, Math.atan(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_atan2 */
export function pfAtan2(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    Math.atan2(prGlobalFloat(OFS_PARM0), prGlobalFloat(OFS_PARM1)),
  );
}

/** @see Ironwail Quake/pr_cmds.c PF_pow */
export function pfPow(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    Math.pow(prGlobalFloat(OFS_PARM0), prGlobalFloat(OFS_PARM1)),
  );
}

/** @see Ironwail Quake/pr_cmds.c PF_mod */
export function pfMod(): void {
  const a = prGlobalFloat(OFS_PARM0);
  const n = prGlobalFloat(OFS_PARM1);

  if (n === 0) {
    pfDWarning("PF_mod: mod by zero\n");
    prSetGlobalFloat(OFS_RETURN, 0);
  } else {
    // because QC is inherantly floaty, lets use floats.
    // C: a - ( n * (int)( a / n ) ), all in single precision
    const q = qFloatToInt(Math.fround(a / n));
    prSetGlobalFloat(OFS_RETURN, Math.fround(a - Math.fround(n * q)));
  }
}

/** @see Ironwail Quake/pr_cmds.c PF_min */
export function pfMin(): void {
  let r = prGlobalFloat(OFS_PARM0);
  for (let i = 1; i < qcvm.prArgc; i++) {
    if (r > prGlobalFloat(OFS_PARM0 + i * 3)) {
      r = prGlobalFloat(OFS_PARM0 + i * 3);
    }
  }

  prSetGlobalFloat(OFS_RETURN, r);
}

/** @see Ironwail Quake/pr_cmds.c PF_max */
export function pfMax(): void {
  let r = prGlobalFloat(OFS_PARM0);
  for (let i = 1; i < qcvm.prArgc; i++) {
    if (r < prGlobalFloat(OFS_PARM0 + i * 3)) {
      r = prGlobalFloat(OFS_PARM0 + i * 3);
    }
  }

  prSetGlobalFloat(OFS_RETURN, r);
}

/** @see Ironwail Quake/pr_cmds.c PF_bound */
export function pfBound(): void {
  const minval = prGlobalFloat(OFS_PARM0);
  let curval = prGlobalFloat(OFS_PARM1);
  const maxval = prGlobalFloat(OFS_PARM2);
  if (curval > maxval) {
    curval = maxval;
  }
  if (curval < minval) {
    curval = minval;
  }
  prSetGlobalFloat(OFS_RETURN, curval);
}

/** @see Ironwail Quake/pr_cmds.c PF_vectorvectors */
export function pfVectorvectors(): void {
  const forward = prGlobalStruct().v_forward;
  const right = prGlobalStruct().v_right;
  vectorCopy(prGlobalVector(OFS_PARM0), forward);
  vectorNormalize(forward);
  // C's !x: zero is false, NaN is not
  if (forward[0] === 0 && forward[1] === 0) {
    if (forward[2] !== 0) {
      right[1] = -1;
    } else {
      right[1] = 0;
    }
    right[0] = right[2] = 0;
  } else {
    right[0] = forward[1];
    right[1] = -forward[0];
    right[2] = 0;
    vectorNormalize(right);
  }
  crossProduct(right, forward, prGlobalStruct().v_up);
}

// string stuff
/** @see Ironwail Quake/pr_cmds.c PF_strlen */
export function pfStrlen(): void {
  // FIXME: doesn't try to handle utf-8
  prSetGlobalFloat(OFS_RETURN, prGlobalString(OFS_PARM0).length);
}

/** @see Ironwail Quake/pr_cmds.c PF_strcat */
export function pfStrcat(): void {
  let out = "";
  for (let i = 0; i < qcvm.prArgc; i++) {
    out += prGlobalString(OFS_PARM0 + i * 3);
    if (out.length >= STRINGTEMP_LENGTH) {
      pfWarning("PF_strcat: overflow (string truncated)\n");
      break;
    }
  }

  // prSetTempString cuts it to STRINGTEMP_LENGTH - 1, as q_strlcat does
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/** @see Ironwail Quake/pr_cmds.c PF_substring */
export function pfSubstring(): void {
  const s = prGlobalString(OFS_PARM0);
  let start = qFloatToInt(prGlobalFloat(OFS_PARM1));
  let length = qFloatToInt(prGlobalFloat(OFS_PARM2));

  let slen = s.length; // utf-8 should use chars, not bytes.

  if (start < 0) {
    start = slen + start;
  }
  if (length < 0) {
    length = slen - start + (length + 1);
  }
  if (start < 0) {
    // length keeps its value: the clipped part is not taken off it
    start = 0;
  }

  if (start >= slen || length <= 0) {
    prSetGlobalInt(OFS_RETURN, prSetTempString(""));
    return;
  }

  slen -= start;
  if (length > slen) {
    length = slen;
  }

  if (length >= STRINGTEMP_LENGTH) {
    length = STRINGTEMP_LENGTH - 1;
    pfWarning("PF_substring: truncation\n");
  }

  prSetGlobalInt(OFS_RETURN, prSetTempString(s.substr(start, length)));
}

/**
 * Copies its arguments, joined, into a string that lasts until strunzone
 * (see prZoneString)
 * @see Ironwail Quake/pr_cmds.c PF_strzone
 */
export function pfStrzone(): void {
  let s = "";
  for (let i = 0; i < qcvm.prArgc; i++) {
    s += prGlobalString(OFS_PARM0 + i * 3);
  }

  prSetGlobalInt(OFS_RETURN, prZoneString(s));
}

/** @see Ironwail Quake/pr_cmds.c PF_strunzone */
export function pfStrunzone(): void {
  const ofs = prGlobalInt(OFS_PARM0);
  if (ofs === 0) {
    return; // don't bug out if they gave a null string
  }

  if (!prUnzoneString(ofs)) {
    pfWarning("PF_strunzone: string wasn't strzoned\n");
  }
}

// should be just \n and 32-127, but we don't actually support any actual
// unicode and we don't really want to make things worse.
/** @see Quakespasm-Spiked Quake/pr_ext.c qc_isascii */
function qcIsascii(u: number): boolean {
  return u < 256;
}

/** @see Ironwail Quake/pr_cmds.c PF_str2chr */
export function pfStr2chr(): void {
  const instr = prGlobalString(OFS_PARM0);
  let ofs = qcvm.prArgc > 1 ? qFloatToInt(prGlobalFloat(OFS_PARM1)) : 0;

  if (ofs < 0) {
    ofs = instr.length + ofs;
  }

  // C: if (ofs && (ofs < 0 || ofs > strlen)) '\0' else instr[ofs], and
  // instr[strlen] is the NUL
  if (ofs < 0 || ofs >= instr.length) {
    prSetGlobalFloat(OFS_RETURN, 0);
  } else {
    prSetGlobalFloat(OFS_RETURN, instr.charCodeAt(ofs));
  }
}

/** @see Ironwail Quake/pr_cmds.c PF_chr2str */
export function pfChr2str(): void {
  let out = "";
  for (let i = 0; out.length < STRINGTEMP_LENGTH - 6 && i < qcvm.prArgc; i++) {
    // C converts the float to an unsigned int
    const u = qFloatToInt(prGlobalFloat(OFS_PARM0 + i * 3)) >>> 0;
    if (u >= 0xe000 && u < 0xe100) {
      out += String.fromCharCode(u & 0xff); // quake chars.
    } else if (qcIsascii(u)) {
      out += String.fromCharCode(u);
    } else {
      out += "?"; // no unicode support
    }
  }

  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

// part of pfStrconv
/** @see Quakespasm-Spiked Quake/pr_ext.c chrconv_number */
function chrconvNumber(i: number, base: number, conv: number): number {
  i -= base;
  switch (conv) {
    default:
    case 5:
    case 6:
    case 0:
      break;
    case 1:
      base = 48; // '0'
      break;
    case 2:
      base = 48 + 128;
      break;
    case 3:
      base = 48 - 30;
      break;
    case 4:
      base = 48 + 128 - 30;
      break;
  }
  return i + base;
}

// part of pfStrconv
/** @see Quakespasm-Spiked Quake/pr_ext.c chrconv_punct */
function chrconvPunct(i: number, base: number, conv: number): number {
  i -= base;
  switch (conv) {
    default:
    case 0:
      break;
    case 1:
      base = 0;
      break;
    case 2:
      base = 128;
      break;
  }
  return i + base;
}

// part of pfStrconv
/** @see Quakespasm-Spiked Quake/pr_ext.c chrchar_alpha */
function chrcharAlpha(
  i: number,
  basec: number,
  baset: number,
  convc: number,
  convt: number,
  charnum: number,
): number {
  // convert case and colour seperatly...

  i -= baset + basec;
  switch (convt) {
    default:
    case 0:
      break;
    case 1:
      baset = 0;
      break;
    case 2:
      baset = 128;
      break;

    case 5:
    case 6:
      baset = 128 * ((charnum & 1) === convt - 5 ? 1 : 0);
      break;
  }

  switch (convc) {
    default:
    case 0:
      break;
    case 1:
      basec = 97; // 'a'
      break;
    case 2:
      basec = 65; // 'A'
      break;
  }
  return i + basec + baset;
}

/**
 * FTE_STRINGS: bulk convert a string. change case or colouring.
 *
 * string(float ccase, float redalpha, float redchars, string str, ...) strconv
 * @see Ironwail Quake/pr_cmds.c PF_strconv
 */
export function pfStrconv(): void {
  const ccase = qFloatToInt(prGlobalFloat(OFS_PARM0)); // 0 same, 1 lower, 2 upper
  // 0 same, 1 white, 2 red, 5 alternate, 6 alternate-alternate
  const redalpha = qFloatToInt(prGlobalFloat(OFS_PARM1));
  // 0 same, 1 white, 2 red, 3 redspecial, 4 whitespecial, 5 alternate,
  // 6 alternate-alternate
  const rednum = qFloatToInt(prGlobalFloat(OFS_PARM2));
  const string = pfVarString(3);
  let len = string.length;

  // UTF-8-FIXME: cope with utf+^U etc

  if (len >= STRINGTEMP_LENGTH) {
    len = STRINGTEMP_LENGTH - 1;
  }

  let result = "";
  for (let i = 0; i < len; i++) { // should this be done backwards?
    const c = string.charCodeAt(i);
    let r;
    if (c >= 48 && c <= 57) { // normal numbers...
      r = chrconvNumber(c, 48, rednum);
    } else if (c >= 48 + 128 && c <= 57 + 128) {
      r = chrconvNumber(c, 48 + 128, rednum);
    } else if (c >= 48 + 128 - 30 && c <= 57 + 128 - 30) {
      r = chrconvNumber(c, 48 + 128 - 30, rednum);
    } else if (c >= 48 - 30 && c <= 57 - 30) {
      r = chrconvNumber(c, 48 - 30, rednum);
    } else if (c >= 97 && c <= 122) { // a-z
      r = chrcharAlpha(c, 97, 0, ccase, redalpha, i);
    } else if (c >= 65 && c <= 90) { // A-Z
      r = chrcharAlpha(c, 65, 0, ccase, redalpha, i);
    } else if (c >= 97 + 128 && c <= 122 + 128) {
      r = chrcharAlpha(c, 97, 128, ccase, redalpha, i);
    } else if (c >= 65 + 128 && c <= 90 + 128) {
      r = chrcharAlpha(c, 65, 128, ccase, redalpha, i);
    } else if ((c & 127) < 16 || redalpha === 0) { // special chars..
      r = c;
    } else if (c < 128) {
      r = chrconvPunct(c, 0, redalpha);
    } else {
      r = chrconvPunct(c, 128, redalpha);
    }

    result += String.fromCharCode(r & 0xff); // C stores an unsigned char
  }

  prSetGlobalInt(OFS_RETURN, prSetTempString(result));
}

// string tokenizing (gah)
const MAXQCTOKENS = 64;

// The tokens are qcvm.qctoken.

/** Forgets the last tokenize's tokens (prInitProgsBuiltins, on a new progs). */
export function prClearQCTokens(): void {
  qcvm.qctoken.length = 0;
  qcvm.qctokenStart.length = 0;
  qcvm.qctokenEnd.length = 0;
}

/** @see Ironwail Quake/pr_cmds.c PF_ArgC */
export function pfArgC(): void {
  prSetGlobalFloat(OFS_RETURN, qcvm.qctoken.length);
}

function tokenizeqc(str: string): number {
  const qctoken = qcvm.qctoken;
  qctoken.length = 0;
  qcvm.qctokenStart.length = 0;
  qcvm.qctokenEnd.length = 0;
  const parser = new ComParser(str);
  for (;;) {
    if (qctoken.length >= MAXQCTOKENS) break;
    // tokenizeqc skips the characters up to a space before it parses
    let start = parser.pos;
    while (start < str.length && str.charCodeAt(start) <= 32) start++;
    if (!parser.next()) break;
    qctoken.push(parser.token);
    qcvm.qctokenStart.push(start);
    qcvm.qctokenEnd.push(parser.pos);
  }

  return qctoken.length;
}

// KRIMZON_SV_PARSECLIENTCOMMAND added these two - note that for
// compatibility with DP, this tokenize builtin is veeery vauge and doesn't
// match the console
/** @see Ironwail Quake/pr_cmds.c PF_Tokenize */
export function pfTokenize(): void {
  prSetGlobalFloat(OFS_RETURN, tokenizeqc(prGlobalString(OFS_PARM0)));
}

// Ironwail passes tokenizeqc a flag for DP's punctuation rules, but ignores
// it, so this is the same tokenizer as pfTokenize.
/** @see Ironwail Quake/pr_cmds.c PF_tokenize_console */
export function pfTokenizeConsole(): void {
  prSetGlobalFloat(OFS_RETURN, tokenizeqc(prGlobalString(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_ArgV */
export function pfArgV(): void {
  const qctoken = qcvm.qctoken;
  let idx = qFloatToInt(prGlobalFloat(OFS_PARM0));

  // negative indexes are relative to the end
  if (idx < 0) {
    idx += qctoken.length;
  }

  if (idx < 0 || idx >= qctoken.length) {
    prSetGlobalInt(OFS_RETURN, 0);
  } else {
    prSetGlobalInt(OFS_RETURN, prSetTempString(qctoken[idx]));
  }
}

/** @see Ironwail Quake/pr_cmds.c PF_sprintf */
export function pfSprintf(): void {
  const out = pfSprintfInternal(
    prGlobalString(OFS_PARM0),
    1,
    STRINGTEMP_LENGTH,
  );
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

// conversions (mostly string)
/** @see QW/server/pr_cmds.c PF_stof */
export function pfStof(): void {
  prSetGlobalFloat(OFS_RETURN, pfAtof(prGlobalString(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_stov */
export function pfStov(): void {
  const text = prGlobalString(OFS_PARM0);
  const v = prGlobalVector(OFS_RETURN);
  let pos = 0;
  for (let i = 0; i < 3; i++) {
    const scan = scanComToken(text, pos); // no token at the end: "", so 0
    v[i] = pfAtof(scan.token);
    pos = scan.nextPos === -1 ? text.length : scan.nextPos;
  }
}

/** @see WinQuake/pr_cmds.c PF_etos */
export function pfEtos(): void {
  // yes, this is lame
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString("entity " + prGlobalEdictNum(OFS_PARM0)),
  );
}

/** @see Ironwail Quake/pr_cmds.c PF_ftoi */
export function pfFtoi(): void {
  prSetGlobalInt(OFS_RETURN, qFloatToInt(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_itof */
export function pfItof(): void {
  prSetGlobalFloat(OFS_RETURN, prGlobalInt(OFS_PARM0));
}

/**
 * float(string name) checkcommand = #294: 1 for a command, 2 for an alias, 3
 * for a cvar, 0 for none. Commands and aliases match case-insensitively, as
 * Ironwail's Cmd_Exists and Cmd_AliasExists.
 * @see Ironwail Quake/pr_cmds.c PF_checkcommand
 */
export function pfCheckcommand(): void {
  const name = prGlobalString(OFS_PARM0);
  if (cmdFindCommand(name) !== null) {
    prSetGlobalFloat(OFS_RETURN, 1);
  } else if (cmdAliasExists(name)) {
    prSetGlobalFloat(OFS_RETURN, 2);
  } else if (cvarFindVar(name) !== null) {
    prSetGlobalFloat(OFS_RETURN, 3);
  } else {
    prSetGlobalFloat(OFS_RETURN, 0);
  }
}

// Quakespasm-Spiked's string, cvar and maths extensions (pr_ext.c). Strings
// hold one byte per character, so index and length are the C's.

const MAXSTRINGLENGTH = STRINGTEMP_LENGTH - 1;

// q_tolower: ASCII only
function prToLower(s: string): string {
  return s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
}

function prToUpper(s: string): string {
  return s.replace(/[a-z]+/g, (c) => c.toUpperCase());
}

// C's atoi, and strtoul with base 16: leading space, a sign, digits (0x
// allowed in hex), 0 for anything else; wrapped to 32 bits
function prParseInt(s: string, radix: 10 | 16): number {
  const m =
    (radix === 10 ?
      /^[\t-\r ]*([+-]?)([0-9]+)/ :
      /^[\t-\r ]*([+-]?)(?:0[xX](?=[0-9a-fA-F]))?([0-9a-fA-F]+)/).exec(s);
  if (m === null) return 0;
  let value = 0;
  for (const digit of m[2]) {
    value = (value * radix + parseInt(digit, radix)) >>> 0;
  }
  return (m[1] === "-" ? -value : value) | 0;
}

// compares up to len characters as unsigned bytes, with the end of a string
// as 0 (common.c q_strcasecmp, q_strncasecmp); a negative len is no limit, as
// the C's size_t makes it
function prCompareCase(a: string, b: string, len: number): number {
  a = prToLower(a);
  b = prToLower(b);
  for (let i = 0; len < 0 || i < len; i++) {
    const c1 = i < a.length ? a.charCodeAt(i) : 0;
    const c2 = i < b.length ? b.charCodeAt(i) : 0;
    if (c1 === 0 || c1 !== c2) return c1 - c2;
  }
  return 0;
}

// the s1 offset of strncmp and strncasecmp: a bad one compares from the end.
// The C works out the s2 offset too and then ignores it.
function prCompareOffset(a: string): number {
  const ofs = qcvm.prArgc > 3 ? qFloatToInt(prGlobalFloat(OFS_PARM3)) : 0;
  return ofs < 0 || ofs > a.length ? a.length : ofs;
}

/**
 * float(string s1, string s2, optional float len, ...) strncmp = #228
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strncmp
 */
export function pfStrncmp(): void {
  const a = prGlobalString(OFS_PARM0);
  const b = prGlobalString(OFS_PARM1);
  let equal: boolean;
  if (qcvm.prArgc > 2) {
    const len = qFloatToInt(prGlobalFloat(OFS_PARM2));
    const from = a.substring(prCompareOffset(a));
    equal = len < 0 ?
      from === b :
      from.substring(0, len) === b.substring(0, len);
  } else {
    equal = a === b;
  }
  // Q_strcmp and Q_strncmp answer only 0 or -1
  prSetGlobalFloat(OFS_RETURN, equal ? 0 : -1);
}

/**
 * float(string s1, string s2, ...) strcasecmp = #229, strncasecmp = #230
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strncasecmp
 */
export function pfStrncasecmp(): void {
  const a = prGlobalString(OFS_PARM0);
  const b = prGlobalString(OFS_PARM1);
  if (qcvm.prArgc > 2) {
    const len = qFloatToInt(prGlobalFloat(OFS_PARM2));
    const from = a.substring(prCompareOffset(a));
    prSetGlobalFloat(OFS_RETURN, prCompareCase(from, b, len));
  } else {
    prSetGlobalFloat(OFS_RETURN, prCompareCase(a, b, -1));
  }
}

/**
 * float(string str, string sub, optional float start) strstrofs = #221
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strstrofs
 */
export function pfStrstrofs(): void {
  const str = prGlobalString(OFS_PARM0);
  const sub = prGlobalString(OFS_PARM1);
  const first = qcvm.prArgc > 2 ? qFloatToInt(prGlobalFloat(OFS_PARM2)) : 0;
  const found = first < 0 || first > str.length ? -1 : str.indexOf(sub, first);
  prSetGlobalFloat(OFS_RETURN, found);
}

/**
 * string(float pad, string s, ...) strpad = #225: spaces to the width, on the
 * right, or on the left for a negative width
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strpad
 */
export function pfStrpad(): void {
  let pad = qFloatToInt(prGlobalFloat(OFS_PARM0));
  const src = pfVarString(1);
  const left = pad < 0;
  pad = left ? -pad - src.length : Math.min(pad, MAXSTRINGLENGTH) - src.length;
  const spaces = " ".repeat(Math.max(0, Math.min(pad, MAXSTRINGLENGTH)));
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(left ? spaces + src : src + spaces),
  );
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
 * int(string) stoi = #259
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_stoi
 */
export function pfStoi(): void {
  prSetGlobalInt(OFS_RETURN, prParseInt(prGlobalString(OFS_PARM0), 10));
}

/**
 * string(int) itos = #260
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_itos
 */
export function pfItos(): void {
  prSetGlobalInt(OFS_RETURN, prSetTempString(String(prGlobalInt(OFS_PARM0))));
}

/**
 * int(string) stoh = #261
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_stoh
 */
export function pfStoh(): void {
  prSetGlobalInt(OFS_RETURN, prParseInt(prGlobalString(OFS_PARM0), 16));
}

/**
 * string(int) htos = #262
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_htos
 */
export function pfHtos(): void {
  const hex = (prGlobalInt(OFS_PARM0) >>> 0).toString(16);
  prSetGlobalInt(OFS_RETURN, prSetTempString(hex));
}

/**
 * void(string s, ...) print = #339: to the console, developer or not
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_print
 */
export function pfPrint(): void {
  for (let i = 0; i < qcvm.prArgc; i++) {
    conPrintf("%s", prGlobalString(OFS_PARM0 + i * 3));
  }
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
    if (variable.archive === true || variable.seta === true) type |= 2;
    if (variable.userdefined !== true) type |= 8;
  }
  prSetGlobalFloat(OFS_RETURN, type);
}

/**
 * string(string s, ...) strtolower = #480
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strtolower
 */
export function pfStrtolower(): void {
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(prToLower(prGlobalString(OFS_PARM0))),
  );
}

/**
 * string(string s, ...) strtoupper = #481
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strtoupper
 */
export function pfStrtoupper(): void {
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(prToUpper(prGlobalString(OFS_PARM0))),
  );
}

/**
 * float(string s, string separator1, ...) tokenizebyseparator = #479: up to
 * seven separators, tokens read with argv. The character after a separator
 * always starts the next token.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_tokenizebyseparator
 */
export function pfTokenizebyseparator(): void {
  const str = prGlobalString(OFS_PARM0);
  const separators: string[] = [];
  for (let i = 1; i < qcvm.prArgc && i <= 7; i++) {
    separators.push(prGlobalString(OFS_PARM0 + i * 3));
  }

  const qctoken = qcvm.qctoken;
  qctoken.length = 0;
  qcvm.qctokenStart.length = 0;
  qcvm.qctokenEnd.length = 0;
  let start = 0;
  for (let i = 0; str.length > 0; i++) {
    const separator = separators.find((s) => str.startsWith(s, i));
    if (i < str.length && separator === undefined) continue;
    qctoken.push(str.substring(start, i));
    qcvm.qctokenStart.push(start);
    qcvm.qctokenEnd.push(i);
    if (i < str.length) i += separator!.length;
    if (i >= str.length || qctoken.length >= MAXQCTOKENS) break;
    start = i;
  }
  prSetGlobalFloat(OFS_RETURN, qctoken.length);
}

// strreplace and strireplace, stopping where the result would no longer fit
function pfReplace(ignoreCase: boolean): void {
  const search = prGlobalString(OFS_PARM0);
  const replace = prGlobalString(OFS_PARM1);
  const subject = prGlobalString(OFS_PARM2);
  if (search === "") {
    prSetGlobalInt(OFS_RETURN, prSetTempString(subject));
    return;
  }
  const needle = ignoreCase ? prToLower(search) : search;
  const haystack = ignoreCase ? prToLower(subject) : subject;
  const limit = STRINGTEMP_LENGTH - replace.length - 2;
  let out = "";
  for (let i = 0; i < subject.length && out.length < limit;) {
    if (haystack.startsWith(needle, i)) {
      out += replace;
      i += search.length;
    } else {
      out += subject[i++];
    }
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/**
 * string(string search, string replace, string subject) strreplace = #484
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strreplace
 */
export function pfStrreplace(): void {
  pfReplace(false);
}

/**
 * string(string search, string replace, string subject) strireplace = #485.
 * Deviation: Quakespasm-Spiked compares only a pointer's size of characters.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strireplace
 */
export function pfStrireplace(): void {
  pfReplace(true);
}

// The characters a string draws, without its FTE/DP `^` colour markup; a
// leading \1 or \2 and ^a or ^m set the high bit. Deviation: `^d` draws
// nothing, where Quakespasm-Spiked returns a stray "^" and eats a character.
// Quakespasm-Spiked pr_ext.c PR_Markup_Begin, PR_Markup_Parse
function prDecolorize(text: string): string {
  let mask = 0;
  let i = 0;
  if (text.charCodeAt(0) === 1 || text.charCodeAt(0) === 2) {
    mask = 128;
    i = 1;
  }
  const markup = pr_checkextension.value !== 0;
  const codepoint = (hex: string): number => {
    const c = parseInt(hex || "0", 16);
    if (c >= 0xe000 && c <= 0xe0ff) return c & 0xff;
    return c >= 0x20 && c <= 0x7f ? c : 63; // "?"
  };
  const skip = /^\^(?:[0-9hbsrd]|x[0-9a-fA-F]{3}|&[0-9a-fA-F-]{2})/;
  const unicode = /^\^(?:U([0-9a-fA-F]{4})|\{([0-9a-fA-F]*)\}?)/;
  let out = "";
  while (i < text.length) {
    if (markup && text[i] === "^") {
      const rest = text.substring(i);
      const code = skip.exec(rest);
      if (code !== null) {
        if (code[0] === "^d") mask = 0;
        i += code[0].length;
        continue;
      }
      if (rest[1] === "a" || rest[1] === "m") {
        mask ^= 128;
        i += 2;
        continue;
      }
      const u = unicode.exec(rest);
      if (u !== null) {
        const c = codepoint(u[1] ?? u[2]);
        if (c === 0) break;
        out += String.fromCharCode(c);
        i += u[0].length;
        continue;
      }
      if (rest[1] === "^") i++;
    }
    out += String.fromCharCode(text.charCodeAt(i++) | mask);
  }
  return out;
}

/**
 * float(string s) strlennocol = #476
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strlennocol
 */
export function pfStrlennocol(): void {
  prSetGlobalFloat(OFS_RETURN, prDecolorize(prGlobalString(OFS_PARM0)).length);
}

/**
 * string(string s) strdecolorize = #477
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strdecolorize
 */
export function pfStrdecolorize(): void {
  const text = prDecolorize(prGlobalString(OFS_PARM0));
  prSetGlobalInt(OFS_RETURN, prSetTempString(text));
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * C's strftime in the "C" locale, less the ISO week years (%g %G %V) and the
 * week numbers (%U %W), which stay as written.
 */
export function prStrftime(format: string, date: Date, utc: boolean): string {
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  const month = utc ? date.getUTCMonth() : date.getMonth();
  const day = utc ? date.getUTCDate() : date.getDate();
  const weekday = utc ? date.getUTCDay() : date.getDay();
  const hours = utc ? date.getUTCHours() : date.getHours();
  const minutes = utc ? date.getUTCMinutes() : date.getMinutes();
  const seconds = utc ? date.getUTCSeconds() : date.getSeconds();
  const pad = (n: number, width = 2, fill = "0") =>
    String(n).padStart(width, fill);
  const offset = utc ? 0 : -date.getTimezoneOffset();

  const convert = (spec: string): string => {
    switch (spec) {
      case "a":
        return WEEKDAYS[weekday].substring(0, 3);
      case "A":
        return WEEKDAYS[weekday];
      case "b":
      case "h":
        return MONTHS[month].substring(0, 3);
      case "B":
        return MONTHS[month];
      case "c":
        return prStrftime("%a %b %e %H:%M:%S %Y", date, utc);
      case "C":
        return pad(Math.floor(year / 100));
      case "d":
        return pad(day);
      case "D":
      case "x":
        return prStrftime("%m/%d/%y", date, utc);
      case "e":
        return pad(day, 2, " ");
      case "F":
        return prStrftime("%Y-%m-%d", date, utc);
      case "H":
        return pad(hours);
      case "I":
        return pad(hours % 12 || 12);
      case "j": {
        const days = (Date.UTC(year, month, day) - Date.UTC(year, 0, 1)) /
          86400000;
        return pad(days + 1, 3);
      }
      case "m":
        return pad(month + 1);
      case "M":
        return pad(minutes);
      case "n":
        return "\n";
      case "p":
        return hours < 12 ? "AM" : "PM";
      case "r":
        return prStrftime("%I:%M:%S %p", date, utc);
      case "R":
        return prStrftime("%H:%M", date, utc);
      case "S":
        return pad(seconds);
      case "t":
        return "\t";
      case "T":
      case "X":
        return prStrftime("%H:%M:%S", date, utc);
      case "u":
        return String(weekday || 7);
      case "w":
        return String(weekday);
      case "y":
        return pad(year % 100);
      case "Y":
        return String(year);
      case "z": {
        const away = Math.abs(offset);
        return (offset < 0 ? "-" : "+") + pad(Math.floor(away / 60)) +
          pad(away % 60);
      }
      case "Z": {
        if (utc) return "GMT";
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZoneName: "short",
        }).formatToParts(date);
        return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
      }
      case "%":
        return "%";
      default:
        return "%" + spec;
    }
  };
  return format.replace(/%([\s\S])/g, (_match, spec) => convert(spec));
}

/**
 * string(float uselocaltime, string format, ...) strftime = #478
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strftime
 */
export function pfStrftime(): void {
  const text = prStrftime(
    prGlobalString(OFS_PARM1),
    new Date(),
    prGlobalFloat(OFS_PARM0) === 0,
  );
  prSetGlobalInt(OFS_RETURN, prSetTempString(text));
}

/** vector() randomvec = #91: a point inside the unit sphere */
export function pfRandomvec(): void {
  const ret = prGlobalVector(OFS_RETURN);
  let x, y, z;
  do {
    x = sysRandom() * 2 - 1;
    y = sysRandom() * 2 - 1;
    z = sysRandom() * 2 - 1;
  } while (x * x + y * y + z * z >= 1);
  ret[0] = x;
  ret[1] = y;
  ret[2] = z;
}

/**
 * float(float value) anglemod = #102
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_anglemod
 */
export function pfAnglemod(): void {
  let v = prGlobalFloat(OFS_PARM0);
  // in float32, as the C; stop where a turn is too small to change v (the C
  // would never return)
  while (v >= 360 && Math.fround(v - 360) !== v) v = Math.fround(v - 360);
  while (v < 0 && Math.fround(v + 360) !== v) v = Math.fround(v + 360);
  prSetGlobalFloat(OFS_RETURN, v);
}

/**
 * vector(vector v1, vector v2) crossproduct
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_crossproduct
 */
export function pfCrossproduct(): void {
  crossProduct(
    prGlobalVector(OFS_PARM0),
    prGlobalVector(OFS_PARM1),
    prGlobalVector(OFS_RETURN),
  );
}

/** @see WinQuake/pr_cmds.c PF_Fixme */
export function pfFixme(): void {
  prRunError("unimplemented builtin");
}
