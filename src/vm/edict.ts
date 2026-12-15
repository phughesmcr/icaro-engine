/**
 * The entity dictionary: allocates edicts, finds a program's definitions by
 * name, reads and writes edicts as text (maps and savegames), and loads
 * programs into the VMs.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/pr_edict.c
 *
 * @module
 */

import { sysError } from "../platform/sys.ts";
import { ComParser, qAtof } from "../util/tokenize.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { cmdAddCommand, cmdArgv } from "../console/cmd.ts";
import {
  cvarCreate,
  cvarRegisterVariable,
  cvarSetAutocvarCallback,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  ENTALPHA_DEFAULT,
  entAlphaEncode,
  entAlphaToSave,
  MAX_EDICTS,
  MIN_EDICTS,
} from "../sim/limits.ts";
import {
  DDef,
  DEF_SAVEGLOBAL,
  DFunction,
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
  asSlotIndex,
  Component,
  type Entity,
  entityIndex,
  World,
} from "@phughesmcr/miski";
import { createWordBlock } from "@phughesmcr/miski/quake-compat";
import type { ProgsProfile } from "../game-api/game_module.ts";
import {
  edGrowEdicts,
  Edict,
  type EdictRows,
  edRows,
  prAppendString,
  prClearZoneStrings,
  prEdictNum,
  prEdicts,
  prEdictTable,
  prEdictToProg,
  prGetString,
  prHostError,
  prProfile,
  prSetStatements,
  prSetStringsData,
  prUnzoneString,
  prZoneString,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
  typeSize,
} from "./progs.ts";
import { prExecuteProgram } from "./exec.ts";
import {
  MappedFieldAccessor,
  type NamedGlobals,
  prHeaderKind,
  prNamedGlobals,
  prRelocateFields,
} from "./layout.ts";
import { prHeapClear } from "./pointer.ts";
import {
  hdPhysicsByName,
  hdPhysicsName,
  hdSpawn,
  hdThinkByName,
  hdThinkName,
  hdTouchByName,
  hdTouchName,
} from "./handlers.ts";
import {
  clQcvm,
  EdictFieldAccessor,
  type ExtFields,
  prClearProgs,
  prGlobalStruct,
  type PrIndex,
  prSwitchQCVM,
  qcvm,
  serverSkill,
  svQcvm,
} from "./progs_state.ts";
import {
  pr_brokenfloatconvert,
  pr_checkextension,
  pr_no_playerphysics,
} from "./builtins/core.ts";
import { PROTOCOL_ICARO } from "../net/protocol/protocol_defs.ts";
import {
  DPROGRAMS_SIZE,
  prHeaderError,
  type ProgsFile,
  prParseHeader,
  prParseProgs,
  prVersionError,
} from "./progs_load.ts";
import { edPrint, prUglyValueString } from "./value_print.ts";
import { GlobalVars, GLOBALVARS_COUNT } from "./progdefs.ts";
import {
  EF_QEX_PENTALIGHT,
  EF_QEX_QUADLIGHT,
  MOVETYPE_STEP,
  SPAWNFLAG_NOT_DEATHMATCH,
  SPAWNFLAG_NOT_EASY,
  SPAWNFLAG_NOT_HARD,
  SPAWNFLAG_NOT_MEDIUM,
} from "../sim/edict_constants.ts";
import { svServer } from "./progs.ts";

/** What loading and freeing edicts calls up into the server. */
export interface EdictDeps {
  /** world.c: unlinks an edict from the areanodes (edFree) */
  svUnlinkEdict(ed: Edict): void;
  /**
   * Ironwail sv_main.c: room in the signon buffer for a spawn function's
   * writes (edLoadFromFile)
   */
  svReserveSignonSpace(numbytes: number): void;
  /**
   * Spawns an entity the progs has no spawn function for, if the engine can
   * (edLoadFromFile). False leaves it to be freed.
   */
  pfSpawnFallback(ent: Edict, classname: string): boolean;
  /** a map or savegame key naming a particle effect (particles.ts) */
  svParseEffectKey(ent: Edict, key: string, value: string): boolean;
  /** a console command that runs where the server does */
  localServerCommand(fn: () => void): () => void;
}

export const edictDeps: EdictDeps = {
  svUnlinkEdict: () => {},
  svReserveSignonSpace: () => {},
  pfSpawnFallback: () => false,
  svParseEffectKey: () => false,
  localServerCommand: (fn) => fn,
};

/** Fills edictDeps; the wiring calls it (src/wire/server.ts). */
export function edictInstall(deps: EdictDeps): void {
  Object.assign(edictDeps, deps);
}

// Module state

// Cvar stubs (will be replaced when cvar system is connected)

export const nomonsters = new Cvar("nomonsters", "0");

// Ironwail host.c: read by SV_SpawnServer and, as Quakespasm-Spiked's
// CL_LoadCSProgs, by a csprogs.dat load, so a change applies from the next map
// or client program. Deviation: registered in prInit, which the page runs
// without a server too, not hostInitLocal, and without Ironwail's Max_Edicts_f
// callback ("Changes to max_edicts will not take effect until the next time a
// map is loaded."), as cvar.ts has no callbacks. QSS's default is 15000.
export const max_edicts = new Cvar("max_edicts", "16384"); //johnfitz //ericw -- changed from 2048 to 8192, removed CVAR_ARCHIVE

