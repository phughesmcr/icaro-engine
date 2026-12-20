// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: NetQuake physics mode, one server frame run client-side

import {
  angleVectors,
  dotProduct,
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorScale,
} from "../mathlib.ts";
import {
  nqAccelerate,
  nqAirAccelerate,
  nqDropPunchAngle,
  nqFriction,
  nqFrictionProbe,
  nqNoclipMove,
  nqWaterMove,
  nqWishVelocity,
} from "../nq_move.ts";
import { nqFlyMove, type NqMover } from "../nq_phys.ts";
import {
  CONTENTS_CURRENT_0,
  CONTENTS_CURRENT_DOWN,
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SLIME,
  CONTENTS_WATER,
} from "../model/bspfile.ts";
import { PITCH, ROLL, YAW } from "../limits.ts";
import {
  BUTTON_JUMP,
  forward,
  movevars,
  playerMaxs,
  playerMins,
  PM_MOVETYPE_NOCLIP,
  PM_MOVETYPE_WALK,
  pmove,
  PmTrace,
  right,
  up,
} from "./pmove_state.ts";
import { insidePhysent, pointContents } from "./pmove_hull.ts";
import { nudgePosition } from "./pmove_position.ts";
import { checkVelocity } from "./pmove_slide.ts";
import { nqTraceMove } from "./pmove_trace.ts";

// Cached buffers to avoid per-call allocations (Golden Rule #4)
const _nqLadderAhead = new Float32Array(3);

// NETQUAKE PHYSICS MODE
//
// The Icaro server simulates players with NetQuake physics (client_think.ts /
// physics.ts, ported from WinQuake sv_user.c / sv_phys.c) plus the id1
// QuakeC PlayerPreThink, for a NOCLIP or FLY player; a WALK player moves by
// pmove on both sides (the server's pmove step). When pmove.nqphysics is
// set for one of those, PlayerMove runs this client-side copy of one
// NetQuake server frame for the player, so prediction agrees with the
// server:
//
// 	svClientThink    friction / acceleration, using last frame's
// 	                  FL_ONGROUND and waterlevel
// 	PlayerPreThink    QC WaterMove damping, checkWaterJump, PlayerJump
// 	svPhysicsClient svCheckVelocity, svCheckWater, then fly or noclip
//
// Traces go through nqTraceMove, which keeps svMoveInto's results for a trace
// that starts in solid. The QuakeC parts round each operation to float32,
// as the QC VM does.
//
// What still cannot match client-side is listed in pmNQPlayerMove.

const _nqWishvel = new Float32Array(3);
const _nqWishdir = new Float32Array(3);
const _nqStart = new Float32Array(3);
const _nqStop = new Float32Array(3);
const _nqPoint = new Float32Array(3);
const _nqFlatforward = new Float32Array(3);
const _nqEnd = new Float32Array(3);

/**
 * V_CalcRoll (WinQuake view.c), which SV_ClientThink uses to roll the
 * player's angles by up to 4 * cl_rollangle while strafing. The roll
 * tilts the right vector, so it changes strafe acceleration slightly.
 */
function pmNQCalcRoll(angles: Vec3Read, velocity: Vec3Read): number {
  angleVectors(angles, forward, right, up);
  let side = dotProduct(velocity, right);
  const sign = side < 0 ? -1 : 1;
  side = Math.abs(side);

  const value = movevars.rollangle;
  if (side < movevars.rollspeed) {
    side = side * value / movevars.rollspeed;
  } else {
    side = value;
  }

  return side * sign;
}

/**
 * SV_UserFriction (WinQuake sv_user.c), with nq_move.ts's kernels. Unlike
 * PM_Friction: 2D speed, edge probe is a point trace through hull 0, edge
 * factor is the edgefriction cvar, no water branch (svWaterMove has its own).
 */
function pmNQUserFriction() {
  const start = _nqStart;
  const stop = _nqStop;
  const speed = nqFrictionProbe(
    pmove.origin,
    pmove.velocity,
    playerMins[2],
    start,
    stop,
  );
  if (speed === 0) {
    return;
  }

  const trace = nqTraceMove(start, stop, true);

  nqFriction(
    pmove.velocity,
    speed,
    trace.fraction === 1,
    movevars.friction,
    movevars.edgefriction,
    movevars.stopspeed,
    pmove.work.frametime,
  );
}

