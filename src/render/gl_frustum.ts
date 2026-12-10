// Origin: WinQuake/gl_rmain.c
// frustum culling (frustum, R_CullBox,
// SignbitsForPlane) and modelorg, plus the WebXR per-eye frusta
// Split out of gl_rmain.ts so gl_rsurf.ts and gl_rdebug.ts can cull without
// importing gl_rmain.ts, which imports them (the renderer import cycle).
// gl_rmain.ts re-exports all of it but SignbitsForPlane, and still builds
// frustum[] in R_SetFrustum.

import { isXRActive, XR_SetupFrusta } from "../platform/vid_state.ts";
import { BoxOnPlaneSide, type Vec3Read } from "../core/common/mathlib.ts";
import { PLANE_ANYZ } from "../core/model/bspfile.ts";
import { mplane_t } from "../core/model/mod_types.ts";

/** gl_rmain.c modelorg: the view origin in the current model's space. */
export const modelorg = new Float32Array(3);

/** frustum planes (4 planes for view frustum; mplane_t owned by mod_types.ts) */
export const frustum: mplane_t[] = [
  new mplane_t(),
  new mplane_t(),
  new mplane_t(),
  new mplane_t(),
];

// WebXR: one frustum per eye, built from the headset pose by
// R_SetupXRFrustum. Four views covers stereo and quad-view headsets.
const MAX_XR_VIEWS = 4;
const r_xrfrustum: mplane_t[][] = [];
for (let v = 0; v < MAX_XR_VIEWS; v++) {
  r_xrfrustum.push([
    new mplane_t(),
    new mplane_t(),
    new mplane_t(),
    new mplane_t(),
  ]);
}
let r_xrviews = -1; // -1: not in XR, R_CullBox uses frustum[]

// R_CullBox
//
// Returns true if the box is completely outside the frustum

export function R_CullBox(mins: Vec3Read, maxs: Vec3Read): boolean {
  // WebXR: the headset's eyes, not the body (see R_SetupXRFrustum)
  if (r_xrviews >= 0) {
    return R_CullBoxViews(mins, maxs, r_xrfrustum, r_xrviews);
  }

  for (let i = 0; i < 4; i++) {
    if (BoxOnPlaneSide(mins, maxs, frustum[i]) === 2) {
      return true;
    }
  }

  return false;
}

// Web addition for WebXR: true if the box is outside each of the first
// numviews four-plane frusta in views, so a box any eye can see is kept.
// With no views (no headset pose yet) nothing is culled.
export function R_CullBoxViews(
  mins: Vec3Read,
  maxs: Vec3Read,
  views: mplane_t[][],
  numviews: number,
): boolean {
  for (let v = 0; v < numviews; v++) {
    const planes = views[v];
    let outside = false;
    for (let i = 0; i < 4; i++) {
      if (BoxOnPlaneSide(mins, maxs, planes[i]) === 2) {
        outside = true;
        break;
      }
    }

    if (outside === false) {
      return false;
    }
  }

  return numviews > 0;
}

// R_SetupXRFrustum
//
// Web addition for WebXR (XR-1). R_SetFrustum builds frustum[] from
// r_refdef.viewangles, the body's view, as GLQuake does for its one camera.
// In XR the headset looks around on its own, and culling BSP nodes and brush
// models with the body's frustum dropped sky, water, doors and torches the
// head could see. Runs after R_SetupGL has posed the XR rig, and points
// R_CullBox at one frustum per eye. Outside XR it leaves R_CullBox on
// frustum[], unchanged.

export function R_SetupXRFrustum(): void {
  if (isXRActive() === false) {
    r_xrviews = -1;
    return;
  }

  r_xrviews = XR_SetupFrusta(r_xrfrustum);

  for (let v = 0; v < r_xrviews; v++) {
    for (let i = 0; i < 4; i++) {
      const p = r_xrfrustum[v][i];
      p.type = PLANE_ANYZ;
      p.signbits = SignbitsForPlane(p);
    }
  }
}

// SignbitsForPlane

export function SignbitsForPlane(out: mplane_t): number {
  // for fast box on planeside test
  let bits = 0;
  for (let j = 0; j < 3; j++) {
    if (out.normal[j] < 0) {
      bits |= 1 << j;
    }
  }

  return bits;
}
