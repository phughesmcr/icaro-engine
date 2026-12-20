/**
 * Describes QuakeC values, globals and edicts as text: for the trace, run-time
 * errors, savegames and the edict commands. In C these are in pr_edict.c; they
 * are apart here so that the interpreter (exec.ts) can use them without
 * importing edict.ts, which runs programs.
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
import {
  type Edict,
  type EdictFieldAccessor,
  prGetString,
  prNumForEdict,
  qcvm,
  typeSize,
} from "./progs.ts";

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
