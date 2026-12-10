// Origin: WinQuake/sv_phys.c; QuakeSpasm Quake/sv_phys.c; Ironwail Quake/sv_phys.c; Quakespasm-Spiked Quake/sv_phys.c; FTEQW engine/server/sv_phys.c
// server physics

import { Sys_Error } from "../../platform/sys.ts";
import { CONTENTS_EMPTY, CONTENTS_WATER } from "../model/bspfile.ts";
import { conDPrintf, conPrintf, conWarning } from "../common/common.ts";
import { Cvar } from "../console/cvar.ts";
import { sv_gravity } from "../common/phys_cvars.ts";
import {
  angleVectors,
  crossProduct,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorScale,
  vectorSubtract,
} from "../common/mathlib.ts";
import {
  MAX_EDICTS,
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_NOT,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../common/engine_defs.ts";
import {
  EDICT_TO_PROG as _EDICT_TO_PROG,
  NEXT_EDICT,
  prGetString,
  PROG_TO_EDICT,
} from "../progs/progs.ts";
import type { GameModule } from "../game/game_module.ts";
import { pr_checkextension } from "../progs/pr_builtins.ts";
import {
  edFindFieldOffset,
  prExtfields,
  prExtfuncs,
} from "../progs/pr_edict.ts";
import { prExecuteProgram } from "../progs/pr_exec.ts";
import { qcvm } from "../progs/progs_state.ts";
import {
  FL_FLY,
  FL_ONGROUND,
  FL_SWIM,
  FL_WATERJUMP,
  MOVETYPE_ANGLECLIP,
  MOVETYPE_ANGLENOCLIP,
  MOVETYPE_BOUNCE,
  MOVETYPE_BOUNCEMISSILE,
  MOVETYPE_FLY,
  MOVETYPE_FLYMISSILE,
  MOVETYPE_FOLLOW,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_PUSH,
  MOVETYPE_STEP,
  MOVETYPE_TOSS,
  MOVETYPE_WALK,
  sv,
  svMoveType,
  svs,
} from "./server.ts";
import {
  inLadder,
  MOVE_MISSILE,
  MOVE_NOMONSTERS,
  MOVE_NORMAL,
  svClipMoveToEntity,
  svEntityContents,
  svLinkEdict as _svLinkEdict,
  svMove as _svMove,
  svPointContents as _svPointContents,
  svTestEntityPosition as _svTestEntityPosition,
  Trace,
} from "./world.ts";
import { svStartSound } from "./sv_send.ts";
import { host_timing } from "../host/host_state.ts";
import { prGlobalStruct } from "../progs/progs_state.ts";
import type { Edict } from "../progs/progs.ts";
import type { Vec3Read, Vec3Write } from "../common/mathlib.ts";

// pushmove objects do not obey gravity, and do not interact with each other or
// trigger fields, but block normal movement and push normal objects when they move.
//
// onground is set for toss objects when they come to a complete rest. it is set
// for steping or walking objects
//
// doors, plats, etc are SOLID_BSP, and MOVETYPE_PUSH
// bonus items are SOLID_TRIGGER touch, and MOVETYPE_TOSS
// corpses are SOLID_NOT and MOVETYPE_TOSS
// crates are SOLID_BBOX and MOVETYPE_TOSS
// walking monsters are SOLID_SLIDEBOX and MOVETYPE_STEP
// flying/floating monsters are SOLID_SLIDEBOX and MOVETYPE_FLY
//
// solid_edge items only clip against bsp models.

const STOP_EPSILON = 0.1;
const MAX_CLIP_PLANES = 5;
const STEPSIZE = 18;

// Cached buffers for svFlyMove to avoid per-call allocations (Golden Rule #4)
const _flymoveOriginalVelocity = new Float32Array(3);
const _flymovePrimalVelocity = new Float32Array(3);
const _flymoveNewVelocity = new Float32Array(3);
const _flymoveDir = new Float32Array(3);
const _flymoveEnd = new Float32Array(3);
const _flymovePlanes: Float32Array[] = [];
for (let i = 0; i < MAX_CLIP_PLANES; i++) {
  _flymovePlanes[i] = new Float32Array(3);
}

// Cached buffer for svPushEntity (Golden Rule #4)
const _pushentityEnd = new Float32Array(3);

// Cached buffers for svPushMove (Golden Rule #4)
const _pushmoveMins = new Float32Array(3);
const _pushmoveMaxs = new Float32Array(3);
const _pushmoveMove = new Float32Array(3);
const _pushmoveEntorig = new Float32Array(3);
const _pushmovePushorig = new Float32Array(3);
// moved_from grows on demand (_movedFrom) rather than holding MAX_EDICTS
// (32000) vectors from the start
const _pushmoveMovedEdict: (Edict | null)[] = new Array(MAX_EDICTS);
const _pushmoveMovedFrom: Float32Array[] = [];

// moved_from[ i ], allocated on first use
function _movedFrom(movedFrom: Float32Array[], i: number): Float32Array {
  while (movedFrom.length <= i) {
    movedFrom.push(new Float32Array(3));
  }
  return movedFrom[i];
}

// Cached buffers for svCheckStuck (Golden Rule #4)
const _checkstuckOrg = new Float32Array(3);

// Cached buffers for svCheckWater (Golden Rule #4)
const _checkwaterPoint = new Float32Array(3);
const _ladderAhead = new Float32Array(3);
const _inpusherTrace = new Trace();

// Cached buffers for svWallFriction (Golden Rule #4)
const _wallfrictionForward = new Float32Array(3);
const _wallfrictionRight = new Float32Array(3);
const _wallfrictionUp = new Float32Array(3);
const _wallfrictionInto = new Float32Array(3);
const _wallfrictionSide = new Float32Array(3);

// Cached buffers for svTryUnstick (Golden Rule #4)
const _tryunstickOldorg = new Float32Array(3);
const _tryunstickDir = new Float32Array(3);
const _tryunstickSteptrace = svAllocStepTrace();

// Cached buffers for svWalkMove (Golden Rule #4)
const _walkmoveUpmove = new Float32Array(3);
const _walkmoveDownmove = new Float32Array(3);
const _walkmoveOldorg = new Float32Array(3);
const _walkmoveOldvel = new Float32Array(3);
const _walkmoveNosteporg = new Float32Array(3);
const _walkmoveNostepvel = new Float32Array(3);
// C keeps steptrace on SV_WalkMove's stack and SV_FlyMove copies the trace into
// it by value, so a second svFlyMove that never hits a wall leaves the first
// move's trace in place. One persistent Trace does the same here.
const _walkmoveSteptrace = svAllocStepTrace();

// Same shape as world.ts Trace, written out from when this module could
// load before world.ts (an import cycle, now gone).
function svAllocStepTrace(): Trace {
  return {
    allsolid: false,
    startsolid: false,
    inopen: false,
    inwater: false,
    fraction: 1.0,
    endpos: new Float32Array(3),
    plane: { normal: new Float32Array(3), dist: 0 },
    ent: null,
  };
}

// Cached buffer for svPhysicsToss (Golden Rule #4)
const _tossMove = new Float32Array(3);
const _followAngles = new Float32Array(3);
const _followForward = new Float32Array(3);
const _followRight = new Float32Array(3);
const _followUp = new Float32Array(3);
const _followLocal = new Float32Array(3);

// Cached buffers for svPushRotate (Golden Rule #4)
const _pushrotateAmove = new Float32Array(3);
const _pushrotateA = new Float32Array(3);
const _pushrotatePushorig = new Float32Array(3);
const _pushrotateOrigin = new Float32Array(3);
const _pushrotateLinear = new Float32Array(3);
const _pushrotateEntorig = new Float32Array(3);
const _pushrotateMove = new Float32Array(3);
const _pushrotateOrg = new Float32Array(3);
const _pushrotateOrg2 = new Float32Array(3);
const _pushrotateForward = new Float32Array(3);
const _pushrotateRight = new Float32Array(3);
const _pushrotateUp = new Float32Array(3);
const _pushrotateMovedEdict: (Edict | null)[] = new Array(MAX_EDICTS);
const _pushrotateMovedFrom: Float32Array[] = [];

// cvars (proper Cvar instances, registered in sv_main.ts svInit)
export const sv_maxvelocity = new Cvar("sv_maxvelocity", "2000");
// sv_gravity is defined in ../phys_cvars.ts (the client reads it too)
export { sv_gravity };
export const sv_nostep = new Cvar("sv_nostep", "0");
export const sv_friction = new Cvar("sv_friction", "4", false, true);
export const sv_edgefriction = new Cvar("edgefriction", "2");
export const sv_stopspeed = new Cvar("sv_stopspeed", "100");
export const sv_maxspeed = new Cvar("sv_maxspeed", "320", false, true);
export const sv_accelerate = new Cvar("sv_accelerate", "10");
export const sv_idealpitchscale = new Cvar("sv_idealpitchscale", "0.8");
// Ironwail: when set, only the world and the clients run physics and sv.time
// stands still, freezing monsters, doors and projectiles. Default 0 (id)
export const sv_freezenonclients = new Cvar("sv_freezenonclients", "0");
/** @see Quakespasm-Spiked Quake/sv_phys.c sv_gameplayfix_spawnbeforethinks */
export const sv_gameplayfix_spawnbeforethinks = new Cvar(
  "sv_gameplayfix_spawnbeforethinks",
  "0",
);
/** @see Quakespasm-Spiked Quake/sv_phys.c sv_gameplayfix_bouncedownslopes */
export const sv_gameplayfix_bouncedownslopes = new Cvar(
  "sv_gameplayfix_bouncedownslopes",
  "0",
);
/**
 * The sound of a tossed entity entering or leaving water; empty for none. The
 * game gives the default (setPhysicsSoundDefaults).
 * @see Quakespasm-Spiked Quake/sv_phys.c sv_sound_watersplash
 */
export const sv_sound_watersplash = new Cvar("sv_sound_watersplash", "");
/**
 * The sound of a monster landing after a fall; empty for none.
 * @see Quakespasm-Spiked Quake/sv_phys.c sv_sound_land
 */
export const sv_sound_land = new Cvar("sv_sound_land", "");

/**
 * Gives sv_sound_watersplash and sv_sound_land the game's own samples, before
 * svInit registers them.
 */
export function setPhysicsSoundDefaults(game: GameModule | null): void {
  sv_sound_watersplash.string = game?.assets.splashSound ?? "";
  sv_sound_land.string = game?.assets.landSound ?? "";
}

// sv and svs belong to server.ts; re-exported here for the modules that import
// them from this one. host_frametime and sv_player are host_timing's and
// host_state's (host_state.ts).
export { sv, svs } from "./server.ts";

// Re-exported for the modules that import them from this one.
export { NEXT_EDICT, PROG_TO_EDICT } from "../progs/progs.ts";
export { prExecuteProgram } from "../progs/pr_exec.ts";
export { svStartSound } from "./sv_send.ts";

// Call targets tests stub to run the physics over hand-built edicts and hulls
// (SV_Phys_TestHooks). In C they are plain calls; production binds them once,
// to world.ts and the progs module, here. They are private, so only
// svPhysTestHooks can rebind them; sv_phys.ts, sv_move.ts and sv_user.ts call
// them through the functions below, which keep the C names and arity.
let svMoveFn: typeof _svMove = _svMove;
let svLinkedictFn: typeof _svLinkEdict = _svLinkEdict;
let svPointcontentsFn: typeof _svPointContents = _svPointContents;
let edictToProgFn: typeof _EDICT_TO_PROG = _EDICT_TO_PROG;
let svTestentitypositionFn: typeof _svTestEntityPosition =
  _svTestEntityPosition;

/**
 * world.c SV_Move, through the test seam
 * @see WinQuake/world.c SV_Move
 */
export function svMove(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
): Trace {
  return svMoveFn(start, mins, maxs, end, type, passedict);
}

/**
 * world.c SV_LinkEdict, through the test seam
 * @see WinQuake/world.c SV_LinkEdict
 */
export function svLinkEdict(ent: Edict, touchTriggers: boolean): void {
  return svLinkedictFn(ent, touchTriggers);
}

/**
 * world.c SV_PointContents, through the test seam
 * @see WinQuake/world.c SV_PointContents
 */
export function svPointContents(p: Vec3Read): number {
  return svPointcontentsFn(p);
}

/**
 * world.c SV_TestEntityPosition, through the test seam
 * @see WinQuake/world.c SV_TestEntityPosition
 */
export function svTestEntityPosition(ent: Edict): Edict | null {
  return svTestentitypositionFn(ent);
}

/** progs.h EDICT_TO_PROG, through the test seam */
export function EDICT_TO_PROG(e: Edict): number {
  return edictToProgFn(e);
}

/** The call targets svPhysTestHooks can replace */
export interface SvPhysHooks {
  svMove?: typeof _svMove;
  svLinkEdict?: typeof _svLinkEdict;
  svPointContents?: typeof _svPointContents;
  EDICT_TO_PROG?: typeof _EDICT_TO_PROG;
  svTestEntityPosition?: typeof _svTestEntityPosition;
}

/**
 * Test-only: replaces the named call targets above (the ones tests stub) and
 * returns the ones it replaced, for the test to pass back in its finally.
 * Production code never calls it.
 */
export function svPhysTestHooks(hooks: SvPhysHooks): SvPhysHooks {
  const prev: SvPhysHooks = {};
  if (hooks.svMove !== undefined) {
    prev.svMove = svMoveFn;
    svMoveFn = hooks.svMove;
  }
  if (hooks.svLinkEdict !== undefined) {
    prev.svLinkEdict = svLinkedictFn;
    svLinkedictFn = hooks.svLinkEdict;
  }
  if (hooks.svPointContents !== undefined) {
    prev.svPointContents = svPointcontentsFn;
    svPointcontentsFn = hooks.svPointContents;
  }
  if (hooks.EDICT_TO_PROG !== undefined) {
    prev.EDICT_TO_PROG = edictToProgFn;
    edictToProgFn = hooks.EDICT_TO_PROG;
  }
  if (hooks.svTestEntityPosition !== undefined) {
    prev.svTestEntityPosition = svTestentitypositionFn;
    svTestentitypositionFn = hooks.svTestEntityPosition;
  }
  return prev;
}

function IS_NAN(x: number): boolean {
  return isNaN(x);
}

/** @see WinQuake/sv_phys.c SV_CheckAllEnts */
export function svCheckAllEnts(): void {
  let check;

  // see if any solid entities are inside the final position
  check = NEXT_EDICT(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = NEXT_EDICT(check)) {
    if (check.free) {
      continue;
    }
    if (
      check.v.movetype === MOVETYPE_PUSH ||
      check.v.movetype === MOVETYPE_NONE ||
      check.v.movetype === MOVETYPE_FOLLOW ||
      check.v.movetype === MOVETYPE_NOCLIP
    ) {
      continue;
    }

    if (svTestEntityPosition(check)) {
      conPrintf("entity in invalid position\n");
    }
  }
}

/** @see WinQuake/sv_phys.c SV_CheckVelocity */
export function svCheckVelocity(ent: Edict): void {
  // bound velocity
  for (let i = 0; i < 3; i++) {
    if (IS_NAN(ent.v.velocity[i])) {
      conPrintf("Got a NaN velocity on %s\n", prGetString(ent.v.classname));
      ent.v.velocity[i] = 0;
    }

    if (IS_NAN(ent.v.origin[i])) {
      conPrintf("Got a NaN origin on %s\n", prGetString(ent.v.classname));
      ent.v.origin[i] = 0;
    }

    if (ent.v.velocity[i] > sv_maxvelocity.value) {
      ent.v.velocity[i] = sv_maxvelocity.value;
    } else if (ent.v.velocity[i] < -sv_maxvelocity.value) {
      ent.v.velocity[i] = -sv_maxvelocity.value;
    }
  }
}

/**
 * Runs thinking code if time. There is some play in the exact time the think
 * function will be called, because it is called before any movement is done
 * in a frame. Not used for pushmove objects, because they must be exact.
 * Returns false if the entity removed itself.
 * @see WinQuake/sv_phys.c SV_RunThink
 */
export function svRunThink(ent: Edict): boolean {
  let thinktime;

  thinktime = ent.v.nextthink;
  if (thinktime <= 0 || thinktime > sv.time + host_timing.host_frametime) {
    return true;
  }

  if (thinktime < sv.time) {
    thinktime = sv.time; // don't let things stay in the past.
  }
  // it is possible to start that way
  // by a trigger with a local time.

  // QuakeSpasm sv_phys.c SV_RunThink (johnfitz); both are floats there
  ent.oldthinktime = Math.fround(thinktime);
  ent.oldframe = ent.v.frame;

  ent.v.nextthink = 0;
  const globals = prGlobalStruct();
  globals.time = thinktime;
  globals.self = EDICT_TO_PROG(ent);
  globals.other = EDICT_TO_PROG(sv.edicts![0]);
  prExecuteProgram(ent.v.think);
  return !ent.free;
}

/**
 * Not in id's: an entity with a `.customphysics` function runs it in place of
 * its movetype's physics. True if it did.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics
 * @see FTEQW engine/server/sv_phys.c WPhys_RunEntity
 */
function svRunCustomPhysics(ent: Edict, field: number): boolean {
  if (field < 0) {
    return false;
  }
  const func = ent._fieldAccessor.getInt32(field);
  if (func === 0) {
    return false;
  }
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = EDICT_TO_PROG(ent);
  prExecuteProgram(func);
  return true;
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
  if (e1.v.touch && e1.v.solid !== SOLID_NOT) {
    globals.self = EDICT_TO_PROG(e1);
    globals.other = EDICT_TO_PROG(e2);
    prExecuteProgram(e1.v.touch);
  }

  if (e2.v.touch && e2.v.solid !== SOLID_NOT) {
    globals.self = EDICT_TO_PROG(e2);
    globals.other = EDICT_TO_PROG(e1);
    prExecuteProgram(e2.v.touch);
  }

  globals.self = oldSelf;
  globals.other = oldOther;
}

/**
 * Slide off of the impacting object
 * returns the blocked flags (1 = floor, 2 = step / wall)
 */
export function ClipVelocity(
  _in: Vec3Read,
  normal: Vec3Read,
  out: Vec3Write,
  overbounce: number,
): number {
  let blocked = 0;

  if (normal[2] > 0) {
    blocked |= 1; // floor
  }
  if (normal[2] === 0) {
    blocked |= 2; // step
  }

  const backoff = dotProduct(_in, normal) * overbounce;

  for (let i = 0; i < 3; i++) {
    const change = normal[i] * backoff;
    out[i] = _in[i] - change;
    if (out[i] > -STOP_EPSILON && out[i] < STOP_EPSILON) {
      out[i] = 0;
    }
  }

  return blocked;
}

/**
 * The basic solid body movement clip that slides along multiple planes
 * Returns the clipflags if the velocity was modified (hit something solid)
 * 1 = floor
 * 2 = wall / step
 * 4 = dead stop
 * If steptrace is not null, the trace of any vertical wall hit will be stored
 * @see WinQuake/sv_phys.c SV_FlyMove
 */
export function svFlyMove(
  ent: Edict,
  time: number,
  steptrace: Trace | null,
): number {
  const numbumps = 4;

  let blocked = 0;
  // Use cached buffers instead of allocating per-call
  const originalVelocity = _flymoveOriginalVelocity;
  const primalVelocity = _flymovePrimalVelocity;
  const newVelocity = _flymoveNewVelocity;
  const dir = _flymoveDir;
  const end = _flymoveEnd;
  const planes = _flymovePlanes;

  vectorCopy(ent.v.velocity, originalVelocity);
  vectorCopy(ent.v.velocity, primalVelocity);
  let numplanes = 0;

  let timeLeft = time;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    if (
      ent.v.velocity[0] === 0 && ent.v.velocity[1] === 0 &&
      ent.v.velocity[2] === 0
    ) {
      break;
    }

    for (let i = 0; i < 3; i++) {
      end[i] = ent.v.origin[i] + timeLeft * ent.v.velocity[i];
    }

    const trace = svMove(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
    );

    if (trace.allsolid) {
      // entity is trapped in another solid
      vectorCopy(vec3Origin, ent.v.velocity);
      return 3;
    }

    if (trace.fraction > 0) {
      // actually covered some distance
      vectorCopy(trace.endpos, ent.v.origin);
      vectorCopy(ent.v.velocity, originalVelocity);
      numplanes = 0;
    }

    if (trace.fraction === 1) {
      break; // moved the entire distance
    }

    if (trace.ent == null) {
      Sys_Error("SV_FlyMove: !trace.ent");
    }

    if (trace.plane.normal[2] > 0.7) {
      blocked |= 1; // floor
      if (trace.ent.v.solid === SOLID_BSP) {
        ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
        ent.v.groundentity = EDICT_TO_PROG(trace.ent);
      }
    }

    if (trace.plane.normal[2] === 0) {
      blocked |= 2; // step
      if (steptrace) {
        // save for player extrafriction (C: *steptrace = trace, a struct copy)
        steptrace.allsolid = trace.allsolid;
        steptrace.startsolid = trace.startsolid;
        steptrace.inopen = trace.inopen;
        steptrace.inwater = trace.inwater;
        steptrace.fraction = trace.fraction;
        vectorCopy(trace.endpos, steptrace.endpos);
        vectorCopy(trace.plane.normal, steptrace.plane.normal);
        steptrace.plane.dist = trace.plane.dist;
        steptrace.ent = trace.ent;
      }
    }

    // run the impact function
    svImpact(ent, trace.ent);
    if (ent.free) {
      break; // removed by the impact function
    }

    timeLeft -= timeLeft * trace.fraction;

    // cliped to another plane
    if (numplanes >= MAX_CLIP_PLANES) {
      // this shouldn't really happen
      vectorCopy(vec3Origin, ent.v.velocity);
      return 3;
    }

    vectorCopy(trace.plane.normal, planes[numplanes]);
    numplanes++;

    // modify original_velocity so it parallels all of the clip planes
    let i, j;
    for (i = 0; i < numplanes; i++) {
      ClipVelocity(originalVelocity, planes[i], newVelocity, 1);
      for (j = 0; j < numplanes; j++) {
        if (j !== i) {
          if (dotProduct(newVelocity, planes[j]) < 0) {
            break; // not ok
          }
        }
      }

      if (j === numplanes) {
        break;
      }
    }

    if (i !== numplanes) {
      // go along this plane
      vectorCopy(newVelocity, ent.v.velocity);
    } else {
      // go along the crease
      if (numplanes !== 2) {
        vectorCopy(vec3Origin, ent.v.velocity);
        return 7;
      }

      crossProduct(planes[0], planes[1], dir);
      const d = dotProduct(dir, ent.v.velocity);
      vectorScale(dir, d, ent.v.velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny occilations in sloping corners
    if (dotProduct(ent.v.velocity, primalVelocity) <= 0) {
      vectorCopy(vec3Origin, ent.v.velocity);
      return blocked;
    }
  }

  return blocked;
}

/** @see WinQuake/sv_phys.c SV_AddGravity */
export function svAddGravity(ent: Edict): void {
  let entGravity;

  if (prExtfields.gravity >= 0) {
    const gravity = ent._fieldAccessor.getFloat(prExtfields.gravity);
    entGravity = gravity !== 0 ? gravity : 1.0;
  } else {
    entGravity = 1.0;
  }

  ent.v.velocity[2] -= entGravity * sv_gravity.value *
    host_timing.host_frametime;
}

// PUSHMOVE

/**
 * Does not change the entities velocity at all
 * @see WinQuake/sv_phys.c SV_PushEntity
 */
export function svPushEntity(ent: Edict, push: Vec3Read): Trace {
  // Use cached buffer instead of allocating per-call
  const end = _pushentityEnd;

  vectorAdd(ent.v.origin, push, end);

  let trace;
  if (ent.v.movetype === MOVETYPE_FLYMISSILE) {
    trace = svMove(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_MISSILE,
      ent,
    );
  } else if (
    ent.v.solid === SOLID_TRIGGER || ent.v.solid === SOLID_BSPTRIGGER ||
    ent.v.solid === SOLID_NOT
  ) {
    // only clip against bmodels
    trace = svMove(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NOMONSTERS,
      ent,
    );
  } else {
    trace = svMove(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
    );
  }

  vectorCopy(trace.endpos, ent.v.origin);
  svLinkEdict(ent, true);

  if (trace.ent) {
    svImpact(ent, trace.ent);
  }

  return trace;
}

/**
 * Turns a brush entity by its avelocity, carrying what rides it or is in the
 * way: id's QUAKE2 code, which ignores velocity. Not in it: as
 * Quakespasm-Spiked and FTEQW, the pusher also travels by its velocity.
 * @see WinQuake/sv_phys.c SV_PushRotate
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMoveAngles
 */
export function svPushRotate(pusher: Edict, movetime: number): void {
  // Use cached buffers instead of allocating per-call
  const amove = _pushrotateAmove;
  const a = _pushrotateA;
  const pushorig = _pushrotatePushorig;
  const entorig = _pushrotateEntorig;
  const move = _pushrotateMove;
  const org = _pushrotateOrg;
  const org2 = _pushrotateOrg2;
  const forward = _pushrotateForward;
  const right = _pushrotateRight;
  const up = _pushrotateUp;
  const movedEdict = _pushrotateMovedEdict;
  const movedFrom = _pushrotateMovedFrom;
  // Clear moved_edict array for reuse (only the slots an edict can fill)
  for (let i = 0; i < sv.numEdicts; i++) {
    movedEdict[i] = null;
  }

  // If no angular velocity, just advance time
  if (
    pusher.v.avelocity[0] === 0 && pusher.v.avelocity[1] === 0 &&
    pusher.v.avelocity[2] === 0
  ) {
    pusher.v.ltime += movetime;
    return;
  }

  // Calculate angular movement
  for (let i = 0; i < 3; i++) {
    amove[i] = pusher.v.avelocity[i] * movetime;
  }

  // Build rotation matrix (negate for proper coordinate transform)
  vectorSubtract(vec3Origin, amove, a);
  angleVectors(a, forward, right, up);

  vectorCopy(pusher.v.angles, pushorig);
  const origin = _pushrotateOrigin;
  const linear = _pushrotateLinear;
  vectorCopy(pusher.v.origin, origin);
  for (let i = 0; i < 3; i++) {
    linear[i] = pusher.v.velocity[i] * movetime;
  }

  // Move the pusher to its final position
  vectorAdd(pusher.v.origin, linear, pusher.v.origin);
  vectorAdd(pusher.v.angles, amove, pusher.v.angles);
  pusher.v.ltime += movetime;
  svLinkEdict(pusher, false);

  // See if any solid entities are inside the final position
  let numMoved = 0;
  let check = NEXT_EDICT(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = NEXT_EDICT(check)) {
    if (check.free) {
      continue;
    }
    if (
      check.v.movetype === MOVETYPE_PUSH ||
      check.v.movetype === MOVETYPE_NONE ||
      check.v.movetype === MOVETYPE_FOLLOW ||
      check.v.movetype === MOVETYPE_NOCLIP
    ) {
      continue;
    }

    // If the entity is standing on the pusher, it will definitely be moved
    if (
      !(((check.v.flags | 0) & FL_ONGROUND) &&
        PROG_TO_EDICT(check.v.groundentity) === pusher)
    ) {
      if (
        check.v.absmin[0] >= pusher.v.absmax[0] ||
        check.v.absmin[1] >= pusher.v.absmax[1] ||
        check.v.absmin[2] >= pusher.v.absmax[2] ||
        check.v.absmax[0] <= pusher.v.absmin[0] ||
        check.v.absmax[1] <= pusher.v.absmin[1] ||
        check.v.absmax[2] <= pusher.v.absmin[2]
      ) {
        continue;
      }

      // See if the ent's bbox is inside the pusher's final position
      if (!insidePusher(pusher, check)) {
        continue;
      }
    }

    // Remove the onground flag for non-players
    if (check.v.movetype !== MOVETYPE_WALK) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    vectorCopy(check.v.origin, entorig);
    vectorCopy(check.v.origin, _movedFrom(movedFrom, numMoved));
    movedEdict[numMoved] = check;
    numMoved++;

    // Calculate destination position by rotating around pusher origin, then
    // add the pusher's own travel
    vectorSubtract(check.v.origin, origin, org);
    org2[0] = dotProduct(org, forward);
    org2[1] = -dotProduct(org, right);
    org2[2] = dotProduct(org, up);
    vectorSubtract(org2, org, move);
    vectorAdd(move, linear, move);

    // Try moving the contacted entity. C forces the pusher back to
    // SOLID_BSP afterwards; restore its own solid instead, as in
    // SV_PushMove (Ironwail has no SV_PushRotate; same fix here).
    const solidBackup = pusher.v.solid;
    if (
      solidBackup === SOLID_BSP ||
      solidBackup === SOLID_BBOX ||
      solidBackup === SOLID_SLIDEBOX
    ) {
      pusher.v.solid = SOLID_NOT;
      svPushEntity(check, move);
      pusher.v.solid = solidBackup;
    }

    // a contents volume (water) cannot crush or block: the entity enters it
    if (pusher.v.skin < 0) {
      vectorAdd(check.v.angles, amove, check.v.angles);
      continue;
    }

    // If it is still inside the pusher, block
    const block = svTestEntityPosition(check);
    if (block) {
      // Fail the move
      if (check.v.mins[0] === check.v.maxs[0]) {
        continue;
      }
      if (
        check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER ||
        check.v.solid === SOLID_BSPTRIGGER
      ) {
        // Corpse
        check.v.mins[0] = check.v.mins[1] = 0;
        vectorCopy(check.v.mins, check.v.maxs);
        continue;
      }

      vectorCopy(entorig, check.v.origin);
      svLinkEdict(check, true);

      vectorCopy(pushorig, pusher.v.angles);
      vectorCopy(origin, pusher.v.origin);
      svLinkEdict(pusher, false);
      pusher.v.ltime -= movetime;

      // If the pusher has a "blocked" function, call it
      if (pusher.v.blocked) {
        const globals = prGlobalStruct();
        globals.self = EDICT_TO_PROG(pusher);
        globals.other = EDICT_TO_PROG(check);
        prExecuteProgram(pusher.v.blocked);
      }

      // Move back any entities we already moved
      for (let i = 0; i < numMoved; i++) {
        vectorCopy(movedFrom[i], movedEdict[i]!.v.origin);
        vectorSubtract(
          movedEdict[i]!.v.angles,
          amove,
          movedEdict[i]!.v.angles,
        );
        svLinkEdict(movedEdict[i]!, false);
      }
      return;
    } else {
      // Entity was successfully moved, add angular movement
      vectorAdd(check.v.angles, amove, check.v.angles);
    }
  }
}

/** @see WinQuake/sv_phys.c SV_PushMove */
export function svPushMove(pusher: Edict, movetime: number): void {
  // Use cached buffers to avoid per-call allocations (Golden Rule #4)
  const mins = _pushmoveMins;
  const maxs = _pushmoveMaxs;
  const move = _pushmoveMove;
  const entorig = _pushmoveEntorig;
  const pushorig = _pushmovePushorig;
  const movedEdict = _pushmoveMovedEdict;
  const movedFrom = _pushmoveMovedFrom;

  if (
    pusher.v.velocity[0] === 0 && pusher.v.velocity[1] === 0 &&
    pusher.v.velocity[2] === 0
  ) {
    pusher.v.ltime += movetime;
    return;
  }

  for (let i = 0; i < 3; i++) {
    move[i] = pusher.v.velocity[i] * movetime;
    mins[i] = pusher.v.absmin[i] + move[i];
    maxs[i] = pusher.v.absmax[i] + move[i];
  }

  vectorCopy(pusher.v.origin, pushorig);

  // move the pusher to it's final position
  vectorAdd(pusher.v.origin, move, pusher.v.origin);
  pusher.v.ltime += movetime;
  svLinkEdict(pusher, false);

  // see if any solid entities are inside the final position
  let numMoved = 0;
  let check = NEXT_EDICT(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = NEXT_EDICT(check)) {
    if (check.free) {
      continue;
    }
    if (
      check.v.movetype === MOVETYPE_PUSH ||
      check.v.movetype === MOVETYPE_NONE ||
      check.v.movetype === MOVETYPE_FOLLOW ||
      check.v.movetype === MOVETYPE_NOCLIP
    ) {
      continue;
    }

    // if the entity is standing on the pusher, it will definately be moved
    if (
      !(((check.v.flags | 0) & FL_ONGROUND) &&
        PROG_TO_EDICT(check.v.groundentity) === pusher)
    ) {
      if (
        check.v.absmin[0] >= maxs[0] ||
        check.v.absmin[1] >= maxs[1] ||
        check.v.absmin[2] >= maxs[2] ||
        check.v.absmax[0] <= mins[0] ||
        check.v.absmax[1] <= mins[1] ||
        check.v.absmax[2] <= mins[2]
      ) {
        continue;
      }

      // see if the ent's bbox is inside the pusher's final position
      if (!insidePusher(pusher, check)) {
        continue;
      }
    }

    // remove the onground flag for non-players. Not in id's, which does so
    // for riders too: as QSS, unless pr_checkextension is 0, whatever already
    // stands on the pusher keeps it, so it doesn't fall again every frame.
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
    if (
      check.v.movetype !== MOVETYPE_WALK &&
      (pr_checkextension.value === 0 ||
        PROG_TO_EDICT(check.v.groundentity) !== pusher)
    ) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    vectorCopy(check.v.origin, entorig);
    vectorCopy(check.v.origin, _movedFrom(movedFrom, numMoved));
    movedEdict[numMoved] = check;
    numMoved++;

    // try moving the contacted entity
    // C forces the pusher back to SOLID_BSP afterwards, so a non-solid
    // pusher turns solid. Like Ironwail (quake-info-pool qfix
    // movetype_push), restore its own solid, and only a solid pusher
    // pushes.
    const solidBackup = pusher.v.solid;
    let block: Edict | null = null;
    if (
      solidBackup === SOLID_BSP ||
      solidBackup === SOLID_BBOX ||
      solidBackup === SOLID_SLIDEBOX
    ) {
      pusher.v.solid = SOLID_NOT;
      svPushEntity(check, move);
      // if it is still inside the pusher, block. A contents volume (water) is
      // tested while not solid, so only something else can block it
      if (pusher.v.skin < 0) {
        block = svTestEntityPosition(check);
        pusher.v.solid = solidBackup;
      } else {
        pusher.v.solid = solidBackup;
        block = svTestEntityPosition(check);
      }
    } else {
      block = svTestEntityPosition(check);
    }
    if (block) {
      // fail the move
      if (check.v.mins[0] === check.v.maxs[0]) {
        continue;
      }
      if (
        check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER ||
        check.v.solid === SOLID_BSPTRIGGER
      ) {
        // corpse
        check.v.mins[0] = check.v.mins[1] = 0;
        vectorCopy(check.v.mins, check.v.maxs);
        continue;
      }

      vectorCopy(entorig, check.v.origin);
      svLinkEdict(check, true);

      vectorCopy(pushorig, pusher.v.origin);
      svLinkEdict(pusher, false);
      pusher.v.ltime -= movetime;

      // if the pusher has a "blocked" function, call it
      // otherwise, just stay in place until the obstacle is gone
      if (pusher.v.blocked) {
        const globals = prGlobalStruct();
        globals.self = EDICT_TO_PROG(pusher);
        globals.other = EDICT_TO_PROG(check);
        prExecuteProgram(pusher.v.blocked);
      }

      // move back any entities we already moved
      for (let i = 0; i < numMoved; i++) {
        vectorCopy(movedFrom[i], movedEdict[i]!.v.origin);
        svLinkEdict(movedEdict[i]!, false);
      }

      return;
    }
  }
}

/** @see WinQuake/sv_phys.c SV_Physics_Pusher */
export function svPhysicsPusher(ent: Edict): void {
  const oldltime = ent.v.ltime;

  const thinktime = ent.v.nextthink;
  let movetime: number;
  if (thinktime < ent.v.ltime + host_timing.host_frametime) {
    movetime = thinktime - ent.v.ltime;
    if (movetime < 0) {
      movetime = 0;
    }
  } else {
    movetime = host_timing.host_frametime;
  }

  if (movetime) {
    // Deviation from id, whose rotation is #ifdef QUAKE2 (avelocity ignored):
    // as Quakespasm-Spiked, a pusher rotates only for a progs that has asked
    // checkextension for DP_SV_ROTATINGBMODEL. Otherwise its avelocity is
    // ignored, with one warning per progs, so the 2021 re-release's progs
    // (which never ask) don't rotate, as in Ironwail.
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
    let rotate = false;
    if (
      ent.v.avelocity[0] !== 0 || ent.v.avelocity[1] !== 0 ||
      ent.v.avelocity[2] !== 0
    ) {
      if (qcvm.rotatingBmodel === true) {
        rotate = true;
      } else if (qcvm.warnedRotatingBmodel === false) {
        conWarning(
          'MOVETYPE_PUSH("%s") has avelocity, but DP_SV_ROTATINGBMODEL is not enabled\n',
          prGetString(ent.v.classname),
        );
        qcvm.warnedRotatingBmodel = true;
      }
    }
    if (rotate) {
      svPushRotate(ent, movetime);
    } else {
      svPushMove(ent, movetime); // advances ent.v.ltime if not blocked
    }
  }

  if (thinktime > oldltime && thinktime <= ent.v.ltime) {
    ent.v.nextthink = 0;
    const globals = prGlobalStruct();
    globals.time = sv.time;
    globals.self = EDICT_TO_PROG(ent);
    globals.other = EDICT_TO_PROG(sv.edicts![0]);
    prExecuteProgram(ent.v.think);
    if (ent.free) {
      return;
    }
  }
}

// CLIENT MOVEMENT

/**
 * This is a big hack to try and fix the rare case of getting stuck in the world
 * clipping hull.
 * @see WinQuake/sv_phys.c SV_CheckStuck
 */
export function svCheckStuck(ent: Edict): void {
  const org = _checkstuckOrg;

  if (!svTestEntityPosition(ent)) {
    vectorCopy(ent.v.origin, ent.v.oldorigin);
    return;
  }

  vectorCopy(ent.v.origin, org);
  vectorCopy(ent.v.oldorigin, ent.v.origin);
  if (!svTestEntityPosition(ent)) {
    conDPrintf("Unstuck.\n");
    svLinkEdict(ent, true);
    return;
  }

  for (let z = 0; z < 18; z++) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        ent.v.origin[0] = org[0] + i;
        ent.v.origin[1] = org[1] + j;
        ent.v.origin[2] = org[2] + z;
        if (!svTestEntityPosition(ent)) {
          conDPrintf("Unstuck.\n");
          svLinkEdict(ent, true);
          return;
        }
      }
    }
  }

  vectorCopy(org, ent.v.origin);
  conDPrintf("player is stuck.\n");
}