/**
 * max_edicts within johnfitz's bounds: SV_SpawnServer's sv.max_edicts, and
 * Quakespasm-Spiked's CSQC qcvm->max_edicts
 * @see Ironwail Quake/sv_main.c SV_SpawnServer
 */
export function edMaxEdicts(): number {
  return Math.min(Math.max(MIN_EDICTS, max_edicts.value | 0), MAX_EDICTS);
}
const gamecfg = new Cvar("gamecfg", "0");
const scratch1 = new Cvar("scratch1", "0");
const scratch2 = new Cvar("scratch2", "0");
const scratch3 = new Cvar("scratch3", "0");
const scratch4 = new Cvar("scratch4", "0");
const savedgamecfg = new Cvar("savedgamecfg", "0", true);
const saved1 = new Cvar("saved1", "0", true);
const saved2 = new Cvar("saved2", "0", true);
const saved3 = new Cvar("saved3", "0", true);
const saved4 = new Cvar("saved4", "0", true);

// deathmatch cvar reference (stub)
let deathmatch: { value: number } = { value: 0 };

export function prSetDeathmatch(dm: { value: number }): void {
  deathmatch = dm;
}

/**
 * Sets everything to NULL. Ironwail also unlinks an edict still in use, as a
 * load clears the map's edicts (hostLoadgameF); id's callers only pass free
 * or new edicts, which aren't linked. Icaro has no free list to leave.
 * @see WinQuake/pr_edict.c ED_ClearEdict
 * @see Ironwail Quake/pr_edict.c ED_ClearEdict
 */
export function edClearEdict(e: Edict): void {
  if (e.free === false) edictDeps.svUnlinkEdict(e);
  // a slot not live in Miski is created, whose onCreate zeroes the row
  const rows = edRows(prEdicts());
  if (rows !== null && edLive(rows, e.index) === false) {
    edCreateAt(rows, e.index);
    e.tsThink = 0; // as clearFields
    e.tsTouch = 0;
    e.tsPhysics = 0;
  } else {
    e.clearFields();
  }
  e.free = false;
}

/**
 * Back to a new edict's state, and live: a load's edict at or past
 * numEdicts (hostLoadgameF), as Edict.reset
 */
export function edResetEdict(e: Edict): void {
  e.reset();
  const rows = edRows(prEdicts());
  if (rows !== null && edLive(rows, e.index) === false) {
    edCreateAt(rows, e.index);
  }
}

/**
 * Ends an edict's slot in Miski, if live, without edFree's field writes: a
 * load's empty block, and the slots a shorter save drops
 */
export function edDestroySlot(e: Edict): void {
  const rows = edRows(prEdicts());
  if (rows !== null && edLive(rows, e.index) === true) {
    rows.world.entities.destroy(rows.handles[e.index] as Entity);
  }
}

/**
 * Makes live in Miski every slot below numEdicts that is neither free nor
 * live: a table filled by hand. onCreate zeroes each row it creates, so call
 * it before writing fields.
 * @see docs/design/stage-7-entity-store.md
 */
export function edSyncSlots(): void {
  const table = prEdictTable();
  const rows = edRows(prEdicts());
  if (rows === null) return;
  for (let i = 0; i < table.numEdicts; i++) {
    if (table.edicts![i].free === false && edLive(rows, i) === false) {
      edCreateAt(rows, i);
    }
  }
}

/** Whether a slot is live in its table's Miski world */
export function edLive(rows: EdictRows, slot: number): boolean {
  return slot < rows.handles.length &&
    rows.world.entities.isActive(rows.handles[slot] as Entity);
}

function edCreateAt(rows: EdictRows, slot: number): void {
  rows.handles[slot] = rows.world.entities.createAt(asSlotIndex(slot));
}

/**
 * The time edReuseVeto compares freetime with, which edAlloc sets before
 * each create: one veto serves every table. A typed array, as a module
 * `let` holding a double is boxed anew on each write (Golden Rule #4).
 */
const edVetoTime = new Float64Array(1);

/**
 * Miski's reuse veto, ED_Alloc's delay: create skips a free edict freed less
 * than 0.5 s ago, once the first 2 s have passed. At or past numEdicts it
 * vetoes nothing, so create appends there, as the scan's end does. It reads
 * the slot's record directly: prEdictNum can grow the table, and a veto must
 * not change the world.
 * @see WinQuake/pr_edict.c ED_Alloc
 */
function edReuseVeto(slot: number): boolean {
  const table = prEdictTable();
  if (slot >= table.numEdicts) return false;
  const e = table.edicts![slot];
  return !(e.freetime < 2 || edVetoTime[0] - e.freetime > 0.5);
}

/**
 * The server VM's extfields (progs_state.ts ExtFields), found by
 * PR_LoadProgs (Ironwail's QCEXTFIELD); the client's are clQcvm.extfields.
 * Ironwail finds gravity and items2 by name on each read
 * (GetEdictFieldValueByName); the result is the same, as the fields can't
 * change while a program runs.
 * @see Ironwail Quake/progs.h qcvm_t.extfields
 */
