// Origin: Icaro
// The backend's half of Scene.readHeadPose (docs/design/stage-6-contracts.md,
// Passes and multiple views): the headset's eye frusta and head origin from
// the WebXR driver, as numbers. The front-end's view_frustum.ts culls with
// them. Call after rSetupGL has posed the XR rig.
import {
  isXRActive,
  xrGetHeadOrigin,
  xrSetupFrusta,
} from "../platform/vid_state.ts";
import { XR_MAX_VIEWS } from "./frontend/view_frustum.ts";

// debug_view.ts, in stage 4's inventory, still culls through this module
export { rCullBox } from "./frontend/view_frustum.ts";

interface Plane {
  normal: Float32Array;
  dist: number;
}

const _views: Plane[][] = [];
for (let v = 0; v < XR_MAX_VIEWS; v++) {
  const planes: Plane[] = [];
  for (let i = 0; i < 4; i++) {
    planes.push({ normal: new Float32Array(3), dist: 0 });
  }
  _views.push(planes);
}

/**
 * Writes this frame's eye frusta (per eye 4 planes of normal x, y, z and
 * dist, inward, in Quake units) and the head origin they give, and returns
 * the eye count: -1 outside XR, 0 in XR before the first pose. The origin
 * is left as it was when the driver has no head yet.
 *
 * Deviation from the contract, which returns 0 outside XR: rCullBox culls
 * with frustum[] outside XR but culls nothing in XR before a pose, so the
 * two need different counts.
 */
export function rReadHeadPose(
  origin: Float32Array,
  frusta: Float32Array,
): number {
  if (isXRActive() === false) return -1;

  const n = Math.min(xrSetupFrusta(_views), frusta.length >> 4);
  for (let v = 0; v < n; v++) {
    for (let i = 0; i < 4; i++) {
      const p = _views[v][i];
      const o = (v * 4 + i) * 4;
      frusta[o] = p.normal[0];
      frusta[o + 1] = p.normal[1];
      frusta[o + 2] = p.normal[2];
      frusta[o + 3] = p.dist;
    }
  }

  xrGetHeadOrigin(origin);
  return n;
}