/**
 * The contents at `p`, in the world or in an entity's contents volume.
 * @see Quakespasm-Spiked Quake/world.c SV_PointContentsAllBsps
 */
function pointContentsAllBsps(p: Vec3Read): number {
  return svEntityContents(p) ?? svPointContents(p);
}

/**
 * Whether `ent` is in a ladder volume with something solid just ahead, so a
 * stray volume isn't a ladder.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_CheckWater
 */
function ladderAhead(ent: Edict): boolean {
  if (!inLadder(ent)) return false;

  const yaw = (Math.PI / 180) * ent.v.angles[1];
  const ahead = _ladderAhead;
  vectorCopy(ent.v.origin, ahead);
  ahead[0] += 24 * Math.cos(yaw);
  ahead[1] += 24 * Math.sin(yaw);
  return svMove(
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    ahead,
    MOVE_NORMAL,
    ent,
  ).fraction < 1;
}

/**
 * Whether `check` is inside `pusher`. A contents volume blocks nothing, so its
 * own brushes are tested.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
 */
function insidePusher(pusher: Edict, check: Edict): boolean {
  if (pusher.v.skin < 0) {
    return svClipMoveToEntity(
      pusher,
      check.v.origin,
      check.v.mins,
      check.v.maxs,
      check.v.origin,
      _inpusherTrace,
    ).startsolid;
  }
  return svTestEntityPosition(check) !== null;
}

