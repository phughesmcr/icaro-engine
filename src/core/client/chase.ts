// Origin: WinQuake/chase.c; QuakeSpasm Quake/chase.c; Ironwail Quake/chase.c
// chase camera code

import { URL_SAFE } from "../../platform/trust.ts";
import { PITCH } from "../common/engine_defs.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  angleVectors,
  dotProduct,
  M_PI,
  vectorCopy,
  vectorMA,
  vectorSubtract,
} from "../common/mathlib.ts";
import { cl } from "./client.ts";
import { r_refdef } from "../draw/render.ts";
import { pmRecursiveHullCheck, PmTrace } from "./pmove.ts";

export const chase_back = new Cvar(
  "chase_back",
  "100",
  false,
  false,
  URL_SAFE,
);
export const chase_up = new Cvar("chase_up", "16", false, false, URL_SAFE);
export const chase_right = new Cvar(
  "chase_right",
  "0",
  false,
  false,
  URL_SAFE,
);
export const chase_active = new Cvar(
  "chase_active",
  "0",
  false,
  false,
  URL_SAFE,
);

/** @see WinQuake/chase.c chase_dest */
const chaseDest = new Float32Array(3);

// Cached vectors for chaseUpdate (Golden Rule #4 - no allocations in render loop)
const _chaseForward = new Float32Array(3);
const _chaseUp = new Float32Array(3);
const _chaseRight = new Float32Array(3);
const _chaseDest = new Float32Array(3);
const _chaseStop = new Float32Array(3);

// chase.c traces with SV_RecursiveHullCheck; the client has no server, so
// this uses pmove.ts's PM_RecursiveHullCheck, the same walk (QW pmovetst.c).
// It differs only on a bad node number (SV calls Sys_Error, PM logs and
// treats the node as empty) and lacks SV's "backup past 0" Con_DPrintf.
const _chaseTrace = new PmTrace();

/** @see WinQuake/chase.c Chase_Init */
export function chaseInit(): void {
  cvarRegisterVariable(chase_back);
  cvarRegisterVariable(chase_up);
  cvarRegisterVariable(chase_right);
  cvarRegisterVariable(chase_active);
}

/** @see WinQuake/chase.c Chase_Reset */
export function chaseReset(): void {
  // for respawning and teleporting
  // start position 12 units behind head
}

/**
 * True if the trace stopped short of end.
 * @see WinQuake/chase.c TraceLine
 */
export function traceLine(
  start: Float32Array,
  end: Float32Array,
  impact: Float32Array,
): boolean {
  // Use BSP collision if available (ported from chase.c)
  if (cl.worldmodel != null && cl.worldmodel.hulls != null) {
    // Reset trace
    _chaseTrace.allsolid = false;
    _chaseTrace.startsolid = false;
    _chaseTrace.inopen = false;
    _chaseTrace.inwater = false;
    _chaseTrace.fraction = 1.0;
    _chaseTrace.endpos[0] = end[0];
    _chaseTrace.endpos[1] = end[1];
    _chaseTrace.endpos[2] = end[2];

    pmRecursiveHullCheck(
      cl.worldmodel.hulls[0],
      0,
      0,
      1,
      start,
      end,
      _chaseTrace,
    );

    vectorCopy(_chaseTrace.endpos, impact);
    return _chaseTrace.fraction < 1;
  }

  // Fallback: just copy end to impact
  vectorCopy(end, impact);
  return false;
}

/** @see WinQuake/chase.c Chase_Update */
export function chaseUpdate(): void {
  // Use cached vectors (Golden Rule #4)
  const forward = _chaseForward;
  const up = _chaseUp;
  const right = _chaseRight;
  const dest = _chaseDest;
  const stop = _chaseStop;

  // if can't see player, reset
  angleVectors(cl.viewangles, forward, right, up);

  // calc exact destination
  // Deliberate deviation, from QuakeSpasm and Ironwail (chase.c
  // Chase_UpdateForDrawing): a positive chase_right moves the camera to the
  // player's right. id's Chase_Update subtracts it, which moves it left.
  for (let i = 0; i < 3; i++) {
    chaseDest[i] = r_refdef.vieworg[i] -
      forward[i] * chase_back.value +
      right[i] * chase_right.value;
  }
  chaseDest[2] = r_refdef.vieworg[2] + chase_up.value;

  // Deliberate deviation, from Ironwail (chase.c Chase_UpdateForDrawing):
  // id never traces chaseDest, so the camera went through walls. Stop it
  // at the first wall between the eye and the ideal spot.
  traceLine(r_refdef.vieworg, chaseDest, stop);
  vectorCopy(stop, chaseDest);

  // find the spot the player is looking at
  vectorMA(r_refdef.vieworg, 4096, forward, dest);
  traceLine(r_refdef.vieworg, dest, stop);

  // calculate pitch to look at the same spot from camera
  vectorSubtract(stop, r_refdef.vieworg, stop);
  let dist = dotProduct(stop, forward);
  if (dist < 1) {
    dist = 1;
  }
  r_refdef.viewangles[PITCH] = -Math.atan(stop[2] / dist) / M_PI * 180;

  // move towards destination
  vectorCopy(chaseDest, r_refdef.vieworg);
}
