// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: ground, step and air moves, and unsticking

import {
  type Vec3Read,
  vectorCopy,
  vectorNormalize,
  vectorScale,
} from "../mathlib.ts";
import { DIST_EPSILON } from "../hull.ts";
import { CONTENTS_SLIME, CONTENTS_WATER } from "../model/bspfile.ts";
import { STEPSIZE } from "../limits.ts";
import {
  crossings,
  tookPortal,
  tracePlayerMove,
  tracePlayerPortals,
  tracePlayerProbe,
} from "./pmove_trace.ts";
import {
  checkVelocity,
  pmAccelerate,
  pmAirAccelerate,
  pmFlyMove,
} from "./pmove_slide.ts";
import { BUTTON_JUMP, forward, movevars, pmove, right } from "./pmove_state.ts";

const _pmUnstickOrigin = new Float32Array(3);
const _pmUnstickDest = new Float32Array(3);
const _pmUnstickAhead = new Float32Array(3);

const _pmGroundmoveDest = new Float32Array(3);
const _pmGroundmoveOriginal = new Float32Array(3);
const _pmGroundmoveOriginalvel = new Float32Array(3);
const _pmGroundmoveDown = new Float32Array(3);
const _pmGroundmoveDownvel = new Float32Array(3);
const _pmGroundmoveUp = new Float32Array(3);
const _pmAirmoveWishvel = new Float32Array(3);
const _pmAirmoveWishdir = new Float32Array(3);

/** SV_TryUnstick's pushes, in x and y */
const PM_UNSTICK_DIRS = [
  2,
  0,
  0,
  2,
  -2,
  0,
  0,
  -2,
  2,
  2,
  -2,
  2,
  2,
  -2,
  -2,
  -2,
];

/**
 * A player who has come to a dead stop is pushed 2 units in each of eight
 * directions, and takes the first from which the move goes on; otherwise stays
 * where it was, stopped. Returns whether it freed the player.
 * Deviation: NetQuake's test for going on is more than 4 units on an axis from
 * where the player was, in 0.1 s, which needs a velocity over 40 units a
 * second; a player starting from rest has one step's acceleration, which is
 * less on a short step or a half-tilted stick, and stayed stuck. Here the
 * retry has to end half of the move asked for ahead of where the player was
 * (|velocity| * 0.1, along the original direction), up to NetQuake's 4 units,
 * so a push away from the wall doesn't count and the test is the same at a
 * walk's speed.
 * @see WinQuake/sv_phys.c SV_TryUnstick
 */
function pmTryUnstick(oldvel: Vec3Read): boolean {
  const oldorg = _pmUnstickOrigin;
  const dest = _pmUnstickDest;
  vectorCopy(pmove.origin, oldorg);
  const savedFrametime = pmove.work.frametime;
  const speed = Math.sqrt(oldvel[0] * oldvel[0] + oldvel[1] * oldvel[1]);
  const dirx = oldvel[0] / speed;
  const diry = oldvel[1] / speed;
  const reach = Math.min(4, speed * 0.05);

  const ahead = _pmUnstickAhead;
  for (let i = 0; i < 8; i++) {
    // try pushing a little in an axial direction (SV_PushEntity)
    dest[0] = oldorg[0] + PM_UNSTICK_DIRS[i * 2];
    dest[1] = oldorg[1] + PM_UNSTICK_DIRS[i * 2 + 1];
    dest[2] = oldorg[2];

    // Deviation: one straight trace of the retry's length from the pushed
    // spot tells whether the retry could get anywhere; the push and the
    // slide of a full move are run only for a spot that passes. NetQuake runs
    // all eight, which cost a blocked step about three times what it did
    // before the unstick.
    ahead[0] = dest[0] + oldvel[0] * 0.1;
    ahead[1] = dest[1] + oldvel[1] * 0.1;
    ahead[2] = dest[2];
    const t = tracePlayerProbe(dest, ahead);
    if (
      t.startsolid || t.allsolid ||
      (t.endpos[0] - oldorg[0]) * dirx + (t.endpos[1] - oldorg[1]) * diry <=
        reach
    ) {
      continue;
    }

    vectorCopy(tracePlayerMove(oldorg, dest).endpos, pmove.origin);

    // retry the original move
    pmove.velocity[0] = oldvel[0];
    pmove.velocity[1] = oldvel[1];
    pmove.velocity[2] = 0;
    pmove.work.frametime = 0.1;
    const before = crossings;
    pmFlyMove();
    pmove.work.frametime = savedFrametime;
    if (crossings !== before) return true; // through a portal

    if (
      (pmove.origin[0] - oldorg[0]) * dirx +
          (pmove.origin[1] - oldorg[1]) * diry > reach
    ) {
      return true; // unstuck
    }

    // go back to the original pos and try again
    vectorCopy(oldorg, pmove.origin);
  }

  pmove.velocity.fill(0); // still not moving
  return false;
}