/** @see WinQuake/sv_phys.c SV_CheckWater */
export function svCheckWater(ent: Edict): boolean {
  const point = _checkwaterPoint;

  point[0] = ent.v.origin[0];
  point[1] = ent.v.origin[1];
  point[2] = ent.v.origin[2] + ent.v.mins[2] + 1;

  const client = ent.index > 0 && ent.index <= svs.maxclients ?
    svs.clients[ent.index - 1] :
    undefined;
  if (client !== undefined) {
    client.onladder = ladderAhead(ent);
  }

  ent.v.waterlevel = 0;
  ent.v.watertype = CONTENTS_EMPTY;
  let cont = pointContentsAllBsps(point);
  if (cont <= CONTENTS_WATER) {
    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
    point[2] = ent.v.origin[2] + (ent.v.mins[2] + ent.v.maxs[2]) * 0.5;
    cont = pointContentsAllBsps(point);
    if (cont <= CONTENTS_WATER) {
      ent.v.waterlevel = 2;
      point[2] = ent.v.origin[2] + ent.v.view_ofs[2];
      cont = pointContentsAllBsps(point);
      if (cont <= CONTENTS_WATER) {
        ent.v.waterlevel = 3;
      }
    }
  }

  return ent.v.waterlevel > 1;
}

/** @see WinQuake/sv_phys.c SV_WallFriction */
function svWallFriction(ent: Edict, trace: Trace): void {
  const forward = _wallfrictionForward;
  const right = _wallfrictionRight;
  const up = _wallfrictionUp;
  const into = _wallfrictionInto;
  const side = _wallfrictionSide;

  angleVectors(ent.v.v_angle, forward, right, up);
  let d = dotProduct(trace.plane.normal, forward);

  d += 0.5;
  if (d >= 0) {
    return;
  }

  // cut the tangential velocity
  const i = dotProduct(trace.plane.normal, ent.v.velocity);
  vectorScale(trace.plane.normal, i, into);
  vectorSubtract(ent.v.velocity, into, side);

  ent.v.velocity[0] = side[0] * (1 + d);
  ent.v.velocity[1] = side[1] * (1 + d);
}

