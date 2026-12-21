/**
 * Reads and writes edicts and globals as text, for maps and savegames
 * (ED_Write, ED_ParseEdict, ED_LoadFromFile), and prints them for the edicts,
 * edict and edictcount commands.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/pr_edict.c
 *
 * @module
 */

import { ComParser, qAtof } from "../util/tokenize.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { cmdArgv } from "../console/cmd.ts";
import {
  ENTALPHA_DEFAULT,
  entAlphaEncode,
  entAlphaToSave,
} from "../sim/limits.ts";
import {
  DDef,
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
  Edict,
  prEdictNum,
  prEdicts,
  prEdictTable,
  prEdictToProg,
  typeSize,
} from "./edict_mem.ts";
import {
  EdictFieldAccessor,
  prGlobalStruct,
  prHostError,
  qcvm,
  serverSkill,
  svQcvm,
} from "./progs.ts";
import { prAppendString, prGetString } from "./progs_strings.ts";
import { prExecuteProgram } from "./exec.ts";
import { edPrint, prUglyValueString } from "./value_print.ts";
import {
  MOVETYPE_STEP,
  SPAWNFLAG_NOT_DEATHMATCH,
  SPAWNFLAG_NOT_EASY,
  SPAWNFLAG_NOT_HARD,
  SPAWNFLAG_NOT_MEDIUM,
} from "../sim/edict_constants.ts";
import {
  edAlloc,
  edFindField,
  edFindFunction,
  edFindFunctionIndex,
  edFindGlobal,
  edFree,
  edictDeps,
  prExtfields,
} from "./edict.ts";

// The deathmatch cvar, given by the server's init (prSetDeathmatch) because
// this module can't import the server; 0 until then
let deathmatch: { value: number } = { value: 0 };

export function prSetDeathmatch(dm: { value: number }): void {
  deathmatch = dm;
}

/**
 * For savegames
 * @see WinQuake/pr_edict.c ED_Write
 */
export function edWrite(lines: string[], ed: Edict): void {
  lines.push("{");

  if (ed.free) {
    lines.push("}");
    return;
  }

  for (let i = 1; i < qcvm.prFielddefs.length; i++) {
    const d = qcvm.prFielddefs[i];
    const name = prGetString(d.sName);
    if (name.length >= 2 && name[name.length - 2] === "_") {
      continue; // skip _x, _y, _z vars
    }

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

    lines.push(
      '"' + name + '" "' +
        prUglyValueString(d.type, ed._fieldAccessor, d.ofs) + '"',
    );
  }

  //johnfitz -- save entity alpha manually when progs.dat doesn't know about alpha
  if (prExtfields.alpha < 0 && ed.alpha !== ENTALPHA_DEFAULT) {
    lines.push('"alpha" "' + entAlphaToSave(ed.alpha).toFixed(6) + '"');
  }
  //johnfitz

  // and the particle effects, likewise
  if (prExtfields.traileffectnum < 0 && ed.traileffectnum !== 0) {
    lines.push('"traileffectnum" "' + ed.traileffectnum + '"');
  }
  if (prExtfields.emiteffectnum < 0 && ed.emiteffectnum !== 0) {
    lines.push('"emiteffectnum" "' + ed.emiteffectnum + '"');
  }

  lines.push("}");
}

/** @see WinQuake/pr_edict.c ED_PrintNum */
export function edPrintNum(ent: number): void {
  edPrint(prEdictNum(ent));
}

/**
 * For debugging, prints a single edict
 * @see WinQuake/pr_edict.c ED_PrintEdict_f
 */
export function edPrintEdictF(): void {
  const i = parseInt(cmdArgv(1)) || 0;
  // Ironwail and Quakespasm-Spiked also refuse a negative number (id's, which
  // would read before the edicts, doesn't)
  if (i < 0 || i >= svQcvm.edictTable.numEdicts) {
    conPrintf("Bad edict number\n");
    return;
  }

  edPrintNum(i);
}

/**
 * For debugging, prints all the entities in the current server
 * @see WinQuake/pr_edict.c ED_PrintEdicts
 */
export function edPrintEdicts(): void {
  conPrintf("%i entities\n", svQcvm.edictTable.numEdicts);
  for (let i = 0; i < svQcvm.edictTable.numEdicts; i++) {
    edPrintNum(i);
  }
}

/**
 * For debugging
 * @see WinQuake/pr_edict.c ED_Count
 */