export const prExtfields: ExtFields = svQcvm.extfields;

/**
 * How many edicts the client VM's table grows by (not in C, where
 * qcvm->edicts is all max_edicts at load; design: memory on low-end devices)
 */
export const CLIENT_EDICT_CHUNK = 64;

/**
 * Either finds a free edict, or allocates a new one.
 * Try to avoid reusing an entity that was recently freed, because it
 * can cause the client to think the entity morphed into something else
 * instead of being removed and recreated, which can cause interpolated
 * angles and bad trails.
 * @see WinQuake/pr_edict.c ED_Alloc
 */
export function edAlloc(): Edict {
  // The client VM's edicts are its own table, grown in chunks (edGrowEdicts)
  // and timed by the program's `time`. Miski's world reserves the world and,
  // on the server, the clients' slots (Quakespasm-Spiked
  // qcvm_t.reserved_edicts), and takes the lowest free slot the veto passes:
  // the slot C's scan from there would find, or numEdicts.
  const table = prEdictTable();
  const client = qcvm.edictTable !== null;
  const rows = edRows(prEdicts());
  if (rows === null) {
    throw new Error("ED_Alloc: the edict table has no Miski world");
  }
  // the first couple seconds of server time can involve a lot of
  // freeing and allocating, so relax the replacement policy
  edVetoTime[0] = client ? prGlobalStruct().time : svServer().time;
  const handle = rows.world.entities.create();
  // id compares with MAX_EDICTS; Ironwail with qcvm->max_edicts. Miski's
  // smallest world can be larger than a test's maxEdicts.
  const i = handle !== undefined ? entityIndex(handle) : table.maxEdicts;
  if (i >= table.maxEdicts) {
    if (handle !== undefined) rows.world.entities.destroy(handle);
    prHostError(
      "ED_Alloc: no free edicts (max_edicts is " + table.maxEdicts + ")",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  rows.handles[i] = handle!;

  if (i < table.numEdicts) {
    // a free edict, so unlinked; onCreate has zeroed its fields (id:
    // ED_ClearEdict)
    const e = prEdictNum(i);
    e.free = false;
    return e;
  }

  table.numEdicts = i + 1;
  if (client) {
    // chunks of CLIENT_EDICT_CHUNK, one past numEdicts as below
    edGrowEdicts(
      Math.ceil((table.numEdicts + 1) / CLIENT_EDICT_CHUNK) *
        CLIENT_EDICT_CHUNK,
    );
  } else {
    edGrowEdicts(table.numEdicts + 1); // keep prNextEdict of the last one valid
  }
  const e = prEdictNum(i);
  // Ironwail zeroes the whole edict here (id: ED_ClearEdict): past
  // sv.numEdicts there may be an edict a load left from the map
  e.reset();

  return e;
}

/**
 * Marks the edict as free
 * @see WinQuake/pr_edict.c ED_Free
 */
export function edFree(ed: Edict): void {
  edictDeps.svUnlinkEdict(ed); // unlink from world bsp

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
  ed.tsThink = 0; // not in C: a TS entity's handlers
  ed.tsTouch = 0;
  ed.tsPhysics = 0;

  ed.freetime = qcvm.edictTable !== null ?
    prGlobalStruct().time :
    svServer().time;
  // the row keeps its fields, so a freed edict reads as in C
  edDestroySlot(ed);
}

/**
 * Not in the C, which scans the defs comparing strings: each of a VM's tables
 * is indexed by name once (qcvm.htFields and friends), the first def winning
 * as in the scan. Returns the index of defs, rebuilt if ht's is of another
 * table, as it is after a load.
 */
function edIndex(
  ht: PrIndex,
  defs: readonly { sName: number }[],
): Map<string, number> {
  if (ht.defs !== defs) {
    ht.map.clear();
    for (let i = 0; i < defs.length; i++) {
      const name = prGetString(defs[i].sName);
      if (!ht.map.has(name)) {
        ht.map.set(name, i);
      }
    }
    ht.defs = defs;
  }

  return ht.map;
}

/** @see WinQuake/pr_edict.c ED_FindField */
export function edFindField(name: string): DDef | null {
  const defs = qcvm.prFielddefs;
  const i = edIndex(qcvm.htFields, defs).get(name);
  return i !== undefined ? defs[i] : null;
}

/** @see WinQuake/pr_edict.c ED_FindGlobal */
export function edFindGlobal(name: string): DDef | null {
  const defs = qcvm.prGlobaldefs;
  const i = edIndex(qcvm.htGlobals, defs).get(name);
  return i !== undefined ? defs[i] : null;
}

/** Not in the C: the index of the function in pr_functions, or -1. */
export function edFindFunctionIndex(name: string): number {
  const i = edIndex(qcvm.htFunctions, qcvm.prFunctions).get(name);
  return i !== undefined ? i : -1;
}

/** @see WinQuake/pr_edict.c ED_FindFunction */
export function edFindFunction(name: string): DFunction | null {
  const i = edFindFunctionIndex(name);
  return i >= 0 ? qcvm.prFunctions[i] : null;
}

/**
 * Ironwail ED_FindFieldOffset: the offset of a field, -1 if the program has
 * none. It stands for GetEdictFieldValue(ed, name), whose eval_t * is the
 * edict's _fieldAccessor at this offset.
 * @see Ironwail Quake/pr_edict.c ED_FindFieldOffset
 */
export function edFindFieldOffset(name: string): number {
  const def = edFindField(name);
  return def !== null ? def.ofs : -1;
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

    for (let j = 0; j < typeSize[type]; j++) {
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

  // not in C: a TypeScript entity's handlers, by name
  if (ed.tsThink !== 0) {
    lines.push('"ts_think" "' + hdThinkName(ed.tsThink) + '"');
  }
  if (ed.tsTouch !== 0) {
    lines.push('"ts_touch" "' + hdTouchName(ed.tsTouch) + '"');
  }
  if (ed.tsPhysics !== 0) {
    lines.push('"ts_physics" "' + hdPhysicsName(ed.tsPhysics) + '"');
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
function edPrintEdictF(): void {
  const i = parseInt(cmdArgv(1)) || 0;
  if (i >= svServer().numEdicts) {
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
  conPrintf("%i entities\n", svServer().numEdicts);
  for (let i = 0; i < svServer().numEdicts; i++) {
    edPrintNum(i);
  }
}

/**
 * For debugging
 * @see WinQuake/pr_edict.c ED_Count
 */
function edCount(): void {
  let active = 0, models = 0, solid = 0, step = 0;

  for (let i = 0; i < svServer().numEdicts; i++) {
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

  conPrintf("num_edicts:%3i\n", svServer().numEdicts);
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

    if (type !== ev_string && type !== ev_float && type !== ev_entity) {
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

    // not in C: a TypeScript entity's handlers (edWrite); an unknown name
    // warns and leaves none
    if (
      keyname === "ts_think" || keyname === "ts_touch" ||
      keyname === "ts_physics"
    ) {
      const name = parser.token;
      const id = keyname === "ts_think" ?
        hdThinkByName(name) :
        keyname === "ts_touch" ?
        hdTouchByName(name) :
        hdPhysicsByName(name);
      if (id === 0) {
        conPrintf('Warning: no TypeScript %s "%s"\n', keyname, name);
      }
      if (keyname === "ts_think") ent.tsThink = id;
      else if (keyname === "ts_touch") ent.tsTouch = id;
      else ent.tsPhysics = id;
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
    edDestroySlot(ent); // without edFree's field writes, as in C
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
  prGlobalStruct().time = svServer().time;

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
    if (svServer().nomonsters && classname.startsWith("monster_")) {
      edFree(ent);
      inhibit++;
      continue;
    }

    // look for the spawn function, a spawnfunc_<classname> one first
    // (DP_SV_SPAWNFUNC_PREFIX, as Quakespasm-Spiked)
    let func = edFindFunctionIndex("spawnfunc_" + classname);
    if (func < 0) func = edFindFunctionIndex(classname);

    if (func < 0) {
      // not the world, which can't become anything else. A TypeScript
      // game's spawn function comes after QuakeC's, so QuakeC wins a shared
      // classname (docs/design/stage-7-entity-store.md, "Spawn").
      if (ent !== prEdictNum(0)) {
        if (hdSpawn(ent, classname)) continue;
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

/** Makes file the active VM's program, in place of any other */
function prInstallProgs(
  file: ProgsFile,
  named: NamedGlobals | null = null,
): void {
  const { header, strings } = file;
  const globals = new EdictFieldAccessor(file.globals, 0, header.numglobals);

  // the string table, with room after it for the pr_string_temp buffers
  const stringsData = new Uint8Array(
    header.numstrings + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH,
  );
  stringsData.set(strings);

  qcvm.progs = header;
  qcvm.prCrc = file.crc;
  prSetStringsData(stringsData);
  qcvm.prStringTempOfs = header.numstrings;
  prClearZoneStrings();
  prSetStatements(file.statements);
  qcvm.prFunctions = file.functions;
  qcvm.prGlobaldefs = file.globaldefs;
  qcvm.prFielddefs = file.fielddefs;
  qcvm.prGlobals = globals;
  qcvm.prGlobalsFloat = globals._floatView;
  qcvm.prGlobalsInt = globals._intView;
  // a program built for another header has GlobalVars' globals elsewhere
  qcvm.prGlobalStruct = new GlobalVars(
    named === null ? globals : new MappedFieldAccessor(
      named.globals,
      0,
      header.numglobals + GLOBALVARS_COUNT,
      named.map,
    ),
  );

  // pointers (pointer.ts) name an edict by its number shifted past the
  // bits of its byte size; threads and memalloc'd blocks belong to a program
  qcvm.prEdictShift = 32 - Math.clz32(header.entityfields * 4 - 1);
  qcvm.prThreads = [];
  prHeapClear();
}

/**
 * Loads the server's progs.dat into the active VM; a bad one is fatal. The
 * client's goes through prLoadClientProgs.
 * @see WinQuake/pr_edict.c PR_LoadProgs
 */
export function prLoadProgs(fileData: ArrayBuffer | null): void {
  // fileData is an ArrayBuffer of progs.dat
  if (fileData === null) {
    sysError("PR_LoadProgs: couldn't load progs.dat");
  }

  conDPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  // Not in C, which trusts the file: as PR_LoadClientProgs
  if (fileData.byteLength < DPROGRAMS_SIZE) {
    prHostError("progs.dat is not a progs file");
  }
  const header = prParseHeader(fileData);

  // Not in C, which takes only version 6: FTE's version 7 as well
  const versionError = prVersionError(header);
  if (versionError !== null) {
    prHostError("progs.dat " + versionError); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  if (header.crc !== prProfile.headerCrc) {
    prHostError(
      "progs.dat system vars have been modified, progdefs.h is out of date",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  const headerError = prHeaderError(header, fileData.byteLength);
  if (headerError !== null) {
    prHostError("progs.dat " + headerError); // not in C, which trusts it
  }

  const file = prParseProgs(fileData, header);
  if (typeof file === "string") {
    prHostError(file); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
  }
  prInstallProgs(file);

  // bind "= #0" builtins by name, and reset per-progs builtin state
  prProfile.initProgsBuiltins();

  // Ironwail PR_LoadProgs (QCEXTFIELD)
  prExtfields.alpha = edFindFieldOffset("alpha");
  prExtfields.scale = edFindFieldOffset("scale");
  prExtfields.traileffectnum = edFindFieldOffset("traileffectnum");
  prExtfields.emiteffectnum = edFindFieldOffset("emiteffectnum");
  prExtfields.gravity = edFindFieldOffset("gravity");
  prExtfields.items2 = edFindFieldOffset("items2");
  prExtfields.button3 = edFindFieldOffset("button3");
  prExtfields.button4 = edFindFieldOffset("button4");
  prExtfields.button5 = edFindFieldOffset("button5");
  prExtfields.button6 = edFindFieldOffset("button6");
  prExtfields.button7 = edFindFieldOffset("button7");
  prExtfields.button8 = edFindFieldOffset("button8");
  prExtfields.movement = edFindFieldOffset("movement");
  // the fields a pmove step reads: .customphysics keeps a player off it
  // (server/pmove_driver.ts svPmoveMovable), and #347 keeps jump held and
  // the ladder in .pmove_flags (Quakespasm-Spiked PF_both_pmove)
  prExtfields.customphysics = edFindFieldOffset("customphysics");
  prExtfields.pmove_flags = edFindFieldOffset("pmove_flags");
  prExtfields.nodrawtoclient = edFindFieldOffset("nodrawtoclient");
  prExtfields.drawonlytoclient = edFindFieldOffset("drawonlytoclient");
  prExtfields.viewmodelforclient = edFindFieldOffset("viewmodelforclient");
  prExtfields.exteriormodeltoclient = edFindFieldOffset(
    "exteriormodeltoclient",
  );
  prExtfields.customizeentityforclient = edFindFieldOffset(
    "customizeentityforclient",
  );
  prExtfields.SendEntity = edFindFieldOffset("SendEntity");
  prExtfields.SendFlags = edFindFieldOffset("SendFlags");
  prExtfields.pvsflags = edFindFieldOffset("pvsflags");

  // Quakespasm-Spiked PR_ClearProgs clears the whole qcvm_t: a new progs
  // rotates pushers only once it asks for DP_SV_ROTATINGBMODEL
  qcvm.rotatingBmodel = false;
  qcvm.warnedRotatingBmodel = false;
  // Quakespasm-Spiked PR_EnableExtensions: the rerelease's progs declares
  // ex_centerprint and not centerprint
  qcvm.qexProgs = edFindFunctionIndex("ex_centerprint") > 0 &&
    edFindFunctionIndex("centerprint") <= 0;
  qcvm.prEffectsMask = prFindSupportedEffects();
  // -1 is a rerelease progs: its quad and pent bits are translated instead
  qcvm.brokenEffects = qcvm.prEffectsMask === -1;
  qcvm.protocol = PROTOCOL_ICARO; // the server speaks only this (signon.ts)

  // Ironwail PR_EnableExtensions, for the server's progs
  prExtfuncs.SV_ParseClientCommand = 0;
  prExtfuncs.clientCommand = 0;
  prExtfuncs.EndFrame = 0;
  prExtfuncs.SV_ParseConnectionlessPacket = 0;
  // the player physics a progs replaces or skips pmove with
  // (server/qc_overrides.ts; SV_PlayerPhysics not at pr_no_playerphysics 1),
  // and id1's .pausetime, which a pmove step can't hold still
  // (docs/design/stage-5-pmove-protocol.md)
  // @see Quakespasm-Spiked Quake/progs.h QCEXTFUNCS_GAME SV_RunClientCommand
  // @see FTEQW engine/server/pr_cmds.c SV_PlayerPhysics
  prExtfuncs.SV_PlayerPhysics = pr_no_playerphysics.value !== 0 ?
    0 :
    Math.max(0, edFindFunctionIndex("SV_PlayerPhysics"));
  prExtfuncs.SV_RunClientCommand = Math.max(
    0,
    edFindFunctionIndex("SV_RunClientCommand"),
  );
  prExtfuncs.pausetime = edFindFieldOffset("pausetime");
  if (pr_checkextension.value !== 0) {
    prFindParseClientCommand();
    // @see Quakespasm-Spiked Quake/progs.h QCEXTFUNCS_GAME EndFrame
    prExtfuncs.EndFrame = Math.max(0, edFindFunctionIndex("EndFrame"));
    // @see FTEQW engine/server/pr_cmds.c PR_GameCodePacket
    prExtfuncs.SV_ParseConnectionlessPacket = Math.max(
      0,
      edFindFunctionIndex("SV_ParseConnectionlessPacket"),
    );
    prEnableAutocvars();
  }
}

/**
 * The server progs' optional entry points (Ironwail's and QSS's extfuncs), as
 * function numbers, 0 without one; and the offset of the string
 * SV_ParseClientCommand's argument is passed in
 */
export const prExtfuncs = {
  SV_ParseClientCommand: 0,
  clientCommand: 0,
  EndFrame: 0,
  SV_ParseConnectionlessPacket: 0,
  SV_PlayerPhysics: 0,
  SV_RunClientCommand: 0,
  /** The .pausetime field's offset, -1 without one */
  pausetime: -1,
};

/** The longest clc_stringcmd, with its NUL (msgReadString) */
export const CLIENT_COMMAND_SIZE = 2048;

function prFindParseClientCommand(): void {
  const fnum = edFindFunctionIndex("SV_ParseClientCommand");
  if (fnum <= 0) return;

  prExtfuncs.SV_ParseClientCommand = fnum;
  // C passes the message reader's static buffer: here, one string of the
  // longest command's size, written again for each (a temp string would cut
  // it at STRINGTEMP_LENGTH)
  prExtfuncs.clientCommand = prAppendString(
    "\0".repeat(CLIENT_COMMAND_SIZE - 1),
  );
}

// autocvar_ globals -- Ironwail pr_edict.c

const AUTOCVAR_PREFIX = "autocvar_";

/** Gives the active VM's autocvar global def its cvar's value */
function prSetAutocvar(def: DDef, value: string): void {
  const globals = qcvm.prGlobals;
  if ((def.type & ~DEF_SAVEGLOBAL) === ev_string) {
    // Ironwail ED_RezoneString: the last value's string is freed, so that a
    // cvar that keeps changing doesn't grow the string table
    prUnzoneString(globals.getInt32(def.ofs));
    globals.setInt32(def.ofs, prZoneString(value));
  } else {
    edParseEpair(globals, def, value);
  }
}

/**
 * Ironwail PR_EnableExtensions' autocvars, for the active VM: each
 * "autocvar_name" global takes the value of the cvar name, which is created
 * from the global's value if there is none. A created cvar is never saved
 * (cvarCreate).
 */
export function prEnableAutocvars(): void {
  cvarSetAutocvarCallback(prAutoCvarChanged);

  const defs = qcvm.prGlobaldefs;
  for (let i = 0; i < qcvm.prGlobaldefs.length; i++) {
    const def = defs[i];
    const name = prGetString(def.sName);
    if (
      name.startsWith(AUTOCVAR_PREFIX) === false ||
      name.length === AUTOCVAR_PREFIX.length
    ) {
      continue;
    }

    const variable = cvarCreate(
      name.slice(AUTOCVAR_PREFIX.length),
      prUglyValueString(def.type, qcvm.prGlobals, def.ofs),
    );
    if (variable === null) continue; // a command's name

    prSetAutocvar(def, variable.string);
    variable.autocvar = true;
  }
}

/** Sets the active VM's global for the cvar, if it has one */
function prUpdateAutocvar(variable: Cvar): void {
  const def = edFindGlobal(AUTOCVAR_PREFIX + variable.name);
  if (def !== null) prSetAutocvar(def, variable.string);
}

/**
 * Ironwail PR_AutoCvarChanged: updates the global in both VMs. Either may be
 * active (a QuakeC cvar_set), and is active again afterwards.
 * @see Ironwail Quake/pr_edict.c PR_AutoCvarChanged
 */
function prAutoCvarChanged(variable: Cvar): void {
  const active = qcvm;
  if (active !== svQcvm) prSwitchQCVM(null);
  try {
    if (svQcvm.progs !== null) prUpdateAutocvar(variable);
    if (clQcvm.progs !== null) {
      prSwitchQCVM(clQcvm);
      try {
        prUpdateAutocvar(variable);
      } finally {
        prSwitchQCVM(null);
      }
    }
  } finally {
    if (active !== svQcvm) prSwitchQCVM(active);
  }
}

/** Ironwail PR_LoadProgs's messages for the header CRCs it knows */
function prUnsupportedCRC(crc: number): string {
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
 * sets the VM's builtins afterwards. Its limit is max_edicts, as
 * Quakespasm-Spiked's CL_LoadCSProgs. Deviation: the VM gets the world edict
 * only, and the rest as edAlloc takes them (QSS allocates max_edicts).
 */
export function prLoadClientProgs(
  fileData: ArrayBuffer | null,
  filename: string,
): boolean {
  prClearProgs(qcvm); // throws for the server's VM

  if (fileData === null) {
    return false;
  }

  conDPrintf("Programs occupy %iK.\n", (fileData.byteLength / 1024) | 0);

  if (fileData.byteLength < DPROGRAMS_SIZE) {
    conPrintf("%s is not a progs file\n", filename);
    return false;
  }

  const header = prParseHeader(fileData);
  const versionError = prVersionError(header);
  if (versionError !== null) {
    conPrintf("%s ABI set not supported (%s)\n", filename, versionError);
    return false;
  }
  const kind = prHeaderKind(header.crc, prProfile.headerCrc);
  if (kind === null) {
    conPrintf("%s%s\n", filename, prUnsupportedCRC(header.crc));
    return false;
  }
  const headerError = prHeaderError(
    header,
    fileData.byteLength,
    kind === "profile",
  );
  if (headerError !== null) {
    conPrintf("%s %s\n", filename, headerError);
    return false;
  }

  const file = prParseProgs(fileData, header);
  if (typeof file === "string") {
    conPrintf("%s: %s\n", filename, file);
    return false;
  }
  // FTE's and DarkPlaces' headers put the system fields and globals where
  // their program says; the engine's are found by name (layout.ts)
  let named: NamedGlobals | null = null;
  if (kind !== "profile") {
    file.header.entityfields = prRelocateFields(file);
    if (file.header.entityfields > 0x10000) {
      conPrintf("%s: too many entity fields\n", filename);
      return false;
    }
    const found = prNamedGlobals(file);
    if (typeof found === "string") {
      conPrintf("%s: %s\n", filename, found);
      return false;
    }
    named = found;
    file.globals = found.globals;
  }
  prInstallProgs(file, named);
  qcvm.prHeaderKind = kind;

  const table = prEdictTable();
  // as Quakespasm-Spiked's csqc, whose edicts are allocated at load: here
  // they are grown in chunks (edAlloc), so the table starts with the world.
  // The world has a buffer of its own until the program is accepted
  // (prAllocClientEdicts), so a rejected one allocates no block.
  prEdicts().push(new Edict(0, header.entityfields));
  table.numEdicts = 1;
  table.maxEdicts = edMaxEdicts();

  const ext = qcvm.extfields;
  ext.alpha = edFindFieldOffset("alpha");
  ext.scale = edFindFieldOffset("scale");
  ext.gravity = edFindFieldOffset("gravity");
  ext.colormod = edFindFieldOffset("colormod");
  ext.frame2 = edFindFieldOffset("frame2");
  ext.lerpfrac = edFindFieldOffset("lerpfrac");
  ext.frame1time = edFindFieldOffset("frame1time");
  ext.frame2time = edFindFieldOffset("frame2time");
  ext.frame3 = edFindFieldOffset("frame3");
  ext.frame4 = edFindFieldOffset("frame4");
  ext.lerpfrac3 = edFindFieldOffset("lerpfrac3");
  ext.lerpfrac4 = edFindFieldOffset("lerpfrac4");
  ext.frame3time = edFindFieldOffset("frame3time");
  ext.frame4time = edFindFieldOffset("frame4time");
  ext.renderflags = edFindFieldOffset("renderflags");
  ext.entnum = edFindFieldOffset("entnum");
  ext.drawmask = edFindFieldOffset("drawmask");
  ext.predraw = edFindFieldOffset("predraw");
  ext.customphysics = edFindFieldOffset("customphysics");
  ext.pmove_flags = edFindFieldOffset("pmove_flags");
  ext.tag_entity = edFindFieldOffset("tag_entity");
  ext.tag_index = edFindFieldOffset("tag_index");
  ext.skeletonindex = edFindFieldOffset("skeletonindex");
  ext.basebone = edFindFieldOffset("basebone");
  ext.baseframe = edFindFieldOffset("baseframe");
  ext.baseframe2 = edFindFieldOffset("baseframe2");
  ext.baseframe1time = edFindFieldOffset("baseframe1time");
  ext.baseframe2time = edFindFieldOffset("baseframe2time");
  ext.baselerpfrac = edFindFieldOffset("baselerpfrac");

  return true;
}

/**
 * Ironwail pr_edict.c
 * @see QuakeSpasm Quake/pr_edict.c PR_HasGlobal
 */
function prHasGlobal(name: string, value: number): boolean {
  const g = edFindGlobal(name);
  return g !== null && (g.type & ~DEF_SAVEGLOBAL) === ev_float &&
    qcvm.prGlobals.getFloat(g.ofs) === value;
}

/**
 * Ironwail's test for the 2021 rerelease's effect bits: a progs that doesn't
 * define them loses quad and pent (e.g. Arcane Dimensions uses bit 32 for its
 * explosions). Deviations: bit 64 stays, being `EF_BLUE` as in
 * Quakespasm-Spiked, and the rerelease's progs by Quakespasm-Spiked's test
 * (`qexProgs`) counts too, so its candle bit never glows blue.
 * @see Ironwail Quake/pr_edict.c PR_FindSupportedEffects
 * @see QuakeSpasm Quake/pr_edict.c PR_FindSupportedEffects
 */
export function prFindSupportedEffects(): number {
  const isqex = qcvm.qexProgs ||
    prHasGlobal("EF_QUADLIGHT", EF_QEX_QUADLIGHT) &&
      (prHasGlobal("EF_PENTLIGHT", EF_QEX_PENTALIGHT) ||
        prHasGlobal("EF_PENTALIGHT", EF_QEX_PENTALIGHT));
  return isqex ? -1 : -1 & ~(EF_QEX_QUADLIGHT | EF_QEX_PENTALIGHT);
}

/** @see WinQuake/pr_exec.c PR_Profile_f */
function prProfileF(): void {
  let num = 0;

  do {
    let max = 0;
    let best: DFunction | null = null;

    for (let i = 0; i < qcvm.prFunctions.length; i++) {
      const f = qcvm.prFunctions[i];
      if (f.profile > max) {
        max = f.profile;
        best = f;
      }
    }

    if (best != null) {
      if (num < 10) {
        conPrintf("%7i %s\n", best.profile, prGetString(best.sName));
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
 * @see WinQuake/pr_edict.c PR_Init
 */
export function prInit(progs: ProgsProfile): void {
  prProfile.headerCrc = progs.headerCrc;
  prProfile.initProgsBuiltins = progs.initProgsBuiltins;

  // Web-only: with the server in a Worker they print its edicts, there
  cmdAddCommand("edict", edictDeps.localServerCommand(edPrintEdictF));
  cmdAddCommand("edicts", edictDeps.localServerCommand(edPrintEdicts));
  cmdAddCommand("edictcount", edictDeps.localServerCommand(edCount));
  cmdAddCommand("profile", edictDeps.localServerCommand(prProfileF));

  cvarRegisterVariable(nomonsters);
  cvarRegisterVariable(max_edicts); //johnfitz
  cvarRegisterVariable(gamecfg);
  cvarRegisterVariable(scratch1);
  cvarRegisterVariable(scratch2);
  cvarRegisterVariable(scratch3);
  cvarRegisterVariable(scratch4);
  cvarRegisterVariable(savedgamecfg);
  cvarRegisterVariable(saved1);
  cvarRegisterVariable(saved2);
  cvarRegisterVariable(saved3);
  cvarRegisterVariable(saved4);
  // Ironwail registers it in SV_Init; it lives in builtins/core.ts, shared by
  // both VMs
  if (progs.checkextensionCvar !== null) {
    cvarRegisterVariable(progs.checkextensionCvar);
  }
  // FTEQW registers it with the other progs cvars (pr_bgcmd.c
  // PF_Common_RegisterCvars)
  cvarRegisterVariable(pr_brokenfloatconvert);
  // FTEQW's, with the server's progs cvars (pr_cmds.c PR_Init)
  cvarRegisterVariable(pr_no_playerphysics);

  progs.initBuiltins();
}

/**
 * Gives an accepted client program's table its block of maxEdicts rows
 * (prAllocEdicts), before any of its code runs. The world's fields so far
 * are copied to its row. prLoadClientProgs doesn't, as the client tries
 * csprogs.dat and progs.dat (csqc/program.ts clLoadCSProgsFrom) and refuses
 * most: a refused one would have allocated the whole block.
 */
export function prAllocClientEdicts(): void {
  const table = prEdictTable();
  const world = prEdicts()[0];
  const edicts = prAllocEdicts(1, world._entityfields, table.maxEdicts);
  edicts[0]._intView.set(world._intView);
  table.edicts = edicts;
}

/** Miski's smallest world (its MIN_WORLD_CAPACITY) */
const MIN_BLOCK_ROWS = 8;

/**
 * A table's edicts: a Miski world and word block of `capacity` rows, as C's
 * sv.edicts is one allocation of max_edicts, and the first `count` records,
 * whose fields view their rows. edGrowEdicts adds the later records. The
 * first `reserved` slots, the world and on the server the clients, are live
 * from the start; create never issues them, and edAlloc takes the rest.
 * @see docs/design/stage-7-entity-store.md
 */
export function prAllocEdicts(
  count: number,
  entityfields: number,
  capacity: number = count,
  reserved = 1,
): EdictRows {
  const slots = Math.max(capacity, count, MIN_BLOCK_ROWS);
  const live = Math.min(reserved, slots);
  const world = new World({
    capacity: slots,
    components: [new Component({ name: "edict" })],
    reservedSlots: live,
    slotPolicy: "lowest-free",
  });
  world.initSync();
  world.entities.setReuseVeto(edReuseVeto);
  // a block row is at least one word; an edict's own views are entityfields
  const block = createWordBlock(world, { words: Math.max(entityfields, 1) });
  const handles = new Uint32Array(slots).fill(0xFFFFFFFF);
  const edicts = Object.assign([] as Edict[], {
    world,
    block,
    ints: block.ints,
    floats: block.floats,
    words: block.words,
    handles,
  });
  for (let i = 0; i < count; i++) {
    edicts.push(new Edict(i, entityfields, block));
  }
  for (let i = 0; i < live; i++) {
    edicts.handles[i] = world.entities.createAt(asSlotIndex(i));
  }

  return edicts;
}
