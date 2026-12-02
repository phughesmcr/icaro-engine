// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Ported from: WinQuake/view.c (V_CalcRoll, cl_rollspeed, cl_rollangle)
// Shared by the client view and server player movement (sv_user.js) so the
// dedicated server does not import view.js or the renderer.

import { URL_SAFE } from "../platform/trust.ts";
import { cvar_t } from "./cvar.ts";
import { AngleVectors, DotProduct } from "./mathlib.ts";

export const cl_rollspeed = new cvar_t(
  "cl_rollspeed",
  "200",
  false,
  false,
  URL_SAFE,
);
export const cl_rollangle = new cvar_t(
  "cl_rollangle",
  "2.0",
  false,
  false,
  URL_SAFE,
);

const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);

export function V_CalcRoll(angles, velocity) {
  AngleVectors(angles, _forward, _right, _up);
  let side = DotProduct(velocity, _right);
  const sign = side < 0 ? -1 : 1;
  side = Math.abs(side);

  const value = cl_rollangle.value;

  if (side < cl_rollspeed.value) {
    side = side * value / cl_rollspeed.value;
  } else {
    side = value;
  }

  return side * sign;
}
