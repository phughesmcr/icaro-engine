// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; QW/server/sv_user.c
// The NetQuake think: a client's move as velocity (SV_ClientThink), and ideal pitch.

import { MOVE_NOMONSTERS, Trace } from "../sim/trace.ts";
import { vCalcRoll as _vCalcRoll } from "../sim/view_roll.ts";
import {
  nqAccelerate,
  nqAirAccelerate,
  nqDropPunchAngle,
  nqFriction,
  nqFrictionProbe,
  nqNoclipMove,
  nqWaterMove,
  nqWishVelocity,
} from "../sim/nq_move.ts";
import { M_PI, vec3Origin, vectorAdd, vectorCopy } from "../sim/mathlib.ts";
import { ON_EPSILON, PITCH, ROLL, YAW } from "../sim/limits.ts";
import { svMoveInto as svMoveSeamInto } from "./phys_world.ts";
import { svRunPlayerPhysics } from "./qc_overrides.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { prExtfuncs } from "../vm/edict.ts";
import { type Edict } from "../vm/progs.ts";
import type { Client } from "./state.ts";
import { sv } from "./state.ts";
import {
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import {
  pm_bunnyspeedcap,
  sv_accelerate,
  sv_altnoclip,
  sv_edgefriction,
  sv_friction,
  sv_idealpitchscale,
  sv_maxspeed,
  sv_stopspeed,
} from "../sim/server_cvars.ts";

// C's movement functions read the globals host_client and sv_player; here
// they take the client or its edict, as QuakeWorld's server passes the client.
// SV_RunClients still sets sv_player, which C reads where it isn't the moving
// edict: svWalkMove's waterjump test, and svSetIdealPitch for
// svWriteClientdataToMessage. A client's commands get theirs as the command
// context's client (svExecuteUserCommand), not a global.

const MAX_FORWARD = 6;

// module-level state (matching C static/global variables)
const wishdir = new Float32Array(3);
let wishspeed = 0;

// Cached buffers to avoid per-frame allocations (Golden Rule #4)
const _idealpitchZ = new Float32Array(MAX_FORWARD);
const _idealpitchTop = new Float32Array(3);
const _idealpitchBottom = new Float32Array(3);
const _idealpitchTrace = new Trace();
const _userfrictionTrace = new Trace();
const _airmoveWishvel = new Float32Array(3);
const _clientthinkVAngle = new Float32Array(3);
const _userfrictionStart = new Float32Array(3);
const _userfrictionStop = new Float32Array(3);

// world. C's unchecked float * globals: SV_ClientThink sets them before any
// move function reads them.
let angles: Float32Array = null!; // float *
let origin: Float32Array = null!; // float *
let velocity: Float32Array = null!; // float *

// qboolean in C: SV_ClientThink stores flags & FL_ONGROUND
let onground: boolean | number = false;

let cmd: Client["cmd"] = { forwardmove: 0, sidemove: 0, upmove: 0 };

// The roll a client's view gets (view_roll.ts), a call target tests stub
// (SV_User_TestHooks). In C it is a plain call; production binds it once, here.
let vCalcRoll = _vCalcRoll;

/** The call targets svUserTestHooks can replace. */
interface SvUserHooks {
  vCalcRoll?: typeof _vCalcRoll;
}

/**
 * Test-only: replaces vCalcRoll and returns the one it replaced, for the test
 * to pass back in its finally. Production code never calls it.
 */
export function svUserTestHooks(
  hooks: SvUserHooks,
): SvUserHooks {
  const prev: SvUserHooks = {};
  if (hooks.vCalcRoll !== undefined) {
    prev.vCalcRoll = vCalcRoll;
    vCalcRoll = hooks.vCalcRoll;
  }
  return prev;
}

/** @see WinQuake/sv_user.c SV_SetIdealPitch */
export function svSetIdealPitch(ent: Edict): void {
  // Use cached buffers instead of allocating per-call
  const z = _idealpitchZ;
  const top = _idealpitchTop;
  const bottom = _idealpitchBottom;

  if (!((ent.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  const angleval = ent.v.angles[YAW] * M_PI * 2 / 360;
  const sinval = Math.sin(angleval);
  const cosval = Math.cos(angleval);

  for (let i = 0; i < MAX_FORWARD; i++) {
    top[0] = ent.v.origin[0] + cosval * (i + 3) * 12;
    top[1] = ent.v.origin[1] + sinval * (i + 3) * 12;
    top[2] = ent.v.origin[2] +
      ent.v.view_ofs[2];

    bottom[0] = top[0];
    bottom[1] = top[1];
    bottom[2] = top[2] - 160;

    const tr = svMoveSeamInto(
      sv.world,
      top,
      vec3Origin,
      vec3Origin,
      bottom,
      MOVE_NOMONSTERS,
      ent,
      _idealpitchTrace,
    );
    if (tr.allsolid) {
      return; // looking at a wall, leave ideal the way is was
    }

    if (tr.fraction === 1) {
      return; // near a dropoff
    }

    z[i] = top[2] + tr.fraction * (bottom[2] - top[2]);
  }

  let dir = 0;
  let steps = 0;
  for (let j = 1; j < MAX_FORWARD; j++) {
    // C declares step and dir as int, so each height step is truncated
    const step = (z[j] - z[j - 1]) | 0;
    if (step > -ON_EPSILON && step < ON_EPSILON) {
      continue;
    }

    if (dir && (step - dir > ON_EPSILON || step - dir < -ON_EPSILON)) {
      return; // mixed changes
    }

    steps++;
    dir = step;
  }

  if (dir === 0) {
    ent.v.idealpitch = 0;
    return;
  }

  if (steps < 2) {
    return;
  }
  ent.v.idealpitch = -dir * sv_idealpitchscale.value;
}

/** @see WinQuake/sv_user.c SV_UserFriction */
export function svUserFriction(ent: Edict): void {
  const start = _userfrictionStart;
  const stop = _userfrictionStop;
  const speed = nqFrictionProbe(origin, velocity, ent.v.mins[2], start, stop);
  if (speed === 0) {
    return;
  }

  const trace = svMoveSeamInto(
    sv.world,
    start,
    vec3Origin,
    vec3Origin,
    stop,
    MOVE_NOMONSTERS,
    ent,
    _userfrictionTrace,
  );

  nqFriction(
    velocity,
    speed,
    trace.fraction === 1.0,
    sv_friction.value,
    sv_edgefriction.value,
    sv_stopspeed.value,
    hostTiming.hostFrametime,
  );
}

/** @see WinQuake/sv_user.c SV_WaterMove */
export function svWaterMove(ent: Edict, onladder = false): void {
  nqWaterMove(
    velocity,
    ent.v.v_angle,
    cmd.forwardmove,
    cmd.sidemove,
    cmd.upmove,
    onladder,
    ent.v.button2 !== 0,
    sv_maxspeed.value,
    sv_friction.value,
    sv_accelerate.value,
    hostTiming.hostFrametime,
  );
}

/** @see WinQuake/sv_user.c SV_WaterJump */
function svWaterJump(ent: Edict): void {
  if (
    sv.time > ent.v.teleport_time ||
    ent.v.waterlevel === 0
  ) {
    ent.v.flags = (ent.v.flags | 0) &
      ~FL_WATERJUMP;
    ent.v.teleport_time = 0;
  }

  ent.v.velocity[0] = ent.v.movedir[0];
  ent.v.velocity[1] = ent.v.movedir[1];
}

/** @see WinQuake/sv_user.c SV_AirMove */
export function svAirMove(ent: Edict): void {
  // Use cached buffer instead of allocating per-call
  const wishvel = _airmoveWishvel;
  // Not in id's: bug #5, see nq_move.ts capAcceleratedSpeed
  const speedcap = pm_bunnyspeedcap.value > 0 ?
    sv_maxspeed.value * pm_bunnyspeedcap.value :
    Infinity;

  wishspeed = nqWishVelocity(
    ent.v.angles,
    cmd.forwardmove,
    cmd.sidemove,
    cmd.upmove,
    sv.time < ent.v.teleport_time, // don't let you back into teleporter
    (ent.v.movetype | 0) === MOVETYPE_WALK,
    sv_maxspeed.value,
    wishvel,
    wishdir,
  );

  if (ent.v.movetype === MOVETYPE_NOCLIP) {
    // noclip
    vectorCopy(wishvel, velocity);
  } else if (onground) {
    svUserFriction(ent);
    nqAccelerate(
      velocity,
      wishdir,
      wishspeed,
      sv_accelerate.value,
      hostTiming.hostFrametime,
    );
  } else {
    // not on ground, so little effect on velocity
    nqAirAccelerate(
      velocity,
      wishvel,
      wishspeed,
      sv_accelerate.value,
      hostTiming.hostFrametime,
      speedcap,
    );
  }
}

/**
 * the move fields specify an intended velocity in pix/sec
 * the angle fields specify an exact angular motion in degrees
 * @see WinQuake/sv_user.c SV_ClientThink
 * @see FTEQW engine/server/sv_user.c SV_ClientThink
 */
export function svClientThink(client: Client, accelerate = true): void {
  const ent = client.edict!;
  // FTEQW: a progs' SV_PlayerPhysics replaces all of it, unless the progs
  // moves its players itself (SV_RunClientCommand)
  if (
    prExtfuncs.SV_PlayerPhysics !== 0 && prExtfuncs.SV_RunClientCommand === 0
  ) {
    svRunPlayerPhysics(client);
    return;
  }
  // Use cached buffer instead of allocating per-call
  const v_angle = _clientthinkVAngle;

  if (ent.v.movetype === MOVETYPE_NONE) {
    return;
  }

  onground = (ent.v.flags | 0) & FL_ONGROUND;

  origin = ent.v.origin;
  velocity = ent.v.velocity;

  nqDropPunchAngle(ent.v.punchangle, hostTiming.hostFrametime);

  // if dead, behave differently
  if (ent.v.health <= 0) {
    return;
  }

  // angles
  // show 1/3 the pitch angle and all the roll angle
  cmd = client.cmd;
  angles = ent.v.angles;

  vectorAdd(
    ent.v.v_angle,
    ent.v.punchangle,
    v_angle,
  );
  angles[ROLL] = vCalcRoll(
    ent.v.angles,
    ent.v.velocity,
  ) *
    4;
  if (ent.v.fixangle === 0) {
    angles[PITCH] = -v_angle[PITCH] / 3;
    angles[YAW] = v_angle[YAW];
  }

  // a pmove step: playerMove accelerates, after PlayerPreThink
  if (!accelerate) {
    return;
  }

  if ((ent.v.flags | 0) & FL_WATERJUMP) {
    svWaterJump(ent);
    return;
  }

  // walk
  //
  // johnfitz -- alternate noclip
  if (
    ent.v.movetype === MOVETYPE_NOCLIP &&
    sv_altnoclip.value !== 0
  ) {
    // johnfitz SV_NoclipMove
    nqNoclipMove(
      velocity,
      ent.v.v_angle,
      cmd.forwardmove,
      cmd.sidemove,
      cmd.upmove,
      sv_maxspeed.value,
    );
    return;
  }

  if (
    (ent.v.waterlevel >= 2 || client.onladder === true) &&
    (ent.v.movetype !== MOVETYPE_NOCLIP)
  ) {
    svWaterMove(ent, client.onladder === true);
    return;
  }

  svAirMove(ent);
}

/** Drops this module's scratch edicts for a new map (svClearPlayerScratch) */
export function svClearThinkScratch(): void {
  _idealpitchTrace.ent = null;
  _userfrictionTrace.ent = null;
}
