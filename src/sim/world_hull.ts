// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/world.c
// world queries: hulls for boxes and entities, and point and line tests in a hull

import { comHostError } from "../net/sizebuf.ts";
import { conDPrintf } from "../console/print.ts";
import {
  type Vec3Read,
  type Vec3Write,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "./mathlib.ts";
import type { World } from "./world_state.ts";
import { SOLID_BSP, SOLID_BSPTRIGGER, SOLID_PORTAL } from "./limits.ts";
import {
  hullForBox,
  type HullHooks,
  hullInitBox,
  hullPointContents,
  hullRecursiveCheck,
} from "./hull.ts";
import type { Edict } from "../vm/edict_mem.ts";
import { Hull } from "./model/types_brush.ts";
import { type Model } from "./model/types.ts";
import { Trace } from "./trace.ts";

// HULL BOXES

/**
 * @see WinQuake/world.c SV_InitBoxHull
 */
export function svInitBoxHull(): void {
  hullInitBox();
}

/** @see WinQuake/world.c SV_HullForBox */
export function svHullForBox(mins: Vec3Read, maxs: Vec3Read): Hull {
  return hullForBox(mins, maxs);
}

// svHullForEntity
//
// Returns a hull that can be used for testing or clipping an object of mins/maxs
// size.
// Offset is filled in to contain the adjustment that must be added to the
// testing object's origin to get a point to use with the returned hull.

// Scratch vectors for svHullForEntity (Golden Rule #4). svHullForBox
// copies the bounds into boxTree, so reusing them across calls is safe.
const hullSize = new Float32Array(3);
const hullHullmins = new Float32Array(3);
const hullHullmaxs = new Float32Array(3);

/** @see WinQuake/world.c SV_HullForEntity */
export function svHullForEntity(
  world: World,
  ent: Edict,
  mins: Vec3Read,
  maxs: Vec3Read,
  offset: Vec3Write,
  origin: Vec3Read = ent.v.origin, // not in C: antilag.ts's rewound one
): Hull {
  let hull: Hull;

  // decide which clipping hull to use, based on the size
  // id's C calls Sys_Error for a SOLID_BSP that isn't MOVETYPE_PUSH or has no
  // brush model; QuakeSpasm and Ironwail Host_Error. Deviation, as
  // Quakespasm-Spiked SV_HullForEntity and FTEQW World_ClipMoveToEntity: any
  // movetype clips with the model's hulls, and a SOLID_BSP with no brush model
  // clips as its box, so one QuakeC bug doesn't end a room.
  // (an index past the model list reads undefined)
  const solid = ent.v.solid;
  const model: Model | null | undefined =
    solid === SOLID_BSP || solid === SOLID_BSPTRIGGER ||
      solid === SOLID_PORTAL ?
      world.source.model(ent.v.modelindex | 0) :
      null;

  if (model !== null && model !== undefined && model.type === 0) { // mod_brush
    // explicit hulls in the BSP model
    const size = hullSize;
    vectorSubtract(maxs, mins, size);
    if (size[0] < 3) {
      hull = model.hulls[0];
    } else if (size[0] <= 32) {
      hull = model.hulls[1];
    } else {
      hull = model.hulls[2];
    }

    // calculate an offset value to center the origin
    vectorSubtract(hull.clipMins, mins, offset);
    vectorAdd(offset, origin, offset);
  } else {
    // create a temp hull from bounding box sizes
    const hullmins = hullHullmins;
    const hullmaxs = hullHullmaxs;
    vectorSubtract(ent.v.mins, maxs, hullmins);
    vectorSubtract(ent.v.maxs, mins, hullmaxs);
    hull = svHullForBox(hullmins, hullmaxs);

    vectorCopy(origin, offset);
  }

  return hull;
}

// POINT TESTING IN HULLS

// Deliberate deviation: the C's Sys_Error on a bad node number is a Host_Error,
// as it is a damaged or unusual map's fault (a headnode outside its hull).
// pmove's walk logs the node and goes on, and prints nothing

// the world's name for the message: set when the world is cleared, so the walk
// itself allocates nothing (the string is only built on the error path)
let svHullWorldName = "";

/** Names the server's world model in a bad-node error (svClearWorld sets it). */
export function svHullSetWorldName(name: string): void {
  svHullWorldName = name;
}

const svHullHooks: HullHooks = {
  badNode(where: string): void {
    comHostError(
      "SV_" + where + ": bad node number in " +
        (svHullWorldName === "" ? "the world model" : svHullWorldName),
    );
  },
  debug: conDPrintf,
};

/** @see WinQuake/world.c SV_HullPointContents */
export function svHullPointContents(
  hull: Hull,
  num: number,
  p: Vec3Read,
): number {
  return hullPointContents(hull, num, p, svHullHooks);
}

// LINE TESTING IN HULLS

/** @see WinQuake/world.c SV_RecursiveHullCheck */
export function svRecursiveHullCheck(
  hull: Hull,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: Trace,
): boolean {
  return hullRecursiveCheck(hull, num, p1f, p2f, p1, p2, trace, svHullHooks);
}
