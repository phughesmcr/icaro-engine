// Origin: WinQuake/sv_move.c
// monster movement

import {
  anglemod,
  M_PI,
  vec3Origin,
  vectorAdd,
  vectorCopy,
} from "../sim/mathlib.ts";
import { sv } from "./state.ts";
import {
  FL_FLY,
  FL_ONGROUND,
  FL_PARTIALGROUND,
  FL_SWIM,
} from "../sim/edict_constants.ts";
import { CONTENTS_EMPTY, CONTENTS_SOLID } from "../sim/model/bspfile.ts";
import { STEPSIZE, YAW } from "../sim/limits.ts";
import { sysError, sysRandom } from "../platform/sys.ts";
import { svLinkEdict, svPointContents } from "./physics.ts";
import { svMoveInto } from "../sim/world.ts";
import { MOVE_NOMONSTERS, MOVE_NORMAL, Trace } from "../sim/trace.ts";
import {
  prBuiltinEdict,
  prEdictToProg,
  prGlobalFloat,
  prProgToEdict,
  prSetGlobalFloat,
} from "../vm/progs.ts";
import type { Edict } from "../vm/progs.ts";
import { prGlobalStruct } from "../vm/progs_state.ts";

/** What monster movement calls in the builtins, which import this module. */
export interface MonsterMoveDeps {
  /** pr_cmds.c: the changeyaw builtin, which sv_move.c calls directly */
  pfChangeyaw(): void;
}

export const monsterMoveDeps: MonsterMoveDeps = {
  pfChangeyaw: () => sysError("PF_changeyaw: not registered"),
};

/** Fills monsterMoveDeps; the wiring calls it (src/wire/server.ts). */
export function monsterMoveInstall(deps: MonsterMoveDeps): void {
  Object.assign(monsterMoveDeps, deps);
}

const DI_NODIR = -1;

// Cached buffers for svCheckBottom (Golden Rule #4)
const _checkbottomMins = new Float32Array(3);
const _checkbottomMaxs = new Float32Array(3);
const _checkbottomStart = new Float32Array(3);
const _checkbottomStop = new Float32Array(3);

// Scratch traces for svCheckBottom and svMovestep (Golden Rule #4), made on
// first use (from when this module could load before world.ts). Each use
// finishes with its trace before its next svMove and before anything that
// can run QuakeC ( svLinkEdict, a touch function ), so one trace_t each is
// enough. svMovestep reads its trace after calling svCheckBottom, hence two.
let _checkbottomTrace: Trace | null = null;
let _movestepTrace: Trace | null = null;

/**
 * Drops this module's scratch edicts for a new map. Not in C, whose traces are
 * on the stack: a scratch trace would keep the last map's edicts, and with
 * them its whole field block. Each use writes it before reading it.
 */
export function svClearMoveScratch(): void {
  if (_checkbottomTrace !== null) _checkbottomTrace.ent = null;
  if (_movestepTrace !== null) _movestepTrace.ent = null;
}

// Cached buffers for svMovestep (Golden Rule #4)
const _movestepOldorg = new Float32Array(3);
const _movestepNeworg = new Float32Array(3);
const _movestepEnd = new Float32Array(3);

// Cached buffers for svStepDirection (Golden Rule #4)
const _stepdirMove = new Float32Array(3);
const _stepdirOldorigin = new Float32Array(3);

// Cached buffer for svNewChaseDir (Golden Rule #4)
const _chasedirD = new Float32Array(3);

// Debug counters
/** @see WinQuake/sv_move.c c_yes */
let cYes = 0;
/** @see WinQuake/sv_move.c c_no */
let cNo = 0;

/**
 * Returns false if any part of the bottom of the entity is off an edge that
 * is not a staircase.
 * @see WinQuake/sv_move.c SV_CheckBottom
 */
