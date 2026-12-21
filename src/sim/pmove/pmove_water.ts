// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: water, ladders, water level and the water jump

import {
  vectorCopy,
  vectorMA,
  vectorNormalize,
  vectorScale,
} from "../mathlib.ts";
import { nqWaterMove } from "../nq_move.ts";
import { CONTENTS_EMPTY, CONTENTS_WATER } from "../model/bspfile.ts";
import { STEPSIZE } from "../limits.ts";
import { pointContents } from "./pmove_hull.ts";
import {
  nqTraceMove,
  tracePlayerMove,
  tracePlayerProbe,
} from "./pmove_trace.ts";
import {
  BUTTON_JUMP,
  forward,
  movevars,
  playerMaxs,
  playerMins,
  pmove,
  right,
} from "./pmove_state.ts";
import { pmAccelerate, pmFlying, pmFlyMove } from "./pmove_slide.ts";

const _pmWatermoveWishvel = new Float32Array(3);
const _pmWatermoveWishdir = new Float32Array(3);
const _pmWatermoveDest = new Float32Array(3);
const _pmWatermoveStart = new Float32Array(3);

const _pmCatposPoint = new Float32Array(3);
const _pmWaterjumpFlatforward = new Float32Array(3);
const _pmWaterjumpSpot = new Float32Array(3);
const _pmWaterjumpSpot2 = new Float32Array(3);

/** @see QW/client/pmove.c PM_WaterMove */
export function pmWaterMove() {
  const wishvel = _pmWatermoveWishvel;

  // user intentions
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * pmove.cmd.forwardmove +
      right[i] * pmove.cmd.sidemove;
  }

  if (
    pmove.cmd.forwardmove === 0 && pmove.cmd.sidemove === 0 &&
    pmove.cmd.upmove === 0
  ) {
    wishvel[2] -= 60; // drift towards bottom
  } else {
    wishvel[2] += pmove.cmd.upmove;
  }

  const wishdir = _pmWatermoveWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }
  wishspeed *= 0.7;

  // water acceleration
  pmAccelerate(wishdir, wishspeed, movevars.wateraccelerate);

  pmStepOrFlyMove();
}

/**
 * NetQuake's ladder: SV_WaterMove's ladder arm (nq_move.ts nqWaterMove) for
 * the velocity, then the water move's step and fly move, with no gravity.
 * Deviation: QW has no ladders. The branch sits where QSS's PM_LadderMove
 * does, but keeps NetQuake's wish velocity and friction, so a ladder feels as
 * it does on the server's NetQuake physics.
 * @see Quakespasm-Spiked Quake/pmove.c PM_LadderMove
 */
export function pmLadderMove() {
  nqWaterMove(
    pmove.velocity,
    pmove.angles,
    pmove.cmd.forwardmove,
    pmove.cmd.sidemove,
    pmove.cmd.upmove,
    true,
    (pmove.cmd.buttons & BUTTON_JUMP) !== 0,
    movevars.maxspeed,
    movevars.friction,
    movevars.accelerate,
    pmove.work.frametime,
  );
  pmStepOrFlyMove();
}

/** The end of QW's PM_WaterMove: a step up if one fits, else the fly move */
function pmStepOrFlyMove() {
  // assume it is a stair or a slope, so press down from stepheight above
  const dest = _pmWatermoveDest;
  vectorMA(pmove.origin, pmove.work.frametime, pmove.velocity, dest);
  const start = _pmWatermoveStart;
  vectorCopy(dest, start);
  start[2] += STEPSIZE + 1;

  const trace = tracePlayerMove(start, dest);
  if (!trace.startsolid && !trace.allsolid) {
    // walked up the step
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }

  pmFlyMove();
}

/** @see QW/client/pmove.c PM_CatagorizePosition */
export function pmCatagorizePosition() {
  const point = _pmCatposPoint;

  // if the player hull point one unit down is solid, the player is on ground

  // see if standing on something solid
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];
  point[2] = pmove.origin[2] - 1;

  if (pmove.velocity[2] > 180) {
    pmove.work.onground = -1;
  } else {
    const tr = tracePlayerProbe(pmove.origin, point);
    if (tr.plane.normal[2] < 0.7) {
      pmove.work.onground = -1; // too steep
    } else {
      pmove.work.onground = tr.ent;
    }

    if (pmove.work.onground !== -1) {
      pmove.waterjumptime = 0;
      // PM_FLY isn't pulled onto the ground (QSS PM_CategorizePosition)
      if (!tr.startsolid && !tr.allsolid && !pmFlying()) {
        vectorCopy(tr.endpos, pmove.origin);
      }
    }

    // standing on an entity other than the world
    if (tr.ent > 0) {
      if (pmove.numtouch < pmove.touchindex.length) {
        pmove.touchindex[pmove.numtouch] = tr.ent;
        pmove.numtouch++;
      }
    }
  }

  pmWaterLevel();
}

/** The water half of pmCatagorizePosition: waterlevel and watertype */
export function pmWaterLevel() {
  const point = _pmCatposPoint;
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];

  // get waterlevel
  pmove.work.waterlevel = 0;
  pmove.work.watertype = CONTENTS_EMPTY;

  point[2] = pmove.origin[2] + playerMins[2] + 1;
  let cont = pointContents(point);

  if (cont <= CONTENTS_WATER) {
    pmove.work.watertype = cont;
    pmove.work.waterlevel = 1;
    point[2] = pmove.origin[2] + (playerMins[2] + playerMaxs[2]) * 0.5;
    cont = pointContents(point);
    if (cont <= CONTENTS_WATER) {
      pmove.work.waterlevel = 2;
      point[2] = pmove.origin[2] + 22;
      cont = pointContents(point);
      if (cont <= CONTENTS_WATER) {
        pmove.work.waterlevel = 3;
      }
    }
  }
}

/** @see QW/client/pmove.c CheckWaterJump */
export function checkWaterJump() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  // don't hop out if we just jumped in
  if (pmove.velocity[2] < -180) {
    return;
  }

  // see if near an edge
  const flatforward = _pmWaterjumpFlatforward;
  flatforward[0] = forward[0];
  flatforward[1] = forward[1];
  flatforward[2] = 0;
  vectorNormalize(flatforward);

  // Deviation: QW tests two points with pointContents, which skips solid
  // brush entities and misses a ledge thinner than 8 units. As id1's
  // CheckWaterJump (client.qc) and Quakespasm-Spiked's PM_CheckWaterJump, two
  // lines through the brushes of any entity: a wall at the waist, open at the
  // eyes. (QSS tries the waist again 2 units up, to cover NetQuake's order of
  // checks and water level; this code has one order.)
  const spot = _pmWaterjumpSpot;
  const spot2 = _pmWaterjumpSpot2;
  vectorCopy(pmove.origin, spot);
  spot[2] += 8;
  vectorMA(spot, 24, flatforward, spot2);
  if (nqTraceMove(spot, spot2, true).fraction === 1) {
    return;
  }

  spot[2] += 24;
  spot2[2] += 24;
  if (nqTraceMove(spot, spot2, true).fraction !== 1) {
    return;
  }

  // jump out of water
  vectorScale(flatforward, 50, pmove.velocity);
  pmove.velocity[2] = 310;
  pmove.waterjumptime = 2; // safety net
  pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
}
