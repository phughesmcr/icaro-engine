// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// Shared player movement physics for client-side prediction
// This code runs identically on both client and server

import { angleVectors, type Vec3Read, vectorCopy } from "../mathlib.ts";
import { YAW } from "../limits.ts";
import { ladderAheadOfPlayer, pmNQPlayerMove } from "./pmove_nq.ts";
import { pmInitBoxHull, testInHole, testPlayerPosition } from "./pmove_hull.ts";
import {
  checkWaterJump,
  pmCatagorizePosition,
  pmLadderMove,
  pmWaterLevel,
  pmWaterMove,
} from "./pmove_water.ts";
import { tracePlayerMove } from "./pmove_trace.ts";
import { jumpButton, pmAirMove, pmFlyModeMove } from "./pmove_ground.ts";
import {
  checkVelocity,
  pmFlying,
  pmFriction,
  spectatorMove,
} from "./pmove_slide.ts";
import {
  BUTTON_JUMP,
  forward,
  type Movevars,
  movevars,
  type PlayerMove,
  PM_MOVETYPE_WALK,
  pmBind,
  pmove,
  PmTrace,
  right,
  up,
} from "./pmove_state.ts";
import {
  nudgePosition,
  stillAndStuck,
  STUCK_NONE,
  unroundOrigin,
} from "./pmove_position.ts";

/** Whether a playerMove is running (pmMoveRunning) */
let moving = false;

/**
 * Returns with origin, angles, and velocity modified in place.
 *
 * Numtouch and touchindex[] will be set if any of the physents
 * were contacted during the move.
 * @see QW/client/pmove.c PlayerMove
 */
function runPlayerMove(): void {
  pmove.work.frametime = pmove.cmd.msec * 0.001;
  pmove.numtouch = 0;
  pmove.crossedPortal = false;

  // a WALK player takes pmove's arm, as the server's pmove step runs it
  if (
    pmove.nqphysics === true && pmove.spectator !== true &&
    pmove.movetype !== PM_MOVETYPE_WALK
  ) {
    pmNQPlayerMove();
    countTeleportLock();
    return;
  }

  angleVectors(pmove.angles, forward, right, up);

  if (pmove.spectator) {
    spectatorMove();
    return;
  }

  // a step that starts still and in a solid moves from the wire's origin
  // (a plat's push rounded the player into its floor)
  const stuck = stillAndStuck();
  nudgePosition(stuck !== STUCK_NONE);

  // take angles directly from command
  vectorCopy(pmove.cmd.angles, pmove.angles);

  // Deviation: id1's PlayerPreThink drags velocity in water (QuakeC
  // WaterMove) before the server's move reads it; the client never runs
  // PreThink, so it drags here, at the start origin's water level
  if (movevars.waterdrag > 0 && !(pmove.waterjumptime > 0)) {
    pmWaterLevel();
    if (pmove.work.waterlevel !== 0) {
      const scale = Math.fround(
        Math.fround(Math.fround(movevars.waterdrag) * pmove.work.waterlevel) *
          Math.fround(pmove.work.frametime),
      );
      for (let i = 0; i < 3; i++) {
        pmove.velocity[i] -= Math.fround(scale * pmove.velocity[i]);
      }
    }
  }

  // set onground, watertype, and waterlevel
  pmCatagorizePosition();
  // Deviation: QW has no ladders. As QSS's PM_CatagorizePosition, out of deep
  // water; the test is NetQuake's (physics.ts ladderAhead), from the
  // command's yaw, which the server's pmove step passes as well
  pmove.work.onladder = pmove.work.waterlevel < 2 &&
    ladderAheadOfPlayer(pmove.angles[YAW]);

  // PM_FLY neither water jumps nor jumps, nor lets go of a held jump
  // (Quakespasm-Spiked PM_PlayerMove, PM_CheckJump)
  const fly = pmFlying();
  if (pmove.work.waterlevel === 2 && !fly) {
    checkWaterJump();
  }

  if (pmove.velocity[2] < 0) {
    pmove.waterjumptime = 0;
  }

  pmove.work.jumpPending = false;
  if (fly) {
    // no jump
  } else if (pmove.cmd.buttons & BUTTON_JUMP) {
    // Deviation: a jump from the ground waits for the move's friction and
    // acceleration, as NetQuake's SV_ClientThink runs them before
    // PlayerPreThink's jump, so a bunny hop loses its speed to friction on
    // the landing frame. QW jumps first. Swimming, ladders and water jumps
    // keep QW's order.
    pmove.work.jumpPending = !pmove.dead && !(pmove.waterjumptime > 0) &&
      pmove.work.waterlevel < 2 && pmove.work.onground !== -1 &&
      !pmove.work.onladder &&
      !(pmove.oldbuttons & BUTTON_JUMP);
    if (!pmove.work.jumpPending) {
      jumpButton();
    }
  } else {
    pmove.oldbuttons &= ~BUTTON_JUMP;
  }

  // Deviation: QW's PlayerMove has no clamp; the server's NetQuake physics
  // does, so a jump or a push past sv_maxvelocity predicts as it runs
  checkVelocity();

  // a ladder takes NetQuake's friction, in pmLadderMove; PM_FLY flies past
  // one, as Quakespasm-Spiked's does
  if (!pmove.work.onladder || fly) {
    pmFriction();
  }

  if (pmove.work.waterlevel >= 2) {
    pmWaterMove();
  } else if (fly) {
    pmFlyModeMove();
  } else if (pmove.work.onladder) {
    pmLadderMove();
  } else {
    pmAirMove();
  }

  // set onground, watertype, and waterlevel for final spot
  pmCatagorizePosition();
  countTeleportLock();
}

