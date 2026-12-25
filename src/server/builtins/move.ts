// Origin: WinQuake/pr_cmds.c; QuakeSpasm Quake/pr_cmds.c
// Movement builtins: walkmove, droptofloor, checkbottom, changeyaw and walkpathtogoal.

import { FL_FLY, FL_ONGROUND, FL_SWIM } from "../../sim/edict_constants.ts";
import { MOVE_NORMAL, Trace } from "../../sim/trace.ts";
import { anglemod, M_PI, vectorCopy } from "../../sim/mathlib.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../vm/opcodes.ts";
import {
  prBuiltinEdict,
  prEdictToProg,
  prGlobalEdict,
} from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalStruct,
  prSetGlobalFloat,
  qcvm,
} from "../../vm/progs.ts";
import { svCheckBottom, svMovestep } from "../monster_move.ts";
import { svLinkEdict, svMoveInto } from "../../sim/world.ts";
import { svServer } from "../state.ts";

// Reused by the builtins, which QuakeC calls many times a frame. None of these
// builtins runs QuakeC while its scratch is live, except pfWalkmove, whose
// svMovestep calls touch functions only after its last use of move.
const walkmoveMove = new Float32Array(3);
const droptofloorEnd = new Float32Array(3);

const droptofloorTrace = new Trace();

/** Drops the scratch trace's edict for a new map (see svClearBuiltinScratch) */
export function svClearMoveScratch(): void {
  droptofloorTrace.ent = null;
}

/**
 * float(float yaw, float dist) walkmove
 * @see WinQuake/pr_cmds.c PF_walkmove
 */
export function pfWalkmove(): void {
  const globals = prGlobalStruct();
  const ent = prBuiltinEdict(globals.self);
  const yaw = prGlobalFloat(OFS_PARM0);
  const dist = prGlobalFloat(OFS_PARM1);

  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    prSetGlobalFloat(OFS_RETURN, 0);
    return;
  }

  const yawRad = Math.fround(yaw * M_PI * 2 / 360); // C's float yaw
  const move = walkmoveMove;
  move[0] = Math.cos(yawRad) * dist;
  move[1] = Math.sin(yawRad) * dist;
  move[2] = 0;

  // save program state, because svMovestep may call other progs
  const oldf = qcvm.prXfunction;
  const oldself = globals.self;

  prSetGlobalFloat(OFS_RETURN, svMovestep(ent, move, true) ? 1 : 0);

  // restore program state
  qcvm.prXfunction = oldf;
  globals.self = oldself;
}

/**
 * void() droptofloor
 * @see WinQuake/pr_cmds.c PF_droptofloor
 */
export function pfDroptofloor(): void {
  const ent = prBuiltinEdict(prGlobalStruct().self);

  const end = droptofloorEnd;
  vectorCopy(ent.v.origin, end);
  end[2] -= 256;

  const trace = svMoveInto(
    svServer().world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    end,
    MOVE_NORMAL,
    ent,
    droptofloorTrace,
  );

  if (trace.fraction === 1 || trace.allsolid) {
    prSetGlobalFloat(OFS_RETURN, 0);
  } else {
    vectorCopy(trace.endpos, ent.v.origin);
    svLinkEdict(svServer().world, ent, false);
    ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
    // the trace hit something (fraction < 1), so it has an ent; C reads it
    ent.v.groundentity = prEdictToProg(trace.ent!);
    prSetGlobalFloat(OFS_RETURN, 1);
  }
}

/** @see WinQuake/pr_cmds.c PF_checkbottom */
export function pfCheckbottom(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, svCheckBottom(ent) ? 1 : 0);
}

/**
 * This was a major timewaster in progs, so it was converted to C
 * @see WinQuake/pr_cmds.c PF_changeyaw
 */
export function pfChangeyaw(): void {
  const ent = prBuiltinEdict(prGlobalStruct().self);
  const current = anglemod(ent.v.angles[1]);
  const ideal = ent.v.ideal_yaw;
  const speed = ent.v.yaw_speed;

  if (current === ideal) {
    return;
  }

  let move = ideal - current;
  if (ideal > current) {
    if (move >= 180) {
      move = move - 360;
    }
  } else {
    if (move <= -180) {
      move = move + 360;
    }
  }

  if (move > 0) {
    if (move > speed) {
      move = speed;
    }
  } else {
    if (move < -speed) {
      move = -speed;
    }
  }

  ent.v.angles[1] = anglemod(current + move);
}

// MESSAGE WRITING

// 2021 re-release update 3: float( float movedist, vector goal )
// ex_walkpathtogoal. The KEX engine paths monsters along its .nav graphs;
// Ironwail (pr_cmds.c PF_walkpathtogoal) returns 0 (PATH_ERROR), and the QC
// falls back to movetogoal.
/** @see QuakeSpasm Quake/pr_cmds.c PF_walkpathtogoal */
export function pfWalkpathtogoal(): void {
  prSetGlobalFloat(OFS_RETURN, 0); // PATH_ERROR
}
