// Origin: WinQuake/sv_phys.c; WinQuake/world.c
// What the server's physics calls into the world with: the test seam for
// world.ts's calls, SV_Impact and SV_PushEntity. Imports neither physics.ts nor
// push.ts, which both use it.

import { vectorAdd, vectorCopy } from "../sim/mathlib.ts";
import { SOLID_BSPTRIGGER, SOLID_NOT, SOLID_TRIGGER } from "../sim/limits.ts";
import { type Edict, prEdictToProg, prGlobalStruct } from "../vm/progs.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { sv } from "./state.ts";
import { MOVETYPE_FLYMISSILE } from "../sim/edict_constants.ts";
import {
  svLinkEdict as _svLinkEdict,
  svMoveInto as _svMoveInto,
  svPointContents as _svPointContents,
  svTestEntityPosition as _svTestEntityPosition,
} from "../sim/world.ts";
import {
  MOVE_MISSILE,
  MOVE_NOMONSTERS,
  MOVE_NORMAL,
  Trace,
} from "../sim/trace.ts";
import type { World } from "../sim/world_state.ts";
import type { Vec3Read } from "../sim/mathlib.ts";

// Cached buffer for svPushEntity (Golden Rule #4)
const _pushentityEnd = new Float32Array(3);

// Call targets tests stub to run the physics over hand-built edicts and hulls
// (SV_Phys_TestHooks). In C they are plain calls; production binds them once,
// to world.ts, here. They are private, so only
// svPhysTestHooks can rebind them; physics.ts, push.ts, monster_move.ts, client_think.ts and client_move.ts call
// them through the functions below, which keep the C names and arity.
let svMoveIntoFn: typeof _svMoveInto = _svMoveInto;
let svLinkedictFn: typeof _svLinkEdict = _svLinkEdict;
let svPointcontentsFn: typeof _svPointContents = _svPointContents;
let svTestentitypositionFn: typeof _svTestEntityPosition =
  _svTestEntityPosition;

/**
 * world.c SV_Move into a trace the caller owns, through the test seam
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

/**
 * world.c SV_LinkEdict, through the test seam
 * @see WinQuake/world.c SV_LinkEdict
 */
export function svLinkEdict(
  world: World,
  ent: Edict,
  touchTriggers: boolean,
): void {
  return svLinkedictFn(world, ent, touchTriggers);
}

/**
 * world.c SV_PointContents, through the test seam
 * @see WinQuake/world.c SV_PointContents
 */
export function svPointContents(world: World, p: Vec3Read): number {
  return svPointcontentsFn(world, p);
}

/**
 * world.c SV_TestEntityPosition, through the test seam
 * @see WinQuake/world.c SV_TestEntityPosition
 */
export function svTestEntityPosition(world: World, ent: Edict): Edict | null {
  return svTestentitypositionFn(world, ent);
}

/** The call targets svPhysTestHooks can replace */
interface SvPhysHooks {
  svMoveInto?: typeof _svMoveInto;
  svLinkEdict?: typeof _svLinkEdict;
  svPointContents?: typeof _svPointContents;
  svTestEntityPosition?: typeof _svTestEntityPosition;
}

/**
 * Test-only: replaces the named call targets above (the ones tests stub) and
 * returns the ones it replaced, for the test to pass back in its finally.
 * Production code never calls it.
 */
export function svPhysTestHooks(hooks: SvPhysHooks): SvPhysHooks {
  const prev: SvPhysHooks = {};
  if (hooks.svMoveInto !== undefined) {
    prev.svMoveInto = svMoveIntoFn;
    svMoveIntoFn = hooks.svMoveInto;
  }
  if (hooks.svLinkEdict !== undefined) {
    prev.svLinkEdict = svLinkedictFn;
    svLinkedictFn = hooks.svLinkEdict;
  }
  if (hooks.svPointContents !== undefined) {
    prev.svPointContents = svPointcontentsFn;
    svPointcontentsFn = hooks.svPointContents;
  }
  if (hooks.svTestEntityPosition !== undefined) {
    prev.svTestEntityPosition = svTestentitypositionFn;
    svTestentitypositionFn = hooks.svTestEntityPosition;
  }
  return prev;
}

/**
 * Two entities have touched, so run their touch functions
 * @see WinQuake/sv_phys.c SV_Impact
 */
export function svImpact(e1: Edict, e2: Edict): void {
  const globals = prGlobalStruct();
  const oldSelf = globals.self;
  const oldOther = globals.other;

  globals.time = sv.time;
  if (e1.v.touch !== 0 && e1.v.solid !== SOLID_NOT) {
    globals.self = prEdictToProg(e1);
    globals.other = prEdictToProg(e2);
    prExecuteProgram(e1.v.touch);
  }

  if (e2.v.touch !== 0 && e2.v.solid !== SOLID_NOT) {
    globals.self = prEdictToProg(e2);
    globals.other = prEdictToProg(e1);
    prExecuteProgram(e2.v.touch);
  }

  globals.self = oldSelf;
  globals.other = oldOther;
}

// Traces for SV_FlyMove and SV_PushEntity (C returns a trace_t by value). Both
// still read theirs after QuakeC has run, and a touch can move another edict,
// so traceDepth counts those calls and a nested move takes the next trace.
const moverTraces: Trace[] = [];
const pushTraces: Trace[] = [];
let traceDepth = 0;

/**
 * The trace SV_FlyMove and SV_WalkMove (physics.ts's SV_MOVER) move into: the
 * one for the current depth, reused.
 */
export function svMoverTrace(): Trace {
  return moverTraces[traceDepth] ??= new Trace();
}

/**
 * svImpact for a mover's hit: the touch functions run one level deeper, so a
 * move they start takes the next trace.
 */
export function svImpactNested(e1: Edict, e2: Edict): void {
  traceDepth++;
  try {
    svImpact(e1, e2);
  } finally {
    traceDepth--;
  }
}

/** Drops the traces' edicts for a new map (physics.ts svClearPhysicsScratch) */
export function svClearWorldScratch(): void {
  for (const trace of moverTraces) trace.ent = null;
  for (const trace of pushTraces) trace.ent = null;
}

/**
 * Does not change the entities velocity at all. The trace returned is reused:
 * read it before the next SV_PushEntity.
 * @see WinQuake/sv_phys.c SV_PushEntity
 */
export function svPushEntity(ent: Edict, push: Vec3Read): Trace {
  // Use cached buffer instead of allocating per-call
  const end = _pushentityEnd;

  vectorAdd(ent.v.origin, push, end);

  let type = MOVE_NORMAL;
  if (ent.v.movetype === MOVETYPE_FLYMISSILE) {
    type = MOVE_MISSILE;
  } else if (
    ent.v.solid === SOLID_TRIGGER || ent.v.solid === SOLID_BSPTRIGGER ||
    ent.v.solid === SOLID_NOT
  ) {
    // only clip against bmodels
    type = MOVE_NOMONSTERS;
  }
  const trace = svMoveInto(
    sv.world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    end,
    type,
    ent,
    pushTraces[traceDepth] ??= new Trace(),
  );

  vectorCopy(trace.endpos, ent.v.origin);
  traceDepth++;
  try {
    svLinkEdict(sv.world, ent, true);

    if (trace.ent) {
      svImpact(ent, trace.ent);
    }
  } finally {
    traceDepth--;
  }

  return trace;
}