/**
 * Player is on ground, with no upwards velocity.
 * Deviation from QW, as NetQuake: a walk blocked dead (the slide and the step
 * up both go nowhere) tries SV_TryUnstick's eight 2-unit nudges (pmTryUnstick),
 * where QW's "retry the move with nudges" is a comment with no code. So a
 * player who overlaps a wall's corner by up to 2 units and walks straight into
 * the wall's face (lq_e1m2 by door 12, x 1598 to 1599.9 walking -y) walks on.
 * @see QW/client/pmove.c PM_GroundMove
 * @see WinQuake/sv_phys.c SV_TryUnstick
 */
function pmGroundMove() {
  pmove.velocity[2] = 0;
  if (
    pmove.velocity[0] === 0 && pmove.velocity[1] === 0 &&
    pmove.velocity[2] === 0
  ) {
    return;
  }

  // first try just moving to the destination
  const dest = _pmGroundmoveDest;
  dest[0] = pmove.origin[0] + pmove.velocity[0] * pmove.work.frametime;
  dest[1] = pmove.origin[1] + pmove.velocity[1] * pmove.work.frametime;
  dest[2] = pmove.origin[2];

  // first try moving directly to the next spot
  let trace = tracePlayerPortals(pmove.origin, dest);
  if (trace.fraction === 1 || tookPortal >= 0) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }

  // try sliding forward both on ground and up 16 pixels
  // take the move that goes farthest
  const original = _pmGroundmoveOriginal;
  const originalvel = _pmGroundmoveOriginalvel;
  vectorCopy(pmove.origin, original);
  vectorCopy(pmove.velocity, originalvel);

  // slide move. Deviation: a move through a portal is taken as it is, here
  // and at each step below; FTE goes on to compare it with the step up, and
  // can keep the view and velocity of a crossing it then undoes.
  const before = crossings;
  pmFlyMove();
  if (crossings !== before) return;

  const down = _pmGroundmoveDown;
  const downvel = _pmGroundmoveDownvel;
  vectorCopy(pmove.origin, down);
  vectorCopy(pmove.velocity, downvel);

  vectorCopy(original, pmove.origin);
  vectorCopy(originalvel, pmove.velocity);

  // move up a stair height
  vectorCopy(pmove.origin, dest);
  dest[2] += STEPSIZE;
  trace = tracePlayerPortals(pmove.origin, dest);
  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }
  if (crossings !== before) return;

  // slide move
  const clip = pmFlyMove();
  if (crossings !== before) return;
  let unstuck = false;

  // Deviation: QW's retry with nudges is a comment with no code; this is
  // NetQuake's. A step up that made no progress is stuck, possibly on the
  // limited precision of the hull's planes.
  if (
    clip !== 0 &&
    Math.abs(original[0] - pmove.origin[0]) < DIST_EPSILON &&
    Math.abs(original[1] - pmove.origin[1]) < DIST_EPSILON
  ) {
    unstuck = pmTryUnstick(originalvel);
    if (crossings !== before) return;
  }

  // press down the stepheight. After an unstick, NetQuake's pushes down by
  // gravity's velocity as well (oldvel[2] * host_frametime), which reaches a
  // floor the player stands 1/32 above; without it the push finds nothing
  // and the walk without the step is used.
  vectorCopy(pmove.origin, dest);
  dest[2] -= STEPSIZE;
  if (unstuck) {
    dest[2] -= movevars.entgravity * movevars.gravity * pmove.work.frametime;
  }
  trace = tracePlayerPortals(pmove.origin, dest);
  if (crossings !== before) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }
  if (trace.plane.normal[2] < 0.7) {
    // use down move
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
    return;
  }

  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }

  const upMove = _pmGroundmoveUp;
  vectorCopy(pmove.origin, upMove);

  // decide which one went farther
  const downdist = (down[0] - original[0]) * (down[0] - original[0]) +
    (down[1] - original[1]) * (down[1] - original[1]);
  const updist = (upMove[0] - original[0]) * (upMove[0] - original[0]) +
    (upMove[1] - original[1]) * (upMove[1] - original[1]);

  if (downdist > updist) {
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
  } else {
    // copy z value from slide move
    pmove.velocity[2] = downvel[2];
  }
}

