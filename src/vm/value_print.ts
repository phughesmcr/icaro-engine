/**
 * Describes QuakeC values, globals and edicts as text: for the trace, run-time
 * errors, savegames and the edict commands. In C these are in pr_edict.c; they
 * are apart here so that the interpreter (exec.ts) can use them without
 * importing the loader (progs_init.ts) or the edict text (edict_text.ts), which
 * run programs.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c
 *
 * @module
 */

import { conPrintf } from "../console/print.ts";
import {
  type DDef,
  DEF_SAVEGLOBAL,
  ev_entity,
  ev_ext_integer,
  ev_field,
  ev_float,
  ev_function,
  ev_pointer,
  ev_string,
  ev_vector,
  ev_void,
  prDefType,
} from "./opcodes.ts";
import { type Edict, prNumForEdict, typeSize } from "./edict_mem.ts";
import { type EdictFieldAccessor, qcvm } from "./progs.ts";
import { prGetString } from "./progs_strings.ts";

// Reads the float32 value of a bit pattern (the sign and payload of a NaN
// come from the bits, which a JS number may not keep)
const float32Scratch = new Float32Array(1);
const float32Bits = new Int32Array(float32Scratch.buffer);

// The bits of a double, for fractionBits and the exact paths. DataView reads
// big-endian whatever the host.
const float64View = new DataView(new ArrayBuffer(8));

function ctz32(x: number): number {
  return 31 - Math.clz32(x & -x);
}

// Number of binary digits after the point in a finite non-negative double's
// exact value: 0 for integers and zeros. A tie at decimal digit k needs
// exactly k of them: the exact value has k decimals and the last is a 5.
function fractionBits(a: number): number {
  float64View.setFloat64(0, a);
  const hi = float64View.getUint32(0);
  const lo = float64View.getUint32(4);
  const exp = hi >>> 20; // sign is clear
  const mantHi = hi & 0xfffff;
  if (exp === 0) { // zero or subnormal: mant * 2^-1074
    if (lo !== 0) return 1074 - ctz32(lo);
    return mantHi === 0 ? 0 : 1074 - 32 - ctz32(mantHi);
  }
  // value is sig * 2^(exp - 1075), sig having its bit 52 set
  const tz = lo !== 0 ? ctz32(lo) : 32 + ctz32(mantHi | 0x100000);
  const k = 1075 - exp - tz;
  return k > 0 ? k : 0;
}

// round-half-even(m * 2^e * 10^k), exactly (k may be negative)
function scaledRound(m: bigint, e: number, k: number): bigint {
  let num = m;
  let den = 1n;
  if (e > 0) num <<= BigInt(e);
  else den <<= BigInt(-e);
  if (k > 0) num *= 10n ** BigInt(k);
  else if (k < 0) den *= 10n ** BigInt(-k);
  let q = num / den;
  const twice = (num - q * den) * 2n;
  if (twice > den || (twice === den && (q & 1n) === 1n)) q++;
  return q;
}

// a = m * 2^e with integer m, for a finite non-negative double
function decompose(a: number): { m: bigint; e: number } {
  float64View.setFloat64(0, a);
  const hi = float64View.getUint32(0);
  const lo = float64View.getUint32(4);
  const exp = hi >>> 20;
  const mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (exp === 0) return { m: mant, e: -1074 };
  return { m: mant | (1n << 52n), e: exp - 1075 };
}

/** Longest %f precision the exact path takes: a double has at most 1074 decimals */
export const FIXED_EXACT_MAX = 1100;

/** Most digits after the point of %e that the exact path takes: a double has at most 767 significant digits */
export const EXP_EXACT_MAX = 800;

/**
 * C's `printf("%.*f", prec, a)` of a finite, non-negative double, for
 * 0 <= prec <= FIXED_EXACT_MAX, as glibc prints it: rounded from the exact
 * binary value, an exact tie to even, where toFixed rounds it away from zero.
 * Plain toFixed serves when the value cannot be a tie.
 */
export function formatDoubleFixed(a: number, prec: number): string {
  if (a < 1e21 && prec <= 100 && fractionBits(a) !== prec + 1) {
    return a.toFixed(prec);
  }
  const { m, e } = decompose(a);
  const digits = scaledRound(m, e, prec).toString().padStart(prec + 1, "0");
  const cut = digits.length - prec;
  return prec === 0 ? digits : digits.slice(0, cut) + "." + digits.slice(cut);
}