/** Counts the teleporter's back-move lock down by the move's length */
function countTeleportLock(): void {
  // sv.time advances by one frame; teleport_time stays put
  if (pmove.teleporttime > 0) {
    pmove.teleporttime -= pmove.work.frametime;
    if (pmove.teleporttime < 0) {
      pmove.teleporttime = 0;
    }
  }
}

/** @see QW/client/pmove.c Pmove_Init */
export function pmoveInit(): void {
  pmInitBoxHull();
}

// Entry points: each binds its caller's state for the call (pmBind, above)
// and binds back the previous one on return. Calls inside this module use
// the unexported functions they wrap.

/**
 * Runs one move of state with vars (runPlayerMove). Entered again from inside
 * a move (a portal's camera_transform), it moves nothing.
 */
export function playerMove(state: PlayerMove, vars: Movevars): void {
  if (moving) return;
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, vars);
  moving = true;
  try {
    runPlayerMove();
  } finally {
    moving = false;
    pmBind(prevState, prevVars);
  }
}

/**
 * Whether a playerMove is running: a portal's camera_transform is QuakeC run
 * from inside one, and must not start another (#347)
 */
export function pmMoveRunning(): boolean {
  return moving;
}

/** Traces the player hull through state's physents (tracePlayerMove) */
export function pmPlayerMove(
  state: PlayerMove,
  start: Vec3Read,
  end: Vec3Read,
): PmTrace {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    return tracePlayerMove(start, end);
  } finally {
    pmBind(prevState, prevVars);
  }
}

/**
 * Whether the player hull fits at pos among state's physents. With
 * `outsideHoles`, a box that fits only through a portal's hole doesn't: the
 * wall is there once the portal closes (FTE's safeorigin).
 * @see FTEQW engine/common/pmovetst.c PM_TestPlayerPosition
 */
export function pmTestPlayerPosition(
  state: PlayerMove,
  pos: Vec3Read,
  outsideHoles = false,
): boolean {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    return testPlayerPosition(pos) && !(outsideHoles && testInHole);
  } finally {
    pmBind(prevState, prevVars);
  }
}

/** Unrounds a wire origin against state's physents (unroundOrigin) */
export function pmUnroundOrigin(
  state: PlayerMove,
  origin: Float32Array,
): void {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    unroundOrigin(origin);
  } finally {
    pmBind(prevState, prevVars);
  }
}
