// Origin: WinQuake/sv_phys.c
/**
 * NetQuake's traced player moves: one copy run by the server (physics.ts) and
 * by the client's prediction of it (pmove.ts pmNQ*). What only the server
 * can do (tracing against edicts, QuakeC impact and touch functions, the
 * FL_ONGROUND flag and groundentity, sv_nostep) comes through an NqMover,
 * one module-level object on each side that takes the mover with every call.
 *
 * The origin and velocity passed in are the mover's own vectors, read and
 * written in place as C's ent->v.origin and ent->v.velocity are. An edict's
 * vectors are views of its own field buffer, which lasts as long as the
 * edict (progs.ts getVector), so they stay the edict's across the
 * hooks, even when a touch function spawns edicts.
 *
 * @module
 */

import {
  angleVectors,
  crossProduct,
  dotProduct,
  type Vec3Read,
  type Vec3Write,
  vectorCopy,
  vectorNormalize,
  vectorScale,
  vectorSubtract,
} from "./mathlib.ts";
import { STEPSIZE } from "./limits.ts";

/** @see WinQuake/sv_phys.c STOP_EPSILON */
const STOP_EPSILON = 0.1;
/** @see WinQuake/sv_phys.c MAX_CLIP_PLANES */
const MAX_CLIP_PLANES = 5;

/** The parts of a trace the moves read */
export interface NqTrace {
  allsolid: boolean;
  fraction: number;
  endpos: Vec3Read;
  plane: { normal: Vec3Read };
}

/** What the server and the client's prediction each do their own way */
export interface NqMover<M, T extends NqTrace> {
  /** SV_Move of self's hull from start to end, MOVE_NORMAL */
  trace(self: M, start: Vec3Read, end: Vec3Read): T;
  /** SV_PushEntity: moves self by push, as far as it goes */
  push(self: M, push: Vec3Read): T;
  /**
   * A SV_FlyMove trace that stopped short, before its plane is saved: a floor
   * (normal z above 0.7) of a SOLID_BSP entity grounds self
   */
  hit(self: M, trace: T): void;
  /** SV_Impact of that trace; false if it removed self */
  impact(self: M, trace: T): boolean;
  /** Whether self has FL_ONGROUND */
  onGround(self: M): boolean;
  /** Clears FL_ONGROUND */
  leaveGround(self: M): void;
  /** self's waterlevel */
  waterlevel(self: M): number;
  /**
   * SV_WalkMove's checks after its first slide (any impact has run): self
   * still walks, sv_nostep is off and self isn't water jumping
   */
  canStep(self: M): boolean;
  /** SV_WalkMove's step down landed on a floor */
  land(self: M, trace: T): void;
}

/** The vectors C's moves keep on the stack */
class MoveScratch {
  // SV_FlyMove
  readonly originalVelocity = new Float32Array(3);
  readonly primalVelocity = new Float32Array(3);
  readonly newVelocity = new Float32Array(3);
  readonly flyDir = new Float32Array(3);
  readonly end = new Float32Array(3);
  readonly planes = Array.from(
    { length: MAX_CLIP_PLANES },
    () => new Float32Array(3),
  );
  // SV_TryUnstick
  readonly unstickOldorg = new Float32Array(3);
  readonly unstickDir = new Float32Array(3);
  // SV_WalkMove
  readonly upmove = new Float32Array(3);
  readonly downmove = new Float32Array(3);
  readonly oldorg = new Float32Array(3);
  readonly oldvel = new Float32Array(3);
  readonly nosteporg = new Float32Array(3);
  readonly nostepvel = new Float32Array(3);
  readonly stepNormal = new Float32Array(3);
}

// Reused, one for each depth: a touch function runs inside a move and may
// start another, which must leave the outer one's vectors alone
const scratches = [new MoveScratch()];
let depth = 0;

function moveScratch(): MoveScratch {
  return scratches[depth] ??= new MoveScratch();
}

/** mover.impact, whose touch functions run one level deeper */
function nqImpact<M, T extends NqTrace>(
  mover: NqMover<M, T>,
  self: M,
  trace: T,
): boolean {
  depth++;
  try {
    return mover.impact(self, trace);
  } finally {
    depth--;
  }
}

/** mover.push, whose touch functions run one level deeper */
function nqPush<M, T extends NqTrace>(
  mover: NqMover<M, T>,
  self: M,
  push: Vec3Read,
): T {
  depth++;
  try {
    return mover.push(self, push);
  } finally {
    depth--;
  }
}

