// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c
/**
 * NetQuake's player movement from a command, the parts with no trace: one
 * copy run by the server (sv_user.ts) and by the client's prediction of it
 * (pmove.ts pmNQ*), so the two give the same float32 velocities. Each takes
 * its vectors, the move and the cvars (or the movevars the client was sent)
 * as arguments; the callers do the edge-friction trace and choose the branch,
 * as SV_ClientThink and SV_AirMove do.
 *
 * Every vector is a Float32Array, as an edict's fields are, and each kernel
 * keeps its C function's order of operations: SV_Accelerate multiplies
 * accelerate * frametime * wishspeed, SV_AirAccelerate and SV_WaterMove
 * accelerate * wishspeed * frametime.
 *
 * @module
 */

import {
  angleVectors,
  dotProduct,
  type Vec3Read,
  vectorCopy,
  vectorLength,
  vectorNormalize,
  vectorScale,
} from "./mathlib.ts";

const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);
const _waterWishvel = new Float32Array(3);
const _airWishvel = new Float32Array(3);

/**
 * SV_UserFriction's probe: fills start and stop with the line traced down
 * from 16 units ahead of the player's feet, and returns the horizontal speed
 * (0: no friction, and nothing to trace)
 * @see WinQuake/sv_user.c SV_UserFriction
 */
export function nqFrictionProbe(
  origin: Vec3Read,
  velocity: Vec3Read,
  minsZ: number,
  start: Float32Array,
  stop: Float32Array,
): number {
  const speed = Math.sqrt(
    velocity[0] * velocity[0] + velocity[1] * velocity[1],
  );
  if (speed === 0) {
    return 0;
  }

  // if the leading edge is over a dropoff, increase friction
  start[0] = stop[0] = origin[0] + velocity[0] / speed * 16;
  start[1] = stop[1] = origin[1] + velocity[1] / speed * 16;
  start[2] = origin[2] + minsZ;
  stop[2] = start[2] - 34;
  return speed;
}

/**
 * SV_UserFriction after its probe: speed is nqFrictionProbe's, and edge
 * whether the probe found nothing below
 * @see WinQuake/sv_user.c SV_UserFriction
 */
export function nqFriction(
  velocity: Float32Array,
  speed: number,
  edge: boolean,
  friction: number,
  edgefriction: number,
  stopspeed: number,
  frametime: number,
): void {
  const f = edge ? friction * edgefriction : friction;

  // apply friction
  const control = speed < stopspeed ? stopspeed : speed;
  let newspeed = speed - frametime * control * f;

  if (newspeed < 0) {
    newspeed = 0;
  }
  newspeed /= speed;

  velocity[0] = velocity[0] * newspeed;
  velocity[1] = velocity[1] * newspeed;
  velocity[2] = velocity[2] * newspeed;
}

/**
 * Bug #5 (sv_gameplayfix_maxspeedcap, an opt-in deviation from id's
 * SV_Accelerate and SV_AirAccelerate): after an acceleration, the horizontal
 * speed may not be above the greater of speedcap (sv_maxspeed) and what it
 * was before, so strafing, bunnyhopping and wall-hugging cannot build speed,
 * while a rocket jump's or a knockback's velocity (already above the cap) is
 * kept, not cut. Only the acceleration is limited, never the velocity.
 * Infinity (the default) does nothing.
 */
function capAcceleratedSpeed(
  velocity: Float32Array,
  oldx: number,
  oldy: number,
  speedcap: number,
): void {
  const old2 = oldx * oldx + oldy * oldy;
  const limit = speedcap * speedcap > old2 ? speedcap : Math.sqrt(old2);
  const new2 = velocity[0] * velocity[0] + velocity[1] * velocity[1];
  if (new2 > limit * limit) {
    const scale = limit / Math.sqrt(new2);
    velocity[0] *= scale;
    velocity[1] *= scale;
  }
}

/** @see WinQuake/sv_user.c SV_Accelerate */
export function nqAccelerate(
  velocity: Float32Array,
  wishdir: Vec3Read,
  wishspeed: number,
  accelerate: number,
  frametime: number,
  speedcap = Infinity,
): void {
  const currentspeed = dotProduct(velocity, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) {
    return;
  }
  let accelspeed = accelerate * frametime * wishspeed;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  const oldx = velocity[0];
  const oldy = velocity[1];
  for (let i = 0; i < 3; i++) {
    velocity[i] += accelspeed * wishdir[i];
  }
  if (speedcap !== Infinity) {
    capAcceleratedSpeed(velocity, oldx, oldy, speedcap);
  }
}

/**
 * The direction is wishveloc normalised again (not SV_AirMove's wishdir, made
 * before capping, which can differ in the last float bit), capped at 30, and
 * the acceleration scales by SV_AirMove's capped wishspeed, as C uses the
 * global, not its local wishspd
 * @see WinQuake/sv_user.c SV_AirAccelerate
 */
