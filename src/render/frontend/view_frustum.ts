// Origin: WinQuake/gl_rmain.c; Ironwail Quake/gl_rmain.c
// The view's culling: frustum[] (rSetFrustum builds it), modelorg, R_CullBox
// and SignbitsForPlane, plus the WebXR per-eye frusta that Scene.readHeadPose
// gives (docs/design/stage-6-contracts.md, Visibility runs in the front-end).
// The world walk (world_vis.ts) and the backend's brush and debug culling
// read them.
import type { Scene, ViewRecord } from "../../platform/ports/scene_port.ts";
import {
  boxOnPlaneSide,
  dotProduct,
  rotatePointAroundVector,
  scaleFov,
  type Vec3Read,
  vectorAdd,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { PLANE_ANYZ } from "../../sim/model/bspfile.ts";
import { MPlane } from "../../sim/model/types.ts";
import { rOrigin, vpn, vright, vup } from "./refdef.ts";

/** gl_rmain.c modelorg: the view origin in the current model's space. */
export const modelorg = new Float32Array(3);

/** frustum planes (4 planes for view frustum; MPlane owned by types.ts) */
export const frustum: MPlane[] = [
  new MPlane(),
  new MPlane(),
  new MPlane(),
  new MPlane(),
];

/** Eyes Scene.readHeadPose may give: stereo and quad-view headsets. */
export const XR_MAX_VIEWS = 4;

// WebXR: one frustum per eye, unpacked from readHeadPose's planes.
const rXRFrustum: MPlane[][] = [];
for (let v = 0; v < XR_MAX_VIEWS; v++) {
  rXRFrustum.push([
    new MPlane(),
    new MPlane(),
    new MPlane(),
    new MPlane(),
  ]);
}

let rXRViews = -1; // -1: not in XR, rCullBox uses frustum[]

// readHeadPose's output: per eye 4 planes of normal x, y, z and dist
const _headFrusta = new Float32Array(XR_MAX_VIEWS * 16);

// rCullBox
//
// Returns true if the box is completely outside the frustum

/** @see WinQuake/gl_rmain.c R_CullBox */
export function rCullBox(mins: Vec3Read, maxs: Vec3Read): boolean {
  // WebXR: the headset's eyes, not the body (see viewSetupXRFrusta)
  if (rXRViews >= 0) {
    return rCullBoxViews(mins, maxs, rXRFrustum, rXRViews);
  }

  for (let i = 0; i < 4; i++) {
    if (boxOnPlaneSide(mins, maxs, frustum[i]) === 2) {
      return true;
    }
  }

  return false;
}

// Web addition for WebXR: true if the box is outside each of the first
// numviews four-plane frusta in views, so a box any eye can see is kept.
// With no views (no headset pose yet) nothing is culled.
export function rCullBoxViews(
  mins: Vec3Read,
  maxs: Vec3Read,
  views: MPlane[][],
  numviews: number,
): boolean {
  for (let v = 0; v < numviews; v++) {
    const planes = views[v];
    let outside = false;
    for (let i = 0; i < 4; i++) {
      if (boxOnPlaneSide(mins, maxs, planes[i]) === 2) {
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

// rSetFrustum

/**
 * Builds frustum[] around vpn, vright and vup from rOrigin.
 * @see WinQuake/gl_rmain.c R_SetFrustum
 */
export function rSetFrustum(
  view: Pick<ViewRecord, "fovX" | "fovY" | "fovScaleX" | "fovScaleY">,
): void {
  // Ironwail's r_fovx and r_fovy: the refdef's, or the FOV warp's
  const fovX = scaleFov(view.fovX, view.fovScaleX);
  const fovY = scaleFov(view.fovY, view.fovScaleY);
  if (fovX === 90) {
    // front side is visible
    vectorAdd(vpn, vright, frustum[0].normal);
    vectorSubtract(vpn, vright, frustum[1].normal);

    vectorAdd(vpn, vup, frustum[2].normal);
    vectorSubtract(vpn, vup, frustum[3].normal);
  } else {
    // rotate VPN right by FOV_X/2 degrees
    rotatePointAroundVector(
      frustum[0].normal,
      vup,
      vpn,
      -(90 - fovX / 2),
    );
    // rotate VPN left by FOV_X/2 degrees
    rotatePointAroundVector(
      frustum[1].normal,
      vup,
      vpn,
      90 - fovX / 2,
    );
    // rotate VPN up by FOV_Y/2 degrees
    rotatePointAroundVector(
      frustum[2].normal,
      vright,
      vpn,
      90 - fovY / 2,
    );
    // rotate VPN down by FOV_Y/2 degrees
    rotatePointAroundVector(
      frustum[3].normal,
      vright,
      vpn,
      -(90 - fovY / 2),
    );
  }

  for (let i = 0; i < 4; i++) {
    frustum[i].type = PLANE_ANYZ;
    frustum[i].dist = dotProduct(rOrigin, frustum[i].normal);
    frustum[i].signbits = signbitsForPlane(frustum[i]);
  }
}

// viewSetupXRFrusta
//
// Web addition for WebXR (XR-1). rSetFrustum builds frustum[] from
// r_refdef.viewangles, the body's view, as GLQuake does for its one camera.
// In XR the headset looks around on its own, and culling BSP nodes and brush
// models with the body's frustum dropped sky, water, doors and torches the
// head could see. readHeadPose poses the XR rig, then this points
// rCullBox at one frustum per eye. Outside XR (readHeadPose returns -1) it
// leaves rCullBox on frustum[], unchanged; in XR before the first pose (0)
// nothing is culled.

/** Reads this frame's eye frusta from the scene. */
export function viewSetupXRFrusta(scene: Pick<Scene, "readHeadPose">): void {
  const n = scene.readHeadPose(_headFrusta);
  rXRViews = n < 0 ? -1 : Math.min(n, XR_MAX_VIEWS);

  for (let v = 0; v < rXRViews; v++) {
    for (let i = 0; i < 4; i++) {
      const p = rXRFrustum[v][i];
      const o = (v * 4 + i) * 4;
      p.normal[0] = _headFrusta[o];
      p.normal[1] = _headFrusta[o + 1];
      p.normal[2] = _headFrusta[o + 2];
      p.dist = _headFrusta[o + 3];
      p.type = PLANE_ANYZ;
      p.signbits = signbitsForPlane(p);
    }
  }
}

// signbitsForPlane

/** @see WinQuake/gl_rmain.c SignbitsForPlane */
export function signbitsForPlane(out: MPlane): number {
  // for fast box on planeside test
  let bits = 0;
  for (let j = 0; j < 3; j++) {
    if (out.normal[j] < 0) {
      bits |= 1 << j;
    }
  }

  return bits;
}
