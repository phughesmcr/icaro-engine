// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: clipping velocity, sliding, friction, acceleration and spectator movement

import {
  crossProduct,
  dotProduct,
  type Vec3Read,
  type Vec3Write,
  vectorCopy,
  vectorLength,
  vectorMA,
  vectorNormalize,
  vectorScale,
} from "../mathlib.ts";
import { capAcceleratedSpeed } from "../nq_move.ts";
import { NQFIX_MAXVELOCITY_LENGTH } from "../phys_cvars.ts";
import { clampVelocity } from "../check_velocity.ts";
import {
  forward,
  movevars,
  playerMins,
  PM_MOVETYPE_FLY,
  pmove,
  right,
} from "./pmove_state.ts";
import { nqTraceMove, tookPortal, tracePlayerPortals } from "./pmove_trace.ts";

const STOP_EPSILON = 0.1;
const MAX_CLIP_PLANES = 5;

const _pmFlymoveOriginalVelocity = new Float32Array(3);
const _pmFlymovePrimalVelocity = new Float32Array(3);
const _pmFlymoveEnd = new Float32Array(3);
const _pmFlymoveDir = new Float32Array(3);
const _pmFlymovePlanes: Float32Array[] = [];
for (let i = 0; i < MAX_CLIP_PLANES; i++) {
  _pmFlymovePlanes[i] = new Float32Array(3);
}

const _pmFrictionStart = new Float32Array(3);
const _pmFrictionStop = new Float32Array(3);

const _pmSpectatorWishvel = new Float32Array(3);
const _pmSpectatorWishdir = new Float32Array(3);

/**
 * Slide off of the impacting object
 * returns the blocked flags (1 = floor, 2 = step / wall)
 * @see QW/client/pmove.c PM_ClipVelocity
 */
function pmClipVelocity(
  inv: Vec3Read,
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

  const backoff = dotProduct(inv, normal) * overbounce;

  for (let i = 0; i < 3; i++) {
    const change = normal[i] * backoff;
    out[i] = inv[i] - change;
    if (out[i] > -STOP_EPSILON && out[i] < STOP_EPSILON) {
      out[i] = 0;
    }
  }

  return blocked;
}

/**
 * The basic solid body movement clip that slides along multiple planes
 * @see QW/client/pmove.c PM_FlyMove
 */
