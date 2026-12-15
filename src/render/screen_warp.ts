// Origin: Ironwail Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h
//
// r_waterwarp 1 warps the 3D view while the eye is in water, slime or lava,
// as software WinQuake did (r_misc.c R_SetupFrame, D_WarpScreen), or while
// cl.forceunderwater is set (Ironwail, "//v_water"). Above 1 the view's FOV
// wobbles instead (frontend/view_setup.ts; QuakeSpasm's only mode). Uses a TSL
// NodeMaterial (materials.ts) so it runs on both WebGPU and WebGL2.
//
// The warp is Ironwail's R_WarpScaleView, which also applies gamma, contrast
// and the palette in the same pass. Here those are gamma.ts's pass, so the
// warp draws straight to the canvas when that pass would only copy the view
// (rGammaPassOnlyCopies), and into a target of its own for it to read otherwise.

import * as THREE from "three";
import { r_waterwarp } from "./shared/cvars.ts";
import { glCreateScreenWarpMaterial } from "./materials.ts";
import { rGammaPassOnlyCopies } from "./gamma.ts";
import {
  rPostprocessBeginWarp,
  rPostprocessPending,
  rPostprocessPresented,
  rPostprocessSource,
  rPostprocessSourceAspect,
  rPostprocessWarmupTarget,
  rPostprocessWarpDone,
  rPostprocessWarped,
} from "./post_process.ts";
import { vidState } from "../platform/vid_state.ts";
import type { ScreenWarpMaterial } from "./materials.ts";

// Ironwail draws the warp with amplitude 1/256 of the view
const WARP_AMP = 1 / 256;

// Created on first use
let warpScene: THREE.Scene | null = null;
let warpCamera: THREE.OrthographicCamera | null = null;
let warpMaterial: ScreenWarpMaterial | null = null;
// The same material for warmup.ts to compile (a mesh has one parent)
let warmupMesh: THREE.Mesh | null = null;

/**
 * Ironwail R_SetupView: the screen warp is on when r_waterwarp is nonzero and
 * not above 1 (above 1 is the FOV warp, waterWarpFovActive), and the eye is
 * in a liquid or the server forces the underwater state
 */
export function rWaterWarpActive(
  value: number,
  inLiquid: boolean,
  forceunderwater: boolean,
): boolean {
  if (rWaterWarpEnabled(value) === false) {
    return false;
  }

  return inLiquid || forceunderwater;
}

/**
 * r_waterwarp asks for the screen warp (value in (0, 1]). While the eye is in
 * a liquid, the view pass draws the view off-screen (post_process.ts); the
 * liquid is read from view.inLiquid, set before the view is drawn.
 */
function rWaterWarpEnabled(value: number): boolean {
  return value !== 0 && value <= 1;
}

// Whether the waiting view is under a liquid: its record is filled for the
// next view before this one is presented
let _underLiquid = false;

/** A screen view begins (rGammaBeginView): keeps whether it is under a liquid. */
export function rWarpBeginView(underLiquid: boolean): void {
  _underLiquid = underLiquid;
}

/** Whether the view rWarpBeginView was last given is to be warped. */
export function rWarpWanted(): boolean {
  return rWaterWarpActive(r_waterwarp.value, _underLiquid, false);
}

function rWarpCreate(): ScreenWarpMaterial {
  const scene = new THREE.Scene();
  const material = glCreateScreenWarpMaterial(WARP_AMP);

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);

  warpScene = scene;
  warpCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  warpMaterial = material;
  return material;
}

/**
 * A mesh of the warp's material for warmup.ts to compile with the level's
 * pipelines, so the first dive doesn't.
 */
export function rWarpWarmupMesh(): THREE.Mesh {
  const material = warpMaterial === null ? rWarpCreate() : warpMaterial;
  // the view's texture type, as the first dive's frame has it
  if (rPostprocessSource() === null) {
    material.userData.texNode.value = rPostprocessWarmupTarget().texture;
  }
  if (warmupMesh === null) {
    warmupMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    warmupMesh.frustumCulled = false;
  }
  return warmupMesh;
}

/**
 * Called by the renderer's endFrame, after the view is drawn. Warps the 3D
 * view rendered this frame when rWarpWanted says so. time is cl.time, as
 * in Ironwail R_WarpScaleView. The view is in post_process.ts's target (none in WebXR, whose stereo view has
 * no single viewport to warp). The warp is drawn to the canvas when it is the
 * last pass (rGammaPassOnlyCopies), else into a second target for rGammaCorrect.
 */
export function rWarpScreen(time: number): void {
  if (vidState.renderer === null) {
    return;
  }

  if (rPostprocessPending() === false || rPostprocessWarped() === true) {
    return;
  }

  if (rWarpWanted() === false) {
    return;
  }

  const material = warpScene === null || warpMaterial === null ?
    rWarpCreate() :
    warpMaterial;

  const direct = rGammaPassOnlyCopies();
  // the warp target has the view target's size
  const aspect = rPostprocessSourceAspect();
  if (direct === false) {
    rPostprocessBeginWarp(vidState.renderer);
  }
  // the view is pending (checked above), so it has a source texture
  material.userData.texNode.value = rPostprocessSource()!;
  material.userData.uTime.value = time;
  material.userData.uAspect.value = aspect;

  // drawn to the canvas in the viewport rSetupGL left set, as rGammaCorrect is
  const autoClear = vidState.renderer.autoClear;
  vidState.renderer.autoClear = false;
  vidState.renderer.render(warpScene!, warpCamera!);
  vidState.renderer.autoClear = autoClear;
  if (direct === true) {
    rPostprocessPresented();
  } else {
    rPostprocessWarpDone(vidState.renderer);
  }
}
