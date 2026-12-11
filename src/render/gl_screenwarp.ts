// Origin: Ironwail Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h
//
// r_waterwarp 1 warps the 3D view while the eye is in water, slime or lava,
// as software WinQuake did (r_misc.c R_SetupFrame, D_WarpScreen), or while
// cl.forceunderwater is set (Ironwail, "//v_water"). Above 1 the view's FOV
// wobbles instead (rWaterWarpFovScaleX; QuakeSpasm's only mode). Uses a TSL
// NodeMaterial (gl_materials.ts) so it runs on both WebGPU and WebGL2.
//
// The warp is Ironwail's R_WarpScaleView, which also applies gamma, contrast
// and the palette in the same pass. Here those are gl_gamma.ts's pass, so the
// warp draws straight to the canvas when that pass would only copy the view
// (rWarpIsLastPass), and into a target of its own for it to read otherwise.

import * as THREE from "three";
import { r_waterwarp } from "../core/draw/render.ts";
import { rBound } from "../core/draw/r_bind.ts";
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
} from "../core/model/bspfile.ts";
import { glCreateScreenWarpMaterial } from "./gl_materials.ts";
import { rGammaActive } from "./gl_gamma.ts";
import { rSoftEmuActive } from "./gl_softemu.ts";
import { gl_polyblend } from "./glquake.ts";
import {
  rPostprocessBeginWarp,
  rPostprocessPending,
  rPostprocessPresented,
  rPostprocessSource,
  rPostprocessSourceAspect,
  rPostprocessWarpDone,
  rPostprocessWarped,
} from "./gl_postprocess.ts";
import { rState } from "./r_state.ts";
import { vidState } from "../platform/vid_state.ts";
import type { ScreenWarpMaterial } from "./gl_materials.ts";

// Ironwail draws the warp with amplitude 1/256 of the view
const WARP_AMP = 1 / 256;

// Created on first use
let warpScene: THREE.Scene | null = null;
let warpCamera: THREE.OrthographicCamera | null = null;
let warpMaterial: ScreenWarpMaterial | null = null;

/**
 * Ironwail R_SetupView: the screen warp is on when r_waterwarp is nonzero and
 * not above 1 (above 1 is the FOV warp, rWaterWarpFovActive), and the eye is
 * in a liquid or the server forces the underwater state
 */
export function rWaterWarpActive(
  value: number,
  contents: number,
  forceunderwater: boolean,
): boolean {
  if (rWaterWarpEnabled(value) === false) {
    return false;
  }

  return contents === CONTENTS_WATER || contents === CONTENTS_SLIME ||
    contents === CONTENTS_LAVA || forceunderwater;
}

/**
 * r_waterwarp asks for the screen warp (value in (0, 1]). While the eye is in
 * a liquid, rRenderView draws the view off-screen (gl_postprocess.ts); the
 * liquid is read from the view leaf rBeginView sets before the view is drawn.
 */
function rWaterWarpEnabled(value: number): boolean {
  return value !== 0 && value <= 1;
}

/**
 * Ironwail R_SetupView's FOV warp (QuakeSpasm's only r_waterwarp mode): on
 * when r_waterwarp is above 1 and the eye is in a liquid or the server forces
 * the underwater state
 */
export function rWaterWarpFovActive(
  value: number,
  contents: number,
  forceunderwater: boolean,
): boolean {
  if (value <= 1) {
    return false;
  }

  return contents === CONTENTS_WATER || contents === CONTENTS_SLIME ||
    contents === CONTENTS_LAVA || forceunderwater;
}

/**
 * The factor the FOV warp puts on tan( fov_x / 2 ). The variance is a
 * percentage of the view's width, 2 * tan( fov / 2 ), so the effect isn't too
 * dramatic at a high FOV and too subtle at a low one.
 * @see Ironwail Quake/gl_rmain.c R_SetupView
 */
export function rWaterWarpFovScaleX(time: number): number {
  return 0.97 + Math.sin(time * 1.5) * 0.03;
}

/** The factor on tan( fov_y / 2 ), the other way round from x's. */
export function rWaterWarpFovScaleY(time: number): number {
  return 1.03 - Math.sin(time * 1.5) * 0.03;
}

/**
 * Whether the warp is the last full-screen pass: gl_gamma.ts's would only copy
 * the view to the canvas (gamma and contrast 1, no r_softemu, and no blend
 * for it to apply, as rGammaBlends there).
 */
function rWarpIsLastPass(): boolean {
  const frame = rBound.rFrame;
  if (frame === null) {
    return false;
  }

  return rGammaActive(frame.v_gamma, frame.v_contrast) === false &&
    rSoftEmuActive() === 0 &&
    (frame.vBlend[3] === 0 || gl_polyblend.value !== 0);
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
 * A mesh of the warp's material for gl_warmup.ts to compile with the level's
 * pipelines, so the first dive doesn't.
 */
export function rWarpWarmupMesh(): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    warpMaterial === null ? rWarpCreate() : warpMaterial,
  );
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Called by the renderer's endFrame, after the view is drawn. Warps the 3D
 * view rendered this frame when rWaterWarpActive says so. time is cl.time, as
 * in Ironwail R_WarpScaleView, and forceunderwater is cl.forceunderwater. The
 * view is in gl_postprocess.ts's target (none in WebXR, whose stereo view has
 * no single viewport to warp). The warp is drawn to the canvas when it is the
 * last pass (rWarpIsLastPass), else into a second target for rGammaCorrect.
 */
export function rWarpScreen(time: number, forceunderwater: boolean): void {
  if (vidState.renderer === null || rState.rViewLeaf === null) {
    return;
  }

  if (rPostprocessPending() === false || rPostprocessWarped() === true) {
    return;
  }

  if (
    rWaterWarpActive(
      r_waterwarp.value,
      rState.rViewLeaf.contents,
      forceunderwater,
    ) === false
  ) {
    return;
  }

  const material = warpScene === null || warpMaterial === null ?
    rWarpCreate() :
    warpMaterial;

  const direct = rWarpIsLastPass();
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
