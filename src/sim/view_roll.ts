// Origin: WinQuake/view.c
// Shared by the client view and server player movement (client_think.ts) so the
// dedicated server does not import view.ts or the renderer.

import { URL_SAFE } from "../platform/trust.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { angleVectors, dotProduct, type Vec3Read } from "./mathlib.ts";

export const cl_rollspeed = new Cvar(
  "cl_rollspeed",
  "200",
  false,
  false,
  URL_SAFE,
);
export const cl_rollangle = new Cvar(
  "cl_rollangle",
  "2.0",
  true,
  false,
  URL_SAFE,
);

const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);

/** @see WinQuake/view.c V_CalcRoll */
export function vCalcRoll(angles: Vec3Read, velocity: Vec3Read): number {
  angleVectors(angles, _forward, _right, _up);
  let side = dotProduct(velocity, _right);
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