/**
 * SV_AirMove (WinQuake sv_user.c), with nq_move.ts's kernels. The wish
 * direction comes from ent->v.angles, whose pitch is -v_angle/3.
 */
function pmNQAirMove() {
  const wishvel = _nqWishvel;
  const wishdir = _nqWishdir;
  // pm_bunnyspeedcap (nq_move.ts capAcceleratedSpeed)
  const speedcap = movevars.bunnyspeedcap > 0 ?
    movevars.maxspeed * movevars.bunnyspeedcap :
    Infinity;
  const wishspeed = nqWishVelocity(
    pmove.entangles,
    pmove.cmd.forwardmove,
    pmove.cmd.sidemove,
    pmove.cmd.upmove,
    pmove.teleporttime > 0, // sv.time < teleport_time
    pmove.movetype === PM_MOVETYPE_WALK,
    movevars.maxspeed,
    wishvel,
    wishdir,
  );

  if (pmove.movetype === PM_MOVETYPE_NOCLIP) {
    // noclip
    vectorCopy(wishvel, pmove.velocity);
  } else if (pmove.onground) {
    pmNQUserFriction();
    nqAccelerate(
      pmove.velocity,
      wishdir,
      wishspeed,
      movevars.accelerate,
      pmove.work.frametime,
    );
  } else {
    // not on ground, so little effect on velocity
    nqAirAccelerate(
      pmove.velocity,
      wishvel,
      wishspeed,
      movevars.accelerate,
      pmove.work.frametime,
      speedcap,
    );
  }
}

/**
 * SV_ClientThink (WinQuake sv_user.c). pmove.angles is v_angle (the
 * quantised angles the server read from clc_move).
 */
function pmNQClientThink() {
  // DropPunchAngle. The start value is the punchangle of the last
  // svc_clientdata; the QC may set a new one later, which is not predicted.
  const punch = pmove.punchangle;
  nqDropPunchAngle(punch, pmove.work.frametime);

  // show 1/3 the pitch angle and all the roll angle, of v_angle +
  // punchangle (a float32 vector in svClientThink, so the sum is rounded
  // before the divide). vCalcRoll reads ent->v.angles as the last frame
  // left them.
  const angles = pmove.entangles;
  const pitch = -Math.fround(pmove.angles[PITCH] + punch[PITCH]) / 3;
  const yaw = pmove.angles[YAW] + punch[YAW];
  if (pmove.nqvalid !== true) {
    // no NQ step has run from this state: last frame's angles are not
    // known, so this frame's stand in for them
    angles[PITCH] = pitch;
    angles[YAW] = yaw;
    angles[ROLL] = 0;
  }
  angles[ROLL] = pmNQCalcRoll(angles, pmove.velocity) * 4;
  angles[PITCH] = pitch;
  angles[YAW] = yaw;

  // FL_WATERJUMP is pmove.waterjumptime > 0; it counts down the two
  // seconds the QC sets in ent->v.teleport_time.
  if (pmove.waterjumptime > 0) {
    // svWaterJump
    // svWaterJump ends it once sv.time > teleport_time. At exactly 0 the
    // flag would still be set, but waterjumptime > 0 stands for the flag,
    // and the server's float32 teleport_time of a sv.time the client
    // doesn't know blurs that boundary anyway.
    pmove.waterjumptime -= pmove.work.frametime;
    if (pmove.waterjumptime <= 0 || pmove.work.waterlevel === 0) {
      pmove.waterjumptime = 0;
      pmove.teleporttime = 0; // svWaterJump clears teleport_time
    }
    pmove.velocity[0] = pmove.movedir[0];
    pmove.velocity[1] = pmove.movedir[1];
    return;
  }

  // walk
  // johnfitz -- alternate noclip
  if (pmove.movetype === PM_MOVETYPE_NOCLIP && movevars.altnoclip !== 0) {
    // SV_NoclipMove (johnfitz): v_angle is pmove.angles
    nqNoclipMove(
      pmove.velocity,
      pmove.angles,
      pmove.cmd.forwardmove,
      pmove.cmd.sidemove,
      pmove.cmd.upmove,
      movevars.maxspeed,
    );
    return;
  }

  if (
    (pmove.work.waterlevel >= 2 || pmove.work.onladder) &&
    pmove.movetype !== PM_MOVETYPE_NOCLIP
  ) {
    // SV_WaterMove: full-pitch v_angle (pmove.angles)
    nqWaterMove(
      pmove.velocity,
      pmove.angles,
      pmove.cmd.forwardmove,
      pmove.cmd.sidemove,
      pmove.cmd.upmove,
      pmove.work.onladder,
      (pmove.cmd.buttons & BUTTON_JUMP) !== 0,
      movevars.maxspeed,
      movevars.friction,
      movevars.accelerate,
      pmove.work.frametime,
    );
    return;
  }

  pmNQAirMove();
}

