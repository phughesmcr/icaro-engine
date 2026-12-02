// Ported from: QuakeSpasm Quake/gl_rmain.c (GLSLGamma_GammaCorrect) and
// Ironwail Quake/gl_shaders.h (postprocess_fragment_shader) and gl_rmain.c
// (R_Postprocess); r_softemu's palette table is gl_softemu.ts
//
// gamma and contrast (QuakeSpasm gl_vidsdl.c vid_gamma and vid_contrast).
// GLQuake's gamma cvar did nothing: VID_ShiftPalette (gl_vidnt.c) is an empty
// stub, and the only gamma is Check_Gamma's, baked into the palette (vid.ts).
// QuakeSpasm 0.92 and Ironwail apply both cvars to the finished frame with a
// shader: pow( colour * contrast, gamma ), contrast clamped to [1, 2], and
// nothing done while both are 1. Check_Gamma's palette curve stays under it,
// so Icaro at gamma g is GLQuake's look with QuakeSpasm's curve on top.
//
// Uses TSL NodeMaterials (gl_materials.ts) so the pass runs natively on both
// WebGPU (WGSL) and WebGL2 (GLSL) via WebGPURenderer. The view comes from
// gl_postprocess.ts's target, and this pass is the one that draws it to the
// canvas (as is, when only r_waterwarp wanted the target).

import * as THREE from "three";
import type { NodeMaterial } from "three/webgpu";
import {
  isXRActive,
  VID_RegisterContextRestoredHook,
  vid_state,
} from "../platform/vid_state.ts";
import { gl_polyblend, r_waterwarp } from "./glquake.ts";
import {
  type GammaUniforms,
  GL_CreateGammaMaterial,
  GL_CreateGammaUniforms,
} from "./gl_materials.ts";
import {
  R_SoftEmuActive,
  R_SoftEmuContextRestored,
  R_SoftEmuLookupTable,
  SOFTEMU_FINE,
  SOFTEMU_NOISESCALE,
} from "./gl_softemu.ts";
import {
  R_PostprocessPending,
  R_PostprocessPresented,
  R_PostprocessSource,
} from "./gl_postprocess.ts";
import { r_bound } from "../core/r_bind.ts";

interface GammaPass {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  uniforms: GammaUniforms;
  mesh: THREE.Mesh;
  // Ironwail glprogs.postprocess[PALETTIZE]: 0 none, 1 dithered, 2 plain
  materials: [NodeMaterial, NodeMaterial, NodeMaterial];
}

// Created on first use
let gammaPass: GammaPass | null = null;

/** The exponent the pass applies for a gamma value: 1 when it isn't above 0. */
export function R_GammaValue(gamma: number): number {
  return gamma > 0 ? gamma : 1;
}

/** QuakeSpasm's q_min( 2.0f, q_max( 1.0f, vid_contrast.value ) ). */
export function R_ContrastValue(contrast: number): number {
  if (!(contrast > 1)) return 1;
  return contrast < 2 ? contrast : 2;
}

/**
 * QuakeSpasm GLSLGamma_GammaCorrect: "if (vid_gamma.value == 1 &&
 * vid_contrast.value == 1) return;"
 */
export function R_GammaActive(gamma: number, contrast: number): boolean {
  return R_GammaValue(gamma) !== 1 || R_ContrastValue(contrast) !== 1;
}

function R_GammaCreate(): GammaPass {
  const uniforms = GL_CreateGammaUniforms();
  const materials: GammaPass["materials"] = [
    GL_CreateGammaMaterial(0, uniforms),
    GL_CreateGammaMaterial(1, uniforms),
    GL_CreateGammaMaterial(2, uniforms),
  ];

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), materials[0]);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  gammaPass = {
    scene,
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    uniforms,
    mesh,
    materials,
  };
  return gammaPass;
}

/**
 * Web-only (see gl_contextloss.ts). The palette table is rebuilt after a GPU
 * context/device restore.
 */
export function R_GammaContextRestored(): void {
  R_SoftEmuContextRestored();
}

/**
 * Whether R_RenderView should draw the view off-screen (gl_postprocess.ts)
 * for this frame: Ironwail GL_NeedsPostprocess (gamma, contrast or
 * r_softemu), or r_waterwarp 1, whose warp waits on R_MarkLeaves to know if
 * the eye is in a liquid. Never in WebXR.
 */
export function R_PostprocessWanted(): boolean {
  if (isXRActive()) return false;
  if (r_bound.r_frame === null) return false;
  return R_GammaActive(r_bound.r_frame.v_gamma, r_bound.r_frame.v_contrast) ||
    R_SoftEmuActive() !== 0 ||
    (r_waterwarp.value !== 0 && r_waterwarp.value <= 1);
}

VID_RegisterContextRestoredHook(R_GammaContextRestored);

/**
 * Ironwail R_WarpScaleView: with r_softemu the view blend is applied to the
 * palette by this pass (GLPalette_Postprocess), not drawn by R_PolyBlend.
 */
export function R_PostprocessOwnsBlend(): boolean {
  return R_SoftEmuActive() !== 0 && isXRActive() === false;
}

/**
 * QuakeSpasm GLSLGamma_GammaCorrect. Called by SCR_UpdateScreen once the 3D
 * view is finished (after R_WarpScreen): draws the view from
 * gl_postprocess.ts's target to the canvas through the gamma/softemu TSL
 * NodeMaterial, in the viewport R_SetupGL left set. With gamma and contrast
 * at 1 and no r_softemu the pass draws the view as is.
 */
export function R_GammaCorrect(): void {
  if (
    vid_state.renderer === null || r_bound.r_frame === null ||
    R_PostprocessPending() === false
  ) {
    return;
  }

  const pass = gammaPass === null ? R_GammaCreate() : gammaPass;
  const gammaUniforms = pass.uniforms;

  // the view is pending (checked above), so it has a source texture
  gammaUniforms.gammaTexNode.value = R_PostprocessSource()!;
  gammaUniforms.uGammaValue.value = R_GammaValue(r_bound.r_frame.v_gamma);
  gammaUniforms.uContrastValue.value = R_ContrastValue(
    r_bound.r_frame.v_contrast,
  );

  // Ironwail R_Postprocess: variant q_min (softemu, 2)
  const softemu = R_SoftEmuActive();
  pass.mesh.material = pass.materials[softemu < 2 ? softemu : 2];
  if (softemu !== 0) {
    gammaUniforms.paletteLutTexNode.value = R_SoftEmuLookupTable(
      vid_state.renderer,
      softemu,
    );
    gammaUniforms.uDither.value = softemu === SOFTEMU_FINE ?
      SOFTEMU_NOISESCALE :
      0;
    const v_blend = r_bound.r_frame.v_blend;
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

  const autoClear = vid_state.renderer.autoClear;
  vid_state.renderer.autoClear = false;
  vid_state.renderer.render(pass.scene, pass.camera);
  vid_state.renderer.autoClear = autoClear;
  R_PostprocessPresented();
}
