/**
 * The QuakeC builtins Ironwail (3fa96fe) gives to both its server and client
 * VMs (PF_BOTH in pr_builtindefs), with what they need. None of them acts on
 * the world or on clients; what they keep (tokens, temp and zoned strings) and
 * the edicts etos numbers are the active VM's (progs_state.ts). The builtin
 * table and the server-only builtins are in src/core/server/pr_cmds.ts, which
 * the client may not import (docs/design/csqc-design-2026-12.md).
 *
 * Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Ironwail Quake/pr_exec.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/common.c
 *
 * @module
 */

import {
  ComParser,
  Con_DPrintf,
  Con_Printf,
  Con_Warning,
} from "../common/common.ts";
import { COM_ModDirs } from "../pak/pak.ts";
import {
  LOC_Format,
  LOC_GetString,
  LOC_HasPlaceholders,
} from "../common/loc.ts";
import {
  CrossProduct,
  M_PI,
  VectorCopy,
  VectorNormalize,
} from "../common/mathlib.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "./pr_comp.ts";
import {
  G_EDICTNUM,
  G_FLOAT,
  G_FLOAT_SET,
  G_INT,
  G_INT_SET,
  G_STRING,
  G_VECTOR,
  PR_SetTempString,
  PR_UnzoneString,
  PR_ZoneString,
  STRINGTEMP_LENGTH,
} from "./progs.ts";
import { PF_sprintf_internal, Q_FloatToInt } from "./pr_sprintf.ts";
import { PR_RunError } from "./pr_exec.ts";
import { PF_Format5_1f } from "./pr_print.ts";
import {
  Cbuf_AddText,
  Cmd_AliasExists,
  Cmd_FindCommand,
} from "../console/cmd.ts";
import {
  Cvar_Create,
  Cvar_FindVar,
  Cvar_Set,
  cvar_t,
  Cvar_VariableValue,
} from "../console/cvar.ts";
import { PR_GlobalStruct, qcvm } from "./progs_state.ts";
import {
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
} from "../common/protocol_defs.ts";
import { Sys_Random } from "../../platform/sys.ts";

// BUILT-IN FUNCTIONS

// Ironwail pr_cmds.c PF_GetStringArg: argument idx after the format string,
// localized
function PF_GetStringArg(idx: number, offset: number): string {
  idx += offset;
  if (idx < 0 || idx >= qcvm.pr_argc) {
    return "";
  }
  return LOC_GetString(G_STRING(OFS_PARM0 + idx * 3));
}

// Ironwail's PF_VarString: resolves 2021 rerelease "$key" strings, and fills
// "{}"/"{N}" placeholders in a localized format string with the arguments that
// follow it. With no localization loaded it only concatenates, as WinQuake.
export function PF_VarString(first: number): string {
  if (first >= qcvm.pr_argc) {
    return "";
  }

  const format = LOC_GetString(G_STRING(OFS_PARM0 + first * 3));
  if (LOC_HasPlaceholders(format)) {
    return LOC_Format(format, PF_GetStringArg, first + 1);
  }

  // Use array.join() instead of string concatenation to avoid O(n²) allocations
  const parts = [format];
  for (let i = first + 1; i < qcvm.pr_argc; i++) {
    parts.push(LOC_GetString(G_STRING(OFS_PARM0 + i * 3)));
  }

  return parts.join("");
}

/** vector normalize(vector) */
export function PF_normalize(): void {
  const value1 = G_VECTOR(OFS_PARM0);

  let len = value1[0] * value1[0] + value1[1] * value1[1] +
    value1[2] * value1[2];
  len = Math.sqrt(len);

  const ret = G_VECTOR(OFS_RETURN);
  if (len === 0) {
    ret[0] = ret[1] = ret[2] = 0;
  } else {
    len = 1 / len;
    ret[0] = value1[0] * len;
    ret[1] = value1[1] * len;
    ret[2] = value1[2] * len;
  }
}

/** scalar vlen(vector) */
export function PF_vlen(): void {
  const value1 = G_VECTOR(OFS_PARM0);

  let len = value1[0] * value1[0] + value1[1] * value1[1] +
    value1[2] * value1[2];
  len = Math.sqrt(len);

  G_FLOAT_SET(OFS_RETURN, len);
}

