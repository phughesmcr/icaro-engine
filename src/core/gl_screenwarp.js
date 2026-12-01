// Ported from: ironwail Quake/gl_rmain.c (R_SetupView water_warp, R_WarpScaleView)
// and Quake/gl_shaders.h (warpscale_fragment_shader)
//
// r_waterwarp 1 warps the 3D view while the eye is in water, slime or lava,
// as software WinQuake did (r_misc.c R_SetupFrame, D_WarpScreen). Uses a TSL
// NodeMaterial (gl_materials.ts) so it runs on both WebGPU and WebGL2.

import * as THREE from "three";
import { Cvar_FindVar, Cvar_RegisterVariable } from "./cvar.js";
import { renderer } from "../platform/vid_state.ts";
import { r_waterwarp } from "./glquake.js";
import { r_viewleaf } from "./gl_rmain.js";
import { CONTENTS_LAVA, CONTENTS_SLIME, CONTENTS_WATER } from "./bspfile.ts";
import { GL_CreateScreenWarpMaterial } from "./gl_materials.ts";
import {
  R_PostprocessBeginWarp,
  R_PostprocessPending,
  R_PostprocessSource,
  R_PostprocessWarpDone,
  R_PostprocessWarped,
} from "./gl_postprocess.js";

// Ironwail draws the warp with amplitude 1/256 of the view
const WARP_AMP = 1 / 256;

// Created on first use
let warpScene = null;
let warpCamera = null;
let warpMaterial = null;

/** Registers r_waterwarp (Ironwail gl_rmisc.c R_Init) */
export function R_WaterWarp_Init() {
  if (Cvar_FindVar(r_waterwarp.name) === null) {
    Cvar_RegisterVariable(r_waterwarp);
  }
}

/**
 * Ironwail R_SetupView: the screen warp is on when r_waterwarp is nonzero and
 * not above 1 (above 1 is the FOV warp), and the eye is in a liquid
 */
export function R_WaterWarpActive(value, contents) {
  if (R_WaterWarpEnabled(value) === false) {
    return false;
  }

  return contents === CONTENTS_WATER || contents === CONTENTS_SLIME ||
    contents === CONTENTS_LAVA;
}

/**
 * r_waterwarp asks for the screen warp (value in (0, 1]). R_RenderView then
 * draws the view off-screen (gl_postprocess.js), as whether the eye is in a
 * liquid is only known once R_MarkLeaves has run.
 */
export function R_WaterWarpEnabled(value) {
  return value !== 0 && value <= 1;
}

function R_WarpCreate() {
  warpScene = new THREE.Scene();
  warpCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  warpMaterial = GL_CreateScreenWarpMaterial(WARP_AMP);

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), warpMaterial);
  mesh.frustumCulled = false;
  warpScene.add(mesh);
}

/**
 * Called by SCR_UpdateScreen right after V_RenderView. Warps the 3D view
 * rendered this frame when R_WaterWarpActive says so. time is cl.time, as in
 * Ironwail R_WarpScaleView. The view is in gl_postprocess.js's target (none
 * in WebXR, whose stereo view has no single viewport to warp).
 */
export function R_WarpScreen(time) {
  if (renderer === null || r_viewleaf === null) {
    return;
  }

  if (R_PostprocessPending() === false || R_PostprocessWarped() === true) {
    return;
  }

  if (R_WaterWarpActive(r_waterwarp.value, r_viewleaf.contents) === false) {
    return;
  }

  if (warpScene === null) {
    R_WarpCreate();
  }

  const target = R_PostprocessBeginWarp(renderer);
  warpMaterial.userData.texNode.value = R_PostprocessSource();
  warpMaterial.userData.uTime.value = time;
  warpMaterial.userData.uAspect.value = target.width / target.height;

  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.render(warpScene, warpCamera);
  renderer.autoClear = autoClear;
  R_PostprocessWarpDone(renderer);
}
