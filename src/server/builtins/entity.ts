// Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c
// Entity setup builtins: moving, sizing and modelling an entity, spawning, removing and finding entities, and the precache builtins.

import { MAX_MODELS, MAX_SOUNDS } from "../../sim/limits.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { conDPrintf, conWarning } from "../../console/print.ts";
import { edAlloc, edFree } from "../../vm/edict.ts";
import { edCopyentity, prCheckpvs } from "../../vm/builtins/entities.ts";
import { edFindString } from "../../vm/edict_find.ts";
import {
  PRECACHE_MODEL,
  PRECACHE_SOUND,
  svLatePrecache,
  svLoadModel,
  svMarkBoundsPending,
  svSetModelBounds,
} from "../precache.ts";
import {
  prEdictNum,
  prEdicts,
  prEdictToProg,
  prGlobalEdict,
  prGlobalEdictNum,
  prReturnEdict,
} from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import {
  prGlobalString,
  prSetTempString,
  STRINGTEMP_LENGTH,
} from "../../vm/progs_strings.ts";
import { prPtrSetInt } from "../../vm/pointer.ts";
import { qFloatToInt } from "../../vm/qc_sprintf.ts";
import { prRunError } from "../../vm/exec.ts";
import { ss_loading } from "../../sim/edict_constants.ts";
import { svLinkEdict } from "../../sim/world.ts";
import { svs, svServer } from "../state.ts";
import { vectorCopy, vectorLength, vectorSubtract } from "../../sim/mathlib.ts";

/**
 * setorigin (entity, origin)
 * @see WinQuake/pr_cmds.c PF_setorigin
 */
export function pfSetorigin(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const org = prGlobalVector(OFS_PARM1);
  vectorCopy(org, e.v.origin);
  svLinkEdict(svServer().world, e, false);
}

/**
 * the size box is rotated by the current angle
 *
 * setsize (entity, minvector, maxvector)
 * @see WinQuake/pr_cmds.c PF_setsize
 */
export function pfSetsize(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const min = prGlobalVector(OFS_PARM1);
  const max = prGlobalVector(OFS_PARM2);

  for (let i = 0; i < 3; i++) {
    if (min[i] > max[i]) {
      prRunError("backwards mins/maxs");
    }
  }

  vectorCopy(min, e.v.mins);
  vectorCopy(max, e.v.maxs);
  vectorSubtract(max, min, e.v.size);
  svMarkBoundsPending(e, 0);

  svLinkEdict(svServer().world, e, false);
}

/**
 * setmodel(entity, model)
 * @see WinQuake/pr_cmds.c PF_setmodel
 */
export function pfSetmodel(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const m = prGlobalString(OFS_PARM1);

  // check to see if model was properly precached
  let i = 0;
  if (svServer().modelPrecache) {
    for (i = 0; i < svServer().modelPrecache.length; i++) {
      if (svServer().modelPrecache[i] == null) break;
      if (svServer().modelPrecache[i] === m) break;
    }

    if (
      i >= svServer().modelPrecache.length ||
      svServer().modelPrecache[i] == null
    ) {
      // Deviation: during play, a precache_model that overflowed (or one a
      // mod never made) leaves the entity with model 0 and a warning; while
      // the map loads it is still the error, to catch a missing precache.
      if (svServer().state !== ss_loading) {
        conWarning("PF_setmodel: no precache: " + m + "\n");
        e.v.model = 0;
        e.v.modelindex = 0;
        svSetModelBounds(e, null);
        svMarkBoundsPending(e, 0);
        svLinkEdict(svServer().world, e, false);
        return;
      }
      prRunError("no precache: " + m + "\n");
    }
  }

  e.v.model = prGlobalInt(OFS_PARM1);
  e.v.modelindex = i;

  // Set mins/maxs from model if available. Deviation from id, which copies
  // mod.mins/maxs for every type: "johnfitz -- correct physics cullboxes for
  // bmodels", a brush model's clip box. An alias model's box stays id's +/-16
  // unless sv_gameplayfix_setmodelrealbox is 1 (modSetmodelBox).
  // @see Quakespasm-Spiked Quake/pr_cmds.c PF_sv_setmodel
  const mod = svServer().models[i] ?? null;
  svSetModelBounds(e, mod);
  // a model still being fetched gives its box when it arrives, unless a
  // setsize has set one by then
  svMarkBoundsPending(e, mod === null ? i : 0);

  svLinkEdict(svServer().world, e, false);
}

/** @see WinQuake/pr_cmds.c PF_Spawn */
export function pfSpawn(): void {
  const ed = edAlloc();
  prReturnEdict(ed);
}

