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
// canvas, warped when r_waterwarp 1 asks for it (screen_warp.ts).

import * as THREE from "three";
import type { NodeMaterial } from "three/webgpu";
import {
  isXRActive,
  vidRenderToScreen,
  vidState,
} from "../platform/vid_state.ts";
import { gl_polyblend } from "./definitions.ts";
import {
  type GammaKind,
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
  rPostprocessSourceAspect,
  rPostprocessWarmupTarget,
} from "./post_process.ts";
import { threeTables } from "./scene_tables.ts";
import type { ViewRecord } from "../platform/ports/scene_port.ts";
import { rWarpBeginView, rWarpWanted } from "./screen_warp.ts";

interface GammaPass {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  uniforms: GammaUniforms;
  mesh: THREE.Mesh;
  // Ironwail glprogs.postprocess[PALETTIZE]: 0 none, 1 dithered, 2 plain.
  // Each is made on first use
  materials: Record<GammaKind, (NodeMaterial | null)[]>;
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

function rGammaCreate(): GammaPass {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  gammaPass = {
    scene,
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    uniforms: glCreateGammaUniforms(),
    mesh,
    materials: {
      view: [null, null, null],
      warp: [null, null, null],
      over: [null, null, null],
    },
  };
  return gammaPass;
}

function rGammaMaterial(
  pass: GammaPass,
  kind: GammaKind,
  palettize: 0 | 1 | 2,
): NodeMaterial {
  const made = pass.materials[kind][palettize];
  if (made !== null) return made;
  return pass.materials[kind][palettize] = glCreateGammaMaterial(
    palettize,
    pass.uniforms,
    kind,
  );
}

// The pass's two commonest materials, for warmup.ts
let warmupScene: THREE.Scene | null = null;

/**
 * The pass with and without the warp, for warmup.ts to compile with the
 * level's pipelines: neither the first frame nor the first dive then does.
 */
export function rGammaWarmup(): {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
} {
  const pass = gammaPass === null ? rGammaCreate() : gammaPass;
  // the view's texture type, as a frame has it
  if (rPostprocessSource() === null) {
    pass.uniforms.gammaTexNode.value =
      rPostprocessWarmupTarget(vidState.renderer).texture;
  }
  if (warmupScene === null) {
    warmupScene = new THREE.Scene();
    for (const kind of ["view", "warp"] as const) {
      const mesh = new THREE.Mesh(
        pass.mesh.geometry,
        rGammaMaterial(pass, kind, 0),
      );
      mesh.frustumCulled = false;
      warmupScene.add(mesh);
    }
  }
  return { scene: warmupScene, camera: pass.camera };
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
// Whether it has no world, so it goes over what the canvas holds
let _over = false;

/**
 * A screen view begins: keeps what the pass that presents it needs. A view
 * without the world (a CSQC view with VF_DRAWWORLD 0) has no blend and no
 * water warp.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_renderscene
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_SetupView
 */
export function rGammaBeginView(
  view: Pick<
    ViewRecord,
    "vBlend" | "drawworld" | "inLiquid" | "forceunderwater"
  >,
): void {
  _over = view.drawworld === false;
  for (let i = 0; i < 4; i++) _blend[i] = _over ? 0 : view.vBlend[i];
  rWarpBeginView(_over === false && (view.inLiquid || view.forceunderwater));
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
 * Ironwail R_WarpScaleView: with r_softemu the view blend is applied to the
 * palette by this pass (GLPalette_Postprocess), where without it gl_polyblend 1
 * has the pass blend the view's colour (rGammaPolyBlends).
 */
export function rPostprocessOwnsBlend(): boolean {
  return rSoftEmuActive() !== 0 && isXRActive() === false;
}

/**
 * Whether the plain gamma pass blends the view's tint in the view's own linear
 * colour, as the quad R_PolyBlend drew into the view did: gl_polyblend 1, with
 * no r_softemu (its pass blends the palette) and not in WebXR (xrPolyBlend).
 * @see WinQuake/gl_rmain.c R_PolyBlend
 */
function rGammaPolyBlends(): boolean {
  return _blend[3] !== 0 && gl_polyblend.value !== 0 &&
    rPostprocessOwnsBlend() === false && isXRActive() === false;
}

// The blend's colour in linear light
const _linearBlend = new THREE.Color();

/**
 * QuakeSpasm GLSLGamma_GammaCorrect and Ironwail R_WarpScaleView. Called by
 * SCR_UpdateScreen once the 3D view is finished: draws the view from
 * post_process.ts's target to the canvas through the gamma/softemu TSL
 * NodeMaterial, in the viewport rSetupGL left set. With gamma and contrast
 * at 1 and no r_softemu the pass draws the view as is. `time` is the view's
 * clock (cl.time), for the underwater warp.
 */
export function rGammaCorrect(time: number): void {
  if (vidState.renderer === null || rPostprocessPending() === false) return;

  const pass = gammaPass === null ? rGammaCreate() : gammaPass;
  const gammaUniforms = pass.uniforms;

  // the view is pending (checked above), so it has a source texture
  gammaUniforms.gammaTexNode.value = rPostprocessSource()!;
  gammaUniforms.uGammaValue.value = rGammaValue(threeTables.view.gamma);
  gammaUniforms.uContrastValue.value = rContrastValue(
    threeTables.view.contrast,
  );

  gammaUniforms.uWarpTime.value = time;
  gammaUniforms.uWarpAspect.value = rPostprocessSourceAspect();

  // Ironwail R_Postprocess: variant q_min (softemu, 2)
  const softemu = rSoftEmuActive();
  pass.mesh.material = rGammaMaterial(
    pass,
    _over ? "over" : rWarpWanted() ? "warp" : "view",
    softemu === 0 ? 0 : softemu === 1 ? 1 : 2,
  );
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

  // gl_polyblend 1: R_PolyBlend's glColor4fv( v_blend ) as a quad drew it
  // into the view, a colour from Quake's palette, blended in linear light
  // (deviation: GLQuake and QuakeSpasm blend display values; see rPolyBlend)
  if (rGammaPolyBlends()) {
    _linearBlend.setRGB(_blend[0], _blend[1], _blend[2], THREE.SRGBColorSpace);
    gammaUniforms.uPolyBlend.value.set(
      _linearBlend.r,
      _linearBlend.g,
      _linearBlend.b,
      _blend[3],
    );
  } else {
    gammaUniforms.uPolyBlend.value.set(0, 0, 0, 0);
  }

  const r = vidState.renderer;
  const autoClear = r.autoClear;
  r.autoClear = false;
  vidRenderToScreen(pass.scene, pass.camera);
  r.autoClear = autoClear;
  rPostprocessPresented();
}