/**
 * Player has come to a dead stop, possibly due to the problem with limited
 * float precision at some angle joins in the BSP hull.
 *
 * Try fixing by pushing one pixel in each direction.
 *
 * This is a hack, but in the interest of good gameplay...
 * @see WinQuake/sv_phys.c SV_TryUnstick
 */
export function svTryUnstick(ent: Edict, oldvel: Vec3Read): number {
  const oldorg = _tryunstickOldorg;
  const dir = _tryunstickDir;
  const steptrace = _tryunstickSteptrace;

  vectorCopy(ent.v.origin, oldorg);
  vectorCopy(vec3Origin, dir);

  for (let i = 0; i < 8; i++) {
    // try pushing a little in an axial direction
    switch (i) {
      case 0:
        dir[0] = 2;
        dir[1] = 0;
        break;
      case 1:
        dir[0] = 0;
        dir[1] = 2;
        break;
      case 2:
        dir[0] = -2;
        dir[1] = 0;
        break;
      case 3:
        dir[0] = 0;
        dir[1] = -2;
        break;
      case 4:
        dir[0] = 2;
        dir[1] = 2;
        break;
      case 5:
        dir[0] = -2;
        dir[1] = 2;
        break;
      case 6:
        dir[0] = 2;
        dir[1] = -2;
        break;
      case 7:
        dir[0] = -2;
        dir[1] = -2;
        break;
    }

    svPushEntity(ent, dir);

    // retry the original move
    ent.v.velocity[0] = oldvel[0];
    ent.v.velocity[1] = oldvel[1];
    ent.v.velocity[2] = 0;
    const clip = svFlyMove(ent, 0.1, steptrace);

    if (
      Math.abs(oldorg[1] - ent.v.origin[1]) > 4 ||
      Math.abs(oldorg[0] - ent.v.origin[0]) > 4
    ) {
      return clip;
    }

    // go back to the original pos and try again
    vectorCopy(oldorg, ent.v.origin);
  }

  vectorCopy(vec3Origin, ent.v.velocity);
  return 7; // still not moving
}

