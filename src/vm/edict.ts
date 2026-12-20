/**
 * The entity dictionary: allocates and frees edicts and finds a program's
 * definitions by name. Edicts as text (maps and savegames) are edict_text.ts;
 * loading programs into the VMs is progs_init.ts.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/pr_edict.c
 *
 * @module
 */

import { Cvar } from "../console/cvar_registry.ts";
import { ENTALPHA_DEFAULT, MAX_EDICTS, MIN_EDICTS } from "../sim/limits.ts";
import { DDef, DFunction } from "./opcodes.ts";
import {
  edGrowEdicts,
  Edict,
  prEdictNum,
  prEdicts,
  prEdictTable,
} from "./edict_mem.ts";
import {
  type ExtFields,
  prGlobalStruct,
  prHostError,
  type PrIndex,
  qcvm,
  svQcvm,
  svServer,
  svServerStatic,
} from "./progs.ts";
import { prGetString } from "./progs_strings.ts";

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

// Cvars of this module, registered in prInit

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

/**
 * Sets everything to NULL. Ironwail also unlinks an edict still in use, as a
 * load clears the map's edicts (hostLoadgameF); id's callers only pass free
 * or new edicts, which aren't linked. Icaro has no free list to leave.
 * @see WinQuake/pr_edict.c ED_ClearEdict
 * @see Ironwail Quake/pr_edict.c ED_ClearEdict
 */
export function edClearEdict(e: Edict): void {
  if (e.free === false) edictDeps.svUnlinkEdict(e);
  e.clearFields();
  e.free = false;
}

/**
 * The server VM's extfields (progs.ts ExtFields), found by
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
  // and timed by the program's `time`; only the world is reserved there
  // (Quakespasm-Spiked qcvm_t.reserved_edicts)
  const table = prEdictTable();
  const edicts = prEdicts();
  const client = qcvm.edictTable !== null;
  const time = client ? prGlobalStruct().time : svServer().time;

  let i = client ? 1 : svServerStatic().maxclients + 1;
  for (; i < table.numEdicts; i++) {
    const e = edicts[i];
    // the first couple seconds of server time can involve a lot of
    // freeing and allocating, so relax the replacement policy
    if (e.free === true && (e.freetime < 2 || time - e.freetime > 0.5)) {
      edClearEdict(e);
      return e;
    }
  }

  // id compares with MAX_EDICTS; Ironwail with qcvm->max_edicts
  if (i >= table.maxEdicts) {
    prHostError(
      "ED_Alloc: no free edicts (max_edicts is " + table.maxEdicts + ")",
    ); // id: Sys_Error; Ironwail's Host_Error (deliberate deviation)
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
  ed.pushSeen = false; // a pusher's number reused isn't known as one
  ed.pushMoment = 0;

  ed.freetime = qcvm.edictTable !== null ?
    prGlobalStruct().time :
    svServer().time;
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