/**
 * id1 QuakeC CheckWaterJump (client.qc), called from PlayerPreThink when
 * waterlevel == 2. Uses two traceline ( ..., TRUE, ... ) point traces where
 * QW pmove uses point contents. The QC's normalize ( v_forward ) discards
 * its result (so in id1's, LibreQuake's and the rerelease's progs.dat), so
 * the probe reaches 24 * cos ( pitch ) units, not 24. Each QC operation
 * rounds to float32.
 */
function pmNQCheckWaterJump() {
  // makevectors ( self.angles ); v_forward_z = 0
  angleVectors(pmove.entangles, forward, right, up);
  const flat = _nqFlatforward;
  flat[0] = forward[0];
  flat[1] = forward[1];
  flat[2] = 0;

  const start = _nqStart;
  const end = _nqStop;
  vectorCopy(pmove.origin, start);
  start[2] += 8;
  for (let i = 0; i < 3; i++) {
    end[i] = start[i] + Math.fround(flat[i] * 24);
  }

  let trace = nqTraceMove(start, end, true);
  if (Math.fround(trace.fraction) < 1) {
    // solid at waist
    start[2] = Math.fround(start[2] + playerMaxs[2]) - 8;
    for (let i = 0; i < 3; i++) {
      end[i] = start[i] + Math.fround(flat[i] * 24);
    }
    vectorScale(trace.plane.normal, -50, pmove.movedir);
    trace = nqTraceMove(start, end, true);
    if (Math.fround(trace.fraction) === 1) {
      // open at eye level
      pmove.waterjumptime = 2; // FL_WATERJUMP
      pmove.teleporttime = 2; // teleport_time = time + 2
      pmove.velocity[2] = 225;
      pmove.oldbuttons |= BUTTON_JUMP; // clear FL_JUMPRELEASED
    }
  }
}

/**
 * id1 QuakeC PlayerJump (client.qc). Runs after svClientThink, so the jump
 * frame gets ground friction and acceleration before the +270.
 * FL_JUMPRELEASED is !( pmove.oldbuttons & BUTTON_JUMP ).
 */
function pmNQPlayerJump() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  if (pmove.work.waterlevel >= 2) {
    if (pmove.work.watertype === CONTENTS_WATER) {
      pmove.velocity[2] = 100;
    } else if (pmove.work.watertype === CONTENTS_SLIME) {
      pmove.velocity[2] = 80;
    } else {
      pmove.velocity[2] = 50;
    }
    return;
  }

  if (!pmove.onground) {
    return;
  }

  if (pmove.oldbuttons & BUTTON_JUMP) {
    return; // don't pogo stick
  }

  pmove.oldbuttons |= BUTTON_JUMP;
  pmove.onground = false; // don't stairwalk
  pmove.velocity[2] += 270;
}

/**
 * SV_CheckWater (WinQuake sv_phys.c). Currents count as water, as in
 * svPointContents. Returns true when waterlevel > 1.
 */