/** @see WinQuake/pr_cmds.c PF_Remove */
export function pfRemove(): void {
  const ed = prGlobalEdict(OFS_PARM0);
  // Not in C, which frees any edict: freeing the world clears its solid and
  // model, so svHullForEntity drops the world hull and all world collision,
  // and freeing a client's edict breaks that player. FTEQW's ED_CanFree
  // (engine/server/pr_cmds.c) refuses both; it prints the player warning even
  // without developer, here both are developer prints.
  if (ed.index <= svs.maxclients) {
    conDPrintf(
      ed.index === 0 ?
        "remove: cannot free the world entity\n" :
        "remove: cannot free player entities\n",
    );
    return;
  }
  edFree(ed);
}

// entity (entity start, .string field, string match) find = #5;
/** @see WinQuake/pr_cmds.c PF_Find */
export function pfFind(): void {
  const start = prGlobalEdictNum(OFS_PARM0);
  const f = prGlobalInt(OFS_PARM1);

  // The search string and each entity's field are compared in the string
  // table, not as JS strings: the search visits every entity on each call. An
  // empty string is a valid search that matches entities whose field is
  // empty or unset ( C tests char pointers here, which are never NULL ).
  const s = prGlobalInt(OFS_PARM2);

  const e = edFindString(start + 1, f, s);
  prReturnEdict(prEdicts()[e >= 0 ? e : 0]);
}

// Reused by the builtins, which QuakeC calls many times a frame. None of these
// builtins runs QuakeC while its scratch is live.
const findradiusEorg = new Float32Array(3);

// FTE's flag (world.h) for a non-solid entity that findradius_list finds
const FL_FINDABLE_NONSOLID = 1 << 14;
// entities and the ending world in one temporary string's buffer
const FIND_LIST_MAX = STRINGTEMP_LENGTH / 4 - 1;

/**
 * Returns a chain of entities that have origins within a spherical area
 *
 * findradius (origin, radius)
 * @see WinQuake/pr_cmds.c PF_findradius
 */
export function pfFindradius(): void {
  let chain = prEdicts()[0];

  const org = prGlobalVector(OFS_PARM0);
  const rad = prGlobalFloat(OFS_PARM1);

  const eorg = findradiusEorg;

  for (let i = 1; i < svServer().numEdicts; i++) {
    const ent = prEdictNum(i);
    if (ent.free) {
      continue;
    }
    if (ent.v.solid === 0) { // SOLID_NOT
      continue;
    }
    for (let j = 0; j < 3; j++) {
      eorg[j] = org[j] -
        (ent.v.origin[j] + (ent.v.mins[j] + ent.v.maxs[j]) * 0.5);
    }
    if (vectorLength(eorg) > rad) {
      continue;
    }

    ent.v.chain = prEdictToProg(chain);
    chain = ent;
  }

  prReturnEdict(chain);
}

/**
 * entity*(vector org, float rad, __out int foundcount, int sort) findradius_list:
 * the solid and FL_FINDABLE_NONSOLID entities within rad of org by their
 * boxes, as an array in a temporary string's buffer that the world ends. FTE
 * ignores sort too.
 *
 * Deviations from FTEQW: it looks at every edict, as findradius does, not the
 * linked ones; it measures the box from the offset to the origin, as FTE's
 * findradius does (its list bounds the point itself); and the list stops at
 * what one buffer holds, and lasts only until 256 more temporary strings reuse
 * that buffer (FTE's stays while the program refers to it).
 * @see FTEQW engine/common/pr_bgcmd.c PF_findradius_list
 */
export function pfFindradiusList(): void {
  const org = prGlobalVector(OFS_PARM0);
  const rad = prGlobalFloat(OFS_PARM1);
  const list = prSetTempString(""); // claims the next buffer
  let count = 0;

  for (let i = 1; i < svServer().numEdicts && count < FIND_LIST_MAX; i++) {
    const ent = prEdictNum(i);
    if (ent.free) continue;
    if (
      ent.v.solid === 0 && // SOLID_NOT
      (qFloatToInt(ent.v.flags) & FL_FINDABLE_NONSOLID) === 0
    ) continue;
    let d = 0;
    for (let j = 0; j < 3; j++) {
      const e = org[j] - ent.v.origin[j];
      const o = e - Math.max(ent.v.mins[j], Math.min(ent.v.maxs[j], e));
      d += o * o;
    }
    if (d > rad * rad) continue;
    prPtrSetInt(list + 4 * count++, prEdictToProg(ent));
  }

  prPtrSetInt(list + 4 * count, 0); // the world
  prSetGlobalInt(OFS_PARM2, count);
  prSetGlobalInt(OFS_RETURN, list);
}

/**
 * copyentity #400, linked
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_copyentity
 */
export function pfCopyentity(): void {
  const dst = edCopyentity();
  svLinkEdict(svServer().world, dst, false);
  prReturnEdict(dst);
}

/**
 * entity nextent(entity)
 * @see WinQuake/pr_cmds.c PF_nextent
 */
