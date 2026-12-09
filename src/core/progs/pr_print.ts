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

/** C's "%5.1f" */
export function PF_Format5_1f(v: number): string {
  return v.toFixed(1).padStart(5, " ");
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
      return "" + accessor.getFloat(ofs);
    case ev_vector: {
      const v = accessor.getVector(ofs);
      return v[0] + " " + v[1] + " " + v[2];
    }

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
