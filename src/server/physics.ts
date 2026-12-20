// Origin: WinQuake/sv_phys.c; QW/server/sv_phys.c; QuakeSpasm Quake/sv_phys.c; Ironwail Quake/sv_phys.c; Quakespasm-Spiked Quake/sv_phys.c; FTEQW engine/server/sv_phys.c
// server physics

import { sysError } from "../platform/sys.ts";
import { CONTENTS_EMPTY, CONTENTS_WATER } from "../sim/model/bspfile.ts";
import { conDPrintf } from "../console/print.ts";
import { sv_gravity } from "../sim/phys_cvars.ts";
import { svCheckVelocity } from "../sim/check_velocity.ts";
import {
  angleVectors,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorScale,
} from "../sim/mathlib.ts";
import {
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_NOT,
  SOLID_TRIGGER,
} from "../sim/limits.ts";
import {
  type Edict,
  prEdictNum,
  prEdictToProg,
  prGlobalStruct,
  prNextEdict,
  prProgToEdict,
  qcvm,
} from "../vm/progs.ts";

import { prExtfields, prExtfuncs } from "../vm/edict.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prThreadsRun } from "../vm/thread.ts";
import { type Client, sv, svClientPlays, svs } from "./state.ts";
import { BUTTON_JUMP, playerMove } from "../sim/pmove/pmove.ts";
import {
  svBuildPhysents,
  svMovevars,
  svPmove,
  svPmoveDetectDrag,
  svPmoveEligible,
  svPmoveFill,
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
  inLadder,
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
import { svClearPushScratch, svPhysicsPusher } from "./push.ts";
import { svFillMovevars } from "./movevars.ts";
import type { World } from "../sim/world_state.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import {
  nqClipVelocity,
  nqFlyMove,
  type NqMover,
  nqWalkMove,
} from "../sim/nq_phys.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import type { Cvar } from "../console/cvar_registry.ts";
import {
  sv_freezenonclients,
  sv_gameplayfix_bouncedownslopes,
  sv_gameplayfix_spawnbeforethinks,
  sv_nostep,
  sv_sound_land,
  sv_sound_watersplash,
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

// Cached buffers for svCheckStuck (Golden Rule #4)
const _checkstuckOrg = new Float32Array(3);

// Cached buffers for svCheckWater (Golden Rule #4)
const _checkwaterPoint = new Float32Array(3);
const _ladderAhead = new Float32Array(3);
const _ladderTrace = new Trace();

/**
 * Drops this module's scratch edicts for a new map. Not in C, whose scratch is
 * on the stack: it would keep the last map's edicts, and with them its whole
 * field block. Each use writes the trace before reading it.
 */
export function svClearPhysicsScratch(): void {
  _ladderTrace.ent = null;
  for (const trace of moverTraces) trace.ent = null;
  for (const trace of pushTraces) trace.ent = null;
  svClearPushScratch();
}

// Cached buffer for svPhysicsToss (Golden Rule #4)
const _tossMove = new Float32Array(3);
const _followAngles = new Float32Array(3);
const _followForward = new Float32Array(3);
const _followRight = new Float32Array(3);
const _followUp = new Float32Array(3);
const _followLocal = new Float32Array(3);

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

    // Not in id's: bug #73 grounds a player on any solid entity, as
    // QuakeWorld does, not only a SOLID_BSP one. A client of any movetype,
    // which pmove predicts the same. Not a monster: SV_Physics_Step adds no
    // gravity to one with FL_ONGROUND, so it would hang in the air when what
    // it landed on walked off or died.
    if (
      trace.plane.normal[2] > 0.7 &&
      (trace.ent.v.solid === SOLID_BSP ||
        (ent.index > 0 && ent.index <= svs.maxclients))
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
      if (ent.free || (client !== null && !svClientPlays(client))) return false;
      const other = prEdictNum(svPmoveTouched(frame, i));
      if (other.free) continue;
      svImpact(ent, other);
    }
    return !ent.free && (client === null || svClientPlays(client));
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
  if (!svClientPlays(client)) {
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
    // Not in id's: bug #2. id checks the water only after a bounce, so a
    // grenade that crosses the waterline in flight makes no splash until it
    // next hits a surface. Not for MOVETYPE_FLY and MOVETYPE_FLYMISSILE
    // (rockets, nails), which never splashed.
    if (
      !ent.free &&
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
 * it (PE_LERPFINISH).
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
