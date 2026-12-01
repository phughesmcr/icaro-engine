// Ported from: QuakeSpasm Quake/gl_rmain.c (GLSLGamma_GammaCorrect) and
// Ironwail Quake/gl_shaders.h (postprocess_fragment_shader) and gl_rmain.c
// (R_Postprocess); r_softemu's palette table is gl_softemu.js
//
// gamma and contrast (QuakeSpasm gl_vidsdl.c vid_gamma and vid_contrast).
// GLQuake's gamma cvar did nothing: VID_ShiftPalette (gl_vidnt.c) is an empty
// stub, and the only gamma is Check_Gamma's, baked into the palette (vid.js).
// QuakeSpasm 0.92 and Ironwail apply both cvars to the finished frame with a
// shader: pow( colour * contrast, gamma ), contrast clamped to [1, 2], and
// nothing done while both are 1. Check_Gamma's palette curve stays under it,
// so Icaro at gamma g is GLQuake's look with QuakeSpasm's curve on top.
//
// Uses TSL NodeMaterials (gl_materials.ts) so the pass runs natively on both
// WebGPU (WGSL) and WebGL2 (GLSL) via WebGPURenderer.

import * as THREE from "three";
import {
  isXRActive,
  renderer,
  VID_RegisterContextRestoredHook,
} from "../platform/vid_state.ts";
import { gl_polyblend, r_framecount, v_blend } from "./glquake.js";
import { r_scene } from "./engine_defs.ts";
import {
  GL_CreateGammaMaterial,
  GL_CreateGammaUniforms,
} from "./gl_materials.ts";
import {
  R_SoftEmuActive,
  R_SoftEmuContextRestored,
  R_SoftEmuLookupTable,
  SOFTEMU_FINE,
  SOFTEMU_NOISESCALE,
} from "./gl_softemu.js";

// Created on first use
let gammaScene = null;
let gammaCamera = null;
let gammaUniforms = null;
let gammaMaterial = null;
let gammaMesh = null;
let gammaTexture = null;
// Ironwail glprogs.postprocess[PALETTIZE]: 0 none, 1 dithered, 2 plain
const gammaMaterials = [null, null, null];

let gamma_lastframe = -1;
let _viewport = null; // THREE.Vector4
let _position = null; // THREE.Vector2
let _bufferSize = null; // THREE.Vector2

/** The exponent the pass applies for a gamma value: 1 when it isn't above 0. */
export function R_GammaValue(gamma) {
  return gamma > 0 ? gamma : 1;
}

/** QuakeSpasm's q_min( 2.0f, q_max( 1.0f, vid_contrast.value ) ). */
export function R_ContrastValue(contrast) {
  if (!(contrast > 1)) return 1;
  return contrast < 2 ? contrast : 2;
}

/**
 * QuakeSpasm GLSLGamma_GammaCorrect: "if (vid_gamma.value == 1 &&
 * vid_contrast.value == 1) return;"
 */
export function R_GammaActive(gamma, contrast) {
  return R_GammaValue(gamma) !== 1 || R_ContrastValue(contrast) !== 1;
}

function _readPhysicalViewport(r, out) {
  if (typeof r.getCurrentViewport === "function") {
    r.getCurrentViewport(out);
  } else {
    r.getViewport(out);
    out.multiplyScalar(r.getPixelRatio());
  }
}

function R_GammaCreate() {
  gammaScene = new THREE.Scene();
  gammaCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  gammaUniforms = GL_CreateGammaUniforms();
  gammaMaterials[0] = GL_CreateGammaMaterial(0, gammaUniforms);
  gammaMaterials[1] = GL_CreateGammaMaterial(1, gammaUniforms);
  gammaMaterials[2] = GL_CreateGammaMaterial(2, gammaUniforms);
  gammaMaterial = gammaMaterials[0];

  gammaMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), gammaMaterial);
  gammaMesh.frustumCulled = false;
  gammaScene.add(gammaMesh);

  _viewport = new THREE.Vector4();
  _position = new THREE.Vector2();
  _bufferSize = new THREE.Vector2();
}

/**
 * Web-only (see gl_contextloss.js). Drop the framebuffer copy after a GPU
 * context/device restore; R_GammaCorrect makes a new one on its next frame.
 */
export function R_GammaContextRestored() {
  if (gammaTexture !== null) gammaTexture.dispose();
  gammaTexture = null;
  R_SoftEmuContextRestored();
}

VID_RegisterContextRestoredHook(R_GammaContextRestored);

/**
 * Ironwail R_WarpScaleView: with r_softemu the view blend is applied to the
 * palette by this pass (GLPalette_Postprocess), not drawn by R_PolyBlend.
 */
export function R_PostprocessOwnsBlend() {
  return R_SoftEmuActive() !== 0 && isXRActive() === false;
}

/**
 * QuakeSpasm GLSLGamma_GammaCorrect. Called by SCR_UpdateScreen once the 3D
 * view is finished (after R_WarpScreen): copies the view's viewport and draws
 * it back through the gamma/softemu TSL NodeMaterial.
 */
export function R_GammaCorrect() {
  if (renderer === null) {
    return;
  }

  // Only right after a 3D frame, as R_WarpScreen: without one the drawing
  // buffer holds nothing of this frame to correct
  if (r_framecount === gamma_lastframe) {
    return;
  }
  gamma_lastframe = r_framecount;

  // Ironwail GL_NeedsPostprocess: gamma, contrast or r_softemu
  const softemu = R_SoftEmuActive();
  if (
    R_GammaActive(r_scene.v_gamma.value, r_scene.v_contrast.value) === false &&
    softemu === 0
  ) {
    return;
  }

  if (isXRActive()) {
    return;
  }

  if (gammaScene === null) {
    R_GammaCreate();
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
    gammaTexture === null || gammaTexture.image.width !== w ||
    gammaTexture.image.height !== h
  ) {
    if (gammaTexture !== null) gammaTexture.dispose();
    gammaTexture = new THREE.FramebufferTexture(w, h);
    gammaUniforms.gammaTexNode.value = gammaTexture;
  }

  _position.set(x, y);
  renderer.copyFramebufferToTexture(gammaTexture, _position);

  gammaUniforms.uGammaValue.value = R_GammaValue(r_scene.v_gamma.value);
  gammaUniforms.uContrastValue.value = R_ContrastValue(
    r_scene.v_contrast.value,
  );

  // Ironwail R_Postprocess: variant q_min (softemu, 2)
  gammaMaterial = gammaMaterials[softemu < 2 ? softemu : 2];
  gammaMesh.material = gammaMaterial;
  if (softemu !== 0) {
    gammaUniforms.paletteLutTexNode.value = R_SoftEmuLookupTable(
      renderer,
      softemu,
    );
    gammaUniforms.uDither.value = softemu === SOFTEMU_FINE ?
      SOFTEMU_NOISESCALE :
      0;
    if (v_blend[3] !== 0 && gl_polyblend.value !== 0) {
      gammaUniforms.uBlendColor.value.set(
        v_blend[0],
        v_blend[1],
        v_blend[2],
        v_blend[3],
      );
    } else {
      gammaUniforms.uBlendColor.value.set(0, 0, 0, 0);
    }
  }

  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.render(gammaScene, gammaCamera);
  renderer.autoClear = autoClear;
}
