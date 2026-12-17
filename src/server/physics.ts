// Origin: WinQuake/sv_phys.c; QW/server/sv_phys.c; QuakeSpasm Quake/sv_phys.c; Ironwail Quake/sv_phys.c; Quakespasm-Spiked Quake/sv_phys.c; FTEQW engine/server/sv_phys.c
// server physics

import { sysError } from "../platform/sys.ts";
import { CONTENTS_EMPTY, CONTENTS_WATER } from "../sim/model/bspfile.ts";
import { conDPrintf, conPrintf, conWarning } from "../console/print.ts";
import {
  NQFIX_CREASE_VELOCITY,
  NQFIX_ENTITY_GROUND,
  NQFIX_MAXVELOCITY_LENGTH,
  sv_gameplayfix_maxvelocitylength,
  sv_gravity,
  sv_maxvelocity,
} from "../sim/phys_cvars.ts";
import { svCheckVelocity } from "../sim/check_velocity.ts";
import {
  angleVectors,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorScale,
  vectorSubtract,
} from "../sim/mathlib.ts";
import {
  MAX_EDICTS,
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_NOT,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../sim/limits.ts";
import {
  prEdictNum,
  prEdictToProg,
  prGetString,
  prNextEdict,
  prProgToEdict,
} from "../vm/progs.ts";

import { pr_checkextension } from "../vm/builtins/core.ts";
import { prExtfields, prExtfuncs } from "../vm/edict.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prThreadsRun } from "../vm/thread.ts";
import { qcvm } from "../vm/progs_state.ts";
import { type Client, sv, svs } from "./state.ts";
import { BUTTON_JUMP, type Movevars, playerMove } from "../sim/pmove/pmove.ts";
import {
  svBuildPhysents,
  svMovevars,
  svPmove,
  svPmoveDetectDrag,
  svPmoveEligible,
  svPmoveFill,
  svPmoveLevel,
  svPmovePopTouches,
  svPmovePushTouches,
  svPmoveSnapshot,
  svPmoveTouchCount,
  svPmoveTouched,
  svPmoveUndoJumps,
  svPmoveWriteBack,
} from "./pmove_driver.ts";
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
  svMoveType,
} from "../sim/edict_constants.ts";
import {
  DIST_EPSILON,
  inLadder,
  svClipMoveToEntity,
  svEntityContents,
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
import { svStartSound } from "./messages.ts";
import { svNotePusherThink } from "./entity_send.ts";
import type { World } from "../sim/world_state.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { prGlobalStruct } from "../vm/progs_state.ts";
import {
  nqClipVelocity,
  nqFlyMove,
  type NqMover,
  nqWalkMove,
} from "../sim/nq_phys.ts";
import type { Edict } from "../vm/progs.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import type { Cvar } from "../console/cvar_registry.ts";
import {
  pm_bunnyspeedcap,
  sv_accelerate,
  sv_edgefriction,
  sv_freezenonclients,
  sv_friction,
  sv_gameplayfix_bouncedownslopes,
  sv_gameplayfix_creasevelocity,
  sv_gameplayfix_elevators,
  sv_gameplayfix_entityground,
  sv_gameplayfix_spawnbeforethinks,
  sv_gameplayfix_tosssplash,
  sv_maxspeed,
  sv_nostep,
  sv_predict_waterdrag,
  sv_sound_land,
  sv_sound_watersplash,
  sv_stopspeed,
  sv_waterfriction,
} from "../sim/server_cvars.ts";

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

// Cached buffer for svPushEntity (Golden Rule #4)
const _pushentityEnd = new Float32Array(3);

// Cached buffers for svPushMove (Golden Rule #4)
const _pushmoveMins = new Float32Array(3);
const _pushmoveMaxs = new Float32Array(3);
const _pushmoveMove = new Float32Array(3);
const _pushmovePushorig = new Float32Array(3);
// moved_from grows on demand (_movedFrom) rather than holding MAX_EDICTS
// (32000) vectors from the start
const _pushmoveMovedEdict: (Edict | null)[] = new Array(MAX_EDICTS);
const _pushmoveMovedFrom: Float32Array[] = [];
// the edicts that another one stopped, and whether each rides the pusher
const _pushmoveWaiting: (Edict | null)[] = new Array(MAX_EDICTS);
const _pushmoveWaitingRides = new Uint8Array(MAX_EDICTS);
// by moved slot: 1 if the push cleared FL_ONGROUND of a rider it left behind
const _pushmoveGroundLost = new Uint8Array(MAX_EDICTS);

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
const _ladderTrace = new Trace();

/**
 * Drops this module's scratch edicts for a new map. Not in C, whose scratch is
 * on the stack: it would keep the last map's edicts, and with them its whole
 * field block. Each use writes the trace before reading it. A push clears its
 * moved list when it ends, but a host error in QuakeC it calls skips that.
 */
export function svClearPhysicsScratch(): void {
  _inpusherTrace.ent = null;
  _ladderTrace.ent = null;
  for (const trace of moverTraces) trace.ent = null;
  for (const trace of pushTraces) trace.ent = null;
  _pushmoveMovedEdict.fill(null);
  _pushmoveWaiting.fill(null);
  _pushrotateMovedEdict.fill(null);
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
// by moved slot: 1 if the push cleared FL_ONGROUND of a rider it left behind
const _pushrotateGroundLost = new Uint8Array(MAX_EDICTS);

/** id1 WaterMove's drag per water level, for the client's pmove */
const WATERDRAG = 0.8;

/** The water drag clients predict: WATERDRAG or 0 (sv_predict_waterdrag) */
export function svPredictedWaterdrag(): number {
  const set = sv_predict_waterdrag.value;
  if (set < 0) return svPmoveLevel.waterdrag ? WATERDRAG : 0;
  return set !== 0 ? WATERDRAG : 0;
}
// Opt-in fixes for bugs on Quake Info Pool's list (quake-info-pool.net/q1/
// bugs.htm). Each defaults to 0, Quake's own behaviour: not in id's engine or
// any reference engine, so Quake content plays as ever unless a server turns
// one on. The ones that change player movement are also in _movevars (the
// mask svMovefixMask builds), so pmove.ts's NetQuake prediction agrees.

/** The movement fixes that are on, as the NQFIX_* mask _movevars sends */
export function svMovefixMask(): number {
  return (sv_gameplayfix_maxvelocitylength.value !== 0 ?
    NQFIX_MAXVELOCITY_LENGTH :
    0) |
    (sv_gameplayfix_entityground.value !== 0 ? NQFIX_ENTITY_GROUND : 0) |
    (sv_gameplayfix_creasevelocity.value !== 0 ? NQFIX_CREASE_VELOCITY : 0);
}

/**
 * Fills vars with the server's movevars, as _movevars sends them and the
 * server's own pmove steps move by (pmove_driver.ts): one source for both
 * sides. entgravity is 1 here; a pmove step sets the player's own.
 * altnoclip is left 0 (player.ts's sv_altnoclip, for the NQ arms only):
 * svWriteMovevars sets it.
 */
export function svFillMovevars(vars: Movevars): Movevars {
  vars.gravity = sv_gravity.value;
  vars.stopspeed = sv_stopspeed.value;
  vars.maxspeed = sv_maxspeed.value;
  vars.spectatormaxspeed = 500; // no cvar in NQ
  vars.accelerate = sv_accelerate.value;
  vars.airaccelerate = 0.7; // no cvar in NQ
  vars.wateraccelerate = 10; // no cvar in NQ
  vars.friction = sv_friction.value;
  vars.waterfriction = sv_waterfriction.value;
  vars.entgravity = 1.0;
  vars.edgefriction = sv_edgefriction.value;
  vars.maxvelocity = sv_maxvelocity.value;
  vars.altnoclip = 0;
  vars.gameplayfix = svMovefixMask();
  vars.bunnyspeedcap = pm_bunnyspeedcap.value;
  vars.waterdrag = 0; // the server's QuakeC drags; only the client predicts it
  return vars;
}

// Call targets tests stub to run the physics over hand-built edicts and hulls
// (SV_Phys_TestHooks). In C they are plain calls; production binds them once,
// to world.ts, here. They are private, so only
// svPhysTestHooks can rebind them; physics.ts, monster_move.ts and player.ts call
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

/** @see WinQuake/sv_phys.c SV_CheckAllEnts */
export function svCheckAllEnts(): void {
  let check;

  // see if any solid entities are inside the final position
  check = prNextEdict(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = prNextEdict(check)) {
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

    if (svTestEntityPosition(sv.world, check)) {
      conPrintf("entity in invalid position\n");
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
  if (thinktime <= 0 || thinktime > sv.time + hostTiming.hostFrametime) {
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
  globals.self = prEdictToProg(ent);
  globals.other = prEdictToProg(sv.edicts![0]);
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
  globals.self = prEdictToProg(ent);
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
 * What SV_FlyMove and SV_WalkMove (nq_phys.ts, shared with the client's
 * prediction) do with an edict: trace against the world's edicts, run touch
 * and impact functions, and keep FL_ONGROUND and groundentity
 */
const SV_MOVER: NqMover<Edict, Trace> = {
  trace(ent, start, end) {
    return svMoveInto(
      sv.world,
      start,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
      moverTraces[traceDepth] ??= new Trace(),
    );
  },
  push(ent, push) {
    return svPushEntity(ent, push);
  },
  hit(ent, trace) {
    if (trace.ent === null) {
      sysError("SV_FlyMove: !trace.ent");
    }

    // Not in id's: bug #73 (sv_gameplayfix_entityground) grounds a player on
    // any solid entity, as QuakeWorld does, not only a SOLID_BSP one
    if (
      trace.plane.normal[2] > 0.7 &&
      (trace.ent.v.solid === SOLID_BSP ||
        sv_gameplayfix_entityground.value !== 0)
    ) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = prEdictToProg(trace.ent);
    }
  },
  impact(ent, trace) {
    traceDepth++;
    try {
      svImpact(ent, trace.ent!);
    } finally {
      traceDepth--;
    }
    return !ent.free;
  },
  onGround(ent) {
    return ((ent.v.flags | 0) & FL_ONGROUND) !== 0;
  },
  leaveGround(ent) {
    ent.v.flags = (ent.v.flags | 0) & ~FL_ONGROUND;
  },
  waterlevel(ent) {
    return ent.v.waterlevel;
  },
  canStep(ent) {
    if (ent.v.movetype !== MOVETYPE_WALK) {
      return false; // gibbed by a trigger
    }
    if (sv_nostep.value) {
      return false;
    }
    // Deviation from id's WinQuake/sv_phys.c, which tests sv_player, the last
    // client SV_RunClients ran: as Quakespasm-Spiked, the walker's own flag.
    // One player's water jump no longer stops another's step-up.
    return ((ent.v.flags | 0) & FL_WATERJUMP) === 0;
  },
  creaseVelocity() {
    return sv_gameplayfix_creasevelocity.value !== 0;
  },
  land(ent, trace) {
    // C tests the walker's own solid, which a player's never is
    if (ent.v.solid === SOLID_BSP) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = prEdictToProg(trace.ent!);
    }
  },
};

/**
 * The basic solid body movement clip that slides along multiple planes
 * (nq_phys.ts nqFlyMove). Returns the clipflags if the velocity was modified
 * (hit something solid): 1 = floor, 2 = wall / step, 4 = dead stop
 * @see WinQuake/sv_phys.c SV_FlyMove
 */
export function svFlyMove(ent: Edict, time: number): number {
  return nqFlyMove(SV_MOVER, ent, ent.v.origin, ent.v.velocity, time, null);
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
    hostTiming.hostFrametime;
}

// PUSHMOVE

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
  svLinkEdict(sv.world, pusher, false);

  // See if any solid entities are inside the final position
  let numMoved = 0;
  let check = prNextEdict(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = prNextEdict(check)) {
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
    const riding = ((check.v.flags | 0) & FL_ONGROUND) !== 0 &&
      prProgToEdict(check.v.groundentity) === pusher;
    if (!riding) {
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

    // Remove the onground flag for non-players, except from a rider, which
    // keeps it while the push carries it (see pushKeepsGround)
    const keepsGround = riding && pushKeepsGround(check);
    if (check.v.movetype !== MOVETYPE_WALK && !keepsGround) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    vectorCopy(check.v.origin, entorig);
    vectorCopy(check.v.origin, _movedFrom(movedFrom, numMoved));
    movedEdict[numMoved] = check;
    _pushrotateGroundLost[numMoved] = 0;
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
    let carried = false;
    if (
      solidBackup === SOLID_BSP ||
      solidBackup === SOLID_BBOX ||
      solidBackup === SOLID_SLIDEBOX
    ) {
      pusher.v.solid = SOLID_NOT;
      carried = svPushEntity(check, move).fraction === 1;
      pusher.v.solid = solidBackup;
    }
    if (keepsGround && !carried) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
      _pushrotateGroundLost[numMoved - 1] = 1;
    }

    // a contents volume (water) cannot crush or block: the entity enters it
    if (pusher.v.skin < 0) {
      vectorAdd(check.v.angles, amove, check.v.angles);
      continue;
    }

    // If it is still inside the pusher, block
    const block = svTestEntityPosition(sv.world, check);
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
      svLinkEdict(sv.world, check, true);

      vectorCopy(pushorig, pusher.v.angles);
      vectorCopy(origin, pusher.v.origin);
      svLinkEdict(sv.world, pusher, false);
      pusher.v.ltime -= movetime;

      // If the pusher has a "blocked" function, call it
      if (pusher.v.blocked) {
        const globals = prGlobalStruct();
        globals.self = prEdictToProg(pusher);
        globals.other = prEdictToProg(check);
        prExecuteProgram(pusher.v.blocked);
      }

      // Move back any entities we already moved
      for (let i = 0; i < numMoved; i++) {
        vectorCopy(movedFrom[i], movedEdict[i]!.v.origin);
        if (_pushrotateGroundLost[i] !== 0) {
          movedEdict[i]!.v.flags = (movedEdict[i]!.v.flags | 0) | FL_ONGROUND;
        }
        vectorSubtract(
          movedEdict[i]!.v.angles,
          amove,
          movedEdict[i]!.v.angles,
        );
        svLinkEdict(sv.world, movedEdict[i]!, false);
        movedEdict[i] = null;
      }
      return;
    } else {
      // Entity was successfully moved, add angular movement
      vectorAdd(check.v.angles, amove, check.v.angles);
    }
  }

  // as svPushMove: drop the edicts, which keep the map's word block
  for (let i = 0; i < numMoved; i++) {
    movedEdict[i] = null;
  }
}

/**
 * Moves a brush entity by its velocity, carrying what rides it or is in the
 * way, or leaves everything in place if something is stuck.
 *
 * Deviation: id's pushes each edict once, in slot order, so one that touches
 * the rider ahead of it, in a later slot, is stopped by them, ends up inside
 * a rising pusher, and holds it for good. Here it waits until the others have
 * been pushed, and the move fails only once nothing that waits can move.
 * @see WinQuake/sv_phys.c SV_PushMove
 */
export function svPushMove(pusher: Edict, movetime: number): void {
  // Use cached buffers to avoid per-call allocations (Golden Rule #4)
  const mins = _pushmoveMins;
  const maxs = _pushmoveMaxs;
  const move = _pushmoveMove;
  const pushorig = _pushmovePushorig;
  const waiting = _pushmoveWaiting;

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
  svLinkEdict(sv.world, pusher, false);

  // see if any solid entities are inside the final position
  let numMoved = 0;
  let numWaiting = 0;
  // numMoved when the first of those that wait was tried
  let movedBefore = 0;
  let check = prNextEdict(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = prNextEdict(check)) {
    if (check.free) {
      continue;
    }
    if (neverPushed(check)) {
      continue;
    }

    // if the entity is standing on the pusher, it will definately be moved
    const riding = ((check.v.flags | 0) & FL_ONGROUND) !== 0 &&
      prProgToEdict(check.v.groundentity) === pusher;
    if (!riding) {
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

    // remove the onground flag for non-players, except from a rider, which
    // keeps it while the push carries it (see pushKeepsGround and pushEdict)
    if (
      check.v.movetype !== MOVETYPE_WALK && !(riding && pushKeepsGround(check))
    ) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    const result = pushEdict(pusher, check, riding, numMoved);
    if (result === PUSH_STUCK) {
      failPushMove(pusher, check, movetime, numMoved);
      return;
    }
    if (result === PUSH_WAITS) {
      if (numWaiting === 0) {
        movedBefore = numMoved;
      }
      waiting[numWaiting] = check;
      _pushmoveWaitingRides[numWaiting] = riding ? 1 : 0;
      numWaiting++;
    } else {
      numMoved++;
    }
  }

  while (numWaiting > 0) {
    if (numMoved === movedBefore) {
      failPushMove(pusher, waiting[0]!, movetime, numMoved);
      return; // nothing has made way since
    }
    movedBefore = numMoved;
    const tries = numWaiting;
    numWaiting = 0;
    for (let i = 0; i < tries; i++) {
      const ent = waiting[i]!;
      if (ent.free) {
        continue; // removed by a touch function
      }
      const rides = _pushmoveWaitingRides[i];
      const result = pushEdict(pusher, ent, rides !== 0, numMoved);
      if (result === PUSH_STUCK) {
        failPushMove(pusher, ent, movetime, numMoved);
        return;
      }
      if (result === PUSH_WAITS) {
        waiting[numWaiting] = ent;
        _pushmoveWaitingRides[numWaiting] = rides;
        numWaiting++;
      } else {
        numMoved++;
      }
    }
  }

  clearPushMove(numMoved);
}

/**
 * Whether a rider that a pusher carries keeps FL_ONGROUND, so that a grenade
 * or an item on a lift doesn't fall and land again every frame. Not in id's,
 * which clears it for riders too: as Quakespasm-Spiked, unless
 * pr_checkextension is 0. Deviation: Quakespasm-Spiked keeps it whatever
 * becomes of the rider, so one that a wall stops while the pusher goes on
 * hangs in the air for good; here the flag goes if the push didn't carry it
 * the whole way.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
 */
function pushKeepsGround(check: Edict): boolean {
  return check.v.movetype !== MOVETYPE_WALK && pr_checkextension.value !== 0;
}

// What became of an edict that pushEdict pushed
const PUSH_MOVED = 0;
const PUSH_STUCK = 1;
/** Stopped by an edict that the pusher may yet push out of its way */
const PUSH_WAITS = 2;

/**
 * Pushes one edict by _pushmoveMove. Records it as moved edict number slot,
 * and puts it back where it was unless it moved.
 */
function pushEdict(
  pusher: Edict,
  check: Edict,
  riding: boolean,
  slot: number,
): number {
  const from = _movedFrom(_pushmoveMovedFrom, slot);
  vectorCopy(check.v.origin, from);
  _pushmoveMovedEdict[slot] = check;
  _pushmoveGroundLost[slot] = 0;

  // try moving the contacted entity
  // C forces the pusher back to SOLID_BSP afterwards, so a non-solid
  // pusher turns solid. Like Ironwail (quake-info-pool qfix
  // movetype_push), restore its own solid, and only a solid pusher
  // pushes.
  const solidBackup = pusher.v.solid;
  let block: Edict | null = null;
  let stopper: Edict | null = null;
  let carried = false;
  if (
    solidBackup === SOLID_BSP ||
    solidBackup === SOLID_BBOX ||
    solidBackup === SOLID_SLIDEBOX
  ) {
    pusher.v.solid = SOLID_NOT;
    const trace = svPushEntity(check, _pushmoveMove);
    stopper = trace.ent;
    carried = trace.fraction === 1;
    // if it is still inside the pusher, block. A contents volume (water) is
    // tested while not solid, so only something else can block it
    if (pusher.v.skin < 0) {
      block = svTestEntityPosition(sv.world, check);
      pusher.v.solid = solidBackup;
    } else {
      pusher.v.solid = solidBackup;
      block = svTestEntityPosition(sv.world, check);
    }
  } else {
    block = svTestEntityPosition(sv.world, check);
  }
  if (!block) {
    if (riding && !carried && pushKeepsGround(check)) {
      // left behind: it kept FL_ONGROUND for the push, and loses it now.
      // failPushMove gives it back if the push is undone
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
      _pushmoveGroundLost[slot] = 1;
    }
    return PUSH_MOVED;
  }

  // fail the move
  if (check.v.mins[0] === check.v.maxs[0]) {
    return PUSH_MOVED;
  }
  if (
    check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER ||
    check.v.solid === SOLID_BSPTRIGGER
  ) {
    // corpse
    check.v.mins[0] = check.v.mins[1] = 0;
    vectorCopy(check.v.mins, check.v.maxs);
    return PUSH_MOVED;
  }

  // try moving the entity up a bit if it's blocked by the pusher while
  // also standing on it
  // @see Ironwail Quake/sv_phys.c SV_PushMove
  // Deviation: no map_checks warning (neither the cvar nor its check exists)
  if (
    riding && block === pusher &&
    (sv_gameplayfix_elevators.value >= 2 ||
      (sv_gameplayfix_elevators.value !== 0 &&
        check.index <= svs.maxclients))
  ) {
    check.v.origin[2] += DIST_EPSILON;
    if (svTestEntityPosition(sv.world, check) === null) {
      return PUSH_MOVED;
    }
  }

  vectorCopy(from, check.v.origin);
  if (stopper !== null && !neverPushed(stopper)) {
    svLinkEdict(sv.world, check, false);
    return PUSH_WAITS;
  }
  return PUSH_STUCK;
}

/**
 * Puts the pusher, check, which is stuck, and the numMoved edicts that moved
 * back where they were, and calls the pusher's blocked function.
 */
function failPushMove(
  pusher: Edict,
  check: Edict,
  movetime: number,
  numMoved: number,
): void {
  const movedEdict = _pushmoveMovedEdict;
  const movedFrom = _pushmoveMovedFrom;
  // back at its origin already, but the blocked function may move it
  movedEdict[numMoved] = check;
  vectorCopy(check.v.origin, _movedFrom(movedFrom, numMoved));
  svLinkEdict(sv.world, check, true);

  vectorCopy(_pushmovePushorig, pusher.v.origin);
  svLinkEdict(sv.world, pusher, false);
  pusher.v.ltime -= movetime;

  // if the pusher has a "blocked" function, call it
  // otherwise, just stay in place until the obstacle is gone
  if (pusher.v.blocked) {
    const globals = prGlobalStruct();
    globals.self = prEdictToProg(pusher);
    globals.other = prEdictToProg(check);
    prExecuteProgram(pusher.v.blocked);
  }

  // move back any entities we already moved
  for (let i = 0; i <= numMoved; i++) {
    vectorCopy(movedFrom[i], movedEdict[i]!.v.origin);
    if (i < numMoved && _pushmoveGroundLost[i] !== 0) {
      movedEdict[i]!.v.flags = (movedEdict[i]!.v.flags | 0) | FL_ONGROUND;
    }
    svLinkEdict(sv.world, movedEdict[i]!, false);
  }
  clearPushMove(numMoved + 1);
}

/**
 * Not in C, whose moved_edict is on the stack: a module array would keep the
 * edicts, and through them the map's word block, after the map ends.
 */
function clearPushMove(numMoved: number): void {
  for (let i = 0; i < numMoved; i++) {
    _pushmoveMovedEdict[i] = null;
  }
  for (let i = 0; _pushmoveWaiting[i] != null; i++) {
    _pushmoveWaiting[i] = null;
  }
}

/** Whether a pusher goes by ent whatever happens */
function neverPushed(ent: Edict): boolean {
  return ent.v.movetype === MOVETYPE_PUSH ||
    ent.v.movetype === MOVETYPE_NONE ||
    ent.v.movetype === MOVETYPE_FOLLOW ||
    ent.v.movetype === MOVETYPE_NOCLIP;
}

/** @see WinQuake/sv_phys.c SV_Physics_Pusher */
export function svPhysicsPusher(ent: Edict): void {
  const oldltime = ent.v.ltime;

  const thinktime = ent.v.nextthink;
  let movetime: number;
  if (thinktime < ent.v.ltime + hostTiming.hostFrametime) {
    movetime = thinktime - ent.v.ltime;
    if (movetime < 0) {
      movetime = 0;
    }
  } else {
    movetime = hostTiming.hostFrametime;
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
    const vel = ent.v.velocity;
    const movedBefore = vel[0] !== 0 || vel[1] !== 0 || vel[2] !== 0;
    const globals = prGlobalStruct();
    globals.time = sv.time;
    globals.self = prEdictToProg(ent);
    globals.other = prEdictToProg(sv.edicts![0]);
    prExecuteProgram(ent.v.think);
    if (ent.free) {
      return;
    }
    // Icaro (no reference): for ICARO_EXT_PUSHSTOP, whether it moves on
    svNotePusherThink(ent, movedBefore);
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

  if (!svTestEntityPosition(sv.world, ent)) {
    vectorCopy(ent.v.origin, ent.v.oldorigin);
    return;
  }

  vectorCopy(ent.v.origin, org);
  vectorCopy(ent.v.oldorigin, ent.v.origin);
  if (!svTestEntityPosition(sv.world, ent)) {
    conDPrintf("Unstuck.\n");
    svLinkEdict(sv.world, ent, true);
    return;
  }

  for (let z = 0; z < 18; z++) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        ent.v.origin[0] = org[0] + i;
        ent.v.origin[1] = org[1] + j;
        ent.v.origin[2] = org[2] + z;
        if (!svTestEntityPosition(sv.world, ent)) {
          conDPrintf("Unstuck.\n");
          svLinkEdict(sv.world, ent, true);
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
  return svEntityContents(sv.world, p) ?? svPointContents(sv.world, p);
}

/**
 * Whether `ent` is in a ladder volume with something solid just ahead, so a
 * stray volume isn't a ladder.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_CheckWater
 */
function ladderAhead(ent: Edict): boolean {
  if (!inLadder(sv.world, ent)) return false;

  const yaw = (Math.PI / 180) * ent.v.angles[1];
  const ahead = _ladderAhead;
  vectorCopy(ent.v.origin, ahead);
  ahead[0] += 24 * Math.cos(yaw);
  ahead[1] += 24 * Math.sin(yaw);
  return svMoveInto(
    sv.world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    ahead,
    MOVE_NORMAL,
    ent,
    _ladderTrace,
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
      sv.world,
      pusher,
      check.v.origin,
      check.v.mins,
      check.v.maxs,
      check.v.origin,
      _inpusherTrace,
    ).startsolid;
  }
  return svTestEntityPosition(sv.world, check) !== null;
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

/**
 * Only used by players (nq_phys.ts nqWalkMove)
 * @see WinQuake/sv_phys.c SV_WalkMove
 */
export function svWalkMove(ent: Edict): void {
  nqWalkMove(
    SV_MOVER,
    ent,
    ent.v.origin,
    ent.v.velocity,
    ent.v.v_angle,
    hostTiming.hostFrametime,
  );
}

/**
 * A pmove step after PlayerPreThink: undo id1's jump writes, the think, then
 * playerMove on the physents around the player, written back to the edict,
 * then the link with triggers and each solid touch once. Returns false if
 * the player was freed or the client dropped.
 * @see QW/server/sv_user.c SV_RunCmd
 */
function svPmoveStep(
  client: Client,
  ent: Edict,
  msec: number,
  buttons: number,
): boolean {
  const frametime = hostTiming.hostFrametime;
  const oldbuttons = svPmoveUndoJumps(ent, client.jumpHeld, frametime);
  svCheckVelocity(ent);
  if (!svRunThink(ent)) {
    return false;
  }
  svFillMovevars(svMovevars);
  svPmoveFill(client, ent, msec, buttons, oldbuttons);
  svBuildPhysents(svPmove, ent, frametime, svMovevars.maxvelocity);
  playerMove(svPmove, svMovevars);
  svPmoveWriteBack(client, ent);
  return svPmoveTouch(ent, client, true);
}

/**
 * After svPmove's move of ent is written back: links ent with triggers (if
 * `link`), then runs each distinct solid touch once. The touches are kept
 * before the link, as a trigger's touch may run another move. Returns false
 * if ent was freed or its client dropped.
 */
export function svPmoveTouch(
  ent: Edict,
  client: Client | null,
  link: boolean,
): boolean {
  const frame = svPmovePushTouches();
  try {
    if (link) svLinkEdict(sv.world, ent, true);
    const n = svPmoveTouchCount(frame);
    for (let i = 0; i < n; i++) {
      if (ent.free || (client !== null && !client.active)) return false;
      const other = prEdictNum(svPmoveTouched(frame, i));
      if (other.free) continue;
      svImpact(ent, other);
    }
    return !ent.free && (client === null || client.active);
  } finally {
    svPmovePopTouches(frame);
  }
}

/**
 * Player character actions: one step and PlayerPostThink. Clients whose
 * moves run as they arrive run the step per move and PlayerPostThink once per
 * packet instead (player.ts svRunCmd and svRunPostThink).
 * @see WinQuake/sv_phys.c SV_Physics_Client
 */
export function svPhysicsClient(ent: Edict, num: number): void {
  if (svPhysicsClientStep(ent, num)) svPlayerPostThink(ent);
}

/**
 * SV_Physics_Client up to its link: PlayerPreThink, the think and the move.
 * Returns whether PlayerPostThink may follow: false for an unconnected slot,
 * a client not yet put in the server, or a player its think freed.
 *
 * A step of `pmoveMsec` (above 0: svRunMoveSteps found it eligible before
 * PlayerPreThink, and ran svClientThink without acceleration) moves by
 * pmove if PlayerPreThink left it eligible: svPmoveStep. `buttons` are the
 * command's, for pmove's jump; a step without a move reads .button2.
 * @see WinQuake/sv_phys.c SV_Physics_Client
 * @see QW/server/sv_user.c SV_RunCmd
 */
export function svPhysicsClientStep(
  ent: Edict,
  num: number,
  pmoveMsec = 0,
  buttons = -1,
): boolean {
  const client = svs.clients[num - 1];
  if (!client.active) {
    return false; // unconnected slot
  }
  // Not in id's: as QSS, no PlayerPreThink before PutClientInServer when
  // sv_gameplayfix_spawnbeforethinks is set
  if (
    svs.clients[num - 1].knowntoqc === false &&
    sv_gameplayfix_spawnbeforethinks.value !== 0
  ) {
    return false;
  }

  // call standard client pre-think
  // the command's jump, before PlayerPreThink can clear .button2
  const jump = buttons >= 0 ?
    buttons & BUTTON_JUMP :
    (ent.v.button2 !== 0 ? BUTTON_JUMP : 0);
  svPmoveSnapshot(ent);
  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(ent);
  prExecuteProgram(globals.PlayerPreThink);
  svPmoveDetectDrag(ent, hostTiming.hostFrametime);

  if (pmoveMsec > 0 && svPmoveEligible(ent)) {
    return svPmoveStep(client, ent, pmoveMsec, buttons);
  }
  // a step that runs no playerMove: a held button doesn't jump after it
  client.jumpHeld = jump;
  client.waterJumpTime = 0;

  // do a move
  svCheckVelocity(ent);

  // decide which move function to call
  const movetype = svRunCustomPhysics(ent, prExtfields.customphysics) ?
    null :
    svMoveType(ent.v.movetype);
  switch (movetype) {
    case null:
      break;

    case MOVETYPE_NONE:
      if (!svRunThink(ent)) {
        return false;
      }
      break;

    case MOVETYPE_WALK:
      if (!svRunThink(ent)) {
        return false;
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
        return false;
      }
      svFlyMove(ent, hostTiming.hostFrametime);
      break;

    case MOVETYPE_NOCLIP:
      if (!svRunThink(ent)) {
        return false;
      }
      vectorMA(
        ent.v.origin,
        hostTiming.hostFrametime,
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

  svLinkEdict(sv.world, ent, true);
  return true;
}

/**
 * SV_Physics_Client's end: PlayerPostThink, and Ironwail's forced underwater
 * view. QuakeWorld's SV_PostRunCmd runs it once after all of a packet's
 * commands (player.ts svRunPostThink).
 * @see WinQuake/sv_phys.c SV_Physics_Client
 * @see QW/server/sv_user.c SV_PostRunCmd
 */
export function svPlayerPostThink(ent: Edict): void {
  // call standard player post-think
  const wasunderwater = ent.v.waterlevel >= 3;

  const globals = prGlobalStruct();
  globals.time = sv.time;
  globals.self = prEdictToProg(ent);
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
function svPhysicsNone(ent: Edict): void {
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

  const aiment = prProgToEdict(ent.v.aiment);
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
  svLinkEdict(sv.world, ent, true);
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
    hostTiming.hostFrametime,
    ent.v.avelocity,
    ent.v.angles,
  );
  vectorMA(
    ent.v.origin,
    hostTiming.hostFrametime,
    ent.v.velocity,
    ent.v.origin,
  );

  svLinkEdict(sv.world, ent, false);
}

/** Plays the sound a cvar names, if it names one. */
function svStartPhysicsSound(ent: Edict, sound: Cvar): void {
  if (sound.string !== "") svStartSound(ent, 0, sound.string, 255, 1);
}

// TOSS / BOUNCE

/** @see WinQuake/sv_phys.c SV_CheckWaterTransition */
export function svCheckWaterTransition(ent: Edict): void {
  const cont = svPointContents(sv.world, ent.v.origin);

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
    hostTiming.hostFrametime,
    ent.v.avelocity,
    ent.v.angles,
  );

  // move origin
  vectorScale(ent.v.velocity, hostTiming.hostFrametime, move);
  const trace = svPushEntity(ent, move);
  if (trace.fraction === 1) {
    // Not in id's: bug #2 (sv_gameplayfix_tosssplash). id checks the water
    // only after a bounce, so a grenade that crosses the waterline in flight
    // makes no splash until it next hits a surface. Not for MOVETYPE_FLY and
    // MOVETYPE_FLYMISSILE (rockets, nails), which never splashed.
    if (
      !ent.free && sv_gameplayfix_tosssplash.value !== 0 &&
      ent.v.movetype !== MOVETYPE_FLY && ent.v.movetype !== MOVETYPE_FLYMISSILE
    ) {
      svCheckWaterTransition(ent);
    }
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

  nqClipVelocity(
    ent.v.velocity,
    trace.plane.normal,
    ent.v.velocity,
    backoff,
  );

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
      ent.v.groundentity = prEdictToProg(trace.ent!);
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
 * in 1/255 s; 25 and 26 are close enough to 0.1 not to send. entity_send.ts sends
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
    svFlyMove(ent, hostTiming.hostFrametime);
    svLinkEdict(sv.world, ent, true);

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
  globals.self = prEdictToProg(sv.edicts![0]);
  globals.other = prEdictToProg(sv.edicts![0]);
  globals.time = sv.time;
  prExecuteProgram(globals.StartFrame);
  prThreadsRun(); // the frame's due threads (FTE's PR_RunThreads)

  // treat each object in turn
  //
  // Ironwail: sv_freezenonclients runs physics on the world and clients only
  const entityCap = sv_freezenonclients.value !== 0 ?
    svs.maxclients + 1 :
    sv.numEdicts;

  const customphysics = prExtfields.customphysics;

  let ent = sv.edicts![0];
  for (let i = 0; i < entityCap; i++, ent = prNextEdict(ent)) {
    if (ent.free) {
      continue;
    }

    if (globals.force_retouch) {
      svLinkEdict(sv.world, ent, true); // force retouch even for stationary
    }

    if (i > 0 && i <= svs.maxclients) {
      // Revision 5 (not in C): a client whose moves run as they arrive moved
      // in svRunClients (player.ts svRunCmd), as QW's SV_Physics skips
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
        svLinkEdict(sv.world, ent, true);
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
    globals.self = prEdictToProg(sv.edicts![0]);
    globals.other = prEdictToProg(sv.edicts![0]);
    globals.time = sv.time;
    prExecuteProgram(prExtfuncs.EndFrame);
  }

  if (sv_freezenonclients.value === 0) {
    sv.time += hostTiming.hostFrametime;
  }
}