/**
 * Only used by players
 * @see WinQuake/sv_phys.c SV_WalkMove
 */
export function svWalkMove(ent: Edict): void {
  const upmove = _walkmoveUpmove;
  const downmove = _walkmoveDownmove;
  const oldorg = _walkmoveOldorg;
  const oldvel = _walkmoveOldvel;
  const nosteporg = _walkmoveNosteporg;
  const nostepvel = _walkmoveNostepvel;
  const steptrace = _walkmoveSteptrace;

  // C leaves the stack struct uninitialised; a zero normal is the defined
  // stand-in and makes svWallFriction a no-op if no wall was ever hit.
  steptrace.plane.normal[0] = 0;
  steptrace.plane.normal[1] = 0;
  steptrace.plane.normal[2] = 0;

  // do a regular slide move unless it looks like you ran into a step
  const oldonground = (ent.v.flags | 0) & FL_ONGROUND;
  ent.v.flags = (ent.v.flags | 0) & ~FL_ONGROUND;

  vectorCopy(ent.v.origin, oldorg);
  vectorCopy(ent.v.velocity, oldvel);

  let clip = svFlyMove(ent, host_timing.host_frametime, steptrace);

  if (!(clip & 2)) {
    return; // move didn't block on a step
  }

  if (!oldonground && ent.v.waterlevel === 0) {
    return; // don't stair up while jumping
  }

  if (ent.v.movetype !== MOVETYPE_WALK) {
    return; // gibbed by a trigger
  }

  if (sv_nostep.value) {
    return;
  }

  // Deviation from id's WinQuake/sv_phys.c, which tests sv_player, the last
  // client SV_RunClients ran: as Quakespasm-Spiked, the walker's own flag.
  // One player's water jump no longer stops another's step-up.
  if ((ent.v.flags | 0) & FL_WATERJUMP) {
    return;
  }

  vectorCopy(ent.v.origin, nosteporg);
  vectorCopy(ent.v.velocity, nostepvel);

  // try moving up and forward to go up a step
  vectorCopy(oldorg, ent.v.origin); // back to start pos

  vectorCopy(vec3Origin, upmove);
  vectorCopy(vec3Origin, downmove);
  upmove[2] = STEPSIZE;
  downmove[2] = -STEPSIZE + oldvel[2] * host_timing.host_frametime;

  // move up
  svPushEntity(ent, upmove); // FIXME: don't link?

  // move forward
  ent.v.velocity[0] = oldvel[0];
  ent.v.velocity[1] = oldvel[1];
  ent.v.velocity[2] = 0;
  clip = svFlyMove(ent, host_timing.host_frametime, steptrace);

  // check for stuckness, possibly due to the limited precision of floats
  // in the clipping hulls
  if (clip) {
    if (
      Math.abs(oldorg[1] - ent.v.origin[1]) < 0.03125 &&
      Math.abs(oldorg[0] - ent.v.origin[0]) < 0.03125
    ) {
      // stepping up didn't make any progress
      clip = svTryUnstick(ent, oldvel);
    }
  }

  // extra friction based on view angle
  if (clip & 2) {
    svWallFriction(ent, steptrace);
  }

  // move down
  const downtrace = svPushEntity(ent, downmove); // FIXME: don't link?

  if (downtrace.plane.normal[2] > 0.7) {
    if (ent.v.solid === SOLID_BSP) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = EDICT_TO_PROG(downtrace.ent!);
    }
  } else {
    // if the push down didn't end up on good ground, use the move without
    // the step up. This happens near wall / slope combinations, and can
    // cause the player to hop up higher on a slope too steep to climb
    vectorCopy(nosteporg, ent.v.origin);
    vectorCopy(nostepvel, ent.v.velocity);
  }
}