export function nqAirAccelerate(
  velocity: Float32Array,
  wishveloc: Vec3Read,
  wishspeed: number,
  accelerate: number,
  frametime: number,
  speedcap = Infinity,
): void {
  const wishvel = _airWishvel;
  vectorCopy(wishveloc, wishvel);

  let wishspd = vectorNormalize(wishvel);
  if (wishspd > 30) {
    wishspd = 30;
  }
  const currentspeed = dotProduct(velocity, wishvel);
  const addspeed = wishspd - currentspeed;
  if (addspeed <= 0) {
    return;
  }
  let accelspeed = accelerate * wishspeed * frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  const oldx = velocity[0];
  const oldy = velocity[1];
  for (let i = 0; i < 3; i++) {
    velocity[i] += accelspeed * wishvel[i];
  }
  if (speedcap !== Infinity) {
    capAcceleratedSpeed(velocity, oldx, oldy, speedcap);
  }
}

/**
 * SV_AirMove's wish: wishvel from angles (an edict's angles, whose pitch is
 * -v_angle / 3: z is zeroed when walking and not renormalised, so looking up
 * or down slows the player) capped at maxspeed, wishdir its direction before
 * the cap. Returns the capped wishspeed. noBack drops a backward move, C's
 * "hack to not let you back into teleporter".
 * @see WinQuake/sv_user.c SV_AirMove
 */
export function nqWishVelocity(
  angles: Vec3Read,
  forwardmove: number,
  sidemove: number,
  upmove: number,
  noBack: boolean,
  walk: boolean,
  maxspeed: number,
  wishvel: Float32Array,
  wishdir: Float32Array,
): number {
  angleVectors(angles, _forward, _right, _up);

  const fmove = noBack && forwardmove < 0 ? 0 : forwardmove;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = _forward[i] * fmove + _right[i] * sidemove;
  }

  if (!walk) {
    wishvel[2] = upmove;
  } else {
    wishvel[2] = 0;
  }

  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);
  if (wishspeed > maxspeed) {
    vectorScale(wishvel, maxspeed / wishspeed, wishvel);
    wishspeed = maxspeed;
  }
  return wishspeed;
}

/**
 * Swimming, and (Quakespasm-Spiked) climbing a ladder: vAngle is the view's
 * full pitch, jump the jump button (a ladder's climb)
 * @see WinQuake/sv_user.c SV_WaterMove
 * @see Quakespasm-Spiked Quake/sv_user.c SV_WaterMove
 */
export function nqWaterMove(
  velocity: Float32Array,
  vAngle: Vec3Read,
  forwardmove: number,
  sidemove: number,
  upmove: number,
  onladder: boolean,
  jump: boolean,
  maxspeed: number,
  friction: number,
  accelerate: number,
  frametime: number,
): void {
  const wishvel = _waterWishvel;

  // user intentions
  angleVectors(vAngle, _forward, _right, _up);

  for (let i = 0; i < 3; i++) {
    wishvel[i] = _forward[i] * forwardmove + _right[i] * sidemove;
  }

  // Quakespasm-Spiked: climbing
  if (onladder) {
    wishvel[2] *= 1 + Math.abs(wishvel[2] / 200) * 9; // exaggerate vertical
    if (jump) {
      wishvel[2] += 400; // jump climbs (turn around and move off to fall)
    }
  }

  if (forwardmove === 0 && sidemove === 0 && upmove === 0 && !onladder) {
    wishvel[2] -= 60; // drift towards bottom
  } else {
    wishvel[2] += upmove;
  }

  let wishspeed = vectorLength(wishvel);
  if (wishspeed > maxspeed) {
    vectorScale(wishvel, maxspeed / wishspeed, wishvel);
    wishspeed = maxspeed;
  }

  wishspeed *= 0.7;

  // water friction (C's `if (speed)`: neither 0 nor NaN)
  const speed = vectorLength(velocity);
  let newspeed;
  if (speed > 0) {
    newspeed = speed - frametime * speed * friction;
    if (newspeed < 0) {
      newspeed = 0;
    }
    vectorScale(velocity, newspeed / speed, velocity);
  } else {
    newspeed = 0;
  }

  // water acceleration
  if (wishspeed === 0) {
    return;
  }

  const addspeed = wishspeed - newspeed;
  if (addspeed <= 0) {
    return;
  }

  vectorNormalize(wishvel);
  let accelspeed = accelerate * wishspeed * frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    velocity[i] += accelspeed * wishvel[i];
  }
}

/**
 * johnfitz's alternate noclip (sv_altnoclip): fly where vAngle points,
 * upmove doubled to match running speed, capped at maxspeed
 * @see QuakeSpasm Quake/sv_user.c SV_NoclipMove
 */
export function nqNoclipMove(
  velocity: Float32Array,
  vAngle: Vec3Read,
  forwardmove: number,
  sidemove: number,
  upmove: number,
  maxspeed: number,
): void {
  angleVectors(vAngle, _forward, _right, _up);

  velocity[0] = _forward[0] * forwardmove + _right[0] * sidemove;
  velocity[1] = _forward[1] * forwardmove + _right[1] * sidemove;
  velocity[2] = _forward[2] * forwardmove + _right[2] * sidemove;
  velocity[2] += upmove * 2; // doubled to match running speed

  if (vectorLength(velocity) > maxspeed) {
    vectorNormalize(velocity);
    vectorScale(velocity, maxspeed, velocity);
  }
}

/** @see WinQuake/sv_user.c DropPunchAngle */
export function nqDropPunchAngle(
  punchangle: Float32Array,
  frametime: number,
): void {
  let len = vectorNormalize(punchangle);

  len -= 10 * frametime;
  if (len < 0) {
    len = 0;
  }
  vectorScale(punchangle, len, punchangle);
}
