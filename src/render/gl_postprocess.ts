// Origin: Icaro
// Web-only: the off-screen targets behind the full-screen passes
// (gl_screenwarp.ts r_waterwarp, gl_gamma.ts gamma/contrast/r_softemu).
//
// QuakeSpasm (GLSLGamma_GammaCorrect) and Ironwail (R_WarpScaleView,
// R_Postprocess) copy the finished view out of the back buffer with
// glCopyTexSubImage2D. Three.js r187's copyFramebufferToTexture has no back
// buffer to copy from between render() calls (WebGPU reads the swap chain
// texture, WebGL2 throws), so while a pass is wanted R_RenderView draws the
// view into viewTarget instead, R_WarpScreen warps it into warpTarget, and
// R_GammaCorrect draws the result to the canvas.
//
// The targets are half-float in the working (linear) colour space, as three's
// own frame buffer target, so dark scenes keep their precision.

import * as THREE from "three";
import { RenderTarget } from "three/webgpu";
import {
  type RendererLike,
  VID_RegisterContextRestoredHook,
} from "../platform/vid_state.ts";

let viewTarget: RenderTarget | null = null;
let warpTarget: RenderTarget | null = null;

// The 3D view of this frame is in a target and not yet on the canvas
let pending = false;
// The target holding it: viewTarget, or warpTarget once warped
let source: RenderTarget | null = null;

function _target(
  old: RenderTarget | null,
  width: number,
  height: number,
): RenderTarget {
  if (old !== null) {
    if (old.width === width && old.height === height) return old;
    old.dispose();
  }
  return new RenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    colorSpace: THREE.ColorManagement.workingColorSpace as THREE.ColorSpace,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
}

/**
 * Called by R_RenderView before R_Clear. When wanted, binds a target of the
 * view's size in drawing-buffer pixels, so the view (and R_PolyBlend) draws
 * into it with a full-target viewport; R_PostprocessEndView unbinds it.
 */
export function R_PostprocessBeginView(
  r: RendererLike | null,
  wanted: boolean,
  width: number,
  height: number,
): void {
  pending = false;
  source = null;
  if (r === null || wanted === false || width <= 0 || height <= 0) {
    return;
  }
  viewTarget = _target(viewTarget, width, height);
  r.setRenderTarget(viewTarget);
  pending = true;
  source = viewTarget;
}

/** Called at the end of R_RenderView: later drawing goes to the canvas. */
export function R_PostprocessEndView(r: RendererLike | null): void {
  if (pending === true && r !== null) {
    r.setRenderTarget(null);
  }
}

/** True while this frame's view waits in a target for R_GammaCorrect. */
export function R_PostprocessPending(): boolean {
  return pending;
}

/** The texture holding this frame's view (null when none is pending). */
export function R_PostprocessSource(): THREE.Texture | null {
  return source === null ? null : source.texture;
}

/** True once R_WarpScreen has warped this frame's view. */
export function R_PostprocessWarped(): boolean {
  return source !== null && source === warpTarget;
}

/**
 * Binds the warp target, the view's size, for R_WarpScreen to draw into.
 * Returns it; R_PostprocessWarpDone makes it the source and unbinds it.
 */
export function R_PostprocessBeginWarp(r: RendererLike): RenderTarget {
  // viewTarget is bound: R_WarpScreen runs only while a view is pending
  warpTarget = _target(warpTarget, viewTarget!.width, viewTarget!.height);
  r.setRenderTarget(warpTarget);
  return warpTarget;
}

export function R_PostprocessWarpDone(r: RendererLike): void {
  source = warpTarget;
  r.setRenderTarget(null);
}

/** Called by R_GammaCorrect once it has drawn the view to the canvas. */
export function R_PostprocessPresented(): void {
  pending = false;
  source = null;
}

/**
 * Web-only (see gl_contextloss.ts). The targets' contents are gone after a
 * GPU context/device restore; the next frame makes new ones.
 */
export function R_PostprocessContextRestored(): void {
  if (viewTarget !== null) viewTarget.dispose();
  if (warpTarget !== null) warpTarget.dispose();
  viewTarget = null;
  warpTarget = null;
  pending = false;
  source = null;
}

VID_RegisterContextRestoredHook(R_PostprocessContextRestored);