/** Up from the floor that a step's top must face (QSS MIN_STEP_NORMAL) */
const MIN_STEP_NORMAL = 0.7;

const _pmFlyWishvel = new Float32Array(3);
const _pmFlyWishdir = new Float32Array(3);
const _pmStepOriginal = new Float32Array(3);
const _pmStepOriginalvel = new Float32Array(3);
const _pmStepDown = new Float32Array(3);
const _pmStepDownvel = new Float32Array(3);
const _pmStepDest = new Float32Array(3);

/**
 * PM_FLY's move: the command's full view direction and its up move, with
 * no gravity, accelerated as on the ground, then a step-slide.
 * @see Quakespasm-Spiked Quake/pmove.c PM_FlyMove
 */
export function pmFlyModeMove() {
  const fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;
  const wishvel = _pmFlyWishvel;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  // QSS adds -upmove along gravitydir, which is straight down
  wishvel[2] += pmove.cmd.upmove;

  const wishdir = _pmFlyWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }

  pmAccelerate(wishdir, wishspeed, movevars.accelerate);
  pmStepSlideMove();
}

/**
 * Slides along what it hits, and on a wall or step tries the move again a
 * step higher, keeping whichever went further level. Its in_air false arm,
 * with pm_stepdown off (QSS's default), which PM_FLY alone runs here.
 * @see Quakespasm-Spiked Quake/pmove.c PM_StepSlideMove
 */
function pmStepSlideMove() {
  const original = _pmStepOriginal;
  const originalvel = _pmStepOriginalvel;
  vectorCopy(pmove.origin, original);
  vectorCopy(pmove.velocity, originalvel);

  const before = crossings;
  const blocked = pmFlyMove();
  if (blocked === 0 || crossings !== before) {
    return; // moved the entire distance, or through a portal (pmGroundMove)
  }

  const down = _pmStepDown;
  const downvel = _pmStepDownvel;
  vectorCopy(pmove.origin, down);
  vectorCopy(pmove.velocity, downvel);
  vectorCopy(original, pmove.origin);
  vectorCopy(originalvel, pmove.velocity);

  // move up a stair height
  const dest = _pmStepDest;
  vectorCopy(pmove.origin, dest);
  dest[2] += STEPSIZE;
  let trace = tracePlayerPortals(pmove.origin, dest);
  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }
  if (crossings !== before) return;

  pmFlyMove();
  if (crossings !== before) return;

  // press down the stepheight
  vectorCopy(pmove.origin, dest);
  dest[2] -= STEPSIZE;
  trace = tracePlayerPortals(pmove.origin, dest);
  if (crossings !== before) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }
  let useDown = trace.fraction !== 1 &&
    trace.plane.normal[2] < MIN_STEP_NORMAL;
  if (!useDown) {
    if (!trace.startsolid && !trace.allsolid) {
      vectorCopy(trace.endpos, pmove.origin);
    }
    if (pmove.origin[2] < original[2]) {
      useDown = true;
    }
  }

  if (!useDown) {
    // decide which one went further level
    const dx = down[0] - original[0];
    const dy = down[1] - original[1];
    const ux = pmove.origin[0] - original[0];
    const uy = pmove.origin[1] - original[1];
    useDown = dx * dx + dy * dy >= ux * ux + uy * uy;
  }

  if (useDown) {
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
    return;
  }

  // copy z value from slide move
  pmove.velocity[2] = downvel[2];

  if (
    pmove.work.onground === -1 && pmove.work.waterlevel < 2 &&
    (blocked & 2) !== 0
  ) {
    // in pm_airstep mode, walking up a 16 unit high step kills 16% of
    // horizontal velocity
    const scale = 1 - 0.01 * (pmove.origin[2] - original[2]);
    pmove.velocity[0] *= scale;
    pmove.velocity[1] *= scale;
  }
}