export function pfNextent(): void {
  let i = prGlobalEdictNum(OFS_PARM0);

  while (true) {
    i++;
    if (i === svServer().numEdicts) {
      prReturnEdict(prEdicts()[0]);
      return;
    }

    const ent = prEdictNum(i);
    if (!ent.free) {
      prReturnEdict(ent);
      return;
    }
  }
}

// pfAim
//
// Pick a vector for the player to shoot along
// vector aim(entity, missilespeed)

/** @see WinQuake/pr_cmds.c PR_CheckEmptyString */
function prCheckEmptyString(s: string | null): void {
  if (s == null || s.length === 0 || s.charCodeAt(0) <= 32) {
    prRunError("Bad string");
  }
}

/**
 * After loading, a precache adds its name and tells the clients
 * (svLatePrecache), as Quakespasm-Spiked's does; id's raises an error that
 * ends the map. A progs that hasn't asked for DP_SV_PRECACHEANYTIME is warned
 * once, as there.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_sv_precache_model
 */
function svWarnLatePrecache(what: string, name: string): void {
  if (qcvm.precacheAnyTime === true) return;
  conWarning(
    what + '("' + name +
      "\"): 'DP_SV_PRECACHEANYTIME' not checked, so precaches should only be done in spawn functions\n",
  );
  // once; Quakespasm-Spiked warns every time with developer on
  qcvm.precacheAnyTime = true;
}

/** @see WinQuake/pr_cmds.c PF_precache_file */
export function pfPrecacheFile(): void {
  // precache_file is only used to copy files with qcc, it does nothing
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
}

/** @see WinQuake/pr_cmds.c PF_precache_sound */
export function pfPrecacheSound(): void {
  const s = prGlobalString(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
  prCheckEmptyString(s);

  const sv = svServer();
  const late = sv.state !== ss_loading;
  if (sv.soundPrecache) {
    for (let i = 0; i < MAX_SOUNDS; i++) {
      if (sv.soundPrecache[i] == null) {
        if (late) {
          svWarnLatePrecache("PF_precache_sound", s);
          svLatePrecache(PRECACHE_SOUND, i, s);
        }
        sv.soundPrecache[i] = s;
        return;
      }

      if (sv.soundPrecache[i] === s) {
        return;
      }
    }

    // A full list ends the map as it loads, as id's does; a precache during
    // play is refused, as a sound that is not precached is
    if (late) {
      conWarning("PF_precache_sound: overflow, " + s + " not precached\n");
      return;
    }
    prRunError("PF_precache_sound: overflow");
  }
}

// Precaches the model, or finds it, and gives its index
function svPrecacheModel(s: string): number {
  const sv = svServer();
  const precache = sv.modelPrecache;
  if (precache === null || precache === undefined) return 0;
  const late = sv.state !== ss_loading;
  for (let i = 0; i < MAX_MODELS; i++) {
    if (precache[i] === null || precache[i] === undefined) {
      if (late) svWarnLatePrecache("PF_precache_model", s);
      precache[i] = s;
      // Quakespasm-Spiked: only the world (model 1) has to load
      svLoadModel(i, s, i === 1);
      if (late) svLatePrecache(PRECACHE_MODEL, i, s);
      return i;
    }
    if (precache[i] === s) return i;
  }
  // As for a sound: during play it is refused, with model 0, which has none
  if (late) {
    conWarning("PF_precache_model: overflow, " + s + " not precached\n");
    return 0;
  }
  prRunError("PF_precache_model: overflow");
}

/** @see WinQuake/pr_cmds.c PF_precache_model */
export function pfPrecacheModel(): void {
  const s = prGlobalString(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
  prCheckEmptyString(s);
  svPrecacheModel(s);
}

/**
 * float(string name, optional float queryonly) getmodelindex = #200:
 * precache_model, but returns the index; with queryonly it precaches nothing
 * and gives 0 for a model that isn't precached. A name that starts with a
 * space or a control character gives 0.
 * @see FTEQW engine/server/pr_cmds.c PF_getmodelindex
 */
export function pfGetmodelindex(): void {
  const s = prGlobalString(OFS_PARM0);
  const queryonly = qcvm.prArgc > 1 && prGlobalFloat(OFS_PARM1) !== 0;
  let index = 0;
  if (s.length > 0 && s.charCodeAt(0) > 32) {
    if (queryonly) {
      const precache = svServer().modelPrecache;
      if (precache !== null && precache !== undefined) {
        index = Math.max(0, precache.indexOf(s));
      }
    } else {
      index = svPrecacheModel(s);
    }
  }
  prSetGlobalFloat(OFS_RETURN, index);
}

/**
 * float(vector viewpos, entity viewee) checkpvs = #240
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkpvs
 */
export function pfCheckpvs(): void {
  prCheckpvs(svServer().worldmodel);
}