const _wallForward = new Float32Array(3);
const _wallRight = new Float32Array(3);
const _wallUp = new Float32Array(3);
const _wallInto = new Float32Array(3);
const _wallSide = new Float32Array(3);

/**
 * Slide off of the impacting object. Returns the blocked flags (1 = floor,
 * 2 = step / wall)
 * @see WinQuake/sv_phys.c ClipVelocity
 */
export function nqClipVelocity(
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
 * The basic solid body movement clip that slides along multiple planes.
 * Returns the clipflags if the velocity was modified (hit something solid):
 * 1 = floor, 2 = wall / step, 4 = dead stop. If stepNormal is not null, the
 * plane of any vertical wall hit is stored there (C's steptrace, of which
 * SV_WallFriction reads only the plane).
 * @see WinQuake/sv_phys.c SV_FlyMove
 */
export function nqFlyMove<M, T extends NqTrace>(
  mover: NqMover<M, T>,
  self: M,
  origin: Float32Array,
  velocity: Float32Array,
  time: number,
  stepNormal: Float32Array | null,
): number {
  const numbumps = 4;

  let blocked = 0;
  const {
    originalVelocity,
    primalVelocity,
    newVelocity,
    flyDir: dir,
    end,
    planes,
  } = moveScratch();

  vectorCopy(velocity, originalVelocity);
  vectorCopy(velocity, primalVelocity);
  let numplanes = 0;

  let timeLeft = time;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    if (velocity[0] === 0 && velocity[1] === 0 && velocity[2] === 0) {
      break;
    }

    for (let i = 0; i < 3; i++) {
      end[i] = origin[i] + timeLeft * velocity[i];
    }

    const trace = mover.trace(self, origin, end);

    if (trace.allsolid) {
      // entity is trapped in another solid
      velocity.fill(0);
      return 3;
    }

    if (trace.fraction > 0) {
      // actually covered some distance
      vectorCopy(trace.endpos, origin);
      vectorCopy(velocity, originalVelocity);
      numplanes = 0;
    }

    if (trace.fraction === 1) {
      break; // moved the entire distance
    }

    mover.hit(self, trace);
    if (trace.plane.normal[2] > 0.7) {
      blocked |= 1; // floor
    }

    if (trace.plane.normal[2] === 0) {
      blocked |= 2; // step
      if (stepNormal !== null) {
        // save for player extrafriction
        vectorCopy(trace.plane.normal, stepNormal);
      }
    }

    // run the impact function
    if (!nqImpact(mover, self, trace)) {
      break; // removed by the impact function
    }

    timeLeft -= timeLeft * trace.fraction;

    // cliped to another plane
    if (numplanes >= MAX_CLIP_PLANES) {
      // this shouldn't really happen
      velocity.fill(0);
      return 3;
    }

    vectorCopy(trace.plane.normal, planes[numplanes]);
    numplanes++;

    // modify original_velocity so it parallels all of the clip planes
    let i, j;
    for (i = 0; i < numplanes; i++) {
      nqClipVelocity(originalVelocity, planes[i], newVelocity, 1);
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
      vectorCopy(newVelocity, velocity);
    } else {
      // go along the crease
      if (numplanes !== 2) {
        velocity.fill(0);
        return 7;
      }

      crossProduct(planes[0], planes[1], dir);
      // Bug #10 (a deviation from id's): the cross product is not a unit
      // vector, so id's velocity shrinks by sin squared of the angle between
      // the planes each time (halved in a 135 degree corner), and a falling
      // player barely falls. Normalising it is DarkPlaces'.
      // @see DarkPlaces sv_phys.c SV_FlyMove
      vectorNormalize(dir);
      const d = dotProduct(dir, velocity);
      vectorScale(dir, d, velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny occilations in sloping corners
    if (dotProduct(velocity, primalVelocity) <= 0) {
      velocity.fill(0);
      return blocked;
    }
  }

  return blocked;
}

/**
 * Extra friction when running into a wall, by how squarely vAngle (the full
 * view angle) faces it
 * @see WinQuake/sv_phys.c SV_WallFriction
 */
function nqWallFriction(
  velocity: Float32Array,
  vAngle: Vec3Read,
  normal: Vec3Read,
): void {
  const forward = _wallForward;
  const into = _wallInto;
  const side = _wallSide;

  angleVectors(vAngle, forward, _wallRight, _wallUp);
  let d = dotProduct(normal, forward);

  d += 0.5;
  if (d >= 0) {
    return;
  }

  // cut the tangential velocity
  const i = dotProduct(normal, velocity);
  vectorScale(normal, i, into);
  vectorSubtract(velocity, into, side);

  velocity[0] = side[0] * (1 + d);
  velocity[1] = side[1] * (1 + d);
}

/**
 * Player has come to a dead stop, possibly due to the problem with limited
 * float precision at some angle joins in the BSP hull. Try fixing by pushing
 * one pixel in each direction. This is a hack, but in the interest of good
 * gameplay...
 * @see WinQuake/sv_phys.c SV_TryUnstick
 */
function nqTryUnstick<M, T extends NqTrace>(
  mover: NqMover<M, T>,
  self: M,
  origin: Float32Array,
  velocity: Float32Array,
  oldvel: Vec3Read,
): number {
  const { unstickOldorg: oldorg, unstickDir: dir } = moveScratch();

  vectorCopy(origin, oldorg);
  dir.fill(0);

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

    nqPush(mover, self, dir);

    // retry the original move (C keeps this slide's steptrace to itself)
    velocity[0] = oldvel[0];
    velocity[1] = oldvel[1];
    velocity[2] = 0;
    const clip = nqFlyMove(mover, self, origin, velocity, 0.1, null);

    if (
      Math.abs(oldorg[1] - origin[1]) > 4 ||
      Math.abs(oldorg[0] - origin[0]) > 4
    ) {
      return clip;
    }

    // go back to the original pos and try again
    vectorCopy(oldorg, origin);
  }

  velocity.fill(0);
  return 7; // still not moving
}

/**
 * Only used by players: a slide, and if it ran into a step, the same slide
 * STEPSIZE higher, kept if it lands on a floor. vAngle is the full view
 * angle (SV_WallFriction's).
 * @see WinQuake/sv_phys.c SV_WalkMove
 */
export function nqWalkMove<M, T extends NqTrace>(
  mover: NqMover<M, T>,
  self: M,
  origin: Float32Array,
  velocity: Float32Array,
  vAngle: Vec3Read,
  frametime: number,
): void {
  const {
    upmove,
    downmove,
    oldorg,
    oldvel,
    nosteporg,
    nostepvel,
    stepNormal,
  } = moveScratch();

  // C leaves the stack struct uninitialised; a zero normal is the defined
  // stand-in and makes nqWallFriction a no-op if no wall was ever hit.
  stepNormal.fill(0);

  // do a regular slide move unless it looks like you ran into a step
  const oldonground = mover.onGround(self);
  mover.leaveGround(self);

  vectorCopy(origin, oldorg);
  vectorCopy(velocity, oldvel);

  let clip = nqFlyMove(mover, self, origin, velocity, frametime, stepNormal);

  if (!(clip & 2)) {
    return; // move didn't block on a step
  }

  if (!oldonground && mover.waterlevel(self) === 0) {
    return; // don't stair up while jumping
  }

  // gibbed by a trigger, sv_nostep, or water jumping
  if (!mover.canStep(self)) {
    return;
  }

  vectorCopy(origin, nosteporg);
  vectorCopy(velocity, nostepvel);

  // try moving up and forward to go up a step
  vectorCopy(oldorg, origin); // back to start pos

  upmove.fill(0);
  downmove.fill(0);
  upmove[2] = STEPSIZE;
  downmove[2] = -STEPSIZE + oldvel[2] * frametime;

  // move up
  nqPush(mover, self, upmove); // FIXME: don't link?

  // move forward
  velocity[0] = oldvel[0];
  velocity[1] = oldvel[1];
  velocity[2] = 0;
  clip = nqFlyMove(mover, self, origin, velocity, frametime, stepNormal);

  // check for stuckness, possibly due to the limited precision of floats
  // in the clipping hulls
  if (clip !== 0) {
    if (
      Math.abs(oldorg[1] - origin[1]) < 0.03125 &&
      Math.abs(oldorg[0] - origin[0]) < 0.03125
    ) {
      // stepping up didn't make any progress
      clip = nqTryUnstick(mover, self, origin, velocity, oldvel);
    }
  }

  // extra friction based on view angle
  if (clip & 2) {
    nqWallFriction(velocity, vAngle, stepNormal);
  }

  // move down
  const downtrace = nqPush(mover, self, downmove); // FIXME: don't link?

  if (downtrace.plane.normal[2] > 0.7) {
    mover.land(self, downtrace);
  } else {
    // if the push down didn't end up on good ground, use the move without
    // the step up. This happens near wall / slope combinations, and can
    // cause the player to hop up higher on a slope too steep to climb
    vectorCopy(nosteporg, origin);
    vectorCopy(nostepvel, velocity);
  }
}