/** float vectoyaw(vector) */
export function PF_vectoyaw(): void {
  const value1 = G_VECTOR(OFS_PARM0);
  let yaw;

  if (value1[1] === 0 && value1[0] === 0) {
    yaw = 0;
  } else {
    yaw = (Math.atan2(value1[1], value1[0]) * 180 / M_PI) | 0;
    if (yaw < 0) {
      yaw += 360;
    }
  }

  G_FLOAT_SET(OFS_RETURN, yaw);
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
export function PF_vectoangles(): void {
  const value1 = G_VECTOR(OFS_PARM0);
  let yaw, pitch;

  if (qcvm.pr_argc >= 2) {
    PF_VectorAnglesUp(value1, G_VECTOR(OFS_PARM1), G_VECTOR(OFS_RETURN));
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

  G_FLOAT_SET(OFS_RETURN, pitch);
  G_FLOAT_SET(OFS_RETURN + 1, yaw);
  G_FLOAT_SET(OFS_RETURN + 2, 0);
}

// Quakespasm-Spiked's VectorAngles, with the pitch negated as
// PF_ext_vectoangles does for models
function PF_VectorAnglesUp(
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

// PF_Random
//
// Returns a number from 0<= num < 1
//
// random()
export function PF_random(): void {
  // The C returns ( rand() & 0x7fff ) / (float)0x7fff; Sys_Random keeps the
  // port's 0 <= num < 1 and can be seeded (see Sys_SetRandomSeed)
  G_FLOAT_SET(OFS_RETURN, Sys_Random());
}

/** break() */
export function PF_break(): void {
  Con_Printf("break statement\n");
  // In C this dumps to debugger; in JS we just log
  // deno-lint-ignore no-debugger
  debugger;
}

/**
 * Sends text to the server's command buffer
 *
 * localcmd (string)
 */
export function PF_localcmd(): void {
  const str = G_STRING(OFS_PARM0);
  Cbuf_AddText(str);
}

/** float cvar (string) */
export function PF_cvar(): void {
  const str = G_STRING(OFS_PARM0);
  G_FLOAT_SET(OFS_RETURN, Cvar_VariableValue(str));
}

/** float cvar (string) */
export function PF_cvar_set(): void {
  const varName = G_STRING(OFS_PARM0);
  const val = G_STRING(OFS_PARM1);
  Cvar_Set(varName, val);
}

export function PF_dprint(): void {
  Con_DPrintf("%s", PF_VarString(0));
}

/**
 * 1 brings back id's "%5.1f" for ftos and vtos; 0 (the default) prints as
 * FTEQW (`ftos`, `vtos`). Deviation from FTEQW, whose cvar changes only
 * ftos: here it changes vtos too, as id's vtos is "%5.1f" as well.
 * @see FTEQW engine/common/pr_bgcmd.c pr_brokenfloatconvert
 */
export const pr_brokenfloatconvert = new cvar_t("pr_brokenfloatconvert", "0");

// Reads the float32 value of a bit pattern (the sign and payload of a NaN
// come from the bits, which a JS number may not keep)
const float32Scratch = new Float32Array(1);
const float32Bits = new Int32Array(float32Scratch.buffer);

// Number of binary digits after the point in a finite float32's exact
// value: 0 for integers and zeros
function fractionBits(bits: number): number {
  const exp = (bits >>> 23) & 0xff;
  const mant = bits & 0x7fffff;
  if (exp === 0) { // zero or subnormal: mant * 2^-149
    return mant === 0 ? 0 : 149 - (31 - Math.clz32(mant & -mant));
  }
  const sig = mant | 0x800000; // value is sig * 2^(exp - 150)
  const k = 150 - exp - (31 - Math.clz32(sig & -sig));
  return k > 0 ? k : 0;
}

/**
 * C's `printf("%.*f", prec, f)` of a float32 given by its bits, for
 * 0 <= prec <= 99, as glibc prints it: "inf", "nan" (each with its sign),
 * and an exact tie rounded to even, where toFixed rounds it away from zero.
 */
export function formatFloat32Fixed(bits: number, prec: number): string {
  const negative = bits < 0; // the sign bit, so -0 and -nan print "-"
  if (((bits >>> 23) & 0xff) === 0xff) {
    const name = (bits & 0x7fffff) === 0 ? "inf" : "nan";
    return negative ? "-" + name : name;
  }
  float32Bits[0] = bits & 0x7fffffff;
  const a = float32Scratch[0];

  let body: string;
  if (a >= 1e21) {
    // toFixed switches to exponent form; a float this big is an integer
    body = BigInt(a).toString();
    if (prec > 0) body += "." + "0".repeat(prec);
  } else {
    body = a.toFixed(prec);
    // The exact value has fractionBits decimals, the last a 5: one more than
    // prec is a tie. toFixed chose the larger; keep the smaller if it's even.
    if (fractionBits(bits) === prec + 1) {
      const exact = a.toFixed(prec + 1);
      const down = exact.slice(0, prec === 0 ? -2 : -1);
      if ((down.charCodeAt(down.length - 1) & 1) === 0) body = down;
    }
  }
  return negative ? "-" + body : body;
}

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
 */
export function PF_ftos(): void {
  const v = G_FLOAT(OFS_PARM0);
  let str;

  // C's v == (int)v; x86 gives INT_MIN for a float out of int's range
  if (v === (v | 0)) {
    str = String(v | 0); // %d
  } else if (pr_brokenfloatconvert.value !== 0) {
    str = PF_Format5_1f(v); // %5.1f
  } else {
    str = floatToString(G_INT(OFS_PARM0));
  }

  // Write into the next pr_string_temp buffer (see PR_SetTempString)
  const ofs = PR_SetTempString(str);
  G_INT_SET(OFS_RETURN, ofs);
}

export function PF_fabs(): void {
  const v = G_FLOAT(OFS_PARM0);
  G_FLOAT_SET(OFS_RETURN, Math.abs(v));
}

/**
 * vtos: "'%f %f %f'" as FTEQW, or id's "'%5.1f %5.1f %5.1f'" with
 * pr_brokenfloatconvert (FTEQW's vtos ignores it). Deviation from id.
 * @see FTEQW engine/common/pr_bgcmd.c PF_vtos
 */
export function PF_vtos(): void {
  let str;
  if (pr_brokenfloatconvert.value !== 0) {
    const v = G_VECTOR(OFS_PARM0);
    str = "'" + PF_Format5_1f(v[0]) + " " + PF_Format5_1f(v[1]) + " " +
      PF_Format5_1f(v[2]) + "'";
  } else {
    str = "'" + formatFloat32Fixed(G_INT(OFS_PARM0), 6) + " " +
      formatFloat32Fixed(G_INT(OFS_PARM0 + 1), 6) + " " +
      formatFloat32Fixed(G_INT(OFS_PARM0 + 2), 6) + "'";
  }

  // Write into the next pr_string_temp buffer (see PR_SetTempString)
  const ofs = PR_SetTempString(str);
  G_INT_SET(OFS_RETURN, ofs);
}

export function PF_traceon(): void {
  qcvm.pr_trace = true;
}

export function PF_traceoff(): void {
  qcvm.pr_trace = false;
}

export function PF_rint(): void {
  const f = G_FLOAT(OFS_PARM0);
  if (f > 0) {
    G_FLOAT_SET(OFS_RETURN, (f + 0.5) | 0);
  } else {
    G_FLOAT_SET(OFS_RETURN, (f - 0.5) | 0);
  }
}

export function PF_floor(): void {
  G_FLOAT_SET(OFS_RETURN, Math.floor(G_FLOAT(OFS_PARM0)));
}

export function PF_ceil(): void {
  G_FLOAT_SET(OFS_RETURN, Math.ceil(G_FLOAT(OFS_PARM0)));
}

// Ironwail's Con_Warning and Con_DWarning
function PF_Warning(msg: string): void {
  Con_Printf("%s", "Warning: " + msg);
}

function PF_DWarning(msg: string): void {
  Con_DPrintf("%s", "Warning: " + msg);
}

// C's atof: like parseFloat, but 0 where nothing parses
function PF_atof(s: string): number {
  const f = parseFloat(s);
  return Number.isNaN(f) ? 0 : f;
}

/**
 * spike - enables qc extensions. if 0 then they're ALL BLOCKED! Mods read it
 * with cvar("pr_checkextension") before calling checkextension (Ironwail's
 * pr_cmds.c; registered by PR_Init).
 */
export const pr_checkextension = new cvar_t("pr_checkextension", "1");

/**
 * The extension names Ironwail knows (progs.h QCEXTENSIONS_ALL, in its order;
 * pr_exec.c pr_extnames). Index 0 is the standard instruction set. The
 * builtin table tags each extension builtin with one of these. checkextension
 * answers from `pr_qcextensions`, not from this list.
 */
export const pr_extnames = [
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
  | 3;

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
 * each name's builtins). Not offered: `FRIK_FILE` (no fopen, fgets, fputs or
 * fclose), `DP_QC_TOKENIZE_CONSOLE` (no argv_start_index or argv_end_index),
 * `EXT_CSQC` (no server side), `DP_SV_ROTATINGBMODEL` (see
 * PF_checkextension), and the names whose builtins, fields or engine features
 * aren't ported.
 * @see Quakespasm-Spiked Quake/pr_ext.c qcextensions
 * @see FTEQW engine/common/pr_bgcmd.c QSG_Extensions
 */
export const pr_qcextensions: readonly QcExtension[] = [
  qcExtension("DP_CON_SET", []),
  qcExtension("DP_CON_SETA", []),
  qcExtension("DP_EF_NOSHADOW", []),
  qcExtension("DP_ENT_ALPHA", [], 2),
  qcExtension("DP_ENT_SCALE", [], 3),
  qcExtension("DP_QC_AUTOCVARS", []),
  qcExtension("DP_QC_ASINACOSATANATAN2TAN", [471, 472, 473, 474, 475]),
  qcExtension("DP_QC_CVAR_DEFSTRING", [482]),
  qcExtension("DP_QC_CVAR_STRING", [448]),
  qcExtension("DP_QC_CVAR_TYPE", [495]),
  qcExtension("DP_QC_ETOS", [65]),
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
  qcExtension("FTE_QC_CHECKCOMMAND", [294]),
  qcExtension("FTE_QC_CROSSPRODUCT", []),
  qcExtension("FTE_QC_INFOKEY", [80, 81], 1),
  qcExtension("FTE_QC_INTCONV", [259, 260, 261, 262]),
  qcExtension(
    "FTE_STRINGS",
    [221, 222, 223, 224, 225, 226, 227, 228, 229, 230],
    1,
  ),
  qcExtension("KRIMZON_SV_PARSECLIENTCOMMAND", [440, 441, 442]),
];

const pr_qcextension_index = new Map<string, QcExtension>(
  pr_qcextensions.map((e) => [e.name, e]),
);

function PR_ExtensionGateOpen(gate: QcExtensionGate): boolean {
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
  }
}

/**
 * float(string extname) checkextension = #99
 *
 * As Quakespasm-Spiked, for the names in `pr_qcextensions`: true when the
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
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkextension
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_CanPushRotate
 */
export function PF_checkextension(): void {
  const name = G_STRING(OFS_PARM0);
  if (name === "DP_SV_ROTATINGBMODEL") {
    qcvm.rotatingBmodel = true;
  }
  G_FLOAT_SET(OFS_RETURN, PR_OffersExtension(name) ? 1 : 0);
}

function PR_OffersExtension(name: string): boolean {
  const ext = pr_qcextension_index.get(name);
  if (ext === undefined || PR_ExtensionGateOpen(ext.gate) === false) {
    return false;
  }
  for (const n of ext.builtins) {
    const b = qcvm.pr_builtins[n];
    if (b === undefined || b === PF_Fixme) return false;
  }
  const v = Cvar_Create(ext.cvar, "1");
  return v === null || v.value !== 0;
}

// maths stuff
export function PF_Sin(): void {
  G_FLOAT_SET(OFS_RETURN, Math.sin(G_FLOAT(OFS_PARM0)));
}

export function PF_Cos(): void {
  G_FLOAT_SET(OFS_RETURN, Math.cos(G_FLOAT(OFS_PARM0)));
}

export function PF_Sqrt(): void {
  G_FLOAT_SET(OFS_RETURN, Math.sqrt(G_FLOAT(OFS_PARM0)));
}

export function PF_asin(): void {
  G_FLOAT_SET(OFS_RETURN, Math.asin(G_FLOAT(OFS_PARM0)));
}

export function PF_acos(): void {
  G_FLOAT_SET(OFS_RETURN, Math.acos(G_FLOAT(OFS_PARM0)));
}

export function PF_tan(): void {
  G_FLOAT_SET(OFS_RETURN, Math.tan(G_FLOAT(OFS_PARM0)));
}

export function PF_atan(): void {
  G_FLOAT_SET(OFS_RETURN, Math.atan(G_FLOAT(OFS_PARM0)));
}

export function PF_atan2(): void {
  G_FLOAT_SET(
    OFS_RETURN,
    Math.atan2(G_FLOAT(OFS_PARM0), G_FLOAT(OFS_PARM1)),
  );
}

export function PF_pow(): void {
  G_FLOAT_SET(OFS_RETURN, Math.pow(G_FLOAT(OFS_PARM0), G_FLOAT(OFS_PARM1)));
}

export function PF_mod(): void {
  const a = G_FLOAT(OFS_PARM0);
  const n = G_FLOAT(OFS_PARM1);

  if (n === 0) {
    PF_DWarning("PF_mod: mod by zero\n");
    G_FLOAT_SET(OFS_RETURN, 0);
  } else {
    // because QC is inherantly floaty, lets use floats.
    // C: a - ( n * (int)( a / n ) ), all in single precision
    const q = Q_FloatToInt(Math.fround(a / n));
    G_FLOAT_SET(OFS_RETURN, Math.fround(a - Math.fround(n * q)));
  }
}

export function PF_min(): void {
  let r = G_FLOAT(OFS_PARM0);
  for (let i = 1; i < qcvm.pr_argc; i++) {
    if (r > G_FLOAT(OFS_PARM0 + i * 3)) {
      r = G_FLOAT(OFS_PARM0 + i * 3);
    }
  }

  G_FLOAT_SET(OFS_RETURN, r);
}

export function PF_max(): void {
  let r = G_FLOAT(OFS_PARM0);
  for (let i = 1; i < qcvm.pr_argc; i++) {
    if (r < G_FLOAT(OFS_PARM0 + i * 3)) {
      r = G_FLOAT(OFS_PARM0 + i * 3);
    }
  }

  G_FLOAT_SET(OFS_RETURN, r);
}

export function PF_bound(): void {
  const minval = G_FLOAT(OFS_PARM0);
  let curval = G_FLOAT(OFS_PARM1);
  const maxval = G_FLOAT(OFS_PARM2);
  if (curval > maxval) {
    curval = maxval;
  }
  if (curval < minval) {
    curval = minval;
  }
  G_FLOAT_SET(OFS_RETURN, curval);
}

export function PF_vectorvectors(): void {
  const forward = PR_GlobalStruct().v_forward;
  const right = PR_GlobalStruct().v_right;
  VectorCopy(G_VECTOR(OFS_PARM0), forward);
  VectorNormalize(forward);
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
    VectorNormalize(right);
  }
  CrossProduct(right, forward, PR_GlobalStruct().v_up);
}

// string stuff
export function PF_strlen(): void {
  // FIXME: doesn't try to handle utf-8
  G_FLOAT_SET(OFS_RETURN, G_STRING(OFS_PARM0).length);
}

export function PF_strcat(): void {
  let out = "";
  for (let i = 0; i < qcvm.pr_argc; i++) {
    out += G_STRING(OFS_PARM0 + i * 3);
    if (out.length >= STRINGTEMP_LENGTH) {
      PF_Warning("PF_strcat: overflow (string truncated)\n");
      break;
    }
  }

  // PR_SetTempString cuts it to STRINGTEMP_LENGTH - 1, as q_strlcat does
  G_INT_SET(OFS_RETURN, PR_SetTempString(out));
}

export function PF_substring(): void {
  const s = G_STRING(OFS_PARM0);
  let start = Q_FloatToInt(G_FLOAT(OFS_PARM1));
  let length = Q_FloatToInt(G_FLOAT(OFS_PARM2));

  let slen = s.length; // utf-8 should use chars, not bytes.

  if (start < 0) {
    start = slen + start;
  }
  if (length < 0) {
    length = slen - start + (length + 1);
  }
  if (start < 0) {
    // length += start;
    start = 0;
  }

  if (start >= slen || length <= 0) {
    G_INT_SET(OFS_RETURN, PR_SetTempString(""));
    return;
  }

  slen -= start;
  if (length > slen) {
    length = slen;
  }

  if (length >= STRINGTEMP_LENGTH) {
    length = STRINGTEMP_LENGTH - 1;
    PF_Warning("PF_substring: truncation\n");
  }

  G_INT_SET(OFS_RETURN, PR_SetTempString(s.substr(start, length)));
}

/**
 * Copies its arguments, joined, into a string that lasts until strunzone
 * (see PR_ZoneString)
 */
export function PF_strzone(): void {
  let s = "";
  for (let i = 0; i < qcvm.pr_argc; i++) {
    s += G_STRING(OFS_PARM0 + i * 3);
  }

  G_INT_SET(OFS_RETURN, PR_ZoneString(s));
}

export function PF_strunzone(): void {
  const ofs = G_INT(OFS_PARM0);
  if (ofs === 0) {
    return; // don't bug out if they gave a null string
  }

  if (!PR_UnzoneString(ofs)) {
    PF_Warning("PF_strunzone: string wasn't strzoned\n");
  }
}

// should be just \n and 32-127, but we don't actually support any actual
// unicode and we don't really want to make things worse.
function qc_isascii(u: number): boolean {
  return u < 256;
}

export function PF_str2chr(): void {
  const instr = G_STRING(OFS_PARM0);
  let ofs = qcvm.pr_argc > 1 ? Q_FloatToInt(G_FLOAT(OFS_PARM1)) : 0;

  if (ofs < 0) {
    ofs = instr.length + ofs;
  }

  // C: if (ofs && (ofs < 0 || ofs > strlen)) '\0' else instr[ofs], and
  // instr[strlen] is the NUL
  if (ofs < 0 || ofs >= instr.length) {
    G_FLOAT_SET(OFS_RETURN, 0);
  } else {
    G_FLOAT_SET(OFS_RETURN, instr.charCodeAt(ofs));
  }
}

export function PF_chr2str(): void {
  let out = "";
  for (let i = 0; out.length < STRINGTEMP_LENGTH - 6 && i < qcvm.pr_argc; i++) {
    // C converts the float to an unsigned int
    const u = Q_FloatToInt(G_FLOAT(OFS_PARM0 + i * 3)) >>> 0;
    if (u >= 0xe000 && u < 0xe100) {
      out += String.fromCharCode(u & 0xff); // quake chars.
    } else if (qc_isascii(u)) {
      out += String.fromCharCode(u);
    } else {
      out += "?"; // no unicode support
    }
  }

  G_INT_SET(OFS_RETURN, PR_SetTempString(out));
}

// part of PF_strconv
function chrconv_number(i: number, base: number, conv: number): number {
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

// part of PF_strconv
function chrconv_punct(i: number, base: number, conv: number): number {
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

// part of PF_strconv
function chrchar_alpha(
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
 */
export function PF_strconv(): void {
  const ccase = Q_FloatToInt(G_FLOAT(OFS_PARM0)); // 0 same, 1 lower, 2 upper
  // 0 same, 1 white, 2 red, 5 alternate, 6 alternate-alternate
  const redalpha = Q_FloatToInt(G_FLOAT(OFS_PARM1));
  // 0 same, 1 white, 2 red, 3 redspecial, 4 whitespecial, 5 alternate,
  // 6 alternate-alternate
  const rednum = Q_FloatToInt(G_FLOAT(OFS_PARM2));
  const string = PF_VarString(3);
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
      r = chrconv_number(c, 48, rednum);
    } else if (c >= 48 + 128 && c <= 57 + 128) {
      r = chrconv_number(c, 48 + 128, rednum);
    } else if (c >= 48 + 128 - 30 && c <= 57 + 128 - 30) {
      r = chrconv_number(c, 48 + 128 - 30, rednum);
    } else if (c >= 48 - 30 && c <= 57 - 30) {
      r = chrconv_number(c, 48 - 30, rednum);
    } else if (c >= 97 && c <= 122) { // a-z
      r = chrchar_alpha(c, 97, 0, ccase, redalpha, i);
    } else if (c >= 65 && c <= 90) { // A-Z
      r = chrchar_alpha(c, 65, 0, ccase, redalpha, i);
    } else if (c >= 97 + 128 && c <= 122 + 128) {
      r = chrchar_alpha(c, 97, 128, ccase, redalpha, i);
    } else if (c >= 65 + 128 && c <= 90 + 128) {
      r = chrchar_alpha(c, 65, 128, ccase, redalpha, i);
    } else if ((c & 127) < 16 || redalpha === 0) { // special chars..
      r = c;
    } else if (c < 128) {
      r = chrconv_punct(c, 0, redalpha);
    } else {
      r = chrconv_punct(c, 128, redalpha);
    }

    result += String.fromCharCode(r & 0xff); // C stores an unsigned char
  }

  G_INT_SET(OFS_RETURN, PR_SetTempString(result));
}

// string tokenizing (gah)
const MAXQCTOKENS = 64;

// The tokens are qcvm.qctoken.

/** Forgets the last tokenize's tokens (PR_InitProgsBuiltins, on a new progs). */
export function PR_ClearQCTokens(): void {
  qcvm.qctoken.length = 0;
}

export function PF_ArgC(): void {
  G_FLOAT_SET(OFS_RETURN, qcvm.qctoken.length);
}

function tokenizeqc(str: string): number {
  const qctoken = qcvm.qctoken;
  qctoken.length = 0;
  const parser = new ComParser(str);
  while (qctoken.length < MAXQCTOKENS && parser.next()) {
    qctoken.push(parser.token);
  }

  return qctoken.length;
}

// KRIMZON_SV_PARSECLIENTCOMMAND added these two - note that for
// compatibility with DP, this tokenize builtin is veeery vauge and doesn't
// match the console
export function PF_Tokenize(): void {
  G_FLOAT_SET(OFS_RETURN, tokenizeqc(G_STRING(OFS_PARM0)));
}

// Ironwail passes tokenizeqc a flag for DP's punctuation rules, but ignores
// it, so this is the same tokenizer as PF_Tokenize.
export function PF_tokenize_console(): void {
  G_FLOAT_SET(OFS_RETURN, tokenizeqc(G_STRING(OFS_PARM0)));
}

export function PF_ArgV(): void {
  const qctoken = qcvm.qctoken;
  let idx = Q_FloatToInt(G_FLOAT(OFS_PARM0));

  // negative indexes are relative to the end
  if (idx < 0) {
    idx += qctoken.length;
  }

  if (idx < 0 || idx >= qctoken.length) {
    G_INT_SET(OFS_RETURN, 0);
  } else {
    G_INT_SET(OFS_RETURN, PR_SetTempString(qctoken[idx]));
  }
}

export function PF_sprintf(): void {
  const out = PF_sprintf_internal(G_STRING(OFS_PARM0), 1, STRINGTEMP_LENGTH);
  G_INT_SET(OFS_RETURN, PR_SetTempString(out));
}

// conversions (mostly string)
export function PF_stof(): void {
  G_FLOAT_SET(OFS_RETURN, PF_atof(G_STRING(OFS_PARM0)));
}

export function PF_stov(): void {
  const parser = new ComParser(G_STRING(OFS_PARM0));
  const v = G_VECTOR(OFS_RETURN);
  for (let i = 0; i < 3; i++) {
    parser.next();
    v[i] = PF_atof(parser.token);
  }
}

export function PF_etos(): void {
  // yes, this is lame
  G_INT_SET(OFS_RETURN, PR_SetTempString("entity " + G_EDICTNUM(OFS_PARM0)));
}

export function PF_ftoi(): void {
  G_INT_SET(OFS_RETURN, Q_FloatToInt(G_FLOAT(OFS_PARM0)));
}

export function PF_itof(): void {
  G_FLOAT_SET(OFS_RETURN, G_INT(OFS_PARM0));
}

/**
 * float(string name) checkcommand = #294: 1 for a command, 2 for an alias, 3
 * for a cvar, 0 for none. Commands and aliases match case-insensitively, as
 * Ironwail's Cmd_Exists and Cmd_AliasExists.
 */
export function PF_checkcommand(): void {
  const name = G_STRING(OFS_PARM0);
  if (Cmd_FindCommand(name) !== null) {
    G_FLOAT_SET(OFS_RETURN, 1);
  } else if (Cmd_AliasExists(name)) {
    G_FLOAT_SET(OFS_RETURN, 2);
  } else if (Cvar_FindVar(name) !== null) {
    G_FLOAT_SET(OFS_RETURN, 3);
  } else {
    G_FLOAT_SET(OFS_RETURN, 0);
  }
}

// Quakespasm-Spiked's string, cvar and maths extensions (pr_ext.c). Strings
// hold one byte per character, so index and length are the C's.

const MAXSTRINGLENGTH = STRINGTEMP_LENGTH - 1;

// q_tolower: ASCII only
function PR_ToLower(s: string): string {
  return s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
}

function PR_ToUpper(s: string): string {
  return s.replace(/[a-z]+/g, (c) => c.toUpperCase());
}

// C's atoi, and strtoul with base 16: leading space, a sign, digits (0x
// allowed in hex), 0 for anything else; wrapped to 32 bits
function PR_ParseInt(s: string, radix: 10 | 16): number {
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
function PR_CompareCase(a: string, b: string, len: number): number {
  a = PR_ToLower(a);
  b = PR_ToLower(b);
  for (let i = 0; len < 0 || i < len; i++) {
    const c1 = i < a.length ? a.charCodeAt(i) : 0;
    const c2 = i < b.length ? b.charCodeAt(i) : 0;
    if (c1 === 0 || c1 !== c2) return c1 - c2;
  }
  return 0;
}

// the s1 offset of strncmp and strncasecmp: a bad one compares from the end.
// The C works out the s2 offset too and then ignores it.
function PR_CompareOffset(a: string): number {
  const ofs = qcvm.pr_argc > 3 ? Q_FloatToInt(G_FLOAT(OFS_PARM3)) : 0;
  return ofs < 0 || ofs > a.length ? a.length : ofs;
}

/** float(string s1, string s2, optional float len, ...) strncmp = #228 */
export function PF_strncmp(): void {
  const a = G_STRING(OFS_PARM0);
  const b = G_STRING(OFS_PARM1);
  let equal: boolean;
  if (qcvm.pr_argc > 2) {
    const len = Q_FloatToInt(G_FLOAT(OFS_PARM2));
    const from = a.substring(PR_CompareOffset(a));
    equal = len < 0 ?
      from === b :
      from.substring(0, len) === b.substring(0, len);
  } else {
    equal = a === b;
  }
  // Q_strcmp and Q_strncmp answer only 0 or -1
  G_FLOAT_SET(OFS_RETURN, equal ? 0 : -1);
}

/** float(string s1, string s2, ...) strcasecmp = #229, strncasecmp = #230 */
export function PF_strncasecmp(): void {
  const a = G_STRING(OFS_PARM0);
  const b = G_STRING(OFS_PARM1);
  if (qcvm.pr_argc > 2) {
    const len = Q_FloatToInt(G_FLOAT(OFS_PARM2));
    const from = a.substring(PR_CompareOffset(a));
    G_FLOAT_SET(OFS_RETURN, PR_CompareCase(from, b, len));
  } else {
    G_FLOAT_SET(OFS_RETURN, PR_CompareCase(a, b, -1));
  }
}

/** float(string str, string sub, optional float start) strstrofs = #221 */
export function PF_strstrofs(): void {
  const str = G_STRING(OFS_PARM0);
  const sub = G_STRING(OFS_PARM1);
  const first = qcvm.pr_argc > 2 ? Q_FloatToInt(G_FLOAT(OFS_PARM2)) : 0;
  const found = first < 0 || first > str.length ? -1 : str.indexOf(sub, first);
  G_FLOAT_SET(OFS_RETURN, found);
}

/**
 * string(float pad, string s, ...) strpad = #225: spaces to the width, on the
 * right, or on the left for a negative width
 */
export function PF_strpad(): void {
  let pad = Q_FloatToInt(G_FLOAT(OFS_PARM0));
  const src = PF_VarString(1);
  const left = pad < 0;
  pad = left ? -pad - src.length : Math.min(pad, MAXSTRINGLENGTH) - src.length;
  const spaces = " ".repeat(Math.max(0, Math.min(pad, MAXSTRINGLENGTH)));
  G_INT_SET(OFS_RETURN, PR_SetTempString(left ? spaces + src : src + spaces));
}

/**
 * string(infostring old, string key, string value, ...) infoadd = #226: the
 * `\key\value` string with the key set, or dropped for an empty value
 */
export function PF_infoadd(): void {
  const info = G_STRING(OFS_PARM0);
  const key = G_STRING(OFS_PARM1);
  const value = PF_VarString(2);
  if (key === "") {
    G_INT_SET(OFS_RETURN, G_INT(OFS_PARM0));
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
    Con_Warning("PF_infoadd: invalid source info\n");
  } else if (value !== "") {
    if (key.includes("\\") || value.includes("\\")) {
      Con_Warning("PF_infoadd: invalid key/value\n");
    } else if (out.length + 2 + key.length + value.length >= MAXSTRINGLENGTH) {
      Con_Warning("PF_infoadd: length exceeds max\n");
    } else {
      out += "\\" + key + "\\" + value;
    }
  }
  G_INT_SET(OFS_RETURN, PR_SetTempString(out));
}

/** string(infostring info, string key) infoget = #227 */
export function PF_infoget(): void {
  const info = G_STRING(OFS_PARM0);
  const key = G_STRING(OFS_PARM1);
  let i = 0;
  while (i < info.length) {
    if (info[i++] !== "\\") break;
    if (info.startsWith(key + "\\", i)) {
      i += key.length + 1;
      const end = info.indexOf("\\", i);
      const value = info.substring(i, end < 0 ? info.length : end);
      G_INT_SET(OFS_RETURN, PR_SetTempString(value));
      return;
    }
    while (i < info.length && info[i] !== "\\") i++;
    if (info[i++] !== "\\") break;
    while (i < info.length && info[i] !== "\\") i++;
  }
  G_INT_SET(OFS_RETURN, 0);
}

/** int(string) stoi = #259 */
export function PF_stoi(): void {
  G_INT_SET(OFS_RETURN, PR_ParseInt(G_STRING(OFS_PARM0), 10));
}

/** string(int) itos = #260 */
export function PF_itos(): void {
  G_INT_SET(OFS_RETURN, PR_SetTempString(String(G_INT(OFS_PARM0))));
}

/** int(string) stoh = #261 */
export function PF_stoh(): void {
  G_INT_SET(OFS_RETURN, PR_ParseInt(G_STRING(OFS_PARM0), 16));
}

/** string(int) htos = #262 */
export function PF_htos(): void {
  const hex = (G_INT(OFS_PARM0) >>> 0).toString(16);
  G_INT_SET(OFS_RETURN, PR_SetTempString(hex));
}

/** void(string s, ...) print = #339: to the console, developer or not */
export function PF_print(): void {
  for (let i = 0; i < qcvm.pr_argc; i++) {
    Con_Printf("%s", G_STRING(OFS_PARM0 + i * 3));
  }
}

/**
 * string(string cvarname) cvar_string = #448. "game", which is no cvar, gives
 * the game directories, as `id1;mymod`.
 */
export function PF_cvar_string(): void {
  const name = G_STRING(OFS_PARM0);
  const variable = Cvar_FindVar(name);
  if (variable !== null) {
    G_INT_SET(OFS_RETURN, PR_SetTempString(variable.string));
  } else if (name === "game") {
    const dirs = COM_ModDirs().map((dir) => dir.name).reverse();
    G_INT_SET(OFS_RETURN, PR_SetTempString(["id1", ...dirs].join(";")));
  } else {
    G_INT_SET(OFS_RETURN, 0);
  }
}

/** string(string cvarname) cvar_defstring = #482 */
export function PF_cvar_defstring(): void {
  const value = Cvar_FindVar(G_STRING(OFS_PARM0))?.default_string ?? null;
  G_INT_SET(OFS_RETURN, value === null ? 0 : PR_SetTempString(value));
}

/** float(string cvarname) cvar_type = #495: 1 exists, 2 saved, 8 the engine's */
export function PF_cvar_type(): void {
  const variable = Cvar_FindVar(G_STRING(OFS_PARM0));
  let type = 0;
  if (variable !== null) {
    type = 1;
    if (variable.archive === true || variable.seta === true) type |= 2;
    if (variable.userdefined !== true) type |= 8;
  }
  G_FLOAT_SET(OFS_RETURN, type);
}

/** string(string s, ...) strtolower = #480 */
export function PF_strtolower(): void {
  G_INT_SET(OFS_RETURN, PR_SetTempString(PR_ToLower(G_STRING(OFS_PARM0))));
}

/** string(string s, ...) strtoupper = #481 */
export function PF_strtoupper(): void {
  G_INT_SET(OFS_RETURN, PR_SetTempString(PR_ToUpper(G_STRING(OFS_PARM0))));
}

/**
 * float(string s, string separator1, ...) tokenizebyseparator = #479: up to
 * seven separators, tokens read with argv. The character after a separator
 * always starts the next token.
 */
export function PF_tokenizebyseparator(): void {
  const str = G_STRING(OFS_PARM0);
  const separators: string[] = [];
  for (let i = 1; i < qcvm.pr_argc && i <= 7; i++) {
    separators.push(G_STRING(OFS_PARM0 + i * 3));
  }

  const qctoken = qcvm.qctoken;
  qctoken.length = 0;
  let start = 0;
  for (let i = 0; str.length > 0; i++) {
    const separator = separators.find((s) => str.startsWith(s, i));
    if (i < str.length && separator === undefined) continue;
    qctoken.push(str.substring(start, i));
    if (i < str.length) i += separator!.length;
    if (i >= str.length || qctoken.length >= MAXQCTOKENS) break;
    start = i;
  }
  G_FLOAT_SET(OFS_RETURN, qctoken.length);
}

// strreplace and strireplace, stopping where the result would no longer fit
function PF_replace(ignoreCase: boolean): void {
  const search = G_STRING(OFS_PARM0);
  const replace = G_STRING(OFS_PARM1);
  const subject = G_STRING(OFS_PARM2);
  if (search === "") {
    G_INT_SET(OFS_RETURN, PR_SetTempString(subject));
    return;
  }
  const needle = ignoreCase ? PR_ToLower(search) : search;
  const haystack = ignoreCase ? PR_ToLower(subject) : subject;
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
  G_INT_SET(OFS_RETURN, PR_SetTempString(out));
}

/** string(string search, string replace, string subject) strreplace = #484 */
export function PF_strreplace(): void {
  PF_replace(false);
}

/**
 * string(string search, string replace, string subject) strireplace = #485.
 * Deviation: Quakespasm-Spiked compares only a pointer's size of characters.
 */
export function PF_strireplace(): void {
  PF_replace(true);
}

// The characters a string draws, without its FTE/DP `^` colour markup; a
// leading \1 or \2 and ^a or ^m set the high bit. Deviation: `^d` draws
// nothing, where Quakespasm-Spiked returns a stray "^" and eats a character.
// Quakespasm-Spiked pr_ext.c PR_Markup_Begin, PR_Markup_Parse
function PR_Decolorize(text: string): string {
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

/** float(string s) strlennocol = #476 */
export function PF_strlennocol(): void {
  G_FLOAT_SET(OFS_RETURN, PR_Decolorize(G_STRING(OFS_PARM0)).length);
}

/** string(string s) strdecolorize = #477 */
export function PF_strdecolorize(): void {
  const text = PR_Decolorize(G_STRING(OFS_PARM0));
  G_INT_SET(OFS_RETURN, PR_SetTempString(text));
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
export function PR_Strftime(format: string, date: Date, utc: boolean): string {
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
        return PR_Strftime("%a %b %e %H:%M:%S %Y", date, utc);
      case "C":
        return pad(Math.floor(year / 100));
      case "d":
        return pad(day);
      case "D":
      case "x":
        return PR_Strftime("%m/%d/%y", date, utc);
      case "e":
        return pad(day, 2, " ");
      case "F":
        return PR_Strftime("%Y-%m-%d", date, utc);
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
        return PR_Strftime("%I:%M:%S %p", date, utc);
      case "R":
        return PR_Strftime("%H:%M", date, utc);
      case "S":
        return pad(seconds);
      case "t":
        return "\t";
      case "T":
      case "X":
        return PR_Strftime("%H:%M:%S", date, utc);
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

/** string(float uselocaltime, string format, ...) strftime = #478 */
export function PF_strftime(): void {
  const text = PR_Strftime(
    G_STRING(OFS_PARM1),
    new Date(),
    G_FLOAT(OFS_PARM0) === 0,
  );
  G_INT_SET(OFS_RETURN, PR_SetTempString(text));
}

/** vector() randomvec = #91: a point inside the unit sphere */
export function PF_randomvec(): void {
  const ret = G_VECTOR(OFS_RETURN);
  let x, y, z;
  do {
    x = Sys_Random() * 2 - 1;
    y = Sys_Random() * 2 - 1;
    z = Sys_Random() * 2 - 1;
  } while (x * x + y * y + z * z >= 1);
  ret[0] = x;
  ret[1] = y;
  ret[2] = z;
}

/** float(float value) anglemod = #102 */
export function PF_anglemod(): void {
  let v = G_FLOAT(OFS_PARM0);
  // in float32, as the C; stop where a turn is too small to change v (the C
  // would never return)
  while (v >= 360 && Math.fround(v - 360) !== v) v = Math.fround(v - 360);
  while (v < 0 && Math.fround(v + 360) !== v) v = Math.fround(v + 360);
  G_FLOAT_SET(OFS_RETURN, v);
}

/** vector(vector v1, vector v2) crossproduct */
export function PF_crossproduct(): void {
  CrossProduct(
    G_VECTOR(OFS_PARM0),
    G_VECTOR(OFS_PARM1),
    G_VECTOR(OFS_RETURN),
  );
}

export function PF_Fixme(): void {
  PR_RunError("unimplemented builtin");
}