export function pmFlyMove() {
  const numbumps = 4;
  let blocked = 0;

  // Use cached buffers instead of allocating per-call
  const originalVelocity = _pmFlymoveOriginalVelocity;
  const primalVelocity = _pmFlymovePrimalVelocity;
  vectorCopy(pmove.velocity, originalVelocity);
  vectorCopy(pmove.velocity, primalVelocity);

  const planes = _pmFlymovePlanes;
  let numplanes = 0;

  let timeLeft = pmove.work.frametime;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    const end = _pmFlymoveEnd;
    for (let i = 0; i < 3; i++) {
      end[i] = pmove.origin[i] + timeLeft * pmove.velocity[i];
    }

    const trace = tracePlayerPortals(pmove.origin, end);
    const crossed = tookPortal >= 0;
    if (crossed) {
      // made progress, but through a portal: the rest of the move is the
      // exit trace's, with the turned velocity
      timeLeft -= timeLeft * tookPortal;
      vectorCopy(pmove.velocity, primalVelocity);
      vectorCopy(pmove.velocity, originalVelocity);
      numplanes = 0;
    }

    if (trace.startsolid || trace.allsolid) {
      // entity is trapped in another solid
      pmove.velocity.fill(0);
      return 3;
    }

    if (trace.fraction > 0 || crossed) {
      // actually covered some distance
      vectorCopy(trace.endpos, pmove.origin);
      numplanes = 0;
    }

    if (trace.fraction === 1) {
      break; // moved the entire distance
    }

    // save entity for contact
    if (pmove.numtouch < pmove.touchindex.length) {
      pmove.touchindex[pmove.numtouch] = trace.ent;
      pmove.numtouch++;
    }

    if (trace.plane.normal[2] > 0.7) {
      blocked |= 1; // floor
    }
    if (trace.plane.normal[2] === 0) {
      blocked |= 2; // step
    }

    timeLeft -= timeLeft * trace.fraction;

    // clipped to another plane
    if (numplanes >= MAX_CLIP_PLANES) {
      // this shouldn't really happen
      pmove.velocity.fill(0);
      break;
    }

    vectorCopy(trace.plane.normal, planes[numplanes]);
    numplanes++;

    // modify original_velocity so it parallels all of the clip planes
    let i;
    for (i = 0; i < numplanes; i++) {
      pmClipVelocity(originalVelocity, planes[i], pmove.velocity, 1);
      let j;
      for (j = 0; j < numplanes; j++) {
        if (j !== i) {
          if (dotProduct(pmove.velocity, planes[j]) < 0) {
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
    } else {
      // go along the crease
      if (numplanes !== 2) {
        pmove.velocity.fill(0);
        break;
      }
      const dir = _pmFlymoveDir;
      crossProduct(planes[0], planes[1], dir);
      // Deviation: QW doesn't normalise it, so a crease at 135 degrees halves
      // the velocity along it each frame and a player hangs there.
      // DarkPlaces' SV_FlyMove normalises.
      vectorNormalize(dir);
      const d = dotProduct(dir, pmove.velocity);
      vectorScale(dir, d, pmove.velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny oscillations in sloping corners
    if (dotProduct(pmove.velocity, primalVelocity) <= 0) {
      pmove.velocity.fill(0);
      break;
    }
  }

  if (pmove.waterjumptime > 0) {
    vectorCopy(primalVelocity, pmove.velocity);
  }

  return blocked;
}

/**
 * Handles both ground friction and water friction
 * @see QW/client/pmove.c PM_Friction
 */
export function pmFriction() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  const vel = pmove.velocity;

  const speed = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
  if (speed < 1) {
    vel[0] = 0;
    vel[1] = 0;
    if (pmFlying()) {
      vel[2] = 0;
    }
    return;
  }

  let friction = movevars.friction;

  // if the leading edge is over a dropoff, increase friction. Deviation: QW
  // traces the player's box, which starts below the floor of its own hull
  // and so almost never finds a ledge, and doubles friction whatever
  // edgefriction says. This is NetQuake's SV_UserFriction (a point trace, the
  // cvar's value) with Quakespasm-Spiked's rule that a trace starting inside
  // solid isn't a ledge; NetQuake looks at the fraction alone.
  if (pmove.work.onground !== -1 && movevars.edgefriction !== 1) {
    const start = _pmFrictionStart;
    const stop = _pmFrictionStop;
    start[0] = stop[0] = pmove.origin[0] + vel[0] / speed * 16;
    start[1] = stop[1] = pmove.origin[1] + vel[1] / speed * 16;
    start[2] = pmove.origin[2] + playerMins[2];
    stop[2] = start[2] - 34;

    const trace = nqTraceMove(start, stop, true);

    if (trace.fraction === 1 && !trace.startsolid) {
      friction *= movevars.edgefriction;
    }
  }

  let drop = 0;

  if (pmove.work.waterlevel >= 2) {
    // apply water friction, even if in fly mode
    drop += speed * movevars.waterfriction * pmove.work.waterlevel *
      pmove.work.frametime;
  } else if (pmFlying()) {
    // Quakespasm-Spiked's fly friction
    drop += speed * PM_FLYFRICTION * pmove.work.frametime;
  } else if (pmove.work.onground !== -1) {
    // apply ground friction
    const control = speed < movevars.stopspeed ? movevars.stopspeed : speed;
    drop += control * friction * pmove.work.frametime;
  }

  // scale the velocity
  let newspeed = speed - drop;
  if (newspeed < 0) {
    newspeed = 0;
  }
  newspeed /= speed;

  vel[0] = vel[0] * newspeed;
  vel[1] = vel[1] * newspeed;
  vel[2] = vel[2] * newspeed;
}

/** @see QW/client/pmove.c PM_Accelerate */
export function pmAccelerate(
  wishdir: Vec3Read,
  wishspeed: number,
  accel: number,
) {
  if (pmove.dead) {
    return;
  }
  if (pmove.waterjumptime > 0) {
    return;
  }

  const currentspeed = dotProduct(pmove.velocity, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) {
    return;
  }

  let accelspeed = accel * pmove.work.frametime * wishspeed;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }
}

/** @see QW/client/pmove.c PM_AirAccelerate */
export function pmAirAccelerate(
  wishdir: Vec3Read,
  wishspeed: number,
  accel: number,
) {
  if (pmove.dead) {
    return;
  }
  if (pmove.waterjumptime > 0) {
    return;
  }

  let wishspd = wishspeed;
  if (wishspd > 30) {
    wishspd = 30;
  }

  const currentspeed = dotProduct(pmove.velocity, wishdir);
  const addspeed = wishspd - currentspeed;
  if (addspeed <= 0) {
    return;
  }

  let accelspeed = accel * wishspeed * pmove.work.frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  const oldx = pmove.velocity[0];
  const oldy = pmove.velocity[1];
  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }
  // pm_bunnyspeedcap, as Quakespasm-Spiked caps QuakeWorld's air control
  if (movevars.bunnyspeedcap > 0) {
    capAcceleratedSpeed(
      pmove.velocity,
      oldx,
      oldy,
      movevars.maxspeed * movevars.bunnyspeedcap,
    );
  }
}

/**
 * Whether this move is Quakespasm-Spiked's PM_FLY: a FLY player on pmove's
 * own arm, which only runstandardplayerphysics (#347) runs. A FLY player
 * on a pmove step takes NetQuake's arm (pmNQPlayerMove) instead.
 */
export function pmFlying(): boolean {
  return pmove.movetype === PM_MOVETYPE_FLY;
}

/**
 * Quakespasm-Spiked's fly friction, its pm_flyfriction cvar's default.
 * Deviation: a constant, since the movevars don't carry it.
 */
const PM_FLYFRICTION = 4;

/**
 * NetQuake's velocity clamp (svCheckVelocity's, on the movevars), with
 * QuakeSpasm's NaN checks and without the per-frame print: both arms run it after the jumps, as svPhysicsClient
 * runs it after PlayerPreThink's
 * @see WinQuake/sv_phys.c SV_CheckVelocity
 */
export function checkVelocity(): void {
  clampVelocity(
    pmove.velocity,
    pmove.origin,
    movevars.maxvelocity,
    (movevars.gameplayfix & NQFIX_MAXVELOCITY_LENGTH) !== 0,
  );
}

/** @see QW/client/pmove.c SpectatorMove */
export function spectatorMove() {
  // friction
  const speed = vectorLength(pmove.velocity);
  if (speed < 1) {
    pmove.velocity.fill(0);
  } else {
    const friction = movevars.friction * 1.5; // extra friction
    const control = speed < movevars.stopspeed ? movevars.stopspeed : speed;
    const drop = control * friction * pmove.work.frametime;

    // scale the velocity
    let newspeed = speed - drop;
    if (newspeed < 0) {
      newspeed = 0;
    }
    newspeed /= speed;

    vectorScale(pmove.velocity, newspeed, pmove.velocity);
  }

  // accelerate
  const fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;

  vectorNormalize(forward);
  vectorNormalize(right);

  const wishvel = _pmSpectatorWishvel;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  wishvel[2] += pmove.cmd.upmove;

  const wishdir = _pmSpectatorWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  // clamp to server defined max speed
  if (wishspeed > movevars.spectatormaxspeed) {
    vectorScale(wishvel, movevars.spectatormaxspeed / wishspeed, wishvel);
    wishspeed = movevars.spectatormaxspeed;
  }

  const currentspeed = dotProduct(pmove.velocity, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) {
    return;
  }

  let accelspeed = movevars.accelerate * pmove.work.frametime * wishspeed;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }

  // move
  vectorMA(pmove.origin, pmove.work.frametime, pmove.velocity, pmove.origin);
}
