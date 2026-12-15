// Origin: Icaro
// The backend's half of Scene.readHeadPose (docs/design/stage-6-contracts.md,
// Passes and multiple views): poses the WebXR rig and reads the headset's eye
// frusta from the driver, as numbers. The front-end's view_frustum.ts culls
// with them.
import * as THREE from "three";
import {
  getXRRig,
  isXRActive,
  XR_SCALE,
  xrSetupFrusta,
} from "../platform/vid_state.ts";
import { angleVectors } from "../sim/mathlib.ts";
import { threeTables } from "./scene_tables.ts";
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

const _angles = new Float32Array(3); // the view's angles without pitch
const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);
const _matrix = new THREE.Matrix4();

/**
 * R_SetupGL's camera in WebXR: puts the rig at the view record's eye.
 * scene.scale = 1/XR_SCALE puts the world in meters and the rig is not in the
 * scene, so it works in meters directly. three.js composes rig.matrixWorld by
 * camera.matrix, the headset's pose. With the 'local' reference space the XR
 * origin is the headset's starting position, with no floor offset, so the
 * rig's place is where the user sees from.
 * @see WinQuake/gl_rmain.c R_SetupGL
 */
function rPoseRig(): void {
  const rig = getXRRig();
  if (rig === null || rig === undefined) return;

  const view = threeTables.view;
  // Deviation (web-only): the headset supplies pitch, so the rig takes only
  // yaw and roll from the body. cl.viewangles pitch can be non-zero
  // (svc_setangle, vDriftPitch toward idealpitch, the chase camera) and
  // would tilt the world around the player.
  // VF_VRBASEORIENTATION: a CSQC program places the headset's room in the
  // world itself, with all three angles, as FTEQW's eye matrix times its base
  const base = view.vrbaseknown;
  if (base) {
    angleVectors(view.vrbaseangles, _forward, _right, _up);
  } else {
    _angles[0] = 0;
    _angles[1] = view.angles[1];
    _angles[2] = view.angles[2];
    angleVectors(_angles, _forward, _right, _up);
  }

  const s = 1 / XR_SCALE;
  const at = base ? view.vrbaseorigin : view.origin;
  rig.position.set(at[0] * s, at[1] * s, at[2] * s);

  // rotation only: coordinate conversion and the angles (see rSetupGL)
  _matrix.set(
    _right[0],
    _up[0],
    -_forward[0],
    0,
    _right[1],
    _up[1],
    -_forward[1],
    0,
    _right[2],
    _up[2],
    -_forward[2],
    0,
    0,
    0,
    0,
    1,
  );
  rig.quaternion.setFromRotationMatrix(_matrix);

  // the rig is not in the scene graph, so its matrixWorld is updated here
  rig.updateMatrixWorld(true);
}

/**
 * Poses the rig at the view record's camera, writes this frame's eye frusta
 * (per eye 4 planes of normal x, y, z and dist, inward, in Quake units) and
 * returns the eye count: -1 outside XR, 0 in XR before the first pose.
 *
 * Deviation from the contract, which returns 0 outside XR: rCullBox culls
 * with frustum[] outside XR but culls nothing in XR before a pose, so the
 * two need different counts.
 */
export function rReadHeadPose(
  frusta: Float32Array,
): number {
  if (isXRActive() === false) return -1;

  rPoseRig();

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

  return n;
}