export function edCount(): void {
  let active = 0, models = 0, solid = 0, step = 0;

  for (let i = 0; i < svQcvm.edictTable.numEdicts; i++) {
    const ent = prEdictNum(i);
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

  conPrintf("num_edicts:%3i\n", svQcvm.edictTable.numEdicts);
  conPrintf("active    :%3i\n", active);
  conPrintf("view      :%3i\n", models);
  conPrintf("touch     :%3i\n", solid);
  conPrintf("step      :%3i\n", step);
}

// ARCHIVING GLOBALS
//
// FIXME: need to tag constants, doesn't really work

/** @see WinQuake/pr_edict.c ED_WriteGlobals */
export function edWriteGlobals(lines: string[]): void {
  lines.push("{");

  for (let i = 0; i < qcvm.prGlobaldefs.length; i++) {
    const def = qcvm.prGlobaldefs[i];
    let type = def.type;

    if (!(def.type & DEF_SAVEGLOBAL)) {
      continue;
    }
    type &= ~DEF_SAVEGLOBAL;

    // QSS and FTEQW save integer globals as well
    if (
      type !== ev_string && type !== ev_float && type !== ev_entity &&
      type !== ev_ext_integer
    ) {
      continue;
    }

    const name = prGetString(def.sName);
    lines.push(
      '"' + name + '" "' + prUglyValueString(type, qcvm.prGlobals, def.ofs) +
        '"',
    );
  }

  lines.push("}");
}

/**
 * Parses a globals block from `parser`, stopping after the closing `}`.
 */
export function edParseGlobalsFromParser(parser: ComParser): void {
  while (true) {
    // parse key
    const hasKey = parser.next();
    if (parser.token === "}") {
      break;
    }
    if (hasKey === false) {
      prHostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    const keyname = parser.token;

    // parse value
    if (parser.next() === false) {
      prHostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    if (parser.token === "}") {
      prHostError("ED_ParseEntity: closing brace without data"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    const key = edFindGlobal(keyname);
    if (key === null) {
      conPrintf("'%s' is not a global\n", keyname);
      continue;
    }

    if (!edParseEpair(qcvm.prGlobals, key, parser.token)) {
      prHostError("ED_ParseGlobals: parse error"); // Host_Error as in id
    }
  }
}

/**
 * Returns the text after the closing brace, as Ironwail's does (id's returns
 * nothing; hostLoadgameF needs it to go on to the edicts).
 * @see WinQuake/pr_edict.c ED_ParseGlobals
 */
export function edParseGlobals(data: string | null): string | null {
  const parser = new ComParser(data ?? "");
  edParseGlobalsFromParser(parser);
  return parser.text.substring(parser.pos);
}

/**
 * Returns an offset into the string table for a newly allocated string.
 * Handles backslash-n escape sequences.
 * @see WinQuake/pr_edict.c ED_NewString
 */
export function edNewString(string: string): number {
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

  return prAppendString(chars.join(""));
}

// C's atof: 0 where there is no number, but "inf" and "nan", which %f writes
// to a save, read back (parseFloat knows neither)
function edAtof(s: string): number {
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
 * @see WinQuake/pr_edict.c ED_ParseEpair
 */
export function edParseEpair(
  accessor: EdictFieldAccessor,
  key: DDef,
  s: string,
): boolean {
  const ofs = key.ofs;

  const type = prDefType(key.type);
  switch (type) {
    case ev_string:
      accessor.setInt32(ofs, edNewString(s));
      break;

    case ev_float:
      accessor.setFloat(ofs, edAtof(s));
      break;

    case ev_vector: {
      const parts = s.split(" ");
      accessor.setFloat(ofs, edAtof(parts[0] ?? ""));
      accessor.setFloat(ofs + 1, edAtof(parts[1] ?? ""));
      accessor.setFloat(ofs + 2, edAtof(parts[2] ?? ""));
      break;
    }

    case ev_entity:
      // atoi: a key that isn't a number is the world, not NaN
      accessor.setInt32(ofs, prEdictToProg(prEdictNum(parseInt(s, 10) || 0)));
      break;

    case ev_field: {
      const def = edFindField(s);
      if (def === null) {
        conPrintf("Can't find field %s\n", s);
        return false;
      }

      accessor.setInt32(ofs, qcvm.prGlobalsInt[def.ofs]);
      break;
    }

    case ev_function: {
      const func = edFindFunction(s);
      if (func === null) {
        conPrintf("Can't find function %s\n", s);
        return false;
      }

      accessor.setInt32(ofs, edFindFunctionIndex(s));
      break;
    }

    case ev_ext_integer:
      // atoi, as QSS reads it; junk is 0. Deliberately not FTEQW's strtol
      // base 0, which also reads "0x10" and "010": a save writes "%i"
      accessor.setInt32(ofs, parseInt(s, 10) | 0);
      break;

    case ev_void:
    case ev_pointer:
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
export function edParseEdictFromParser(
  parser: ComParser,
  ent: Edict,
): void {
  let init = false;

  // clear it
  if (ent !== prEdicts()[0]) { // hack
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
      prHostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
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
      prHostError("ED_ParseEntity: EOF without closing brace"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    if (parser.token === "}") {
      prHostError("ED_ParseEntity: closing brace without data"); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    init = true;

    // keynames with a leading underscore are used for utility comments,
    // and are immediately discarded by quake
    if (keyname[0] === "_") {
      continue;
    }

    //johnfitz -- hack to support .alpha even when progs.dat doesn't know about it
    if (keyname === "alpha") {
      ent.alpha = entAlphaEncode(qAtof(parser.token));
    }
    //johnfitz

    const key = edFindField(keyname);
    if (key === null) {
      // a particle effect, named by a map or saved by number
      if (edictDeps.svParseEffectKey(ent, keyname, parser.token)) {
        continue;
      }
      // Deviation from id's C (Con_Printf): Ironwail/FitzQuake print this
      // only with developer set, and stay silent for the sky, fog and
      // alpha keys that map editors add but defs.qc may not declare.
      if (
        !keyname.startsWith("sky") && keyname !== "fog" && keyname !== "alpha"
      ) {
        conDPrintf("'%s' is not a field\n", keyname);
      }
      continue;
    }

    let value = parser.token;
    if (anglehack) {
      value = "0 " + parser.token + " 0";
    }

    if (!edParseEpair(ent._fieldAccessor, key, value)) {
      prHostError("ED_ParseEdict: parse error"); // Host_Error as in id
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
 * @see WinQuake/pr_edict.c ED_ParseEdict
 */
export function edParseEdict(
  data: string | null,
  ent: Edict,
): string | null {
  const parser = new ComParser(data ?? "");
  edParseEdictFromParser(parser, ent);
  return parser.text.substring(parser.pos);
}

/**
 * The entities are directly placed in the array, rather than allocated with
 * edAlloc, because otherwise an error loading the map would have entity
 * number references out of order.
 *
 * Creates a server's entity / program execution context by
 * parsing textual entity definitions out of an ent file.
 *
 * Used for both fresh maps and savegame loads. A fresh map would also need
 * to call ED_CallSpawnFunctions () to let the objects initialize themselves.
 * @see WinQuake/pr_edict.c ED_LoadFromFile
 */
export function edLoadFromFile(data: string | null): void {
  let ent: Edict | null = null;
  let inhibit = 0;
  const currentSkill = serverSkill.current;
  prGlobalStruct().time = prEdictTable().clock();

  if (data === null) {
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
      prHostError(
        "ED_LoadFromFile: found " + parser.token + " when expecting {",
      ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
    }

    if (ent === null) {
      ent = prEdictNum(0);
    } else {
      ent = edAlloc();
    }

    edParseEdictFromParser(parser, ent);

    // remove things from different skill levels or deathmatch
    if (deathmatch.value !== 0) {
      if (((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_DEATHMATCH)) {
        edFree(ent);
        inhibit++;
        continue;
      }
    } else if (
      (currentSkill === 0 && ((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_EASY)) ||
      (currentSkill === 1 &&
        ((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_MEDIUM)) ||
      (currentSkill >= 2 && ((ent.v.spawnflags | 0) & SPAWNFLAG_NOT_HARD))
    ) {
      edFree(ent);
      inhibit++;
      continue;
    }

    // immediately call spawn function
    //
    // Check if classname string is empty (offset 0 points to empty string)
    const classname = prGetString(ent.v.classname);
    if (classname === "") {
      conPrintf("No classname for:\n");
      edPrint(ent);
      edFree(ent);
      continue;
    }

    // remove monsters if nomonsters is set (Ironwail; id registers the
    // cvar but never reads it)
    if (prEdictTable().nomonsters && classname.startsWith("monster_")) {
      edFree(ent);
      inhibit++;
      continue;
    }

    // look for the spawn function, a spawnfunc_<classname> one first
    // (DP_SV_SPAWNFUNC_PREFIX, as Quakespasm-Spiked)
    let func = edFindFunctionIndex("spawnfunc_" + classname);
    if (func < 0) func = edFindFunctionIndex(classname);

    if (func < 0) {
      // not the world, which can't become anything else
      if (ent !== prEdictNum(0)) {
        if (edictDeps.pfSpawnFallback(ent, classname)) continue;
      }
      conPrintf("No spawn function for:\n");
      edPrint(ent);
      edFree(ent);
      continue;
    }

    // Ironwail: room for the spawn function's MSG_INIT writes, so
    // they don't straddle two signon buffers
    edictDeps.svReserveSignonSpace(512);

    prGlobalStruct().self = prEdictToProg(ent);
    prExecuteProgram(func);
  }

  conDPrintf("%i entities inhibited\n", inhibit);
}