function expSuffix(x: number): string {
  const ax = Math.abs(x);
  return "e" + (x < 0 ? "-" : "+") + (ax < 10 ? "0" : "") + ax;
}

/**
 * C's `printf("%.*e", prec, a)` of a finite, non-negative double, for
 * 0 <= prec <= EXP_EXACT_MAX, as glibc prints it (an exponent of at least
 * two digits), with an exact tie rounded to even.
 */
export function formatDoubleExp(a: number, prec: number): string {
  if (prec < 100) {
    const s = a.toExponential(prec);
    // A tie has exactly prec + 2 significant digits, the last a 5
    const t = a.toExponential(prec + 1);
    if (t.charCodeAt(t.indexOf("e") - 1) !== 53) {
      const e = s.indexOf("e");
      return s.slice(0, e) + expSuffix(parseInt(s.slice(e + 1), 10));
    }
  }
  if (a === 0) return (prec > 0 ? "0." + "0".repeat(prec) : "0") + "e+00";
  const { m, e } = decompose(a);
  let x = parseInt(a.toExponential(20).split("e")[1], 10);
  let q: bigint;
  const lo = 10n ** BigInt(prec);
  for (;;) {
    q = scaledRound(m, e, prec - x);
    if (q >= lo * 10n) x++;
    else if (q < lo) x--;
    else break;
  }
  const digits = q.toString();
  return (prec > 0 ? digits[0] + "." + digits.slice(1) : digits) +
    expSuffix(x);
}

/**
 * C's `printf("%.*f", prec, f)` of a float32 given by its bits, for
 * 0 <= prec <= FIXED_EXACT_MAX, as glibc prints it: "inf", "nan" (each with
 * its sign), and an exact tie rounded to even, where toFixed rounds it away
 * from zero.
 */
export function formatFloat32Fixed(bits: number, prec: number): string {
  const negative = bits < 0; // the sign bit, so -0 and -nan print "-"
  if (((bits >>> 23) & 0xff) === 0xff) {
    const name = (bits & 0x7fffff) === 0 ? "inf" : "nan";
    return negative ? "-" + name : name;
  }
  float32Bits[0] = bits & 0x7fffffff;
  const body = formatDoubleFixed(float32Scratch[0], prec);
  return negative ? "-" + body : body;
}

/** C's "%5.1f" of a float */
export function pfFormat51f(v: number): string {
  float32Scratch[0] = v;
  return formatFloat32Fixed(float32Bits[0], 1).padStart(5, " ");
}

/** @see WinQuake/pr_edict.c ED_GlobalAtOfs */
function edGlobalAtOfs(ofs: number): DDef | null {
  for (let i = 0; i < qcvm.prGlobaldefs.length; i++) {
    const def = qcvm.prGlobaldefs[i];
    if (def.ofs === ofs) {
      return def;
    }
  }

  return null;
}

/** @see WinQuake/pr_edict.c ED_FieldAtOfs */
export function edFieldAtOfs(ofs: number): DDef | null {
  // Deviation from id's C, which started at 0: fielddef 0 is the null def
  // with ofs 0, so .modelindex (also ofs 0) was never found. Ironwail
  // commit fe459b4 starts at 1.
  for (let i = 1; i < qcvm.prFielddefs.length; i++) {
    const def = qcvm.prFielddefs[i];
    if (def.ofs === ofs) {
      return def;
    }
  }

  return null;
}

/**
 * Returns a string describing *data in a type specific manner
 * @see WinQuake/pr_edict.c PR_ValueString
 */
export function prValueString(
  type: number,
  accessor: EdictFieldAccessor,
  ofs: number,
): string {
  const t = prDefType(type);
  switch (t) {
    case ev_string:
      return prGetString(accessor.getInt32(ofs));
    case ev_entity:
      return "entity " + accessor.getInt32(ofs);
    case ev_function: {
      // Deliberate deviation from Ironwail, which reads past the table: a
      // placeholder, as FTEQW's PR_ValueString prints
      const n = accessor.getInt32(ofs);
      const f = qcvm.prFunctions[n];
      if (f === undefined) return "bad function " + n;
      return prGetString(f.sName) + "()";
    }

    case ev_field: {
      const n = accessor.getInt32(ofs);
      const def = edFieldAtOfs(n);
      if (def === null) return ".bad field " + n;
      return "." + prGetString(def.sName);
    }

    case ev_void:
      return "void";
    case ev_float:
      return pfFormat51f(accessor.getFloat(ofs)); // "%5.1f"
    case ev_vector: {
      // "'%5.1f %5.1f %5.1f'"
      const v = accessor.getVector(ofs);
      return "'" + pfFormat51f(v[0]) + " " +
        pfFormat51f(v[1]) + " " +
        pfFormat51f(v[2]) + "'";
    }

    case ev_pointer:
      return "pointer";
    case ev_ext_integer: // "%i"
      return "" + accessor.getInt32(ofs);
    case -1:
      return "bad type " + (type & ~DEF_SAVEGLOBAL);
    default: {
      const _exhaustive: never = t;
      return _exhaustive;
    }
  }
}