/**
 * Player character actions
 * @see WinQuake/sv_phys.c SV_Physics_Client
 */
export function svPhysicsClient(ent: Edict, num: number): void {
  if (!svs.clients[num - 1].active) {
    return; // unconnected slot
  }
  // Not in id's: as QSS, no PlayerPreThink before PutClientInServer when
  // sv_gameplayfix_spawnbeforethinks is set
  if (
    svs.clients[num - 1].knowntoqc === false &&
    sv_gameplayfix_spawnbeforethinks.value !== 0
  ) {
    return;
  }

  // call standard client pre-think
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = EDICT_TO_PROG(ent);
  prExecuteProgram(globals.PlayerPreThink);

  // do a move
  svCheckVelocity(ent);

  // decide which move function to call
  const movetype = svRunCustomPhysics(ent, edFindFieldOffset("customphysics")) ?
    null :
    svMoveType(ent.v.movetype);
  switch (movetype) {
    case null:
      break;

    case MOVETYPE_NONE:
      if (!svRunThink(ent)) {
        return;
      }
      break;

    case MOVETYPE_WALK:
      if (!svRunThink(ent)) {
        return;
      }
      if (
        !svCheckWater(ent) && !((ent.v.flags | 0) & FL_WATERJUMP) &&
        svs.clients[num - 1].onladder !== true
      ) {
        svAddGravity(ent);
      }
      svCheckStuck(ent);
      svWalkMove(ent);
      break;

    // 11 (id's QUAKE2 BOUNCEMISSILE, the rerelease's gib) as Ironwail
    // @see Ironwail Quake/sv_phys.c SV_Physics_Client
    case MOVETYPE_TOSS:
    case MOVETYPE_BOUNCE:
    case MOVETYPE_BOUNCEMISSILE:
      svPhysicsToss(ent);
      break;

    case MOVETYPE_FLY:
      if (!svRunThink(ent)) {
        return;
      }
      svFlyMove(ent, host_timing.host_frametime, null);
      break;

    case MOVETYPE_NOCLIP:
      if (!svRunThink(ent)) {
        return;
      }
      vectorMA(
        ent.v.origin,
        host_timing.host_frametime,
        ent.v.velocity,
        ent.v.origin,
      );
      break;

    // C's default: every other movetype is a Sys_Error for a client.
    // Deviation: the player doesn't move this frame, but is still linked and
    // runs PlayerPostThink, so one QuakeC bug doesn't end a room (FTEQW
    // WPhys_RunEntity does this only for ANGLECLIP and values it lacks).
    case MOVETYPE_ANGLENOCLIP:
    case MOVETYPE_ANGLECLIP:
    case MOVETYPE_STEP:
    case MOVETYPE_PUSH:
    case MOVETYPE_FLYMISSILE:
    case MOVETYPE_FOLLOW:
    case -1:
      break;

    default: {
      const _exhaustive: never = movetype;
    }
  }

  // call standard player post-think
  svLinkEdict(ent, true);

  const wasunderwater = ent.v.waterlevel >= 3;

  globals.time = sv.time;
  globals.self = EDICT_TO_PROG(ent);
  prExecuteProgram(globals.PlayerPostThink);

  // Ironwail: a mod that raises waterlevel to 3 in PlayerPostThink (a liquid
  // made of a brush entity) gets the client's underwater warp and sound
  const forceunderwater = !wasunderwater && ent.v.waterlevel >= 3;
  if (forceunderwater !== ent.forcewater) {
    ent.forcewater = forceunderwater;
    ent.sendforcewater = true;
  }
}

