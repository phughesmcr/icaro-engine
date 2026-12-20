// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/world.c
// world queries: clipping a move against the world and its entities (SV_Move)

import {
  vec3Origin,
  type Vec3Read,
  type Vec3Write,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "./mathlib.ts";
import { FL_MONSTER } from "./edict_constants.ts";
import { AreaNode, type World } from "./world_state.ts";
import {
  brushBlocks,
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_CORPSE,
  SOLID_NOT,
  SOLID_PORTAL,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "./limits.ts";
import { portalCSG } from "./portal.ts";
import type { Edict } from "../vm/edict_mem.ts";
import { MOVE_MISSILE, MOVE_NOMONSTERS, Trace } from "./trace.ts";
import {
  type AreaLink,
  EV_ABSMAX,
  EV_ABSMIN,
  EV_FLAGS,
  EV_OWNER,
  EV_SIZE,
  EV_SKIN,
  EV_SOLID,
  worldDeps,
} from "./world_deps.ts";
import { svHullForEntity, svRecursiveHullCheck } from "./world_hull.ts";

// MoveClip - internal structure for svMoveInto

/** MoveClip's vectors before svMoveInto first sets them */
const moveclipUnset: Vec3Read = new Float32Array(3);

/** @see WinQuake/world.c moveclip_t */
class MoveClip {
  declare boxmins: Float32Array;
  declare boxmaxs: Float32Array;
  declare mins: Vec3Read;
  declare maxs: Vec3Read;
  declare mins2: Float32Array;
  declare maxs2: Float32Array;
  declare start: Vec3Read;
  declare end: Vec3Read;
  declare trace: Trace;
  declare type: number;
  declare passedict: Edict | null;
  /** Not in C: edicts 1 to this, the players, are left to SV_ClipToLagged */
  declare skipclients: number;
  /** Not in C: the world being moved in, which svMoveInto sets */
  declare world: World;

  constructor() {
    this.boxmins = new Float32Array(3); // enclose the test object along entire move
    this.boxmaxs = new Float32Array(3);
    this.mins = moveclipUnset; // size of the moving object
    this.maxs = moveclipUnset;
    this.mins2 = new Float32Array(3); // size when clipping against monsters
    this.maxs2 = new Float32Array(3);
    this.start = moveclipUnset;
    this.end = moveclipUnset;
    this.trace = new Trace();
    this.type = 0;
    this.passedict = null;
    this.skipclients = 0;
  }
}

// read before svTestEntityPosition returns
export const testPositionTrace = new Trace();

/**
 * This could be a lot more efficient... Returns the entity that has `ent`
 * stuck (the world when a trace names none), as Ironwail does, not always the
 * world as id's: sv_gameplayfix_elevators needs to know the pusher.
 * Deviation: as Quakespasm-Spiked, a SOLID_NOT or SOLID_TRIGGER entity (an
 * item) is tested against brush entities only, as a SOLID_BSPTRIGGER is, so
 * that a player on the lift with it doesn't count as being stuck in them.
 * @see Ironwail Quake/world.c SV_TestEntityPosition
 * @see Quakespasm-Spiked Quake/world.c SV_TestEntityPosition
 */
export function svTestEntityPositionImpl(
  world: World,
  ent: Edict,
): Edict | null {
  const trace = svMoveIntoImpl(
    world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    ent.v.origin,
    ent.v.solid === SOLID_NOT || ent.v.solid === SOLID_TRIGGER ||
      ent.v.solid === SOLID_BSPTRIGGER ?
      MOVE_NOMONSTERS :
      0,
    ent,
    testPositionTrace,
  );

  if (trace.startsolid) {
    return trace.ent ?? world.source.edicts![0];
  }

  return null;
}

// svClipMoveToEntity
//
// Handles selection or creation of a clipping hull, and offseting (and
// eventually rotation) of the end points
//
// C returns the trace_t by value. Here the caller passes the trace to fill
// in, so no Trace is allocated per entity clipped (Golden Rule #4).
const clipOffset = new Float32Array(3);
const clipStartL = new Float32Array(3);
const clipEndL = new Float32Array(3);

/** @see WinQuake/world.c SV_ClipMoveToEntity */
export function svClipMoveToEntity(
  world: World,
  ent: Edict,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  trace: Trace,
  origin: Vec3Read = ent.v.origin, // not in C: antilag.ts's rewound one
): Trace {
  // fill in a default trace (C: memset to 0, then these)
  trace.allsolid = true;
  trace.startsolid = false;
  trace.inopen = false;
  trace.inwater = false;
  trace.fraction = 1;
  vectorCopy(end, trace.endpos);
  trace.plane.normal[0] = 0;
  trace.plane.normal[1] = 0;
  trace.plane.normal[2] = 0;
  trace.plane.dist = 0;
  trace.ent = null;

  // get the clipping hull. A portal's brushes are clipped by the trace's
  // origin only (FTE's World_ClipMoveToEntity); its box, as any box.
  const portal = ent.v.solid === SOLID_PORTAL;
  const point = portal && portalHasModel(world, ent);
  const pointMins = point ? vec3Origin : mins;
  const pointMaxs = point ? vec3Origin : maxs;
  const offset = clipOffset;
  const hull = svHullForEntity(
    world,
    ent,
    pointMins,
    pointMaxs,
    offset,
    origin,
  );

  const startL = clipStartL;
  const endL = clipEndL;
  vectorSubtract(start, offset, startL);
  vectorSubtract(end, offset, endL);

  // trace a line through the apropriate clipping hull
  svRecursiveHullCheck(hull, hull.firstclipnode, 0, 1, startL, endL, trace);

  // fix trace up by the offset
  if (trace.fraction !== 1) {
    vectorAdd(trace.endpos, offset, trace.endpos);
  }

  if (portal) {
    // portals never block a trace that starts in them, which would loop.
    // Deviation: allsolid is cleared too, as svClipToTouch would otherwise
    // keep it as being inside.
    trace.startsolid = false;
    trace.allsolid = false;
  }

  // did we clip the move?
  if (trace.fraction < 1 || trace.startsolid) {
    trace.ent = ent;
  }

  return trace;
}

/** Whether a SOLID_PORTAL clips with brushes, as svHullForEntity decides */
function portalHasModel(world: World, ent: Edict): boolean {
  const model = world.source.model(ent.v.modelindex | 0);
  return model !== null && model !== undefined && model.type === 0;
}

/**
 * svClipToLinks for the portals. With `cut`, each portal cuts its hole out of
 * the world's trace; without, each is clipped as an entity.
 *
 * Deviation: FTE clips each portal after every other entity, and cuts its
 * hole out of the trace so far, which lets a trace pass through a monster or
 * door standing in the hole. svMoveInto cuts the holes out of the world's
 * trace before any entity instead, and clips the portals after them all.
 * @see FTEQW engine/server/world.c World_ClipToLinks
 * @see FTEQW engine/server/world.c World_Move
 */
function svClipToPortals(world: World, clip: MoveClip, cut: boolean): void {
  const list = world.portalEdicts;
  const passedict = clip.passedict;
  const boxmins = clip.boxmins;
  const boxmaxs = clip.boxmaxs;
  let l: AreaLink = list.next;
  while (l !== list) {
    const next = l.next;
    const touch = l._owner;
    l = next;
    if (touch === undefined || touch === passedict) continue;
    const tf = touch._floatView;
    // made something else without relinking: skipped (svClipToLinks)
    if (tf[EV_SOLID] !== SOLID_PORTAL) continue;
    if (
      boxmins[0] > tf[EV_ABSMAX] ||
      boxmins[1] > tf[EV_ABSMAX + 1] ||
      boxmins[2] > tf[EV_ABSMAX + 2] ||
      boxmaxs[0] < tf[EV_ABSMIN] ||
      boxmaxs[1] < tf[EV_ABSMIN + 1] ||
      boxmaxs[2] < tf[EV_ABSMIN + 2]
    ) {
      continue;
    }
    if (passedict !== null && passedict._floatView[EV_SIZE] && !tf[EV_SIZE]) {
      continue; // points never interact
    }
    if (passedict !== null) {
      // don't clip against own missiles, or the owner (svClipToLinks)
      if (worldDeps.prProgToEdict(touch._intView[EV_OWNER]) === passedict) {
        continue;
      }
      const passOwner = passedict._intView[EV_OWNER];
      if (passOwner !== 0 && worldDeps.prProgToEdict(passOwner) === touch) {
        continue;
      }
    }

    if (!cut) {
      svClipToTouch(touch, clip, touch.v.origin);
      continue;
    }

    // don't let the world stop the trace inside the portal's hole
    if (
      portalCSG(
        touch.v.origin,
        touch.v.angles,
        touch.v.impulse,
        clip.mins,
        clip.maxs,
        clip.start,
        clip.end,
        clip.trace,
      )
    ) {
      clip.trace.ent = touch;
    } else if (
      clip.trace.fraction === 1 && !clip.trace.startsolid &&
      clip.trace.ent === world.source.edicts![0]
    ) {
      // Deviation: a trace the hole lets through hits nothing; FTE keeps
      // naming the world, and svPushEntity would call an impact with it
      clip.trace.ent = null;
    }
  }
}

// Scratch trace for svClipToLinks. svMoveInto never runs QuakeC, so it is not
// re-entered while this is in use.
export const clipTouchTrace = new Trace();

// C's struct assignment ( a = b ) for trace_t
function traceCopy(src: Trace, dst: Trace): void {
  dst.allsolid = src.allsolid;
  dst.startsolid = src.startsolid;
  dst.inopen = src.inopen;
  dst.inwater = src.inwater;
  dst.fraction = src.fraction;
  vectorCopy(src.endpos, dst.endpos);
  vectorCopy(src.plane.normal, dst.plane.normal);
  dst.plane.dist = src.plane.dist;
  dst.ent = src.ent;
}

/**
 * svClipToLinks' exact clip of one edict, at origin, and its keeping the
 * nearer trace. Not in C as a function: antilag.ts's rewound players are
 * clipped by it too (svClipToLagged).
 * @see WinQuake/world.c SV_ClipToLinks
 * @see DarkPlaces collision.c Collision_CombineTraces
 */
function svClipToTouch(
  touch: Edict,
  clip: MoveClip,
  origin: Vec3Read,
): void {
  const trace = clipTouchTrace;
  if ((touch._floatView[EV_FLAGS] | 0) & FL_MONSTER) {
    svClipMoveToEntity(
      clip.world,
      touch,
      clip.start,
      clip.mins2,
      clip.maxs2,
      clip.end,
      trace,
      origin,
    );
  } else {
    svClipMoveToEntity(
      clip.world,
      touch,
      clip.start,
      clip.mins,
      clip.maxs,
      clip.end,
      trace,
      origin,
    );
  }

  const inside = trace.allsolid || trace.startsolid;
  // Only a brush entity keeps the nearer hit (below). A box is replaced as in
  // id's: a rocket or nail fired point-blank starts inside the monster's
  // MOVE_MISSILE-expanded box, and the trace naming the monster is what makes
  // SV_Impact count a direct hit, even with a wall within that frame's move.
  const replaces = inside && (clip.trace.fraction === 1 ||
    touch._floatView[EV_SOLID] !== SOLID_BSP);
  if (trace.fraction < clip.trace.fraction || replaces) {
    trace.ent = touch;
    // C assigns the struct by value; copy out of the scratch trace
    const startsolid = clip.trace.startsolid;
    traceCopy(trace, clip.trace);
    if (startsolid) clip.trace.startsolid = true;
  } else if (inside) {
    // Deviation: id's replaces the trace with this one, whatever it has hit
    // already, so a corpse caught in a door forgot the floor and fell out of
    // the map. As DarkPlaces (collision.c Collision_CombineTraces), keep the
    // nearer hit, its ent and plane, and take only the flags.
    clip.trace.startsolid = true;
    if (trace.allsolid) clip.trace.allsolid = true;
  }
}

/**
 * Not in id's: as Quakespasm-Spiked and FTEQW, a corpse and a slidebox, or two
 * corpses, pass through each other, unless pr_checkextension is 0. Missiles
 * and brush movers still hit corpses.
 * @see Quakespasm-Spiked Quake/world.c SV_ClipToLinks
 * @see FTEQW engine/server/world.c World_ClipToLinks
 */
function svCorpsePasses(passedict: Edict, touchSolid: number): boolean {
  const solid = passedict._floatView[EV_SOLID];
  return ((touchSolid === SOLID_CORPSE &&
    (solid === SOLID_SLIDEBOX || solid === SOLID_CORPSE)) ||
    (touchSolid === SOLID_SLIDEBOX && solid === SOLID_CORPSE)) &&
    worldDeps.pr_checkextension.value !== 0;
}

/**
 * Mins and maxs enclose the entire area swept by the move
 * @see WinQuake/world.c SV_ClipToLinks
 */
function svClipToLinks(node: AreaNode, clip: MoveClip): void {
  // entvars are read straight from the edicts' typed arrays, as in
  // svAreaTriggerEdicts
  const passedict = clip.passedict;
  const pf = passedict ? passedict._floatView : null;
  const boxmins = clip.boxmins;
  const boxmaxs = clip.boxmaxs;

  // touch linked edicts
  let l: AreaLink = node.solidEdicts.next;
  while (l !== node.solidEdicts) {
    const next = l.next;
    const touch = l._owner; // EDICT_FROM_AREA(l)
    if (touch === undefined) {
      l = next;
      continue;
    }

    // Not in C: antilag.ts clips these players itself, where they were
    if (touch.index <= clip.skipclients && touch.index > 0) {
      l = next;
      continue;
    }

    const tf = touch._floatView;
    const solid = tf[EV_SOLID];

    if (solid === SOLID_NOT) {
      l = next;
      continue;
    }

    if (touch === passedict) {
      l = next;
      continue;
    }

    // id's C calls Sys_Error: QuakeC set solid to SOLID_TRIGGER on a linked
    // solid without relinking it. Deviation (FTEQW World_ClipToLinks): skip
    // it by its current solid, so one QuakeC bug doesn't end a room.
    if (solid === SOLID_TRIGGER || solid === SOLID_BSPTRIGGER) {
      l = next;
      continue;
    }

    if (clip.type === MOVE_NOMONSTERS && solid !== SOLID_BSP) {
      l = next;
      continue;
    }

    if (
      boxmins[0] > tf[EV_ABSMAX] ||
      boxmins[1] > tf[EV_ABSMAX + 1] ||
      boxmins[2] > tf[EV_ABSMAX + 2] ||
      boxmaxs[0] < tf[EV_ABSMIN] ||
      boxmaxs[1] < tf[EV_ABSMIN + 1] ||
      boxmaxs[2] < tf[EV_ABSMIN + 2]
    ) {
      l = next;
      continue;
    }

    if (passedict && pf![EV_SIZE] && !tf[EV_SIZE]) {
      l = next;
      continue; // points never interact
    }

    // a water, ladder or other contents volume is moved through
    if (tf[EV_SKIN] < 0 && !brushBlocks(tf[EV_SKIN])) {
      l = next;
      continue;
    }

    if (passedict && svCorpsePasses(passedict, solid)) {
      l = next;
      continue;
    }

    // might intersect, so do an exact clip
    if (clip.trace.allsolid) {
      return;
    }

    if (passedict) {
      // don't clip against own missiles. As id, no zero test: an owner of 0
      // is the world, so a trace that ignores the world passes every entity
      // with no owner. FTEQW (World_Move) hits them instead.
      if (worldDeps.prProgToEdict(touch._intView[EV_OWNER]) === passedict) {
        l = next;
        continue;
      }

      // don't clip against owner
      const passOwner = passedict._intView[EV_OWNER];
      if (passOwner !== 0 && worldDeps.prProgToEdict(passOwner) === touch) {
        l = next;
        continue;
      }
    }

    svClipToTouch(touch, clip, touch.v.origin);

    l = next;
  }

  // recurse down both sides
  if (node.axis === -1) {
    return;
  }

  if (boxmaxs[node.axis] > node.dist) {
    svClipToLinks(node.children[0]!, clip);
  }
  if (boxmins[node.axis] < node.dist) {
    svClipToLinks(node.children[1]!, clip);
  }
}

/** @see WinQuake/world.c SV_MoveBounds */
function svMoveBounds(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  boxmins: Vec3Write,
  boxmaxs: Vec3Write,
): void {
  for (let i = 0; i < 3; i++) {
    if (end[i] > start[i]) {
      boxmins[i] = start[i] + mins[i] - 1;
      boxmaxs[i] = end[i] + maxs[i] + 1;
    } else {
      boxmins[i] = end[i] + mins[i] - 1;
      boxmaxs[i] = start[i] + maxs[i] + 1;
    }
  }
}

// svMoveInto

// svMoveInto never runs QuakeC, so one moveclip_t serves every call
export const svMoveClip = new MoveClip();

export function svMoveIntoImpl(
  world: World,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
  trace: Trace,
): Trace {
  const clip = svMoveClip;

  // clip to world
  clip.world = world;
  clip.trace = svClipMoveToEntity(
    world,
    world.source.edicts![0],
    start,
    mins,
    maxs,
    end,
    trace,
  );

  clip.start = start;
  clip.end = end;
  clip.mins = mins;
  clip.maxs = maxs;
  clip.type = type;
  clip.passedict = passedict;

  if (type === MOVE_MISSILE) {
    for (let i = 0; i < 3; i++) {
      clip.mins2[i] = -15;
      clip.maxs2[i] = 15;
    }
  } else {
    vectorCopy(mins, clip.mins2);
    vectorCopy(maxs, clip.maxs2);
  }

  // create the bounding box of the entire move
  svMoveBounds(start, clip.mins2, clip.maxs2, end, clip.boxmins, clip.boxmaxs);

  // clip to entities, the portals' holes cut out of the world first
  const portals = world.portalEdicts.next !== world.portalEdicts;
  if (portals) svClipToPortals(world, clip, true);
  svClipToLinks(world.areanodes[0], clip);
  if (portals) svClipToPortals(world, clip, false);

  return clip.trace;
}

/**
 * Not in C: SV_MoveInto with players 1 to count clipped at origins[n - 1]
 * instead of where they are, for antilag.ts. The rest of the world and
 * the edicts are clipped as svMoveInto does.
 */
export function svMoveLaggedInto(
  world: World,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
  trace: Trace,
  origins: readonly Vec3Read[],
  count: number,
): Trace {
  const clip = svMoveClip;
  clip.skipclients = count;
  try {
    svMoveIntoImpl(world, start, mins, maxs, end, type, passedict, trace);
  } finally {
    clip.skipclients = 0;
  }
  svClipToLagged(clip, origins, count);
  return clip.trace;
}

/** svClipToLinks' tests for players 1 to count, at origins[n - 1] */
function svClipToLagged(
  clip: MoveClip,
  origins: readonly Vec3Read[],
  count: number,
): void {
  const passedict = clip.passedict;
  const boxmins = clip.boxmins;
  const boxmaxs = clip.boxmaxs;
  const edicts = clip.world.source.edicts!;
  for (let n = 1; n <= count; n++) {
    const touch = edicts[n];
    if (touch === undefined || touch.free) continue;
    // only what svClipToLinks would have found linked
    const area = touch.area;
    if (area.prev === null || area.prev === area) continue;
    const tf = touch._floatView;
    const solid = tf[EV_SOLID];
    if (
      solid === SOLID_NOT || solid === SOLID_TRIGGER ||
      solid === SOLID_BSPTRIGGER || !brushBlocks(tf[EV_SKIN])
    ) {
      continue;
    }
    if (touch === passedict) continue;
    if (clip.type === MOVE_NOMONSTERS && solid !== SOLID_BSP) continue;

    // its absmin and absmax at the origin, as svLinkEdict sets them
    const origin = origins[n - 1];
    const mins = touch.v.mins;
    const maxs = touch.v.maxs;
    let outside = false;
    for (let i = 0; i < 3; i++) {
      if (
        boxmins[i] > origin[i] + maxs[i] + 1 ||
        boxmaxs[i] < origin[i] + mins[i] - 1
      ) {
        outside = true;
        break;
      }
    }
    if (outside) continue;

    if (passedict && passedict._floatView[EV_SIZE] && !tf[EV_SIZE]) {
      continue; // points never interact
    }

    if (passedict && svCorpsePasses(passedict, solid)) continue;

    if (clip.trace.allsolid) {
      return;
    }

    if (passedict) {
      // as svClipToLinks
      if (worldDeps.prProgToEdict(touch._intView[EV_OWNER]) === passedict) {
        continue;
      }
      const passOwner = passedict._intView[EV_OWNER];
      if (passOwner !== 0 && worldDeps.prProgToEdict(passOwner) === touch) {
        continue;
      }
    }

    svClipToTouch(touch, clip, origin);
  }
}