export function svCheckBottom(ent: Edict) {
  const mins = _checkbottomMins;
  const maxs = _checkbottomMaxs;
  const start = _checkbottomStart;
  const stop = _checkbottomStop;
  const scratch = _checkbottomTrace !== null ?
    _checkbottomTrace :
    (_checkbottomTrace = new Trace());

  vectorAdd(ent.v.origin, ent.v.mins, mins);
  vectorAdd(ent.v.origin, ent.v.maxs, maxs);

  // if all of the points under the corners are solid world, don't bother
  // with the tougher checks
  // the corners must be within 16 of the midpoint
  start[2] = mins[2] - 1;
  let doRealCheck = false;
  for (let x = 0; x <= 1; x++) {
    for (let y = 0; y <= 1; y++) {
      start[0] = x ? maxs[0] : mins[0];
      start[1] = y ? maxs[1] : mins[1];
      if (svPointContents(sv.world, start) !== CONTENTS_SOLID) {
        doRealCheck = true;
        break;
      }
    }

    if (doRealCheck) break;
  }

  if (!doRealCheck) {
    cYes++;
    return true; // we got out easy
  }

  cNo++;
  // check it for real...
  start[2] = mins[2];

  // the midpoint must be within 16 of the bottom
  start[0] = stop[0] = (mins[0] + maxs[0]) * 0.5;
  start[1] = stop[1] = (mins[1] + maxs[1]) * 0.5;
  stop[2] = start[2] - 2 * STEPSIZE;
  let trace = svMoveInto(
    sv.world,
    start,
    vec3Origin,
    vec3Origin,
    stop,
    MOVE_NOMONSTERS,
    ent,
    scratch,
  );

  if (trace.fraction === 1.0) {
    return false;
  }
  const mid = trace.endpos[2];
  let bottom = mid;

  // the corners must be within 16 of the midpoint
  for (let x = 0; x <= 1; x++) {
    for (let y = 0; y <= 1; y++) {
      start[0] = stop[0] = x ? maxs[0] : mins[0];
      start[1] = stop[1] = y ? maxs[1] : mins[1];

      trace = svMoveInto(
        sv.world,
        start,
        vec3Origin,
        vec3Origin,
        stop,
        MOVE_NOMONSTERS,
        ent,
        scratch,
      );

      if (trace.fraction !== 1.0 && trace.endpos[2] > bottom) {
        bottom = trace.endpos[2];
      }
      if (trace.fraction === 1.0 || mid - trace.endpos[2] > STEPSIZE) {
        return false;
      }
    }
  }

  cYes++;
  return true;
}

/**
 * Called by monster program code.
 * The move will be adjusted for slopes and stairs, but if the move isn't
 * possible, no move is done, false is returned, and
 * prGlobalStruct.trace_normal is set to the normal of the blocking wall
 * @see WinQuake/sv_move.c SV_movestep
 */
