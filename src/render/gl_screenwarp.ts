// Ported from: ironwail Quake/gl_rmain.c (R_SetupView water_warp, R_WarpScaleView)
// and Quake/gl_shaders.h (warpscale_fragment_shader)
//
// r_waterwarp 1 warps the 3D view while the eye is in water, slime or lava,
// as software WinQuake did (r_misc.c R_SetupFrame, D_WarpScreen), or while
// cl.forceunderwater is set (Ironwail, "//v_water"). Uses a TSL
// NodeMaterial (gl_materials.ts) so it runs on both WebGPU and WebGL2.

import * as THREE from "three";
import { r_waterwarp } from "./glquake.ts";
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
} from "../core/bspfile.ts";
import { GL_CreateScreenWarpMaterial } from "./gl_materials.ts";
import {
  R_PostprocessBeginWarp,
  R_PostprocessPending,
  R_PostprocessSource,
  R_PostprocessWarpDone,
  R_PostprocessWarped,
} from "./gl_postprocess.ts";
import { r_state } from "./r_state.ts";
import { vid_state } from "../platform/vid_state.ts";
import type { ScreenWarpMaterial } from "./gl_materials.ts";

// Ironwail draws the warp with amplitude 1/256 of the view
const WARP_AMP = 1 / 256;

// Created on first use
let warpScene: THREE.Scene | null = null;
let warpCamera: THREE.OrthographicCamera | null = null;
let warpMaterial: ScreenWarpMaterial | null = null;

/**
 * Ironwail R_SetupView: the screen warp is on when r_waterwarp is nonzero and
 * not above 1 (above 1 is the FOV warp), and the eye is in a liquid or the
 * server forces the underwater state
 */
export function R_WaterWarpActive(
  value: number,
  contents: number,
  forceunderwater: boolean,
): boolean {
  if (R_WaterWarpEnabled(value) === false) {
    return false;
  }

  return contents === CONTENTS_WATER || contents === CONTENTS_SLIME ||
    contents === CONTENTS_LAVA || forceunderwater;
}

/**
 * r_waterwarp asks for the screen warp (value in (0, 1]). R_RenderView then
 * draws the view off-screen (gl_postprocess.ts), as whether the eye is in a
 * liquid is only known once R_MarkLeaves has run.
 */
export function R_WaterWarpEnabled(value: number): boolean {
  return value !== 0 && value <= 1;
}

function R_WarpCreate(): ScreenWarpMaterial {
  const scene = new THREE.Scene();
  const material = GL_CreateScreenWarpMaterial(WARP_AMP);

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);

  warpScene = scene;
  warpCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  warpMaterial = material;
  return material;
}

/**
 * Called by SCR_UpdateScreen right after V_RenderView. Warps the 3D view
 * rendered this frame when R_WaterWarpActive says so. time is cl.time, as in
 * Ironwail R_WarpScaleView, and forceunderwater is cl.forceunderwater. The
 * view is in gl_postprocess.ts's target (none
 * in WebXR, whose stereo view has no single viewport to warp).
 */
export function R_WarpScreen(time: number, forceunderwater: boolean): void {
  if (vid_state.renderer === null || r_state.r_viewleaf === null) {
    return;
  }

  if (R_PostprocessPending() === false || R_PostprocessWarped() === true) {
    return;
  }

  if (
    R_WaterWarpActive(
      r_waterwarp.value,
      r_state.r_viewleaf.contents,
      forceunderwater,
    ) === false
  ) {
    return;
  }

  const material = warpScene === null || warpMaterial === null ?
    R_WarpCreate() :
    warpMaterial;

  const target = R_PostprocessBeginWarp(vid_state.renderer);
  // the view is pending (checked above), so it has a source texture
  material.userData.texNode.value = R_PostprocessSource()!;
  material.userData.uTime.value = time;
  material.userData.uAspect.value = target.width / target.height;

  const autoClear = vid_state.renderer.autoClear;
  vid_state.renderer.autoClear = false;
  vid_state.renderer.render(warpScene, warpCamera);
  vid_state.renderer.autoClear = autoClear;
  R_PostprocessWarpDone(vid_state.renderer);
}
