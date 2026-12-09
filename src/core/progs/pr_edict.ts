// Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c
// entity dictionary

import { Sys_Error } from "../../platform/sys.ts";
import {
  ComParser,
  Con_DPrintf,
  Con_Printf,
  Q_atof,
} from "../common/common.ts";
import { Cmd_AddCommand, Cmd_Argv } from "../console/cmd.ts";
import {
  Cvar_Create,
  Cvar_RegisterVariable,
  Cvar_SetAutocvarCallback,
  cvar_t,
} from "../console/cvar.ts";
import { CRC_Init, CRC_ProcessByte, CRC_Value } from "../crc.ts";
import {
  ENTALPHA_DEFAULT,
  ENTALPHA_ENCODE,
  ENTALPHA_TOSAVE,
} from "../engine_defs.ts";
import {
  ddef_t,
  DEF_SAVEGLOBAL,
  dfunction_t,
  dprograms_t,
  dstatement_t,
  ev_entity,
  ev_field,
  ev_float,
  ev_function,
  ev_pointer,
  ev_string,
  ev_vector,
  ev_void,
  MAX_PARMS,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
  PROG_VERSION,
} from "./pr_comp.ts";
import type { ProgsProfile } from "../game_module.ts";
import {
  ED_GrowEdicts,
  EDICT_NUM,
  edict_t,
  EDICT_TO_PROG,
  EdictFieldAccessor,
  NUM_FOR_EDICT,
  PR_AppendString,
  PR_Edicts,
  PR_EdictTable,
  PR_GetString,
  PR_HostError,
  pr_profile,
  PR_SetStatements,
  PR_SetStringsData,
  PR_UnzoneString,
  PR_ZoneString,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
  type_size,
} from "./progs.ts";
import { PR_ExecuteProgram } from "./pr_exec.ts";
import {
  cl_qcvm,
  PR_ClearProgs,
  PR_GlobalStruct,
  type pr_index_t,
  PR_SwitchQCVM,
  qcvm,
  sv_qcvm,
} from "./progs_state.ts";
import { pr_checkextension } from "./pr_builtins.ts";
import {
  server_context,
  SV_Server,
  SV_ServerStatic,
} from "../server_context.ts";

// Module state

const MAX_FIELD_LEN = 64;
const GEFV_CACHESIZE = 2;

const gefvCache: { pcache: ddef_t | null; field: string }[] = [
  { pcache: null, field: "" },
  { pcache: null, field: "" },
];

// Cvar stubs (will be replaced when cvar system is connected)

export const nomonsters = new cvar_t("nomonsters", "0");
const gamecfg = new cvar_t("gamecfg", "0");
const scratch1 = new cvar_t("scratch1", "0");
const scratch2 = new cvar_t("scratch2", "0");
const scratch3 = new cvar_t("scratch3", "0");
const scratch4 = new cvar_t("scratch4", "0");
const savedgamecfg = new cvar_t("savedgamecfg", "0", true);
const saved1 = new cvar_t("saved1", "0", true);
const saved2 = new cvar_t("saved2", "0", true);
const saved3 = new cvar_t("saved3", "0", true);
const saved4 = new cvar_t("saved4", "0", true);

// Spawn flag constants
const SPAWNFLAG_NOT_EASY = 256;
const SPAWNFLAG_NOT_MEDIUM = 512;
const SPAWNFLAG_NOT_HARD = 1024;
const SPAWNFLAG_NOT_DEATHMATCH = 2048;

// Movetype constant needed by ED_Count
const MOVETYPE_STEP = 4;

// deathmatch cvar reference (stub)
let deathmatch: { value: number } = { value: 0 };

export function PR_SetDeathmatch(dm: { value: number }): void {
  deathmatch = dm;
}

/** Sets everything to NULL */
export function ED_ClearEdict(e: edict_t): void {
  e.clearFields();
  e.free = false;
}

// Ironwail's qcvm->extfields: field offsets for the extension fields the
// engine reads (set by PR_LoadProgs; -1 if the progs lacks the field)
export const pr_extfields = { alpha: -1, scale: -1 };

/**
 * Either finds a free edict, or allocates a new one.
 * Try to avoid reusing an entity that was recently freed, because it
 * can cause the client to think the entity morphed into something else
 * instead of being removed and recreated, which can cause interpolated
 * angles and bad trails.
 */
