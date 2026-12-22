// Origin: Icaro
// Web-only: the targets the 3D view is drawn into, which gamma.ts draws to the
// canvas with gamma, contrast, r_softemu and r_waterwarp.
//
// Every view on the screen goes through one, not only those a pass changes
// (Ironwail's GL_NeedsPostprocess): three.js can't draw linear colour to the
// canvas without a full-size target of its own, which it copies there after
// each render and clear (video.ts vidSetCanvasOutput). WebXR has none of this.
//
// The targets are half-float in the working (linear) colour space, so dark
// scenes keep their precision.

import * as THREE from "three";
import { RenderTarget } from "three/webgpu";
import { type RendererLike, vid_fsaa } from "../platform/vid_state.ts";
import { viewCopyView } from "./view_copy.ts";
import { threeTables } from "./scene_tables.ts";

/** A view's target, and whether this frame has drawn into it. */
interface ViewTarget {
  target: RenderTarget;
  used: boolean;
}

// One for each size of view: a CSQC program's views of one size share theirs,
// as each is on the canvas before the next begins, and views of two sizes
// don't make new ones each frame
const targets: ViewTarget[] = [];

// The target of this frame's view while it isn't on the canvas yet
let source: RenderTarget | null = null;

// The views' sample count for vid_fsaa: 0 (off), 2 or 4. WebGPU has only 1 and
// 4, so there any antialiasing is 4. Deviation: none while water refracts
// (r_waterstyle 2): view_copy.ts copies the view's depth, which three can't do
// from a multisampled target on WebGPU (a validation error).
function _fsaaSamples(r: RendererLike | null): number {
  const v = vid_fsaa.value;
  if (r === null || !(v >= 2) || threeTables.view.refractWater === true) {
    return 0;
  }
  if (r.backend.isWebGPUBackend === true) return 4;
  return v >= 3 ? 4 : 2;
}

// hard: sampled with Nearest, so a view drawn below the canvas's size is
// stretched back with hard pixel edges (vid_state.ts vidViewHardPixels)
function _createTarget(
  width: number,
  height: number,
  hard: boolean,
  samples = 0,
): RenderTarget {
  const filter = hard ? THREE.NearestFilter : THREE.LinearFilter;
  return new RenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    colorSpace: THREE.ColorManagement.workingColorSpace as THREE.ColorSpace,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: filter,
    magFilter: filter,
    samples,
  });
}

function _viewTarget(
  width: number,
  height: number,
  hard: boolean,
  samples: number,
): RenderTarget {
  const filter = hard ? THREE.NearestFilter : THREE.LinearFilter;
  for (let i = 0; i < targets.length; i++) {
    const { target } = targets[i];
    if (
      target.width === width && target.height === height &&
      target.texture.magFilter === filter && target.samples === samples
    ) {
      targets[i].used = true;
      return target;
    }
  }
  const target = _createTarget(width, height, hard, samples);
  targets.push({ target, used: true });
  return target;
}

/** A target of the views' kind at that size, for another view (portal_pass.ts). */
export function rPostprocessNewTarget(
  width: number,
  height: number,
): RenderTarget {
  return _createTarget(width, height, false);
}

// A 1x1 target made as the views' are, for warmup.ts
let warmupTarget: RenderTarget | null = null;

/**
 * A 1x1 target of the views' kind, which warmup.ts compiles the level's
 * pipelines for: three builds a pipeline for the formats it draws into, and a
 * material's program for the type and colour space of the texture it samples.
 */
export function rPostprocessWarmupTarget(
  r: RendererLike | null = null,
): RenderTarget {
  const samples = _fsaaSamples(r);
  if (warmupTarget !== null && warmupTarget.samples !== samples) {
    warmupTarget.dispose();
    warmupTarget = null;
  }
  if (warmupTarget === null) {
    warmupTarget = _createTarget(1, 1, false, samples);
  }
  return warmupTarget;
}

/**
 * Called by the view pass before rClear. When wanted, binds a target of the
 * view's size in pixels (the canvas's rectangle for the view, times the
 * render scale), so the view (and rPolyBlend) draws into it with a full-target
 * viewport; rPostprocessEndView unbinds it. hard: the target is stretched back
 * to its rectangle on the canvas with Nearest, and not smoothly.
 */
export function rPostprocessBeginView(
  r: RendererLike | null,
  wanted: boolean,
  width: number,
  height: number,
  hard = false,
): void {
  source = null;
  if (r === null || wanted === false || width <= 0 || height <= 0) {
    return;
  }
  source = _viewTarget(width, height, hard, _fsaaSamples(r));
  viewCopyView(source.width, source.height);
  r.setRenderTarget(source);
}

/** Called at the end of the view pass: later drawing goes to the canvas. */
export function rPostprocessEndView(r: RendererLike | null): void {
  if (source !== null && r !== null) {
    r.setRenderTarget(null);
  }
}

/** True while this frame's view waits in a target for rGammaCorrect. */
export function rPostprocessPending(): boolean {
  return source !== null;
}

/** The texture holding this frame's view (null when none is pending). */
export function rPostprocessSource(): THREE.Texture | null {
  return source === null ? null : source.texture;
}

/** The width over the height of the texture rPostprocessSource gives. */
export function rPostprocessSourceAspect(): number {
  return source === null ? 1 : source.width / source.height;
}

/** Called by rGammaCorrect once the view is on the canvas. */
export function rPostprocessPresented(): void {
  source = null;
}

/**
 * The end of a frame, once its views are presented: frees the targets it
 * didn't draw into (another size of view, or no view at all).
 */
export function rPostprocessEndFrame(): void {
  for (let i = targets.length - 1; i >= 0; i--) {
    if (targets[i].used) {
      targets[i].used = false;
    } else {
      targets[i].target.dispose();
      targets.splice(i, 1);
    }
  }
}

/**
 * Web-only (see context_loss.ts). The targets' contents are gone after a
 * GPU context/device restore; the next frame makes new ones.
 */
export function rPostprocessContextRestored(): void {
  for (let i = 0; i < targets.length; i++) targets[i].target.dispose();
  targets.length = 0;
  if (warmupTarget !== null) warmupTarget.dispose();
  warmupTarget = null;
  source = null;
}
