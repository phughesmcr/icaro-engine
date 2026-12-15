// Origin: QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h; QuakeSpasm Quake/gl_vidsdl.c
// Gamma and contrast (QuakeSpasm gl_vidsdl.c vid_gamma and vid_contrast).
// GLQuake's gamma cvar did nothing: VID_ShiftPalette (gl_vidnt.c) is an empty
// stub, and the only gamma is checkGamma's, baked into the palette (video.ts).
// QuakeSpasm 0.92 and Ironwail apply both cvars to the finished frame with a
// shader: pow( colour * contrast, gamma ), contrast clamped to [1, 2], and
// nothing done while both are 1. checkGamma's palette curve stays under it,
// so Icaro at gamma g is GLQuake's look with QuakeSpasm's curve on top.
//
// Uses TSL NodeMaterials (materials.ts) so the pass runs natively on both
// WebGPU (WGSL) and WebGL2 (GLSL) via WebGPURenderer. The view comes from
// post_process.ts's target, and this pass is the one that draws it to the
// canvas (as is, when only r_waterwarp wanted the target).

import * as THREE from "three";
import type { NodeMaterial } from "three/webgpu";
import { isXRActive, vidState } from "../platform/vid_state.ts";
import { gl_polyblend } from "./definitions.ts";
import { r_waterwarp } from "./frontend/refdef.ts";
import {
  type GammaUniforms,
  glCreateGammaMaterial,
  glCreateGammaUniforms,
} from "./materials.ts";
import {
  rSoftEmuActive,
  rSoftEmuContextRestored,
  rSoftEmuLookupTable,
  SOFTEMU_FINE,
  SOFTEMU_NOISESCALE,
} from "./software_emulation.ts";
import {
  rPostprocessPending,
  rPostprocessPresented,
  rPostprocessSource,
} from "./post_process.ts";
import { threeTables } from "./scene_tables.ts";
import type { ViewRecord } from "../platform/ports/scene_port.ts";
import { rWaterWarpActive } from "./screen_warp.ts";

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
export function rGammaValue(gamma: number): number {
  return gamma > 0 ? gamma : 1;
}

/** QuakeSpasm's q_min( 2.0f, q_max( 1.0f, vid_contrast.value ) ). */
export function rContrastValue(contrast: number): number {
  if (!(contrast > 1)) return 1;
  return contrast < 2 ? contrast : 2;
}

/**
 * QuakeSpasm GLSLGamma_GammaCorrect: "if (vid_gamma.value == 1 &&
 * vid_contrast.value == 1) return;"
 */
export function rGammaActive(gamma: number, contrast: number): boolean {
  return rGammaValue(gamma) !== 1 || rContrastValue(contrast) !== 1;
}