export function ED_Alloc(): edict_t {
  let i: number;

  // skip clients + world entity
  for (
    i = SV_ServerStatic().maxclients + 1;
    i < SV_Server().num_edicts;
    i++
  ) {
    const e = EDICT_NUM(i);
    // the first couple seconds of server time can involve a lot of
    // freeing and allocating, so relax the replacement policy
    if (
      e.free && (e.freetime < 2 || SV_Server().time - e.freetime > 0.5)
    ) {
      ED_ClearEdict(e);
      return e;
    }
  }

  // id compares with MAX_EDICTS; Ironwail with qcvm->max_edicts
  if (i === SV_Server().max_edicts) {
    PR_HostError(
      "ED_Alloc: no free edicts (max_edicts is " +
        SV_Server().max_edicts + ")",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }

  SV_Server().num_edicts++;
  ED_GrowEdicts(SV_Server().num_edicts + 1); // keep NEXT_EDICT of the last one valid
  const e = EDICT_NUM(i);
  ED_ClearEdict(e);

  return e;
}

/** Marks the edict as free */
export function ED_Free(ed: edict_t): void {
  server_context.SV_UnlinkEdict(ed); // unlink from world bsp

  ed.free = true;
  ed.v.model = 0;
  ed.v.takedamage = 0;
  ed.v.modelindex = 0;
  ed.v.colormap = 0;
  ed.v.skin = 0;
  ed.v.frame = 0;
  const origin = ed.v.origin;
  origin[0] = 0;
  origin[1] = 0;
  origin[2] = 0;
  const angles = ed.v.angles;
  angles[0] = 0;
  angles[1] = 0;
  angles[2] = 0;
  ed.v.nextthink = -1;
  ed.v.solid = 0;
  ed.alpha = ENTALPHA_DEFAULT; //johnfitz -- reset alpha for next entity

  ed.freetime = SV_Server().time;
}

export function ED_GlobalAtOfs(ofs: number): ddef_t | null {
  for (let i = 0; i < qcvm.progs!.numglobaldefs; i++) {
    const def = qcvm.pr_globaldefs![i];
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
  for (let i = 1; i < qcvm.progs!.numfielddefs; i++) {
    const def = qcvm.pr_fielddefs![i];
    if (def.ofs === ofs) {
      return def;
    }
  }

  return null;
}

// Not in the C: the C scans the defs comparing strings. The names never
// change once a progs is loaded, so each of a VM's tables is indexed once by
// name (qcvm.ht_fields and friends), first def winning as in the scan, and the
// index is rebuilt when a load swaps the table. (Without it every entity key and spawn function paid a
// scan of the whole table, building a string per def.)
/** The index of ht's table, defs, which is rebuilt if it is not defs'. */
function ED_Index(
  ht: pr_index_t,
  defs: readonly { s_name: number }[],
  count: number,
): Map<string, number> {
  if (ht.map === null || ht.defs !== defs || ht.count !== count) {
    const index = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const name = PR_GetString(defs[i].s_name);
      if (!index.has(name)) {
        index.set(name, i);
      }
    }
    ht.map = index;
    ht.defs = defs;
    ht.count = count;
  }

  return ht.map;
}

export function ED_FindField(name: string): ddef_t | null {
  const i = ED_Index(
    qcvm.ht_fields,
    qcvm.pr_fielddefs!,
    qcvm.progs!.numfielddefs,
  ).get(name);
  return i !== undefined ? qcvm.pr_fielddefs![i] : null;
}

export function ED_FindGlobal(name: string): ddef_t | null {
  const i = ED_Index(
    qcvm.ht_globals,
    qcvm.pr_globaldefs!,
    qcvm.progs!.numglobaldefs,
  ).get(name);
  return i !== undefined ? qcvm.pr_globaldefs![i] : null;
}

/** Not in the C: the index of the function in pr_functions, or -1. */
function ED_FindFunctionIndex(name: string): number {
  const i = ED_Index(
    qcvm.ht_functions,
    qcvm.pr_functions!,
    qcvm.progs!.numfunctions,
  ).get(name);
  return i !== undefined ? i : -1;
}

export function ED_FindFunction(name: string): dfunction_t | null {
  const i = ED_FindFunctionIndex(name);
  return i >= 0 ? qcvm.pr_functions![i] : null;
}

// GetEdictFieldValue
let gefvCache_rep = 0;

/**
 * GetEdictFieldValue's result. C returns an eval_t * into the edict's fields;
 * here it is the edict's field accessor and the field's offset in it.
 */
export interface eval_ptr_t {
  accessor: EdictFieldAccessor;
  ofs: number;
}

export function GetEdictFieldValue(
  ed: edict_t,
  field: string,
): eval_ptr_t | null {
  let def: ddef_t | null = null;

  for (let i = 0; i < GEFV_CACHESIZE; i++) {
    if (field === gefvCache[i].field) {
      def = gefvCache[i].pcache;
      if (def === null) {
        return null;
      }
      return { accessor: ed._fieldAccessor, ofs: def.ofs };
    }
  }

  def = ED_FindField(field);

  if (field.length < MAX_FIELD_LEN) {
    gefvCache[gefvCache_rep].pcache = def;
    gefvCache[gefvCache_rep].field = field;
    gefvCache_rep ^= 1;
  }

  if (def === null) {
    return null;
  }

  return { accessor: ed._fieldAccessor, ofs: def.ofs };
}

/** Returns a string describing *data in a type specific manner */
export function PR_ValueString(
  type: number,
  accessor: EdictFieldAccessor,
  ofs: number,
): string {
  type &= ~DEF_SAVEGLOBAL;

  switch (type) {
    case ev_string:
      return PR_GetString(accessor.getInt32(ofs));
    case ev_entity:
      return "entity " + accessor.getInt32(ofs);
    case ev_function: {
      const f = qcvm.pr_functions![accessor.getInt32(ofs)];
      return PR_GetString(f.s_name) + "()";
    }

    case ev_field: {
      const def = ED_FieldAtOfs(accessor.getInt32(ofs))!;
      return "." + PR_GetString(def.s_name);
    }

    case ev_void:
      return "void";
    case ev_float:
      return pr_profile.format5_1f(accessor.getFloat(ofs)); // "%5.1f"
    case ev_vector: {
      // "'%5.1f %5.1f %5.1f'"
      const v = accessor.getVector(ofs);
      return "'" + pr_profile.format5_1f(v[0]) + " " +
        pr_profile.format5_1f(v[1]) + " " +
        pr_profile.format5_1f(v[2]) + "'";
    }

    case ev_pointer:
      return "pointer";
    default:
      return "bad type " + type;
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
  type &= ~DEF_SAVEGLOBAL;

  switch (type) {
    case ev_string:
      return PR_GetString(accessor.getInt32(ofs));
    case ev_entity:
      return "" + accessor.getInt32(ofs);
    case ev_function: {
      const f = qcvm.pr_functions![accessor.getInt32(ofs)];
      return PR_GetString(f.s_name);
    }

    case ev_field: {
      const def = ED_FieldAtOfs(accessor.getInt32(ofs))!;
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

    default:
      return "bad type " + type;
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
    const s = PR_ValueString(def.type, qcvm.pr_globals!, ofs);
    line = ofs + "(" + PR_GetString(def.s_name) + ")" + s;
  }

  while (line.length < 20) {
    line += " ";
  }
  line += " ";

  return line;
}

export function PR_GlobalStringNoContents(ofs: number): string {
  const def = ED_GlobalAtOfs(ofs);
  let line: string;

  if (def === null) {
    line = ofs + "(???)";
  } else {
    line = ofs + "(" + PR_GetString(def.s_name) + ")";
  }

  while (line.length < 20) {
    line += " ";
  }
  line += " ";

  return line;
}

/** For debugging */
export function ED_Print(ed: edict_t): void {
  if (ed.free) {
    Con_Printf("FREE\n");
    return;
  }

  Con_Printf("\nEDICT %i:\n", NUM_FOR_EDICT(ed));

  for (let i = 1; i < qcvm.progs!.numfielddefs; i++) {
    const d = qcvm.pr_fielddefs![i];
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

    let line = name;
    while (line.length < 15) {
      line += " ";
    }

    line += PR_ValueString(d.type, ed._fieldAccessor, d.ofs);

    Con_Printf("%s\n", line);
  }
}

/** For savegames */
export function ED_Write(lines: string[], ed: edict_t): void {
  lines.push("{");

  if (ed.free) {
    lines.push("}");
    return;
  }

  for (let i = 1; i < qcvm.progs!.numfielddefs; i++) {
    const d = qcvm.pr_fielddefs![i];
    const name = PR_GetString(d.s_name);
    if (name.length >= 2 && name[name.length - 2] === "_") {
      continue; // skip _x, _y, _z vars
    }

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

    lines.push(
      '"' + name + '" "' +
        PR_UglyValueString(d.type, ed._fieldAccessor, d.ofs) + '"',
    );
  }

  //johnfitz -- save entity alpha manually when progs.dat doesn't know about alpha
  if (pr_extfields.alpha < 0 && ed.alpha !== ENTALPHA_DEFAULT) {
    lines.push('"alpha" "' + ENTALPHA_TOSAVE(ed.alpha).toFixed(6) + '"');
  }
  //johnfitz

  lines.push("}");
}

export function ED_PrintNum(ent: number): void {
  ED_Print(EDICT_NUM(ent));
}

/** For debugging, prints a single edict */
function ED_PrintEdict_f(): void {
  const i = parseInt(Cmd_Argv(1)) || 0;
  if (i >= SV_Server().num_edicts) {
    Con_Printf("Bad edict number\n");
    return;
  }

  ED_PrintNum(i);
}

/** For debugging, prints all the entities in the current server */
export function ED_PrintEdicts(): void {
  Con_Printf("%i entities\n", SV_Server().num_edicts);
  for (let i = 0; i < SV_Server().num_edicts; i++) {
    ED_PrintNum(i);
  }
}

/** For debugging */
export function ED_Count(): void {
  let active = 0, models = 0, solid = 0, step = 0;

  for (let i = 0; i < SV_Server().num_edicts; i++) {
    const ent = EDICT_NUM(i);
    if (ent.free) {
      continue;
    }
    active++;
    if (ent.v.solid) {
      solid++;
    }
    if (ent.v.model) {
      models++;
    }
    if (ent.v.movetype === MOVETYPE_STEP) {
      step++;
    }
  }

  Con_Printf("num_edicts:%3i\n", SV_Server().num_edicts);
  Con_Printf("active    :%3i\n", active);
  Con_Printf("view      :%3i\n", models);
  Con_Printf("touch     :%3i\n", solid);
  Con_Printf("step      :%3i\n", step);
}

// ARCHIVING GLOBALS
//
// FIXME: need to tag constants, doesn't really work

export function ED_WriteGlobals(lines: string[]): void {
  lines.push("{");

  for (let i = 0; i < qcvm.progs!.numglobaldefs; i++) {
    const def = qcvm.pr_globaldefs![i];
    let type = def.type;

    if (!(def.type & DEF_SAVEGLOBAL)) {
      continue;
    }
    type &= ~DEF_SAVEGLOBAL;

    if (type !== ev_string && type !== ev_float && type !== ev_entity) {
      continue;
    }

    const name = PR_GetString(def.s_name);
    lines.push(
      '"' + name + '" "' + PR_UglyValueString(type, qcvm.pr_globals!, def.ofs) +
        '"',
    );
  }

  lines.push("}");
}

/**
 * Parses a globals block from `parser`, stopping after the closing `}`.
 */
export function ED_ParseGlobalsFromParser(parser: ComParser): void {
  while (true) {
    // parse key
    const hasKey = parser.next();
    if (parser.token === "}") {
      break;
    }
    if (hasKey === false) {
      PR_HostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    const keyname = parser.token;

    // parse value
    if (parser.next() === false) {
      PR_HostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    if (parser.token === "}") {
      PR_HostError("ED_ParseEntity: closing brace without data"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    const key = ED_FindGlobal(keyname);
    if (key === null) {
      Con_Printf("'%s' is not a global\n", keyname);
      continue;
    }

    if (!ED_ParseEpair(qcvm.pr_globals!, key, parser.token)) {
      PR_HostError("ED_ParseGlobals: parse error"); // Host_Error as in id
    }
  }
}

/**
 * Returns the text after the closing brace, as Ironwail's does (id's returns
 * nothing; Host_Loadgame_f needs it to go on to the edicts).
 */
export function ED_ParseGlobals(data: string | null): string | null {
  const parser = new ComParser(data ?? "");
  ED_ParseGlobalsFromParser(parser);
  return parser.text.substring(parser.pos);
}

/**
 * Returns an offset into the string table for a newly allocated string.
 * Handles backslash-n escape sequences.
 */
export function ED_NewString(string: string): number {
  // Use array + join() instead of string concatenation to avoid O(n²) allocations
  const chars: string[] = [];

  for (let i = 0; i < string.length; i++) {
    if (string[i] === "\\" && i < string.length - 1) {
      i++;
      if (string[i] === "n") {
        chars.push("\n");
      } else {
        chars.push("\\");
      }
    } else {
      chars.push(string[i]);
    }
  }

  return PR_AppendString(chars.join(""));
}

/**
 * Can parse either fields or globals
 * returns false if error
 */
export function ED_ParseEpair(
  accessor: EdictFieldAccessor,
  key: ddef_t,
  s: string,
): boolean {
  const ofs = key.ofs;

  switch (key.type & ~DEF_SAVEGLOBAL) {
    case ev_string:
      accessor.setInt32(ofs, ED_NewString(s));
      break;

    case ev_float:
      // atof() gives 0 where parseFloat gives NaN (e.g. "wait" "")
      accessor.setFloat(ofs, parseFloat(s) || 0);
      break;

    case ev_vector: {
      const parts = s.split(" ");
      accessor.setFloat(ofs, parseFloat(parts[0]) || 0);
      accessor.setFloat(ofs + 1, parseFloat(parts[1]) || 0);
      accessor.setFloat(ofs + 2, parseFloat(parts[2]) || 0);
      break;
    }

    case ev_entity:
      accessor.setInt32(ofs, EDICT_TO_PROG(EDICT_NUM(parseInt(s))));
      break;

    case ev_field: {
      const def = ED_FindField(s);
      if (def === null) {
        Con_Printf("Can't find field %s\n", s);
        return false;
      }

      accessor.setInt32(ofs, qcvm.pr_globals_int![def.ofs]);
      break;
    }

    case ev_function: {
      const func = ED_FindFunction(s);
      if (func === null) {
        Con_Printf("Can't find function %s\n", s);
        return false;
      }

      accessor.setInt32(ofs, ED_FindFunctionIndex(s));
      break;
    }

    default:
      break;
  }

  return true;
}

/**
 * Parses an edict dictionary from `parser`, stopping after the closing `}`.
 */
export function ED_ParseEdictFromParser(
  parser: ComParser,
  ent: edict_t,
): void {
  let init = false;

  // clear it
  if (ent !== PR_Edicts()[0]) { // hack
    ent.clearFields();
  }

  // go through all the dictionary pairs
  while (true) {
    // parse key
    const hasKey = parser.next();
    if (parser.token === "}") {
      break;
    }
    if (hasKey === false) {
      PR_HostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    // anglehack is to allow QuakeEd to write single scalar angles
    // and allow them to be turned into vectors. (FIXME...)
    const anglehack = parser.token === "angle";
    let keyname = anglehack ? "angles" : parser.token;

    // FIXME: change light to _light to get rid of this hack
    if (keyname === "light") {
      keyname = "light_lev"; // hack for single light def
    }

    // another hack to fix keynames with trailing spaces
    keyname = keyname.trimEnd();

    // parse value
    if (parser.next() === false) {
      PR_HostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    if (parser.token === "}") {
      PR_HostError("ED_ParseEntity: closing brace without data"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    init = true;

    // keynames with a leading underscore are used for utility comments,
    // and are immediately discarded by quake
    if (keyname[0] === "_") {
      continue;
    }

    //johnfitz -- hack to support .alpha even when progs.dat doesn't know about it
    if (keyname === "alpha") {
      ent.alpha = ENTALPHA_ENCODE(Q_atof(parser.token));
    }
    //johnfitz

    const key = ED_FindField(keyname);
    if (key === null) {
      // Deviation from id's C (Con_Printf): Ironwail/FitzQuake print this
      // only with developer set, and stay silent for the sky, fog and
      // alpha keys that map editors add but defs.qc may not declare.
      if (
        !keyname.startsWith("sky") && keyname !== "fog" && keyname !== "alpha"
      ) {
        Con_DPrintf("'%s' is not a field\n", keyname);
      }
      continue;
    }

    let value = parser.token;
    if (anglehack) {
      value = "0 " + parser.token + " 0";
    }

    if (!ED_ParseEpair(ent._fieldAccessor, key, value)) {
      PR_HostError("ED_ParseEdict: parse error"); // Host_Error as in id
    }
  }

  if (!init) {
    ent.free = true;
  }
}

/**
 * Parses an edict out of the given string, returning the new position
 * ed should be a properly initialized empty edict.
 * Used for initial level load and for savegames.
 */
export function ED_ParseEdict(
  data: string | null,
  ent: edict_t,
): string | null {
  const parser = new ComParser(data ?? "");
  ED_ParseEdictFromParser(parser, ent);
  return parser.text.substring(parser.pos);
}

/**
 * The entities are directly placed in the array, rather than allocated with
 * ED_Alloc, because otherwise an error loading the map would have entity
 * number references out of order.
 *
 * Creates a server's entity / program execution context by
 * parsing textual entity definitions out of an ent file.
 *
 * Used for both fresh maps and savegame loads. A fresh map would also need
 * to call ED_CallSpawnFunctions () to let the objects initialize themselves.
 */
export function ED_LoadFromFile(data: string | null): void {
  let ent: edict_t | null = null;
  let inhibit = 0;
  const current_skill = server_context.current_skill;
  PR_GlobalStruct().time = SV_Server().time;

  if (data === null || data === undefined) {
    return;
  }

  const parser = new ComParser(data);

  // parse ents
  while (true) {
    // parse the opening brace
    if (parser.next() === false) {
      break;
    }
    if (parser.token !== "{") {
      PR_HostError(
        "ED_LoadFromFile: found " + parser.token + " when expecting {",
      ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    if (ent === null) {
      ent = EDICT_NUM(0);
    } else {
      ent = ED_Alloc();
    }

    ED_ParseEdictFromParser(parser, ent);

    // remove things from different skill levels or deathmatch
    if (deathmatch.value !== 0) {
      if (((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_DEATHMATCH)) {
        ED_Free(ent);
        inhibit++;
        continue;
      }
    } else if (
      (current_skill === 0 && ((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_EASY)) ||
      (current_skill === 1 &&
        ((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_MEDIUM)) ||
      (current_skill >= 2 && ((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_HARD))
    ) {
      ED_Free(ent);
      inhibit++;
      continue;
    }

    // immediately call spawn function
    //
    // Check if classname string is empty (offset 0 points to empty string)
    const classname = PR_GetString(ent.v.classname);
    if (classname === "") {
      Con_Printf("No classname for:\n");
      ED_Print(ent);
      ED_Free(ent);
      continue;
    }

    // remove monsters if nomonsters is set (Ironwail; id registers the
    // cvar but never reads it)
    if (SV_Server().nomonsters && classname.startsWith("monster_")) {
      ED_Free(ent);
      inhibit++;
      continue;
    }

    // look for the spawn function
    const func = ED_FindFunction(classname);

    if (func == null) {
      Con_Printf("No spawn function for:\n");
      ED_Print(ent);
      ED_Free(ent);
      continue;
    }

    // Ironwail: room for the spawn function's MSG_INIT writes, so
    // they don't straddle two signon buffers
    server_context.SV_ReserveSignonSpace(512);

    PR_GlobalStruct().self = EDICT_TO_PROG(ent);
    PR_ExecuteProgram(ED_FindFunctionIndex(classname));
  }

  Con_DPrintf("%i entities inhibited\n", inhibit);
}

/** Not in C, which casts the file to dprograms_t: the header's int32s */
const DPROGRAMS_SIZE = 15 * 4;

/** CRC_Block of the whole file */
function PR_FileCRC(fileData: ArrayBuffer): number {
  const byteView = new Uint8Array(fileData);
  let crc = CRC_Init();
  for (let i = 0; i < byteView.length; i++) {
    crc = CRC_ProcessByte(crc, byteView[i]);
  }

  return CRC_Value(crc);
}

/** Parses dprograms_t: all fields are int32 little-endian */
function PR_ParseHeader(fileData: ArrayBuffer): dprograms_t {
  const dataView = new DataView(fileData);
  const header = new dprograms_t();
  let offset = 0;

  header.version = dataView.getInt32(offset, true);
  offset += 4;
  header.crc = dataView.getInt32(offset, true);
  offset += 4;
  header.ofs_statements = dataView.getInt32(offset, true);
  offset += 4;
  header.numstatements = dataView.getInt32(offset, true);
  offset += 4;
  header.ofs_globaldefs = dataView.getInt32(offset, true);
  offset += 4;
  header.numglobaldefs = dataView.getInt32(offset, true);
  offset += 4;
  header.ofs_fielddefs = dataView.getInt32(offset, true);
  offset += 4;
  header.numfielddefs = dataView.getInt32(offset, true);
  offset += 4;
  header.ofs_functions = dataView.getInt32(offset, true);
  offset += 4;
  header.numfunctions = dataView.getInt32(offset, true);
  offset += 4;
  header.ofs_strings = dataView.getInt32(offset, true);
  offset += 4;
  header.numstrings = dataView.getInt32(offset, true);
  offset += 4;
  header.ofs_globals = dataView.getInt32(offset, true);
  offset += 4;
  header.numglobals = dataView.getInt32(offset, true);
  offset += 4;
  header.entityfields = dataView.getInt32(offset, true);
  offset += 4;

  return header;
}

/**
 * Fills the active VM from a progs file whose header was checked. Returns the
 * error that stopped it, or null.
 */
function PR_ParseProgs(
  fileData: ArrayBuffer,
  header: dprograms_t,
): string | null {
  const dataView = new DataView(fileData);
  const byteView = new Uint8Array(fileData);
  let offset = 0;

  qcvm.progs = header;

  // Parse strings, with room after them for the pr_string_temp buffers
  const stringsDataWithTemp = new Uint8Array(
    header.numstrings + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH,
  );
  stringsDataWithTemp.set(
    new Uint8Array(fileData, header.ofs_strings, header.numstrings),
  );
  // Zero-fill the temp area (already done by Uint8Array constructor)
  PR_SetStringsData(stringsDataWithTemp);
  qcvm.pr_string_temp_ofs = header.numstrings;

  // Parse statements. Deliberate deviation from id, whose operands are all
  // signed: global offsets are unsigned, as in QuakeSpasm and Ironwail
  // (pr_exec.c OPA, OPB, OPC), so a progs can have 65536 globals. Branch
  // offsets stay signed.
  const statements: dstatement_t[] = [];
  offset = header.ofs_statements;
  for (let i = 0; i < header.numstatements; i++) {
    const st = new dstatement_t();
    st.op = dataView.getUint16(offset, true);
    offset += 2;
    st.a = st.op === OP_GOTO ?
      dataView.getInt16(offset, true) :
      dataView.getUint16(offset, true);
    offset += 2;
    st.b = st.op === OP_IF || st.op === OP_IFNOT ?
      dataView.getInt16(offset, true) :
      dataView.getUint16(offset, true);
    offset += 2;
    st.c = dataView.getUint16(offset, true);
    offset += 2;
    statements.push(st);
  }

  PR_SetStatements(statements);

  // Parse functions
  const functions: dfunction_t[] = [];
  offset = header.ofs_functions;
  for (let i = 0; i < header.numfunctions; i++) {
    const f = new dfunction_t();
    f.first_statement = dataView.getInt32(offset, true);
    offset += 4;
    f.parm_start = dataView.getInt32(offset, true);
    offset += 4;
    f.locals = dataView.getInt32(offset, true);
    offset += 4;
    f.profile = dataView.getInt32(offset, true);
    offset += 4;
    f.s_name = dataView.getInt32(offset, true);
    offset += 4;
    f.s_file = dataView.getInt32(offset, true);
    offset += 4;
    f.numparms = dataView.getInt32(offset, true);
    offset += 4;
    for (let j = 0; j < MAX_PARMS; j++) {
      f.parm_size[j] = byteView[offset + j];
    }

    offset += MAX_PARMS;
    functions.push(f);
  }

  qcvm.pr_functions = functions;

  // Parse globaldefs
  const globaldefs: ddef_t[] = [];
  offset = header.ofs_globaldefs;
  for (let i = 0; i < header.numglobaldefs; i++) {
    const def = new ddef_t();
    def.type = dataView.getUint16(offset, true);
    offset += 2;
    def.ofs = dataView.getUint16(offset, true);
    offset += 2;
    def.s_name = dataView.getInt32(offset, true);
    offset += 4;
    globaldefs.push(def);
  }

  qcvm.pr_globaldefs = globaldefs;

  // Parse fielddefs
  const fielddefs: ddef_t[] = [];
  offset = header.ofs_fielddefs;
  for (let i = 0; i < header.numfielddefs; i++) {
    const def = new ddef_t();
    def.type = dataView.getUint16(offset, true);
    offset += 2;
    if (def.type & DEF_SAVEGLOBAL) {
      return "PR_LoadProgs: pr_fielddefs[i].type & DEF_SAVEGLOBAL";
    }
    def.ofs = dataView.getUint16(offset, true);
    offset += 2;
    def.s_name = dataView.getInt32(offset, true);
    offset += 4;
    fielddefs.push(def);
  }

  qcvm.pr_fielddefs = fielddefs;

  // Parse globals
  // Globals are stored as raw 32-bit values (can be read as int or float)
  const globalsBuffer = new ArrayBuffer(header.numglobals * 4);
  const globalsBytes = new Uint8Array(globalsBuffer);
  const srcGlobals = new Uint8Array(
    fileData,
    header.ofs_globals,
    header.numglobals * 4,
  );
  globalsBytes.set(srcGlobals);

  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const globalsAccessor = new EdictFieldAccessor(
    globalsBuffer,
    0,
    header.numglobals,
  );

  qcvm.pr_globals_float = globalsFloat;
  qcvm.pr_globals_int = globalsInt;
  qcvm.pr_globals = globalsAccessor;

  // Set up pr_global_struct as a globalvars_t proxy over the globals
  if (pr_profile.createGlobalvars !== null) {
    qcvm.pr_global_struct = pr_profile.createGlobalvars(globalsAccessor);
  }

  // Calculate edict size
  // In C: pr_edict_size = progs->entityfields * 4 + sizeof(edict_t) - sizeof(entvars_t);
  // In JS we just store entityfields count - the edict_t class handles the rest
  qcvm.pr_edict_size = header.entityfields;

  return null;
}

/**
 * Loads the server's progs.dat into the active VM; a bad one is fatal. The
 * client's goes through PR_LoadClientProgs.
 */
export function PR_LoadProgs(fileData: ArrayBuffer | null): void {
  // flush the non-C variable lookup cache
  for (let i = 0; i < GEFV_CACHESIZE; i++) {
    gefvCache[i].field = "";
  }

  // fileData is an ArrayBuffer of progs.dat
  if (fileData === null) {
    Sys_Error("PR_LoadProgs: couldn't load progs.dat");
  }

  Con_DPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  qcvm.pr_crc = PR_FileCRC(fileData);

  const header = PR_ParseHeader(fileData);

  if (header.version !== PROG_VERSION) {
    PR_HostError(
      "progs.dat has wrong version number (" + header.version + " should be " +
        PROG_VERSION + ")",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  if (header.crc !== pr_profile.headerCrc) {
    PR_HostError(
      "progs.dat system vars have been modified, progdefs.h is out of date",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }

  const error = PR_ParseProgs(fileData, header);
  if (error !== null) {
    PR_HostError(error); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }

  // bind "= #0" builtins by name, and reset per-progs builtin state
  if (pr_profile.initProgsBuiltins !== null) {
    pr_profile.initProgsBuiltins();
  }

  // Ironwail PR_LoadProgs (QCEXTFIELD): the field offsets of the
  // extensions the engine reads, -1 when the progs doesn't declare them
  const alphadef = ED_FindField("alpha");
  pr_extfields.alpha = alphadef !== null ? alphadef.ofs : -1;
  // QuakeSpasm sv_main.c reads GetEdictFieldValue(ent, "scale")
  const scaledef = ED_FindField("scale");
  pr_extfields.scale = scaledef !== null ? scaledef.ofs : -1;

  qcvm.pr_effects_mask = PR_FindSupportedEffects();

  // Ironwail PR_EnableExtensions, for the server's progs
  pr_extfuncs.SV_ParseClientCommand = 0;
  pr_extfuncs.clientCommand = 0;
  if (pr_checkextension.value !== 0) {
    PR_FindParseClientCommand();
    PR_EnableAutocvars();
  }
}

/**
 * Ironwail's extfuncs.SV_ParseClientCommand, the server progs' function number
 * (0 without one), and the offset of the string its argument is passed in
 */
export const pr_extfuncs = { SV_ParseClientCommand: 0, clientCommand: 0 };

/** The longest clc_stringcmd, with its NUL (MSG_ReadString) */
export const CLIENT_COMMAND_SIZE = 2048;

function PR_FindParseClientCommand(): void {
  const fnum = ED_FindFunctionIndex("SV_ParseClientCommand");
  if (fnum <= 0) return;

  pr_extfuncs.SV_ParseClientCommand = fnum;
  // C passes the message reader's static buffer: here, one string of the
  // longest command's size, written again for each (a temp string would cut
  // it at STRINGTEMP_LENGTH)
  pr_extfuncs.clientCommand = PR_AppendString(
    "\0".repeat(CLIENT_COMMAND_SIZE - 1),
  );
}

// autocvar_ globals -- Ironwail pr_edict.c

const AUTOCVAR_PREFIX = "autocvar_";

/** Gives the active VM's autocvar global def its cvar's value */
function PR_SetAutocvar(def: ddef_t, value: string): void {
  const globals = qcvm.pr_globals!;
  if ((def.type & ~DEF_SAVEGLOBAL) === ev_string) {
    // Ironwail ED_RezoneString: the last value's string is freed, so that a
    // cvar that keeps changing doesn't grow the string table
    PR_UnzoneString(globals.getInt32(def.ofs));
    globals.setInt32(def.ofs, PR_ZoneString(value));
  } else {
    ED_ParseEpair(globals, def, value);
  }
}

/**
 * Ironwail PR_EnableExtensions' autocvars, for the active VM: each
 * "autocvar_name" global takes the value of the cvar name, which is created
 * from the global's value if there is none. A created cvar is never saved
 * (Cvar_Create).
 */
export function PR_EnableAutocvars(): void {
  Cvar_SetAutocvarCallback(PR_AutoCvarChanged);

  const defs = qcvm.pr_globaldefs!;
  for (let i = 0; i < qcvm.progs!.numglobaldefs; i++) {
    const def = defs[i];
    const name = PR_GetString(def.s_name);
    if (
      name.startsWith(AUTOCVAR_PREFIX) === false ||
      name.length === AUTOCVAR_PREFIX.length
    ) {
      continue;
    }

    const variable = Cvar_Create(
      name.slice(AUTOCVAR_PREFIX.length),
      PR_UglyValueString(def.type, qcvm.pr_globals!, def.ofs),
    );
    if (variable === null) continue; // a command's name

    PR_SetAutocvar(def, variable.string);
    variable.autocvar = true;
  }
}

/** Sets the active VM's global for the cvar, if it has one */
function PR_UpdateAutocvar(variable: cvar_t): void {
  const def = ED_FindGlobal(AUTOCVAR_PREFIX + variable.name);
  if (def !== null) PR_SetAutocvar(def, variable.string);
}

/**
 * Ironwail PR_AutoCvarChanged: updates the global in both VMs. Either may be
 * active (a QuakeC cvar_set), and is active again afterwards.
 */
export function PR_AutoCvarChanged(variable: cvar_t): void {
  const active = qcvm;
  if (active !== sv_qcvm) PR_SwitchQCVM(null);
  try {
    if (sv_qcvm.progs !== null) PR_UpdateAutocvar(variable);
    if (cl_qcvm.progs !== null) {
      PR_SwitchQCVM(cl_qcvm);
      try {
        PR_UpdateAutocvar(variable);
      } finally {
        PR_SwitchQCVM(null);
      }
    }
  } finally {
    if (active !== sv_qcvm) PR_SwitchQCVM(active);
  }
}

/**
 * Not in C, which trusts these: whether every lump the header names lies in
 * the file, and an edict's fields can be addressed (16 bits, pr_exec.ts)
 */
function PR_HeaderFits(header: dprograms_t, size: number): boolean {
  const fits = (ofs: number, count: number, bytes: number): boolean =>
    ofs >= 0 && count >= 0 && ofs + count * bytes <= size;

  return fits(header.ofs_statements, header.numstatements, 8) &&
    fits(header.ofs_globaldefs, header.numglobaldefs, 8) &&
    fits(header.ofs_fielddefs, header.numfielddefs, 8) &&
    fits(header.ofs_functions, header.numfunctions, 28 + MAX_PARMS) &&
    fits(header.ofs_strings, header.numstrings, 1) &&
    fits(header.ofs_globals, header.numglobals, 4) &&
    header.entityfields >= 0 && header.entityfields <= 0x10000;
}

/** Ironwail PR_LoadProgs's messages for the header CRCs it knows */
function PR_UnsupportedCRC(crc: number): string {
  switch (crc) {
    case 22390:
      return " - full csqc is not supported";
    case 52195:
      return " - obsolete csqc is not supported";
    case 54730:
      return " - quakeworld gamecode is not supported";
    case 26940:
      return " - prerelease gamecode is not supported";
    case 32401:
      return " - tenebrae gamecode is not supported";
    case 38488: // hexen2 release
    case 26905: // hexen2 mission pack
    case 14046: // hexen2 demo
      return " - hexen2 gamecode is not supported";
    default:
      return " system vars are not supported";
  }
}

/**
 * Ironwail PR_LoadProgs with fatal false, for csprogs.dat: loads it into the
 * active VM, which must not be the server's, or prints why not, leaves that VM
 * unloaded and returns false. None of the server's load steps run. The caller
 * sets the VM's builtins afterwards. Deviation: the VM gets the world edict
 * only, since no client builtin spawns (Ironwail's CL_LoadCSProgs allocates
 * max_edicts).
 */
export function PR_LoadClientProgs(
  fileData: ArrayBuffer | null,
  filename: string,
): boolean {
  PR_ClearProgs(qcvm); // throws for the server's VM

  if (fileData === null) {
    return false;
  }

  Con_DPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  if (fileData.byteLength < DPROGRAMS_SIZE) {
    Con_Printf("%s is not a progs file\n", filename);
    return false;
  }

  const header = PR_ParseHeader(fileData);
  if (header.version !== PROG_VERSION) {
    Con_Printf("%s ABI set not supported\n", filename);
    return false;
  }
  if (header.crc !== pr_profile.headerCrc) {
    Con_Printf("%s%s\n", filename, PR_UnsupportedCRC(header.crc));
    return false;
  }
  if (!PR_HeaderFits(header, fileData.byteLength)) {
    Con_Printf("%s is truncated or malformed\n", filename);
    return false;
  }

  qcvm.pr_crc = PR_FileCRC(fileData);

  const error = PR_ParseProgs(fileData, header);
  if (error !== null) {
    Con_Printf("%s: %s\n", filename, error);
    PR_ClearProgs(qcvm);
    return false;
  }

  const table = PR_EdictTable();
  PR_Edicts().push(new edict_t(0, header.entityfields));
  table.num_edicts = 1;
  table.max_edicts = 1;

  return true;
}

/** Ironwail pr_edict.c */
function PR_HasGlobal(name: string, value: number): boolean {
  const g = ED_FindGlobal(name);
  return g !== null && (g.type & ~DEF_SAVEGLOBAL) === ev_float &&
    qcvm.pr_globals!.getFloat(g.ofs) === value;
}

/**
 * Ironwail pr_edict.c: checks for the presence of Quake 2021 release effects
 * flags and returns a mask with the corresponding bits either on or off
 * depending on the result, in order to avoid conflicts (e.g. Arcane Dimensions
 * uses bit 32 for its explosions)
 */
export function PR_FindSupportedEffects(): number {
  const quad = pr_profile.qexQuadLight;
  const penta = pr_profile.qexPentaLight;
  const candle = pr_profile.qexCandleLight;
  const isqex = PR_HasGlobal("EF_QUADLIGHT", quad) &&
    (PR_HasGlobal("EF_PENTLIGHT", penta) ||
      PR_HasGlobal("EF_PENTALIGHT", penta));
  return isqex ? -1 : -1 & ~(quad | penta | candle);
}

function PR_Profile_f(): void {
  let num = 0;

  do {
    let max = 0;
    let best: dfunction_t | null = null;

    for (let i = 0; i < qcvm.progs!.numfunctions; i++) {
      const f = qcvm.pr_functions![i];
      if (f.profile > max) {
        max = f.profile;
        best = f;
      }
    }

    if (best != null) {
      if (num < 10) {
        Con_Printf("%7i %s\n", best.profile, PR_GetString(best.s_name));
      }

      num++;
      best.profile = 0;
    } else {
      break;
    }
  } while (true);
}

/**
 * progs is the game's QuakeC profile (GameModule.progs, game_module.ts): its
 * header CRC, builtins and extension cvar. Icaro's addition to the C
 * signature, which had them at link time.
 */
export function PR_Init(progs: ProgsProfile): void {
  pr_profile.headerCrc = progs.headerCrc;
  pr_profile.initBuiltins = progs.initBuiltins;
  pr_profile.initProgsBuiltins = progs.initProgsBuiltins;
  pr_profile.checkextensionCvar = progs.checkextensionCvar;

  // pr_exec.ts calls these through pr_profile (it doesn't import this module)
  pr_profile.PR_GlobalString = PR_GlobalString;
  pr_profile.PR_GlobalStringNoContents = PR_GlobalStringNoContents;
  pr_profile.ED_Print = ED_Print;

  Cmd_AddCommand("edict", ED_PrintEdict_f);
  Cmd_AddCommand("edicts", ED_PrintEdicts);
  Cmd_AddCommand("edictcount", ED_Count);
  Cmd_AddCommand("profile", PR_Profile_f);

  Cvar_RegisterVariable(nomonsters);
  Cvar_RegisterVariable(gamecfg);
  Cvar_RegisterVariable(scratch1);
  Cvar_RegisterVariable(scratch2);
  Cvar_RegisterVariable(scratch3);
  Cvar_RegisterVariable(scratch4);
  Cvar_RegisterVariable(savedgamecfg);
  Cvar_RegisterVariable(saved1);
  Cvar_RegisterVariable(saved2);
  Cvar_RegisterVariable(saved3);
  Cvar_RegisterVariable(saved4);
  // Ironwail registers it in SV_Init; it lives in pr_builtins.ts, shared by
  // both VMs
  if (pr_profile.checkextensionCvar !== null) {
    Cvar_RegisterVariable(pr_profile.checkextensionCvar);
  }

  if (pr_profile.initBuiltins !== null) {
    pr_profile.initBuiltins();
  }
}

/**
 * Allocates the edict array for the server.
 * Called by server init (not in original C - we need this because
 * JS doesn't have pointer arithmetic over a flat memory block).
 */
export function PR_AllocEdicts(
  maxEdicts: number,
  entityfields: number,
): edict_t[] {
  const edicts: edict_t[] = [];
  for (let i = 0; i < maxEdicts; i++) {
    edicts.push(new edict_t(i, entityfields));
  }

  return edicts;
}
