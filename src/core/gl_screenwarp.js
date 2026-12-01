// Ported from: ironwail Quake/gl_rmain.c (R_SetupView water_warp, R_WarpScaleView)
// and Quake/gl_shaders.h (warpscale_fragment_shader)
//
// r_waterwarp 1 warps the 3D view while the eye is in water, slime or lava,
// as software WinQuake did (r_misc.c R_SetupFrame, D_WarpScreen). Uses a TSL
// NodeMaterial (gl_materials.ts) so it runs on both WebGPU and WebGL2.

import * as THREE from "three";
import { Cvar_FindVar, Cvar_RegisterVariable } from "./cvar.js";
import {
  isXRActive,
  renderer,
  VID_RegisterContextRestoredHook,
} from "../platform/vid_state.ts";
import { r_framecount, r_waterwarp } from "./glquake.js";
import { r_viewleaf } from "./gl_rmain.js";
import { CONTENTS_LAVA, CONTENTS_SLIME, CONTENTS_WATER } from "./bspfile.ts";
import { GL_CreateScreenWarpMaterial } from "./gl_materials.ts";

// Ironwail draws the warp with amplitude 1/256 of the view
const WARP_AMP = 1 / 256;

// Created on first use
let warpScene = null;
let warpCamera = null;
let warpMaterial = null;
let warpTexture = null;

let warp_lastframe = -1;
let _viewport = null; // THREE.Vector4
let _position = null; // THREE.Vector2
let _bufferSize = null; // THREE.Vector2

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
  if (value === 0 || value > 1) {
    return false;
  }

  return contents === CONTENTS_WATER || contents === CONTENTS_SLIME ||
    contents === CONTENTS_LAVA;
}

function _readPhysicalViewport(r, out) {
  if (typeof r.getCurrentViewport === "function") {
    r.getCurrentViewport(out);
  } else {
    r.getViewport(out);
    out.multiplyScalar(r.getPixelRatio());
  }
}

function R_WarpCreate() {
  warpScene = new THREE.Scene();
  warpCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  warpMaterial = GL_CreateScreenWarpMaterial(WARP_AMP);

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), warpMaterial);
  mesh.frustumCulled = false;
  warpScene.add(mesh);

  _viewport = new THREE.Vector4();
  _position = new THREE.Vector2();
  _bufferSize = new THREE.Vector2();
}

/**
 * Web-only (see gl_contextloss.js). Drop the framebuffer copy after a GPU
 * context/device restore; R_WarpScreen makes a new one the next time the eye
 * is in water.
 */
export function R_WarpContextRestored() {
  if (warpTexture !== null) warpTexture.dispose();
  warpTexture = null;
}

VID_RegisterContextRestoredHook(R_WarpContextRestored);

/**
 * Called by SCR_UpdateScreen right after V_RenderView. Warps the 3D view
 * rendered this frame when R_WaterWarpActive says so. time is cl.time, as in
 * Ironwail R_WarpScaleView.
 */
export function R_WarpScreen(time) {
  if (renderer === null || r_viewleaf === null) {
    return;
  }

  // Only right after a 3D frame: the view leaf and viewport are this frame's
  if (r_framecount === warp_lastframe) {
    return;
  }
  warp_lastframe = r_framecount;

  if (R_WaterWarpActive(r_waterwarp.value, r_viewleaf.contents) === false) {
    return;
  }

  // The stereo XR view has no single viewport to copy
  if (isXRActive()) {
    return;
  }

  if (warpScene === null) {
    R_WarpCreate();
  }

  // R_SetupGL's viewport, in drawing buffer pixels, clamped to the buffer
  _readPhysicalViewport(renderer, _viewport);
  renderer.getDrawingBufferSize(_bufferSize);
  const x = Math.max(0, _viewport.x);
  const y = Math.max(0, _viewport.y);
  const w = Math.min(_bufferSize.x, _viewport.x + _viewport.z) - x;
  const h = Math.min(_bufferSize.y, _viewport.y + _viewport.w) - y;
  if (w <= 0 || h <= 0) {
    return;
  }

  if (
    warpTexture === null || warpTexture.image.width !== w ||
    warpTexture.image.height !== h
  ) {
    if (warpTexture !== null) warpTexture.dispose();
    warpTexture = new THREE.FramebufferTexture(w, h);
    warpMaterial.userData.texNode.value = warpTexture;
  }

  _position.set(x, y);
  renderer.copyFramebufferToTexture(warpTexture, _position);

  warpMaterial.userData.uTime.value = time;
  warpMaterial.userData.uAspect.value = w / h;

  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.render(warpScene, warpCamera);
  renderer.autoClear = autoClear;
}