function rGammaCreate(): GammaPass {
  const uniforms = glCreateGammaUniforms();
  const materials: GammaPass["materials"] = [
    glCreateGammaMaterial(0, uniforms),
    glCreateGammaMaterial(1, uniforms),
    glCreateGammaMaterial(2, uniforms),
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
 * Web-only (see context_loss.ts). The palette table is rebuilt after a GPU
 * context/device restore.
 */
export function rGammaContextRestored(): void {
  rSoftEmuContextRestored();
}

// The waiting view's blend: its record is filled for the next view before
// this one is presented
const _blend = new Float32Array(4);

/**
 * A screen view begins: keeps its blend for rPostprocessWanted and for the
 * passes that present it.
 */
export function rGammaBeginView(view: Pick<ViewRecord, "vBlend">): void {
  for (let i = 0; i < 4; i++) _blend[i] = view.vBlend[i];
}

/**
 * Whether the plain gamma pass applies this frame's view blend (gl_polyblend 0,
 * the deviation rPolyBlend describes). r_softemu's palette pass blends in both
 * cases (rPostprocessOwnsBlend); Ironwail's blends only with gl_polyblend
 * non-zero (gl_texmgr.c GLPalette_Postprocess), so applying it for
 * gl_polyblend 0 is part of the same deviation. WebXR draws the blend itself.
 */
function rGammaBlends(): boolean {
  return _blend[3] !== 0 && gl_polyblend.value === 0 &&
    isXRActive() === false;
}

/**
 * Whether this frame's gamma pass would only copy the view to the canvas:
 * gamma and contrast 1, no r_softemu, and no blend for it to apply.
 * screen_warp.ts then draws the warp to the canvas itself.
 */
export function rGammaPassOnlyCopies(): boolean {
  return rGammaActive(threeTables.view.gamma, threeTables.view.contrast) ===
      false &&
    rSoftEmuActive() === 0 && rGammaBlends() === false;
}

/**
 * Whether the view pass should draw the view off-screen (post_process.ts)
 * for this frame: Ironwail GL_NeedsPostprocess (gamma, contrast or
 * r_softemu), gl_polyblend 0 with a blend to apply, r_waterwarp 1 with the eye
 * in a liquid (view.contents; Ironwail's water_warp), or a render scale below 1 (Ironwail's r_scale draws
 * the view into a smaller framebuffer that R_WarpScaleView stretches back).
 * Never in WebXR.
 */
export function rPostprocessWanted(): boolean {
  if (isXRActive()) return false;
  return vidState.vidRenderScale < 1 ||
    rGammaBlends() ||
    rGammaActive(threeTables.view.gamma, threeTables.view.contrast) ||
    rSoftEmuActive() !== 0 ||
    rWaterWarpActive(
      r_waterwarp.value,
      threeTables.view.contents,
      threeTables.view.forceunderwater,
    );
}

/**
 * Ironwail R_WarpScaleView: with r_softemu the view blend is applied to the
 * palette by this pass (GLPalette_Postprocess), not drawn by rPolyBlend.
 */
export function rPostprocessOwnsBlend(): boolean {
  return rSoftEmuActive() !== 0 && isXRActive() === false;
}

/**
 * QuakeSpasm GLSLGamma_GammaCorrect. Called by SCR_UpdateScreen once the 3D
 * view is finished (after rWarpScreen): draws the view from
 * post_process.ts's target to the canvas through the gamma/softemu TSL
 * NodeMaterial, in the viewport rSetupGL left set. With gamma and contrast
 * at 1 and no r_softemu the pass draws the view as is.
 */
export function rGammaCorrect(): void {
  if (vidState.renderer === null || rPostprocessPending() === false) return;

  const pass = gammaPass === null ? rGammaCreate() : gammaPass;
  const gammaUniforms = pass.uniforms;

  // the view is pending (checked above), so it has a source texture
  gammaUniforms.gammaTexNode.value = rPostprocessSource()!;
  gammaUniforms.uGammaValue.value = rGammaValue(threeTables.view.gamma);
  gammaUniforms.uContrastValue.value = rContrastValue(
    threeTables.view.contrast,
  );

  // Ironwail R_Postprocess: variant q_min (softemu, 2)
  const softemu = rSoftEmuActive();
  pass.mesh.material = pass.materials[softemu < 2 ? softemu : 2];
  if (softemu !== 0) {
    gammaUniforms.paletteLutTexNode.value = rSoftEmuLookupTable(
      vidState.renderer,
      softemu,
    );
    gammaUniforms.uDither.value = softemu === SOFTEMU_FINE ?
      SOFTEMU_NOISESCALE :
      0;
  }

  // the palette passes blend whatever gl_polyblend is (Ironwail's only with
  // it non-zero; see rGammaBlends); the plain pass only for gl_polyblend 0
  if (_blend[3] !== 0 && (softemu !== 0 || rGammaBlends())) {
    gammaUniforms.uBlendColor.value.set(
      _blend[0],
      _blend[1],
      _blend[2],
      _blend[3],
    );
  } else {
    gammaUniforms.uBlendColor.value.set(0, 0, 0, 0);
  }

  const autoClear = vidState.renderer.autoClear;
  vidState.renderer.autoClear = false;
  vidState.renderer.render(pass.scene, pass.camera);
  vidState.renderer.autoClear = autoClear;
  rPostprocessPresented();
}
