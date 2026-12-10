/**
 * The entity dictionary: allocates edicts, finds a program's definitions by
 * name, reads and writes edicts as text (maps and savegames), and loads
 * programs into the VMs.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/pr_edict.c
 *
 * @module
 */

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
import {
  ENTALPHA_DEFAULT,
  ENTALPHA_ENCODE,
  ENTALPHA_TOSAVE,
} from "../common/engine_defs.ts";
import {
  ddef_t,
  DEF_SAVEGLOBAL,
  dfunction_t,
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
  PROG_VERSION,
} from "./pr_comp.ts";
import type { ProgsProfile } from "../game/game_module.ts";
import {
  ED_GrowEdicts,
  EDICT_NUM,
  edict_t,
  EDICT_TO_PROG,
  PR_AppendString,
  PR_ClearZoneStrings,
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
  EdictFieldAccessor,
  PR_ClearProgs,
  PR_GlobalStruct,
  type pr_index_t,
  PR_SwitchQCVM,
  qcvm,
  sv_qcvm,
} from "./progs_state.ts";
import { pr_brokenfloatconvert, pr_checkextension } from "./pr_builtins.ts";
import { PROTOCOL_ICARO } from "../common/protocol_defs.ts";
import {
  DPROGRAMS_SIZE,
  PR_HeaderError,
  PR_ParseHeader,
  PR_ParseProgs,
  type progs_file_t,
} from "./pr_file.ts";
import { ED_Print, PR_UglyValueString } from "./pr_print.ts";
import { globalvars_t } from "../server/progdefs.ts";
import { EF_QEX_PENTALIGHT, EF_QEX_QUADLIGHT } from "../server/server.ts";
import {
  server_context,
  SV_Server,
  SV_ServerStatic,
} from "../host/server_context.ts";
import { localServerCommand } from "../host/local_server.ts";

// Module state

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

/**
 * Ironwail's extfields (progs.h): the offsets of the optional fields the server
 * reads, found once per program by PR_LoadProgs, -1 where it has none. Ironwail
 * finds gravity and items2 by name on each read (GetEdictFieldValueByName);
 * the result is the same, as the fields can't change while a program runs.
 */
export const pr_extfields = {
  alpha: -1,
  scale: -1,
  traileffectnum: -1,
  emiteffectnum: -1,
  gravity: -1,
  items2: -1,
  // a client's extra buttons and move, for QuakeC (sv_user.ts)
  button3: -1,
  button4: -1,
  button5: -1,
  button6: -1,
  button7: -1,
  button8: -1,
  movement: -1,
  // which clients an entity is sent to (sv_main.ts)
  nodrawtoclient: -1,
  drawonlytoclient: -1,
  viewmodelforclient: -1,
  exteriormodeltoclient: -1,
  customizeentityforclient: -1,
};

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
  ed.traileffectnum = 0;
  ed.emiteffectnum = 0;

  ed.freetime = SV_Server().time;
}

/**
 * Not in the C, which scans the defs comparing strings: each of a VM's tables
 * is indexed by name once (qcvm.ht_fields and friends), the first def winning
 * as in the scan. Returns the index of defs, rebuilt if ht's is of another
 * table, as it is after a load.
 */
function ED_Index(
  ht: pr_index_t,
  defs: readonly { s_name: number }[],
): Map<string, number> {
  if (ht.defs !== defs) {
    ht.map.clear();
    for (let i = 0; i < defs.length; i++) {
      const name = PR_GetString(defs[i].s_name);
      if (!ht.map.has(name)) {
        ht.map.set(name, i);
      }
    }
    ht.defs = defs;
  }

  return ht.map;
}

export function ED_FindField(name: string): ddef_t | null {
  const defs = qcvm.pr_fielddefs;
  const i = ED_Index(qcvm.ht_fields, defs).get(name);
  return i !== undefined ? defs[i] : null;
}

export function ED_FindGlobal(name: string): ddef_t | null {
  const defs = qcvm.pr_globaldefs;
  const i = ED_Index(qcvm.ht_globals, defs).get(name);
  return i !== undefined ? defs[i] : null;
}

/** Not in the C: the index of the function in pr_functions, or -1. */
function ED_FindFunctionIndex(name: string): number {
  const i = ED_Index(qcvm.ht_functions, qcvm.pr_functions).get(name);
  return i !== undefined ? i : -1;
}

