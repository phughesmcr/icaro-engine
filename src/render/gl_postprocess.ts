// Origin: Icaro
// Web-only: the off-screen targets behind the full-screen passes
// (gl_screenwarp.ts r_waterwarp, gl_gamma.ts gamma/contrast/r_softemu).
//
// QuakeSpasm (GLSLGamma_GammaCorrect) and Ironwail (R_WarpScaleView,
// R_Postprocess) copy the finished view out of the back buffer with
// glCopyTexSubImage2D. Three.js r187's copyFramebufferToTexture has no back
// buffer to copy from between render() calls (WebGPU reads the swap chain
// texture, WebGL2 throws), so while a pass is wanted rRenderView draws the
// view into viewTarget instead, rWarpScreen warps it into warpTarget, and
// rGammaCorrect draws the result to the canvas. When the warp is the only
// pass (gamma and contrast 1, no r_softemu, no blend to apply) rWarpScreen
// draws to the canvas itself, as Ironwail's one R_WarpScaleView pass does, and
// warpTarget is never made.
//
// The targets are half-float in the working (linear) colour space, as three's
// own frame buffer target, so dark scenes keep their precision.

import * as THREE from "three";
import { RenderTarget } from "three/webgpu";
import {
  type RendererLike,
  vidRegisterContextRestoredHook,
} from "../platform/vid_state.ts";

let viewTarget: RenderTarget | null = null;
let warpTarget: RenderTarget | null = null;

// The 3D view of this frame is in a target and not yet on the canvas
let pending = false;
// The target holding it: viewTarget, or warpTarget once warped
let source: RenderTarget | null = null;

// Whether the targets are sampled with Nearest: a view drawn below the
// canvas's size (r_scale, ?scale=, vid_dynres) is stretched back with hard
// pixel edges
let nearest = false;

function _target(
  old: RenderTarget | null,
  width: number,
  height: number,
): RenderTarget {
  const filter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  if (old !== null) {
    if (
      old.width === width && old.height === height &&
      old.texture.magFilter === filter
    ) return old;
    old.dispose();
  }
  return new RenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    colorSpace: THREE.ColorManagement.workingColorSpace as THREE.ColorSpace,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: filter,
    magFilter: filter,
  });
}

// A 1x1 target made as the view and warp targets are, for gl_warmup.ts
let warmupTarget: RenderTarget | null = null;

/**
 * A 1x1 target of the view target's kind, whose texture stands in for the
 * view in gl_warmup.ts's compile of the warp material: three builds a
 * material's program for the type and colour space of the texture it samples,
 * and the real view's are half-float and linear.
 */
export function rPostprocessWarmupTarget(): RenderTarget {
  if (warmupTarget === null) warmupTarget = _target(null, 1, 1);
  return warmupTarget;
}

/**
 * Called by rRenderView before rClear. When wanted, binds a target of the
 * view's size in pixels (the canvas's rectangle for the view, times the
 * render scale), so the view (and rPolyBlend) draws into it with a full-target
 * viewport; rPostprocessEndView unbinds it. scaled: the target is smaller than
 * its rectangle on the canvas, so it is stretched back with Nearest.
 */
export function rPostprocessBeginView(
  r: RendererLike | null,
  wanted: boolean,
  width: number,
  height: number,
  scaled = false,
): void {
  pending = false;
  source = null;
  nearest = scaled;
  if (r === null || wanted === false || width <= 0 || height <= 0) {
    return;
  }
  viewTarget = _target(viewTarget, width, height);
  r.setRenderTarget(viewTarget);
  pending = true;
  source = viewTarget;
}

/** Called at the end of rRenderView: later drawing goes to the canvas. */
export function rPostprocessEndView(r: RendererLike | null): void {
  if (pending === true && r !== null) {
    r.setRenderTarget(null);
  }
}

/** True while this frame's view waits in a target for rGammaCorrect. */
export function rPostprocessPending(): boolean {
  return pending;
}

/** The texture holding this frame's view (null when none is pending). */
export function rPostprocessSource(): THREE.Texture | null {
  return source === null ? null : source.texture;
}

/** The width over the height of the texture rPostprocessSource gives. */
export function rPostprocessSourceAspect(): number {
  return source === null ? 1 : source.width / source.height;
}

/** True once rWarpScreen has warped this frame's view. */
export function rPostprocessWarped(): boolean {
  return source !== null && source === warpTarget;
}

/**
 * Binds the warp target, the view's size, for rWarpScreen to draw into.
 * Returns it; rPostprocessWarpDone makes it the source and unbinds it.
 */
export function rPostprocessBeginWarp(r: RendererLike): RenderTarget {
  // viewTarget is bound: rWarpScreen runs only while a view is pending
  warpTarget = _target(warpTarget, viewTarget!.width, viewTarget!.height);
  r.setRenderTarget(warpTarget);
  return warpTarget;
}

export function rPostprocessWarpDone(r: RendererLike): void {
  source = warpTarget;
  r.setRenderTarget(null);
}

/**
 * Called by rGammaCorrect, or by rWarpScreen when it drew the view to the
 * canvas itself (the gamma pass had nothing to add), once the view is on the
 * canvas.
 */
export function rPostprocessPresented(): void {
  pending = false;
  source = null;
}

/**
 * Web-only (see gl_contextloss.ts). The targets' contents are gone after a
 * GPU context/device restore; the next frame makes new ones.
 */
export function rPostprocessContextRestored(): void {
  if (viewTarget !== null) viewTarget.dispose();
  if (warpTarget !== null) warpTarget.dispose();
  if (warmupTarget !== null) warmupTarget.dispose();
  viewTarget = null;
  warpTarget = null;
  warmupTarget = null;
  pending = false;
  source = null;
}

vidRegisterContextRestoredHook(rPostprocessContextRestored);