/**
 * Returns a string describing *data in a type specific manner
 * Easier to parse than prValueString
 * @see WinQuake/pr_edict.c PR_UglyValueString
 */
export function prUglyValueString(
  type: number,
  accessor: EdictFieldAccessor,
  ofs: number,
): string {
  const t = prDefType(type);
  switch (t) {
    case ev_string:
      return prGetString(accessor.getInt32(ofs));
    case ev_entity:
      return "" + accessor.getInt32(ofs);
    case ev_function: {
      // Deliberate deviation from Ironwail, which reads past the table and
      // through a null fielddef: a placeholder, as FTEQW prints. Read back
      // from a save, ED_ParseEpair refuses it, as it does C's stray name.
      const n = accessor.getInt32(ofs);
      const f = qcvm.prFunctions[n];
      if (f === undefined) return "bad function " + n;
      return prGetString(f.sName);
    }

    case ev_field: {
      const n = accessor.getInt32(ofs);
      const def = edFieldAtOfs(n);
      if (def === null) return "bad field " + n;
      return prGetString(def.sName);
    }

    case ev_void:
      return "void";
    case ev_float:
      return formatFloat32Fixed(accessor.getInt32(ofs), 6); // "%f"
    case ev_vector: // "%f %f %f"
      return formatFloat32Fixed(accessor.getInt32(ofs), 6) + " " +
        formatFloat32Fixed(accessor.getInt32(ofs + 1), 6) + " " +
        formatFloat32Fixed(accessor.getInt32(ofs + 2), 6);

    case ev_ext_integer: // "%i"
      return "" + accessor.getInt32(ofs);

    case ev_pointer:
    case -1:
      return "bad type " + (type & ~DEF_SAVEGLOBAL);
    default: {
      const _exhaustive: never = t;
      return _exhaustive;
    }
  }
}

/**
 * Returns a string with a description and the contents of a global,
 * padded to 20 field width
 * @see WinQuake/pr_edict.c PR_GlobalString
 */
export function prGlobalString(ofs: number): string {
  const def = edGlobalAtOfs(ofs);
  let line: string;

  if (def === null) {
    line = ofs + "(???)";
  } else {
    const s = prValueString(def.type, qcvm.prGlobals, ofs);
    line = ofs + "(" + prGetString(def.sName) + ")" + s;
  }

  return line.padEnd(20) + " ";
}

/** @see WinQuake/pr_edict.c PR_GlobalStringNoContents */
export function prGlobalStringNoContents(ofs: number): string {
  const def = edGlobalAtOfs(ofs);
  let line: string;

  if (def === null) {
    line = ofs + "(???)";
  } else {
    line = ofs + "(" + prGetString(def.sName) + ")";
  }

  return line.padEnd(20) + " ";
}

/**
 * For debugging
 * @see WinQuake/pr_edict.c ED_Print
 */
export function edPrint(ed: Edict): void {
  if (ed.free) {
    conPrintf("FREE\n");
    return;
  }

  conPrintf("\nEDICT %i:\n", prNumForEdict(ed));

  for (let i = 1; i < qcvm.prFielddefs.length; i++) {
    const d = qcvm.prFielddefs[i];
    const name = prGetString(d.sName);
    if (name.length >= 2 && name[name.length - 2] === "_") {
      continue; // skip _x, _y, _z vars
    }

    // if the value is still all 0, skip the field
    const type = d.type & ~DEF_SAVEGLOBAL;
    let allZero = true;

    const size = typeSize[type];
    if (size === undefined) {
      continue; // a type no EType has
    }

    for (let j = 0; j < size; j++) {
      if (ed._fieldAccessor.getInt32(d.ofs + j) !== 0) {
        allZero = false;
        break;
      }
    }

    if (allZero) {
      continue;
    }

    const value = prValueString(d.type, ed._fieldAccessor, d.ofs);
    conPrintf("%s\n", name.padEnd(15) + value);
  }
}