/** @see QW/client/pmove.c PM_AirMove */
export function pmAirMove() {
  let fmove = pmove.cmd.forwardmove;
  // Deviation: QW has no teleporter lock. NetQuake ignores backward movement
  // while sv.time < teleport_time, outside water (WinQuake/sv_user.c
  // SV_AirMove); the swim and ladder moves don't take it.
  if (pmove.teleporttime > 0 && fmove < 0) {
    fmove = 0;
  }
  const smove = pmove.cmd.sidemove;

  forward[2] = 0;
  right[2] = 0;
  vectorNormalize(forward);
  vectorNormalize(right);

  const wishvel = _pmAirmoveWishvel;
  for (let i = 0; i < 2; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  wishvel[2] = 0;

  const wishdir = _pmAirmoveWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  // clamp to server defined max speed
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }

  if (pmove.work.onground !== -1) {
    pmove.velocity[2] = 0;
    pmAccelerate(wishdir, wishspeed, movevars.accelerate);
    if (pmove.work.jumpPending) {
      // every test in jumpButton held when jumpPending was set
      pmove.work.jumpPending = false;
      jumpButton();
      checkVelocity();
    }
    pmove.velocity[2] -= movevars.entgravity * movevars.gravity *
      pmove.work.frametime;
    if (pmove.work.onground === -1) {
      pmFlyMove();
    } else {
      pmGroundMove();
    }
  } else {
    // not on ground, so little effect on velocity
    pmAirAccelerate(wishdir, wishspeed, movevars.accelerate);

    // add gravity
    pmove.velocity[2] -= movevars.entgravity * movevars.gravity *
      pmove.work.frametime;

    pmFlyMove();
  }
}

/** @see QW/client/pmove.c JumpButton */
export function jumpButton() {
  if (pmove.dead) {
    pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
    return;
  }

  if (pmove.waterjumptime > 0) {
    pmove.waterjumptime -= pmove.work.frametime;
    if (pmove.waterjumptime < 0) {
      pmove.waterjumptime = 0;
    }
    return;
  }

  if (pmove.work.waterlevel >= 2) {
    // swimming, not jumping
    pmove.work.onground = -1;

    if (pmove.work.watertype === CONTENTS_WATER) {
      pmove.velocity[2] = 100;
    } else if (pmove.work.watertype === CONTENTS_SLIME) {
      pmove.velocity[2] = 80;
    } else {
      pmove.velocity[2] = 50;
    }
    return;
  }

  if (pmove.work.onground === -1) {
    return; // in air, so no effect
  }

  if (pmove.oldbuttons & BUTTON_JUMP) {
    return; // don't pogo stick
  }

  pmove.work.onground = -1;
  pmove.velocity[2] += 270;

  pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
}
