// Origin: WinQuake/chase.c; Ironwail Quake/chase.c
// chase camera code

import { URL_SAFE } from "../../platform/trust.ts";
import { PITCH } from "../common/engine_defs.ts";
import { Cvar_RegisterVariable, cvar_t } from "../console/cvar.ts";
import {
  AngleVectors,
  DotProduct,
  M_PI,
  VectorCopy,
  VectorMA,
  VectorSubtract,
} from "../common/mathlib.ts";
import { cl } from "./client.ts";
import { r_refdef } from "../draw/render.ts";
import { PM_RecursiveHullCheck, pmtrace_t } from "./pmove.ts";

export const chase_back = new cvar_t(
  "chase_back",
  "100",
  false,
  false,
  URL_SAFE,
);
export const chase_up = new cvar_t("chase_up", "16", false, false, URL_SAFE);
export const chase_right = new cvar_t(
  "chase_right",
  "0",
  false,
  false,
  URL_SAFE,
);
export const chase_active = new cvar_t(
  "chase_active",
  "0",
  false,
  false,
  URL_SAFE,
);

const chase_dest = new Float32Array(3);

// Cached vectors for Chase_Update (Golden Rule #4 - no allocations in render loop)
const _chase_forward = new Float32Array(3);
const _chase_up = new Float32Array(3);
const _chase_right = new Float32Array(3);
const _chase_dest = new Float32Array(3);
const _chase_stop = new Float32Array(3);

// chase.c traces with SV_RecursiveHullCheck; the client has no server, so
// this uses pmove.ts's PM_RecursiveHullCheck, the same walk (QW pmovetst.c).
// It differs only on a bad node number (SV calls Sys_Error, PM logs and
// treats the node as empty) and lacks SV's "backup past 0" Con_DPrintf.
const _chase_trace = new pmtrace_t();

export function Chase_Init(): void {
  Cvar_RegisterVariable(chase_back);
  Cvar_RegisterVariable(chase_up);
  Cvar_RegisterVariable(chase_right);
  Cvar_RegisterVariable(chase_active);
}

export function Chase_Reset(): void {
  // for respawning and teleporting
  // start position 12 units behind head
}

/** True if the trace stopped short of end. */
export function TraceLine(
  start: Float32Array,
  end: Float32Array,
  impact: Float32Array,
): boolean {
  // Use BSP collision if available (ported from chase.c)
  if (cl.worldmodel != null && cl.worldmodel.hulls != null) {
    // Reset trace
    _chase_trace.allsolid = false;
    _chase_trace.startsolid = false;
    _chase_trace.inopen = false;
    _chase_trace.inwater = false;
    _chase_trace.fraction = 1.0;
    _chase_trace.endpos[0] = end[0];
    _chase_trace.endpos[1] = end[1];
    _chase_trace.endpos[2] = end[2];

    PM_RecursiveHullCheck(
      cl.worldmodel.hulls[0],
      0,
      0,
      1,
      start,
      end,
      _chase_trace,
    );

    VectorCopy(_chase_trace.endpos, impact);
    return _chase_trace.fraction < 1;
  }

  // Fallback: just copy end to impact
  VectorCopy(end, impact);
  return false;
}

export function Chase_Update(): void {
  // Use cached vectors (Golden Rule #4)
  const forward = _chase_forward;
  const up = _chase_up;
  const right = _chase_right;
  const dest = _chase_dest;
  const stop = _chase_stop;

  // if can't see player, reset
  AngleVectors(cl.viewangles, forward, right, up);

  // calc exact destination
  for (let i = 0; i < 3; i++) {
    chase_dest[i] = r_refdef.vieworg[i] -
      forward[i] * chase_back.value -
      right[i] * chase_right.value;
  }
  chase_dest[2] = r_refdef.vieworg[2] + chase_up.value;

  // Deliberate deviation, from Ironwail (chase.c Chase_UpdateForDrawing):
  // id never traces chase_dest, so the camera went through walls. Stop it
  // at the first wall between the eye and the ideal spot.
  TraceLine(r_refdef.vieworg, chase_dest, stop);
  VectorCopy(stop, chase_dest);

  // find the spot the player is looking at
  VectorMA(r_refdef.vieworg, 4096, forward, dest);
  TraceLine(r_refdef.vieworg, dest, stop);

  // calculate pitch to look at the same spot from camera
  VectorSubtract(stop, r_refdef.vieworg, stop);
  let dist = DotProduct(stop, forward);
  if (dist < 1) {
    dist = 1;
  }
  r_refdef.viewangles[PITCH] = -Math.atan(stop[2] / dist) / M_PI * 180;

  // move towards destination
  VectorCopy(chase_dest, r_refdef.vieworg);
}