export function svMovestep(
  ent: Edict,
  move: Float32Array,
  relink: boolean,
) {
  const oldorg = _movestepOldorg;
  const neworg = _movestepNeworg;
  const end = _movestepEnd;
  const scratch = _movestepTrace !== null ?
    _movestepTrace :
    (_movestepTrace = new Trace());

  // try the move
  vectorCopy(ent.v.origin, oldorg);
  vectorAdd(ent.v.origin, move, neworg);

  // flying monsters don't step up
  if ((ent.v.flags | 0) & (FL_SWIM | FL_FLY)) {
    // try one move with vertical motion, then one without
    for (let i = 0; i < 2; i++) {
      vectorAdd(ent.v.origin, move, neworg);
      // Not in C, which reads stray memory: an enemy that names no edict is
      // a PRBadEdictError (a prRunError; only builtins reach here)
      const enemy = prBuiltinEdict(ent.v.enemy);
      if (i === 0 && enemy !== sv.edicts![0]) {
        const dz = ent.v.origin[2] - enemy.v.origin[2];
        if (dz > 40) {
          neworg[2] -= 8;
        }
        if (dz < 30) {
          neworg[2] += 8;
        }
      }

      const trace = svMoveInto(
        sv.world,
        ent.v.origin,
        ent.v.mins,
        ent.v.maxs,
        neworg,
        MOVE_NORMAL,
        ent,
        scratch,
      );

      if (trace.fraction === 1) {
        if (
          ((ent.v.flags | 0) & FL_SWIM) &&
          svPointContents(sv.world, trace.endpos) === CONTENTS_EMPTY
        ) {
          return false; // swim monster left water
        }

        vectorCopy(trace.endpos, ent.v.origin);
        if (relink) {
          svLinkEdict(sv.world, ent, true);
        }
        return true;
      }

      if (enemy === sv.edicts![0]) {
        break;
      }
    }

    return false;
  }

  // push down from a step height above the wished position
  neworg[2] += STEPSIZE;
  vectorCopy(neworg, end);
  end[2] -= STEPSIZE * 2;

  let trace = svMoveInto(
    sv.world,
    neworg,
    ent.v.mins,
    ent.v.maxs,
    end,
    MOVE_NORMAL,
    ent,
    scratch,
  );

  if (trace.allsolid) {
    return false;
  }

  if (trace.startsolid) {
    neworg[2] -= STEPSIZE;
    trace = svMoveInto(
      sv.world,
      neworg,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
      scratch,
    );
    if (trace.allsolid || trace.startsolid) {
      return false;
    }
  }

  if (trace.fraction === 1) {
    // if monster had the ground pulled out, go ahead and fall
    if ((ent.v.flags | 0) & FL_PARTIALGROUND) {
      vectorAdd(ent.v.origin, move, ent.v.origin);
      if (relink) {
        svLinkEdict(sv.world, ent, true);
      }
      ent.v.flags = (ent.v.flags | 0) & ~FL_ONGROUND;
      return true;
    }

    return false; // walked off an edge
  }

  // check point traces down for dangling corners
  vectorCopy(trace.endpos, ent.v.origin);

  if (!svCheckBottom(ent)) {
    if ((ent.v.flags | 0) & FL_PARTIALGROUND) {
      // entity had floor mostly pulled out from underneath it
      // and is trying to correct
      if (relink) {
        svLinkEdict(sv.world, ent, true);
      }
      return true;
    }

    vectorCopy(oldorg, ent.v.origin);
    return false;
  }

  if ((ent.v.flags | 0) & FL_PARTIALGROUND) {
    ent.v.flags = (ent.v.flags | 0) & ~FL_PARTIALGROUND;
  }

  ent.v.groundentity = prEdictToProg(trace.ent!);

  // the move is ok
  if (relink) {
    svLinkEdict(sv.world, ent, true);
  }
  return true;
}

/**
 * Turns to the movement direction, and walks the current distance if
 * facing it.
 * @see WinQuake/sv_move.c SV_StepDirection
 */
export function svStepDirection(ent: Edict, yaw: number, dist: number) {
  const move = _stepdirMove;
  const oldorigin = _stepdirOldorigin;

  ent.v.ideal_yaw = yaw;
  monsterMoveDeps.pfChangeyaw(); // server_builtins.ts

  const yawRad = yaw * M_PI * 2 / 360;
  move[0] = Math.cos(yawRad) * dist;
  move[1] = Math.sin(yawRad) * dist;
  move[2] = 0;

  vectorCopy(ent.v.origin, oldorigin);
  if (svMovestep(ent, move, false)) {
    const delta = ent.v.angles[YAW] - ent.v.ideal_yaw;
    if (delta > 45 && delta < 315) {
      // not turned far enough, so don't take the step
      vectorCopy(oldorigin, ent.v.origin);
    }

    svLinkEdict(sv.world, ent, true);
    return true;
  }

  svLinkEdict(sv.world, ent, true);

  return false;
}

/** @see WinQuake/sv_move.c SV_FixCheckBottom */
function svFixCheckBottom(ent: Edict) {
  ent.v.flags = (ent.v.flags | 0) | FL_PARTIALGROUND;
}