export function ED_FindFunction(name: string): dfunction_t | null {
  const i = ED_FindFunctionIndex(name);
  return i >= 0 ? qcvm.pr_functions[i] : null;
}

/**
 * Ironwail ED_FindFieldOffset: the offset of a field, -1 if the program has
 * none. It stands for GetEdictFieldValue(ed, name), whose eval_t * is the
 * edict's _fieldAccessor at this offset.
 */
export function ED_FindFieldOffset(name: string): number {
  const def = ED_FindField(name);
  return def !== null ? def.ofs : -1;
}

/** For savegames */
export function ED_Write(lines: string[], ed: edict_t): void {
  lines.push("{");

  if (ed.free) {
    lines.push("}");
    return;
  }

  for (let i = 1; i < qcvm.pr_fielddefs.length; i++) {
    const d = qcvm.pr_fielddefs[i];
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

  // and the particle effects, likewise
  if (pr_extfields.traileffectnum < 0 && ed.traileffectnum !== 0) {
    lines.push('"traileffectnum" "' + ed.traileffectnum + '"');
  }
  if (pr_extfields.emiteffectnum < 0 && ed.emiteffectnum !== 0) {
    lines.push('"emiteffectnum" "' + ed.emiteffectnum + '"');
  }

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

  for (let i = 0; i < qcvm.pr_globaldefs.length; i++) {
    const def = qcvm.pr_globaldefs[i];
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
      '"' + name + '" "' + PR_UglyValueString(type, qcvm.pr_globals, def.ofs) +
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

    if (!ED_ParseEpair(qcvm.pr_globals, key, parser.token)) {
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

// C's atof: 0 where there is no number, but "inf" and "nan", which %f writes
// to a save, read back (parseFloat knows neither)
function ED_atof(s: string): number {
  const v = parseFloat(s);
  if (!Number.isNaN(v)) return v;
  const m = /^\s*([+-]?)(inf|nan)/i.exec(s);
  if (m === null) return 0;
  if (m[2].toLowerCase() === "nan") return NaN;
  return m[1] === "-" ? -Infinity : Infinity;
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

  const type = PR_DefType(key.type);
  switch (type) {
    case ev_string:
      accessor.setInt32(ofs, ED_NewString(s));
      break;

    case ev_float:
      accessor.setFloat(ofs, ED_atof(s));
      break;

    case ev_vector: {
      const parts = s.split(" ");
      accessor.setFloat(ofs, ED_atof(parts[0] ?? ""));
      accessor.setFloat(ofs + 1, ED_atof(parts[1] ?? ""));
      accessor.setFloat(ofs + 2, ED_atof(parts[2] ?? ""));
      break;
    }

    case ev_entity:
      // atoi: a key that isn't a number is the world, not NaN
      accessor.setInt32(ofs, EDICT_TO_PROG(EDICT_NUM(parseInt(s, 10) || 0)));
      break;

    case ev_field: {
      const def = ED_FindField(s);
      if (def === null) {
        Con_Printf("Can't find field %s\n", s);
        return false;
      }

      accessor.setInt32(ofs, qcvm.pr_globals_int[def.ofs]);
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

    case ev_void:
    case ev_pointer:
    case ev_ext_integer:
    case -1:
      break;
    default: {
      const _exhaustive: never = type;
    }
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
      // a particle effect, named by a map or saved by number
      if (server_context.SV_ParseEffectKey(ent, keyname, parser.token)) {
        continue;
      }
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

    // look for the spawn function, a spawnfunc_<classname> one first
    // (DP_SV_SPAWNFUNC_PREFIX, as Quakespasm-Spiked)
    let func = ED_FindFunctionIndex("spawnfunc_" + classname);
    if (func < 0) func = ED_FindFunctionIndex(classname);

    if (func < 0) {
      // not the world, which can't become anything else
      if (ent !== EDICT_NUM(0)) {
        if (server_context.PF_SpawnFallback(ent, classname)) continue;
      }
      Con_Printf("No spawn function for:\n");
      ED_Print(ent);
      ED_Free(ent);
      continue;
    }

    // Ironwail: room for the spawn function's MSG_INIT writes, so
    // they don't straddle two signon buffers
    server_context.SV_ReserveSignonSpace(512);

    PR_GlobalStruct().self = EDICT_TO_PROG(ent);
    PR_ExecuteProgram(func);
  }

  Con_DPrintf("%i entities inhibited\n", inhibit);
}

/** Makes file the active VM's program, in place of any other */
function PR_InstallProgs(file: progs_file_t): void {
  const { header, strings } = file;
  const globals = new EdictFieldAccessor(file.globals, 0, header.numglobals);

  // the string table, with room after it for the pr_string_temp buffers
  const strings_data = new Uint8Array(
    header.numstrings + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH,
  );
  strings_data.set(strings);

  qcvm.progs = header;
  qcvm.pr_crc = file.crc;
  PR_SetStringsData(strings_data);
  qcvm.pr_string_temp_ofs = header.numstrings;
  PR_ClearZoneStrings();
  PR_SetStatements(file.statements);
  qcvm.pr_functions = file.functions;
  qcvm.pr_globaldefs = file.globaldefs;
  qcvm.pr_fielddefs = file.fielddefs;
  qcvm.pr_globals = globals;
  qcvm.pr_globals_float = globals._floatView;
  qcvm.pr_globals_int = globals._intView;
  qcvm.pr_global_struct = new globalvars_t(globals);
}

/**
 * Loads the server's progs.dat into the active VM; a bad one is fatal. The
 * client's goes through PR_LoadClientProgs.
 */
export function PR_LoadProgs(fileData: ArrayBuffer | null): void {
  // fileData is an ArrayBuffer of progs.dat
  if (fileData === null) {
    Sys_Error("PR_LoadProgs: couldn't load progs.dat");
  }

  Con_DPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  // Not in C, which trusts the file: as PR_LoadClientProgs
  if (fileData.byteLength < DPROGRAMS_SIZE) {
    PR_HostError("progs.dat is not a progs file");
  }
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
  const headerError = PR_HeaderError(header, fileData.byteLength);
  if (headerError !== null) {
    PR_HostError("progs.dat " + headerError); // not in C, which trusts it
  }

  const file = PR_ParseProgs(fileData, header);
  if (typeof file === "string") {
    PR_HostError(file); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  PR_InstallProgs(file);

  // bind "= #0" builtins by name, and reset per-progs builtin state
  pr_profile.initProgsBuiltins();

  // Ironwail PR_LoadProgs (QCEXTFIELD)
  pr_extfields.alpha = ED_FindFieldOffset("alpha");
  pr_extfields.scale = ED_FindFieldOffset("scale");
  pr_extfields.traileffectnum = ED_FindFieldOffset("traileffectnum");
  pr_extfields.emiteffectnum = ED_FindFieldOffset("emiteffectnum");
  pr_extfields.gravity = ED_FindFieldOffset("gravity");
  pr_extfields.items2 = ED_FindFieldOffset("items2");
  pr_extfields.button3 = ED_FindFieldOffset("button3");
  pr_extfields.button4 = ED_FindFieldOffset("button4");
  pr_extfields.button5 = ED_FindFieldOffset("button5");
  pr_extfields.button6 = ED_FindFieldOffset("button6");
  pr_extfields.button7 = ED_FindFieldOffset("button7");
  pr_extfields.button8 = ED_FindFieldOffset("button8");
  pr_extfields.movement = ED_FindFieldOffset("movement");
  pr_extfields.nodrawtoclient = ED_FindFieldOffset("nodrawtoclient");
  pr_extfields.drawonlytoclient = ED_FindFieldOffset("drawonlytoclient");
  pr_extfields.viewmodelforclient = ED_FindFieldOffset("viewmodelforclient");
  pr_extfields.exteriormodeltoclient = ED_FindFieldOffset(
    "exteriormodeltoclient",
  );
  pr_extfields.customizeentityforclient = ED_FindFieldOffset(
    "customizeentityforclient",
  );

  // Quakespasm-Spiked PR_ClearProgs clears the whole qcvm_t: a new progs
  // rotates pushers only once it asks for DP_SV_ROTATINGBMODEL
  qcvm.rotatingBmodel = false;
  qcvm.warnedRotatingBmodel = false;
  // Quakespasm-Spiked PR_EnableExtensions: the rerelease's progs declares
  // ex_centerprint and not centerprint
  qcvm.qexProgs = ED_FindFunctionIndex("ex_centerprint") > 0 &&
    ED_FindFunctionIndex("centerprint") <= 0;
  qcvm.pr_effects_mask = PR_FindSupportedEffects();
  // -1 is a rerelease progs: its quad and pent bits are translated instead
  qcvm.brokenEffects = qcvm.pr_effects_mask === -1;
  qcvm.protocol = PROTOCOL_ICARO; // the server speaks only this (sv_main.ts)

  // Ironwail PR_EnableExtensions, for the server's progs
  pr_extfuncs.SV_ParseClientCommand = 0;
  pr_extfuncs.clientCommand = 0;
  pr_extfuncs.EndFrame = 0;
  if (pr_checkextension.value !== 0) {
    PR_FindParseClientCommand();
    // @see Quakespasm-Spiked Quake/progs.h QCEXTFUNCS_GAME EndFrame
    pr_extfuncs.EndFrame = Math.max(0, ED_FindFunctionIndex("EndFrame"));
    PR_EnableAutocvars();
  }
}

/**
 * The server progs' optional entry points (Ironwail's and QSS's extfuncs), as
 * function numbers, 0 without one; and the offset of the string
 * SV_ParseClientCommand's argument is passed in
 */
export const pr_extfuncs = {
  SV_ParseClientCommand: 0,
  clientCommand: 0,
  EndFrame: 0,
};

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
  const globals = qcvm.pr_globals;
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

  const defs = qcvm.pr_globaldefs;
  for (let i = 0; i < qcvm.pr_globaldefs.length; i++) {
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
      PR_UglyValueString(def.type, qcvm.pr_globals, def.ofs),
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
  const headerError = PR_HeaderError(header, fileData.byteLength);
  if (headerError !== null) {
    Con_Printf("%s %s\n", filename, headerError);
    return false;
  }

  const file = PR_ParseProgs(fileData, header);
  if (typeof file === "string") {
    Con_Printf("%s: %s\n", filename, file);
    return false;
  }
  PR_InstallProgs(file);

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
    qcvm.pr_globals.getFloat(g.ofs) === value;
}

/**
 * Ironwail's test for the 2021 rerelease's effect bits: a progs that doesn't
 * define them loses quad and pent (e.g. Arcane Dimensions uses bit 32 for its
 * explosions). Deviations: bit 64 stays, being `EF_BLUE` as in
 * Quakespasm-Spiked, and the rerelease's progs by Quakespasm-Spiked's test
 * (`qexProgs`) counts too, so its candle bit never glows blue.
 * @see Ironwail Quake/pr_edict.c PR_FindSupportedEffects
 */
export function PR_FindSupportedEffects(): number {
  const isqex = qcvm.qexProgs ||
    PR_HasGlobal("EF_QUADLIGHT", EF_QEX_QUADLIGHT) &&
      (PR_HasGlobal("EF_PENTLIGHT", EF_QEX_PENTALIGHT) ||
        PR_HasGlobal("EF_PENTALIGHT", EF_QEX_PENTALIGHT));
  return isqex ? -1 : -1 & ~(EF_QEX_QUADLIGHT | EF_QEX_PENTALIGHT);
}

function PR_Profile_f(): void {
  let num = 0;

  do {
    let max = 0;
    let best: dfunction_t | null = null;

    for (let i = 0; i < qcvm.pr_functions.length; i++) {
      const f = qcvm.pr_functions[i];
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
  pr_profile.initProgsBuiltins = progs.initProgsBuiltins;

  // Web-only: with the server in a Worker they print its edicts, there
  Cmd_AddCommand("edict", localServerCommand(ED_PrintEdict_f));
  Cmd_AddCommand("edicts", localServerCommand(ED_PrintEdicts));
  Cmd_AddCommand("edictcount", localServerCommand(ED_Count));
  Cmd_AddCommand("profile", localServerCommand(PR_Profile_f));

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
  if (progs.checkextensionCvar !== null) {
    Cvar_RegisterVariable(progs.checkextensionCvar);
  }
  // FTEQW registers it with the other progs cvars (pr_bgcmd.c
  // PF_Common_RegisterCvars)
  Cvar_RegisterVariable(pr_brokenfloatconvert);

  progs.initBuiltins();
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
