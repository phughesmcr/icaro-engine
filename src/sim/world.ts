// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/world.c
// world query functions

// entities never clip against themselves, or their owner
//
// line of sight checks trace->crosscontent, but bullets don't

import { Link } from "./link.ts";
import { AREA_NODES, AreaNode, type World } from "./world_state.ts";
import type { Edict } from "../vm/edict_mem.ts";
import type { Vec3Read } from "./mathlib.ts";
import { Trace } from "./trace.ts";
import {
  clipTouchTrace,
  svMoveClip,
  svMoveIntoImpl,
  svTestEntityPositionImpl,
  testPositionTrace,
} from "./world_clip.ts";
import {
  svCreateAreaNode,
  svLinkEdictImpl,
  touchHullTrace,
} from "./world_link.ts";
import { contentsTrace, svPointContentsImpl } from "./world_contents.ts";
import { svHullSetWorldName, svInitBoxHull } from "./world_hull.ts";

/** @see WinQuake/world.c SV_ClearWorld */
export function svClearWorld(world: World): void {
  svInitBoxHull();

  // Not in C, whose traces are on the stack: the module's scratch traces
  // would keep the last map's edicts, and with them its whole field block.
  // Each move writes them before it reads them.
  touchHullTrace.ent = null;
  contentsTrace.ent = null;
  clipTouchTrace.ent = null;
  testPositionTrace.ent = null;
  svMoveClip.trace.ent = null;
  svMoveClip.passedict = null;

  for (let i = 0; i < AREA_NODES; i++) {
    world.areanodes[i] = new AreaNode();
  }

  world.numAreanodes = 0;
  // a new list, as the area nodes are: the last map's portals stay linked
  // into the old one, and unlinking them must not touch this one
  world.portalEdicts = new Link();

  const worldmodel = world.source.worldmodel;
  svHullSetWorldName(worldmodel ? worldmodel.name : "");
  if (worldmodel && worldmodel.mins && worldmodel.maxs) {
    svCreateAreaNode(world, 0, worldmodel.mins, worldmodel.maxs);
  } else {
    // fallback: create with large bounds
    const mins = new Float32Array([-4096, -4096, -4096]);
    const maxs = new Float32Array([4096, 4096, 4096]);
    svCreateAreaNode(world, 0, mins, maxs);
  }
}

// Test seam: the four calls other modules make into the world, through
// variables svWorldTestHooks can rebind so a test can run the physics over
// scripted traces, contacts and links. Production never rebinds them. Calls
// inside this file use the functions above directly.
let svLinkEdictFn = svLinkEdictImpl;
let svPointContentsFn = svPointContentsImpl;
let svTestEntityPositionFn = svTestEntityPositionImpl;
let svMoveIntoFn = svMoveIntoImpl;

/**
 * Links an entity into the world's areas and leaves, and touches the triggers
 * it now overlaps when `touchTriggers` is set
 * @see WinQuake/world.c SV_LinkEdict
 */
export function svLinkEdict(
  world: World,
  ent: Edict,
  touchTriggers: boolean,
): void {
  return svLinkEdictFn(world, ent, touchTriggers);
}

/**
 * The contents of the world at a point
 * @see WinQuake/world.c SV_PointContents
 */
export function svPointContents(world: World, p: Vec3Read): number {
  return svPointContentsFn(world, p);
}

/**
 * The entity that has `ent` stuck, or null
 * @see WinQuake/world.c SV_TestEntityPosition
 */
export function svTestEntityPosition(world: World, ent: Edict): Edict | null {
  return svTestEntityPositionFn(world, ent);
}

/**
 * SV_Move filling in a Trace the caller owns. The caller finishes with the
 * trace before its next svMoveInto and before anything that can run QuakeC,
 * and so can reuse one scratch Trace instead of allocating one per move.
 * @see WinQuake/world.c SV_Move
 */
export function svMoveInto(
  world: World,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
  trace: Trace,
): Trace {
  return svMoveIntoFn(world, start, mins, maxs, end, type, passedict, trace);
}

/** The call targets svWorldTestHooks can replace */
export interface SvWorldHooks {
  svMoveInto?: typeof svMoveIntoImpl;
  svLinkEdict?: typeof svLinkEdictImpl;
  svPointContents?: typeof svPointContentsImpl;
  svTestEntityPosition?: typeof svTestEntityPositionImpl;
}

/**
 * Test-only: replaces the named call targets above and returns the ones it
 * replaced, for the test to pass back in its finally. Production code never
 * calls it.
 */
export function svWorldTestHooks(hooks: SvWorldHooks): SvWorldHooks {
  const prev: SvWorldHooks = {};
  if (hooks.svMoveInto !== undefined) {
    prev.svMoveInto = svMoveIntoFn;
    svMoveIntoFn = hooks.svMoveInto;
  }
  if (hooks.svLinkEdict !== undefined) {
    prev.svLinkEdict = svLinkEdictFn;
    svLinkEdictFn = hooks.svLinkEdict;
  }
  if (hooks.svPointContents !== undefined) {
    prev.svPointContents = svPointContentsFn;
    svPointContentsFn = hooks.svPointContents;
  }
  if (hooks.svTestEntityPosition !== undefined) {
    prev.svTestEntityPosition = svTestEntityPositionFn;
    svTestEntityPositionFn = hooks.svTestEntityPosition;
  }
  return prev;
}