/** @see WinQuake/sv_move.c SV_NewChaseDir */
export function svNewChaseDir(actor: Edict, enemy: Edict, dist: number) {
  const d = _chasedirD;

  const olddir = anglemod(((actor.v.ideal_yaw / 45) | 0) * 45);
  const turnaround = anglemod(olddir - 180);

  const deltax = enemy.v.origin[0] - actor.v.origin[0];
  const deltay = enemy.v.origin[1] - actor.v.origin[1];
  if (deltax > 10) {
    d[1] = 0;
  } else if (deltax < -10) {
    d[1] = 180;
  } else {
    d[1] = DI_NODIR;
  }
  if (deltay < -10) {
    d[2] = 270;
  } else if (deltay > 10) {
    d[2] = 90;
  } else {
    d[2] = DI_NODIR;
  }

  // try direct route
  let tdir;
  if (d[1] !== DI_NODIR && d[2] !== DI_NODIR) {
    if (d[1] === 0) {
      tdir = d[2] === 90 ? 45 : 315;
    } else {
      tdir = d[2] === 90 ? 135 : 215;
    }

    if (tdir !== turnaround && svStepDirection(actor, tdir, dist)) {
      return;
    }
  }

  // try other directions
  // C: abs() takes ints, so the floats are truncated before comparing
  // (QuakeSpasm sv_move.c: abs((int)deltay) > abs((int)deltax))
  if (
    ((sysRandom() * 4 | 0) & 1) ||
    Math.abs(deltay | 0) > Math.abs(deltax | 0)
  ) {
    tdir = d[1];
    d[1] = d[2];
    d[2] = tdir;
  }

  if (
    d[1] !== DI_NODIR && d[1] !== turnaround &&
    svStepDirection(actor, d[1], dist)
  ) {
    return;
  }

  if (
    d[2] !== DI_NODIR && d[2] !== turnaround &&
    svStepDirection(actor, d[2], dist)
  ) {
    return;
  }

  // there is no direct path to the player, so pick another direction

  if (olddir !== DI_NODIR && svStepDirection(actor, olddir, dist)) {
    return;
  }

  if (sysRandom() > 0.5) {
    // randomly determine direction of search
    for (tdir = 0; tdir <= 315; tdir += 45) {
      if (tdir !== turnaround && svStepDirection(actor, tdir, dist)) {
        return;
      }
    }
  } else {
    for (tdir = 315; tdir >= 0; tdir -= 45) {
      if (tdir !== turnaround && svStepDirection(actor, tdir, dist)) {
        return;
      }
    }
  }

  if (turnaround !== DI_NODIR && svStepDirection(actor, turnaround, dist)) {
    return;
  }

  actor.v.ideal_yaw = olddir; // can't move

  // if a bridge was pulled out from underneath a monster, it may not have
  // a valid standing position at all

  if (!svCheckBottom(actor)) {
    svFixCheckBottom(actor);
  }
}

/** @see WinQuake/sv_move.c SV_CloseEnough */
function svCloseEnough(ent: Edict, goal: Edict, dist: number) {
  for (let i = 0; i < 3; i++) {
    if (goal.v.absmin[i] > ent.v.absmax[i] + dist) {
      return false;
    }
    if (goal.v.absmax[i] < ent.v.absmin[i] - dist) {
      return false;
    }
  }

  return true;
}

/** @see WinQuake/sv_move.c SV_MoveToGoal */
export function svMoveToGoal() {
  const globals = prGlobalStruct();
  const ent = prBuiltinEdict(globals.self);
  // Not in C, which reads stray memory: a goalentity that names no edict is
  // a PRBadEdictError (a prRunError). The enemy below is only compared.
  const goal = prBuiltinEdict(ent.v.goalentity);
  const dist = prGlobalFloat(4); // OFS_PARM0

  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    prSetGlobalFloat(1, 0); // OFS_RETURN = 0
    return;
  }

  // if the next step hits the enemy, return immediately
  if (
    prProgToEdict(ent.v.enemy) !== sv.edicts![0] &&
    svCloseEnough(ent, goal, dist)
  ) {
    return;
  }

  // bump around...
  if (
    ((sysRandom() * 4 | 0) & 3) === 1 ||
    !svStepDirection(ent, ent.v.ideal_yaw, dist)
  ) {
    svNewChaseDir(ent, goal, dist);
  }
}