function pmNQCheckWater(yaw: number) {
  pmove.work.onladder = ladderAheadOfPlayer(yaw);

  const point = _nqPoint;
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];
  point[2] = pmove.origin[2] + playerMins[2] + 1;

  pmove.work.waterlevel = 0;
  pmove.work.watertype = CONTENTS_EMPTY;

  let cont = pmNQPointContents(point);
  if (cont <= CONTENTS_WATER) {
    pmove.work.watertype = cont;
    pmove.work.waterlevel = 1;
    point[2] = pmove.origin[2] + (playerMins[2] + playerMaxs[2]) * 0.5;
    cont = pmNQPointContents(point);
    if (cont <= CONTENTS_WATER) {
      pmove.work.waterlevel = 2;
      point[2] = pmove.origin[2] + 22; // view_ofs
      cont = pmNQPointContents(point);
      if (cont <= CONTENTS_WATER) {
        pmove.work.waterlevel = 3;
      }
    }
  }

  return pmove.work.waterlevel > 1;
}

/**
 * physics.ts ladderAhead: in a ladder volume with something solid just
 * ahead of the facing `yaw`.
 */
export function ladderAheadOfPlayer(yaw: number): boolean {
  let inside = false;
  for (let i = 1; i < pmove.numphysent && !inside; i++) {
    const pe = pmove.physents[i];
    inside = pe.contents === CONTENTS_LADDER &&
      insidePhysent(pe, pmove.origin, true);
  }
  if (!inside) {
    return false;
  }

  const ahead = _nqLadderAhead;
  vectorCopy(pmove.origin, ahead);
  ahead[0] += 24 * Math.cos((Math.PI / 180) * yaw);
  ahead[1] += 24 * Math.sin((Math.PI / 180) * yaw);
  return nqTraceMove(pmove.origin, ahead, false).fraction < 1;
}

// SV_PointContents (WinQuake world.c): world hull 0, currents become water
function pmNQPointContents(p: Vec3Read): number {
  const cont = pointContents(p);
  if (cont <= CONTENTS_CURRENT_0 && cont >= CONTENTS_CURRENT_DOWN) {
    return CONTENTS_WATER;
  }
  return cont;
}

/**
 * SV_PushEntity (WinQuake sv_phys.c) for the player: trace the hull by
 * push and take the end position, even when the trace starts in solid.
 */
function pmNQPushEntity(push: Vec3Read): PmTrace {
  vectorAdd(pmove.origin, push, _nqEnd);
  const trace = nqTraceMove(pmove.origin, _nqEnd, false);
  vectorCopy(trace.endpos, pmove.origin);
  return trace;
}

/**
 * What SV_FlyMove (nq_phys.ts nqFlyMove) does with the predicted player:
 * trace the physents (nqTraceMove), ground on a brush physent, and run no
 * touch or impact functions, which the client doesn't have
 */
const PM_NQ_MOVER: NqMover<null, PmTrace> = {
  trace(_self, start, end) {
    return nqTraceMove(start, end, false);
  },
  push(_self, push) {
    return pmNQPushEntity(push);
  },
  hit(_self, trace) {
    // any physent is ground, as in QW: this arm moves only the player (a
    // non-WALK movetype, the client has no monsters), and the server grounds
    // a client on any solid entity whatever its movetype (svMover.hit)
    if (trace.plane.normal[2] > 0.7 && trace.ent >= 0) {
      pmove.onground = true;
    }
  },
  impact() {
    return true;
  },
  onGround() {
    return pmove.onground;
  },
  leaveGround() {
    pmove.onground = false;
  },
  waterlevel() {
    return pmove.work.waterlevel;
  },
  canStep() {
    // only nqWalkMove asks, and a WALK player takes pmove's arm
    return false;
  },
  land() {
    // only nqWalkMove's step-up calls it, which doesn't run here
  },
};

