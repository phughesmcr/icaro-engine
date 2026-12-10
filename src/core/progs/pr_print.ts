/**
 * Describes QuakeC values, globals and edicts as text: for the trace, run-time
 * errors, savegames and the edict commands. In C these are in pr_edict.c; they
 * are apart here so that the interpreter (pr_exec.ts) can use them without
 * importing pr_edict.ts, which runs programs.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c
 *
 * @module
 */

import { Con_Printf } from "../common/common.ts";
import {
  type ddef_t,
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
  PR_DefType,
} from "./pr_comp.ts";
import {
  type edict_t,
  NUM_FOR_EDICT,
  PR_GetString,
  type_size,
} from "./progs.ts";
import { type EdictFieldAccessor, qcvm } from "./progs_state.ts";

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
export function PF_Format5_1f(v: number): string {
  float32Scratch[0] = v;
  return formatFloat32Fixed(float32Bits[0], 1).padStart(5, " ");
}

function ED_GlobalAtOfs(ofs: number): ddef_t | null {
  for (let i = 0; i < qcvm.pr_globaldefs.length; i++) {
    const def = qcvm.pr_globaldefs[i];
    if (def.ofs === ofs) {
      return def;
    }
  }

  return null;
}

export function ED_FieldAtOfs(ofs: number): ddef_t | null {
  // Deviation from id's C, which started at 0: fielddef 0 is the null def
  // with ofs 0, so .modelindex (also ofs 0) was never found. Ironwail
  // commit fe459b4 starts at 1.
  for (let i = 1; i < qcvm.pr_fielddefs.length; i++) {
    const def = qcvm.pr_fielddefs[i];
    if (def.ofs === ofs) {
      return def;
    }
  }

  return null;
}

/** Returns a string describing *data in a type specific manner */
export function PR_ValueString(
  type: number,
  accessor: EdictFieldAccessor,
  ofs: number,
): string {
  const t = PR_DefType(type);
  switch (t) {
    case ev_string:
      return PR_GetString(accessor.getInt32(ofs));
    case ev_entity:
      return "entity " + accessor.getInt32(ofs);
    case ev_function: {
      // Deliberate deviation from Ironwail, which reads past the table: a
      // placeholder, as FTEQW's PR_ValueString prints
      const n = accessor.getInt32(ofs);
      const f = qcvm.pr_functions[n];
      if (f === undefined) return "bad function " + n;
      return PR_GetString(f.s_name) + "()";
    }

    case ev_field: {
      const n = accessor.getInt32(ofs);
      const def = ED_FieldAtOfs(n);
      if (def === null) return ".bad field " + n;
      return "." + PR_GetString(def.s_name);
    }

    case ev_void:
      return "void";
    case ev_float:
      return PF_Format5_1f(accessor.getFloat(ofs)); // "%5.1f"
    case ev_vector: {
      // "'%5.1f %5.1f %5.1f'"
      const v = accessor.getVector(ofs);
      return "'" + PF_Format5_1f(v[0]) + " " +
        PF_Format5_1f(v[1]) + " " +
        PF_Format5_1f(v[2]) + "'";
    }

    case ev_pointer:
      return "pointer";
    case ev_ext_integer:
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
 * Easier to parse than PR_ValueString
 */
export function PR_UglyValueString(
  type: number,
  accessor: EdictFieldAccessor,
  ofs: number,
): string {
  const t = PR_DefType(type);
  switch (t) {
    case ev_string:
      return PR_GetString(accessor.getInt32(ofs));
    case ev_entity:
      return "" + accessor.getInt32(ofs);
    case ev_function: {
      // Deliberate deviation from Ironwail, which reads past the table and
      // through a null fielddef: a placeholder, as FTEQW prints. Read back
      // from a save, ED_ParseEpair refuses it, as it does C's stray name.
      const n = accessor.getInt32(ofs);
      const f = qcvm.pr_functions[n];
      if (f === undefined) return "bad function " + n;
      return PR_GetString(f.s_name);
    }

    case ev_field: {
      const n = accessor.getInt32(ofs);
      const def = ED_FieldAtOfs(n);
      if (def === null) return "bad field " + n;
      return PR_GetString(def.s_name);
    }

    case ev_void:
      return "void";
    case ev_float:
      return formatFloat32Fixed(accessor.getInt32(ofs), 6); // "%f"
    case ev_vector: // "%f %f %f"
      return formatFloat32Fixed(accessor.getInt32(ofs), 6) + " " +
        formatFloat32Fixed(accessor.getInt32(ofs + 1), 6) + " " +
        formatFloat32Fixed(accessor.getInt32(ofs + 2), 6);

    case ev_pointer:
    case ev_ext_integer:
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
 */
export function PR_GlobalString(ofs: number): string {
  const def = ED_GlobalAtOfs(ofs);
  let line: string;

  if (def === null) {
    line = ofs + "(???)";
  } else {
    const s = PR_ValueString(def.type, qcvm.pr_globals, ofs);
    line = ofs + "(" + PR_GetString(def.s_name) + ")" + s;
  }

  return line.padEnd(20) + " ";
}

export function PR_GlobalStringNoContents(ofs: number): string {
  const def = ED_GlobalAtOfs(ofs);
  let line: string;

  if (def === null) {
    line = ofs + "(???)";
  } else {
    line = ofs + "(" + PR_GetString(def.s_name) + ")";
  }

  return line.padEnd(20) + " ";
}

/** For debugging */
export function ED_Print(ed: edict_t): void {
  if (ed.free) {
    Con_Printf("FREE\n");
    return;
  }

  Con_Printf("\nEDICT %i:\n", NUM_FOR_EDICT(ed));

  for (let i = 1; i < qcvm.pr_fielddefs.length; i++) {
    const d = qcvm.pr_fielddefs[i];
    const name = PR_GetString(d.s_name);
    if (name.length >= 2 && name[name.length - 2] === "_") {
      continue; // skip _x, _y, _z vars
    }

    // if the value is still all 0, skip the field
    const type = d.type & ~DEF_SAVEGLOBAL;
    let allZero = true;

    for (let j = 0; j < type_size[type]; j++) {
      if (ed._fieldAccessor.getInt32(d.ofs + j) !== 0) {
        allZero = false;
        break;
      }
    }

    if (allZero) {
      continue;
    }

    const value = PR_ValueString(d.type, ed._fieldAccessor, d.ofs);
    Con_Printf("%s\n", name.padEnd(15) + value);
  }
}