/**
 * Non moving objects can only think
 * @see WinQuake/sv_phys.c SV_Physics_None
 */
export function svPhysicsNone(ent: Edict): void {
  // regular thinking
  svRunThink(ent);
}

/**
 * Entities that are "stuck" to another entity (`aiment`). Not in id's, whose
 * QUAKE2 code only adds `v_angle` as an offset: as Quakespasm-Spiked and
 * FTEQW (DarkPlaces' fields), `view_ofs` is the offset, `punchangle` the
 * aiment's angles when attached, by whose change the offset turns, and
 * `v_angle` the angles relative to the aiment's.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics_Follow
 * @see FTEQW engine/server/sv_phys.c WPhys_Physics_Follow
 * @see WinQuake/sv_phys.c SV_Physics_Follow
 */
export function svPhysicsFollow(ent: Edict): void {
  // regular thinking
  if (!svRunThink(ent)) {
    return;
  }

  const aiment = PROG_TO_EDICT(ent.v.aiment);
  const turned = aiment.v.angles;
  const attached = ent.v.punchangle;
  const offset = ent.v.view_ofs;
  if (
    turned[0] === attached[0] && turned[1] === attached[1] &&
    turned[2] === attached[2]
  ) {
    // quick case for no rotation
    vectorAdd(aiment.v.origin, offset, ent.v.origin);
  } else {
    const angles = _followAngles;
    const forward = _followForward;
    const right = _followRight;
    const up = _followUp;
    const local = _followLocal;
    angles[0] = -attached[0];
    angles[1] = attached[1];
    angles[2] = attached[2];
    angleVectors(angles, forward, right, up);
    for (let i = 0; i < 3; i++) {
      local[i] = offset[0] * forward[i] + offset[1] * right[i] +
        offset[2] * up[i];
    }
    angles[0] = -turned[0];
    angles[1] = turned[1];
    angles[2] = turned[2];
    angleVectors(angles, forward, right, up);
    ent.v.origin[0] = dotProduct(local, forward) + aiment.v.origin[0];
    ent.v.origin[1] = dotProduct(local, right) + aiment.v.origin[1];
    ent.v.origin[2] = dotProduct(local, up) + aiment.v.origin[2];
  }
  vectorAdd(turned, ent.v.v_angle, ent.v.angles);
  svLinkEdict(ent, true);
}

/**
 * A moving object that doesn't obey physics
 * @see WinQuake/sv_phys.c SV_Physics_Noclip
 */
export function svPhysicsNoclip(ent: Edict): void {
  // regular thinking
  if (!svRunThink(ent)) {
    return;
  }

  vectorMA(
    ent.v.angles,
    host_timing.host_frametime,
    ent.v.avelocity,
    ent.v.angles,
  );
  vectorMA(
    ent.v.origin,
    host_timing.host_frametime,
    ent.v.velocity,
    ent.v.origin,
  );

  svLinkEdict(ent, false);
}

/** Plays the sound a cvar names, if it names one. */
function svStartPhysicsSound(ent: Edict, sound: Cvar): void {
  if (sound.string !== "") svStartSound(ent, 0, sound.string, 255, 1);
}

// TOSS / BOUNCE

/** @see WinQuake/sv_phys.c SV_CheckWaterTransition */
export function svCheckWaterTransition(ent: Edict): void {
  const cont = svPointContents(ent.v.origin);

  if (ent.v.watertype === 0) {
    // just spawned here (watertype not yet initialized)
    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
    return;
  }

  if (cont <= CONTENTS_WATER) {
    if (ent.v.watertype === CONTENTS_EMPTY) {
      // just crossed into water
      svStartPhysicsSound(ent, sv_sound_watersplash);
    }

    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
  } else {
    if (ent.v.watertype !== CONTENTS_EMPTY) {
      // just crossed into water
      svStartPhysicsSound(ent, sv_sound_watersplash);
    }

    ent.v.watertype = CONTENTS_EMPTY;
    ent.v.waterlevel = cont;
  }
}

/**
 * Toss, bounce, and fly movement. When onground, do nothing.
 * @see WinQuake/sv_phys.c SV_Physics_Toss
 */