/**
 * One NetQuake server frame for a NOCLIP or FLY player, in server order
 * (Host_ServerFrame: svRunClients, then svPhysics). In: pmove.origin,
 * velocity, angles (v_angle), cmd, onground, waterlevel / watertype (-1 =
 * recompute), entangles, nqvalid, movedir, waterjumptime, oldbuttons,
 * movetype. Out: the same fields.
 *
 * Also in/out: teleporttime (seconds of teleport_time left) and punchangle.
 * They come from svc_playerinfo PF_TELEPORT and svc_clientdata, and tick down
 * here as they do on the server.
 *
 * entangles (ent->v.angles, which vCalcRoll reads) is never sent: it is
 * carried from the last predicted step, and until one has run (nqvalid
 * false) this frame's angles stand in for it.
 *
 * nudgePosition runs first, as in QW pmove: PROTOCOL_ICARO sends origins in
 * eighths, and the rounding can leave a player that the server has clear
 * just inside a wall.
 *
 * Not modelled, because the client is never told the inputs:
 * 	- QC changes after the last update: to punchangle, teleport_time,
 * 	  velocity, or pausetime (PlayerPreThink stops the player while
 * 	  time < pausetime)
 * 	- fixangle: the server sends it as svc_setangle, which sets the view
 * 	  angles the next commands carry; nothing is predicted for it
 * 	- PlayerPreThink in noclip: checkWaterJump and PlayerJump read a
 * 	  waterlevel svCheckWater no longer updates there, and the server
 * 	  doesn't send it
 * 	- touch / impact functions, triggers
 * 	- dead players: clPredictMove does not predict them
 * 	- a progs.dat whose PlayerPreThink isn't id1's: this models id1's
 * 	  WaterMove drag, checkWaterJump and PlayerJump
 */
export function pmNQPlayerMove() {
  if (pmove.movetype === PM_MOVETYPE_NOCLIP) {
    // svAirMove sets velocity to wishvel; svPhysicsClient then
    // moves without clipping
    vectorCopy(pmove.cmd.angles, pmove.angles);
    if (pmove.waterlevel < 0) {
      pmove.work.waterlevel = 0;
      pmove.work.watertype = CONTENTS_EMPTY;
    } else {
      pmove.work.waterlevel = pmove.waterlevel;
      pmove.work.watertype = pmove.watertype;
    }
    pmove.work.onladder = false;
    pmNQClientThink();
    vectorMA(pmove.origin, pmove.work.frametime, pmove.velocity, pmove.origin);
    pmove.nqvalid = true;
    pmove.work.onground = pmove.onground ? 0 : -1;
    return;
  }

  nudgePosition(false); // NetQuake's server doesn't snap

  // v_angle is the command's angles
  vectorCopy(pmove.cmd.angles, pmove.angles);

  // last frame's svCheckWater result
  if (pmove.waterlevel < 0) {
    pmNQCheckWater(pmove.angles[YAW]);
  } else {
    pmove.work.waterlevel = pmove.waterlevel;
    pmove.work.watertype = pmove.watertype;
    pmove.work.onladder = pmove.onladder;
  }

  // svRunClients -> svClientThink
  pmNQClientThink();

  // svPhysicsClient -> QC PlayerPreThink

  // QC WaterMove: extra water drag,
  // self.velocity = self.velocity - 0.8*self.waterlevel*frametime*self.velocity
  if (pmove.work.waterlevel !== 0 && !(pmove.waterjumptime > 0)) {
    const scale = Math.fround(
      Math.fround(Math.fround(0.8) * pmove.work.waterlevel) *
        Math.fround(pmove.work.frametime),
    );
    for (let i = 0; i < 3; i++) {
      pmove.velocity[i] -= Math.fround(scale * pmove.velocity[i]);
    }
  }

  if (pmove.work.waterlevel === 2) {
    pmNQCheckWaterJump();
  }

  if (pmove.cmd.buttons & BUTTON_JUMP) {
    pmNQPlayerJump();
  } else {
    pmove.oldbuttons &= ~BUTTON_JUMP; // FL_JUMPRELEASED
  }

  // svPhysicsClient

  checkVelocity();

  // MOVETYPE_FLY: SV_FlyMove
  nqFlyMove(
    PM_NQ_MOVER,
    null,
    pmove.origin,
    pmove.velocity,
    pmove.work.frametime,
    null,
  );

  pmove.waterlevel = pmove.work.waterlevel;
  pmove.onladder = pmove.work.onladder;
  pmove.watertype = pmove.work.watertype;
  pmove.nqvalid = true;
  pmove.work.onground = pmove.onground ? 0 : -1;
}