export function svPhysicsToss(ent: Edict): void {
  const move = _tossMove;

  // regular thinking
  if (!svRunThink(ent)) {
    return;
  }

  // if onground, return without moving
  if (((ent.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  svCheckVelocity(ent);

  // add gravity
  if (
    ent.v.movetype !== MOVETYPE_FLY &&
    ent.v.movetype !== MOVETYPE_FLYMISSILE
  ) {
    svAddGravity(ent);
  }

  // move angles
  vectorMA(
    ent.v.angles,
    host_timing.host_frametime,
    ent.v.avelocity,
    ent.v.angles,
  );

  // move origin
  vectorScale(ent.v.velocity, host_timing.host_frametime, move);
  const trace = svPushEntity(ent, move);
  if (trace.fraction === 1) {
    return;
  }
  if (ent.free) {
    return;
  }

  let backoff;
  if (ent.v.movetype === MOVETYPE_BOUNCE) {
    backoff = 1.5;
  } else if (
    ent.v.movetype === MOVETYPE_BOUNCEMISSILE && qcvm.qexProgs === false
  ) {
    // Not in id's: as QSS. The rerelease's progs use 11 for gibs, which
    // Ironwail tosses. Like QSS, the floor test below still stops it.
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics_Toss
    backoff = 2;
  } else {
    backoff = 1;
  }

  ClipVelocity(ent.v.velocity, trace.plane.normal, ent.v.velocity, backoff);

  // stop if on ground
  if (trace.plane.normal[2] > 0.7) {
    // Not in id's: as QSS, sv_gameplayfix_bouncedownslopes measures the
    // bounce off the surface, so grenades stop sliding noisily down slopes
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics_Toss
    const rise = sv_gameplayfix_bouncedownslopes.value !== 0 ?
      dotProduct(trace.plane.normal, ent.v.velocity) :
      ent.v.velocity[2];
    if (rise < 60 || ent.v.movetype !== MOVETYPE_BOUNCE) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = EDICT_TO_PROG(trace.ent!);
      vectorCopy(vec3Origin, ent.v.velocity);
      vectorCopy(vec3Origin, ent.v.avelocity);
    }
  }

  // check for in water
  svCheckWaterTransition(ent);
}

// STEPPING MOVEMENT

/**
 * QuakeSpasm sv_phys.c SV_Physics (johnfitz, also Ironwail): marks an entity
 * whose time to nextthink the client should be told for lerp timing, because
 * the interval isn't the 0.1 s the client assumes. The interval is measured
 * in 1/255 s; 25 and 26 are close enough to 0.1 not to send. sv_main.ts sends
 * it (ICARO_EXT_LERPFINISH).
 */
function svSetSendInterval(ent: Edict): void {
  ent.sendinterval = false;
  if (
    !ent.free && ent.v.nextthink > sv.time &&
    (ent.v.movetype === MOVETYPE_STEP || ent.v.movetype === MOVETYPE_WALK ||
      ent.v.frame !== ent.oldframe)
  ) {
    // C: float subtraction and product, then Q_rint
    const x = Math.fround(
      Math.fround(ent.v.nextthink - ent.oldthinktime) * 255,
    );
    const q = (x > 0 ? x + 0.5 : x - 0.5) | 0;
    if (q >= 0 && q < 256 && q !== 25 && q !== 26) {
      ent.sendinterval = true;
    }
  }
}

/**
 * Monsters freefall when they don't have a ground entity, otherwise
 * all movement is done with discrete steps.
 *
 * This is also used for objects that have become still on the ground, but
 * will fall if the floor is pulled out from under them.
 * @see WinQuake/sv_phys.c SV_Physics_Step
 */
export function svPhysicsStep(ent: Edict): void {
  let hitsound;

  // freefall if not onground
  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    if (ent.v.velocity[2] < sv_gravity.value * -0.1) {
      hitsound = true;
    } else {
      hitsound = false;
    }

    svAddGravity(ent);
    svCheckVelocity(ent);
    svFlyMove(ent, host_timing.host_frametime, null);
    svLinkEdict(ent, true);

    if ((ent.v.flags | 0) & FL_ONGROUND) {
      // just hit ground
      if (hitsound) {
        svStartPhysicsSound(ent, sv_sound_land);
      }
    }
  }

  // regular thinking
  svRunThink(ent);

  svCheckWaterTransition(ent);
}

/** @see WinQuake/sv_phys.c SV_Physics */
export function svPhysics(): void {
  // let the progs know that a new frame has started
  const globals = prGlobalStruct();
  globals.self = EDICT_TO_PROG(sv.edicts![0]);
  globals.other = EDICT_TO_PROG(sv.edicts![0]);
  globals.time = sv.time;
  prExecuteProgram(globals.StartFrame);

  // treat each object in turn
  //
  // Ironwail: sv_freezenonclients runs physics on the world and clients only
  const entityCap = sv_freezenonclients.value !== 0 ?
    svs.maxclients + 1 :
    sv.numEdicts;

  const customphysics = edFindFieldOffset("customphysics");

  let ent = sv.edicts![0];
  for (let i = 0; i < entityCap; i++, ent = NEXT_EDICT(ent)) {
    if (ent.free) {
      continue;
    }

    if (globals.force_retouch) {
      svLinkEdict(ent, true); // force retouch even for stationary
    }

    if (i > 0 && i <= svs.maxclients) {
      // Revision 5 (not in C): a client whose moves run as they arrive moved
      // in svRunClients (sv_user.ts svRunCmd), as QW's SV_Physics skips
      // clients ("clients are run directly from packets")
      if (!svs.clients[i - 1].runsMoves) {
        svPhysicsClient(ent, i);
      }
    } else if (svRunCustomPhysics(ent, customphysics)) {
      // QuakeC did the moving
    } else if (ent.v.movetype === MOVETYPE_PUSH) {
      svPhysicsPusher(ent);
    } else if (ent.v.movetype === MOVETYPE_NONE) {
      svPhysicsNone(ent);
    } else if (ent.v.movetype === MOVETYPE_FOLLOW) {
      svPhysicsFollow(ent);
    } else if (ent.v.movetype === MOVETYPE_NOCLIP) {
      svPhysicsNoclip(ent);
    } else if (ent.v.movetype === MOVETYPE_STEP) {
      svPhysicsStep(ent);
    } else if (
      ent.v.movetype === MOVETYPE_TOSS ||
      ent.v.movetype === MOVETYPE_BOUNCE ||
      ent.v.movetype === MOVETYPE_BOUNCEMISSILE ||
      ent.v.movetype === MOVETYPE_FLY ||
      ent.v.movetype === MOVETYPE_FLYMISSILE
    ) {
      svPhysicsToss(ent);
    } else if (ent.v.movetype === MOVETYPE_WALK) {
      // Not in id's: a walker that is no client (QC bots), as QSS and FTE. It
      // is relinked afterwards, as FTE does; QSS doesn't.
      // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics
      // @see FTEQW engine/server/sv_phys.c WPhys_RunEntity
      if (svRunThink(ent)) {
        if (!svCheckWater(ent) && !((ent.v.flags | 0) & FL_WATERJUMP)) {
          svAddGravity(ent);
        }
        svCheckStuck(ent);
        svWalkMove(ent);
        svLinkEdict(ent, true);
      }
    }
    // id's SV_Physics calls Sys_Error for any other movetype. Deviation
    // (FTEQW WPhys_RunEntity): the entity neither moves nor thinks this frame.

    svSetSendInterval(ent);
  }

  if (globals.force_retouch) {
    globals.force_retouch--;
  }

  // @see Quakespasm-Spiked Quake/sv_phys.c SV_Physics
  if (prExtfuncs.EndFrame !== 0) {
    globals.self = EDICT_TO_PROG(sv.edicts![0]);
    globals.other = EDICT_TO_PROG(sv.edicts![0]);
    globals.time = sv.time;
    prExecuteProgram(prExtfuncs.EndFrame);
  }

  if (sv_freezenonclients.value === 0) {
    sv.time += host_timing.host_frametime;
  }
}
