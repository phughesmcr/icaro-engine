// Origin: Icaro
/**
 * The 2D pass: draws the frame's command list (src/ui/draw2d.ts) over the
 * finished 3D view, in one orthographic pass into the game canvas. It replaces
 * the Canvas 2D overlay that draw.ts drew the HUD, menus and console on.
 *
 * Every quad of the frame sits in one geometry whose buffers are the list's own
 * arrays, uploaded in the part the frame filled. A batch (a run of quads that
 * share a page and a clip rectangle) is one draw call: its range, the page's
 * material and the scissor are set, and the scene is rendered. Typically a
 * frame is one batch, and the clip rectangles and the pictures too big for the
 * atlas split it. Nothing is allocated per frame.
 *
 * Pages become DataTextures the first time a batch uses them, sampled
 * unfiltered, and are uploaded again when the page's version moves.
 *
 * In WebXR the canvas is not what the player sees: the pass draws into a render
 * target the size of the window instead, and webxr.ts shows its texture on the
 * HUD quad (vidSetXRHudGetter).
 */

import * as THREE from "three";
import { type NodeMaterial, RenderTarget } from "three/webgpu";
import { uniform } from "three/tsl";
import { rContrastValue, rGammaValue } from "./gamma.ts";
import {
  D2D_B_BLEND,
  D2D_B_CH,
  D2D_B_CLIP,
  D2D_B_COUNT,
  D2D_B_CW,
  D2D_B_CX,
  D2D_B_CY,
  D2D_B_START,
  D2D_B_TEX,
  D2D_BATCH_INTS,
  D2D_MAX_QUADS,
  d2dFlushList,
  d2dGetTexture,
  d2dList,
  d2dPassSkipped,
  d2dReleased,
} from "../ui/draw2d.ts";
import type { D2DTexture } from "../platform/ports/draw2d_port.ts";
import {
  isXRActive,
  type RendererLike,
  vidClearScreen,
  vidRenderToScreen,
  vidState,
  type XRHudSource,
} from "../platform/vid_state.ts";
import { glCreateDraw2DMaterial } from "./materials/passes.ts";

interface Draw2DPass {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  /**
   * One mesh a batch of a draw (made as needed), each over the same buffers
   * with a draw range of its own, so a run of batches is one render call
   */
  meshes: THREE.Mesh[];
  uSize: ReturnType<typeof uniform<"vec2", THREE.Vector2>>;
  /** What the corrected materials apply (gamma.ts's values) */
  uGamma: ReturnType<typeof uniform<"float", number>>;
  uContrast: ReturnType<typeof uniform<"float", number>>;
  /** One range per buffer, reused each frame: [0, what the frame filled] */
  posRange: { start: number; count: number };
  uvRange: { start: number; count: number };
  colorRange: { start: number; count: number };
  pos: THREE.BufferAttribute;
  uv: THREE.BufferAttribute;
  color: THREE.BufferAttribute;
  index: THREE.BufferAttribute;
}

interface GpuPage {
  /** The page's texels, or the texture of its render target */
  texture: THREE.Texture;
  /** The texture is a render target's: it has no texels to send */
  target: boolean;
  /**
   * By D2D_BLEND_* mode, each made when a batch first uses it; the modes
   * from 3 on are the same ones with gamma and contrast applied
   */
  materials: (NodeMaterial | undefined)[];
  /** The page's version that was uploaded */
  version: number;
}

/** The offset of the corrected materials in a page's list (see GpuPage) */
const D2D_CORRECTED = 3;

let pass: Draw2DPass | null = null;

/** By page id */
const gpuPages: (GpuPage | undefined)[] = [];

const _bufferSize = new THREE.Vector2();

function createPass(): Draw2DPass {
  const pos = new THREE.BufferAttribute(d2dList.pos, 2);
  const uv = new THREE.BufferAttribute(d2dList.uv, 2);
  const color = new THREE.BufferAttribute(d2dList.color, 4, true);
  pos.setUsage(THREE.DynamicDrawUsage);
  uv.setUsage(THREE.DynamicDrawUsage);
  color.setUsage(THREE.DynamicDrawUsage);

  // two triangles a quad: corners 0 1 2 and 0 2 3, in vertex order
  const indices = new Uint16Array(D2D_MAX_QUADS * 6);
  for (let q = 0; q < D2D_MAX_QUADS; q++) {
    const v = q * 4;
    const i = q * 6;
    indices[i] = v;
    indices[i + 1] = v + 1;
    indices[i + 2] = v + 2;
    indices[i + 3] = v;
    indices[i + 4] = v + 2;
    indices[i + 5] = v + 3;
  }
  const index = new THREE.BufferAttribute(indices, 1);

  pass = {
    scene: new THREE.Scene(),
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    meshes: [],
    uSize: uniform(new THREE.Vector2(1, 1)),
    uGamma: uniform(1),
    uContrast: uniform(1),
    posRange: { start: 0, count: 0 },
    uvRange: { start: 0, count: 0 },
    colorRange: { start: 0, count: 0 },
    pos,
    uv,
    color,
    index,
  };
  return pass;
}

/** The pool's mesh k, made on first use: hidden, in the scene */
function batchMesh(p: Draw2DPass, k: number): THREE.Mesh {
  let mesh = p.meshes[k];
  if (mesh === undefined) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", p.pos);
    geometry.setAttribute("uv", p.uv);
    geometry.setAttribute("color", p.color);
    geometry.setIndex(p.index);
    mesh = new THREE.Mesh(geometry);
    mesh.frustumCulled = false;
    mesh.visible = false;
    // transparent objects are drawn in render order: the list's
    mesh.renderOrder = k;
    p.scene.add(mesh);
    p.meshes[k] = mesh;
  }
  return mesh;
}

/** The page's GPU texture and material, made on first use */
function gpuPage(id: number): GpuPage | null {
  const page = d2dGetTexture(id);
  if (page === null) return null;

  let gpu = gpuPages[id];
  if (gpu === undefined && page.target !== null) {
    gpu = {
      texture: rTargetFor(page).texture,
      target: true,
      materials: [],
      version: page.version,
    };
    gpuPages[id] = gpu;
  } else if (gpu === undefined) {
    const texture = new THREE.DataTexture(
      page.pixels,
      page.width,
      page.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.flipY = false;
    // the bytes as they are: the material decodes them itself
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;
    gpu = {
      texture,
      target: false,
      materials: [],
      version: page.version,
    };
    gpuPages[id] = gpu;
  } else if (page.target === null && gpu.version !== page.version) {
    gpu.version = page.version;
    gpu.texture.needsUpdate = true;
  }
  return gpu;
}

/**
 * The GPU texture of a 2D page, for the scene's polygons (scene_poly_draw.ts), or
 * null once the page is released.
 */
export function rDraw2DPageTexture(id: number): THREE.Texture | null {
  const page = d2dGetTexture(id);
  // not the target being drawn into: a texture is not read as it is written
  if (page !== null && page === _boundTarget) return null;
  const gpu = gpuPage(id);
  return gpu === null ? null : gpu.texture;
}

// CSQC render targets: made on first use, by their page; the page's release
// (dropReleased) disposes them
const gpuTargets = new WeakMap<D2DTexture, RenderTarget>();
// The target a scene is being drawn into, null for the canvas
let _boundTarget: D2DTexture | null = null;

// WebGL2 without OES_texture_float_linear (common on phones) reads a float
// texture that is filtered linearly as black. WebGPU needs no such test: three
// reads it unfiltered there. hasFeature has no name for the extension.
function floatLinearReadsBlack(r: RendererLike): boolean {
  if (r.backend.isWebGLBackend !== true) return false;
  const gl = r.backend as typeof r.backend & {
    extensions: { has(name: string): boolean };
  };
  return gl.extensions.has("OES_texture_float_linear") === false;
}

/**
 * The GPU render target of a target page, made the first time. A float target
 * that the device cannot filter is sampled Nearest. Deviation: FTEQW sets the
 * filter the program asked for, whatever the device.
 */
export function rTargetFor(page: D2DTexture): RenderTarget {
  let rt = gpuTargets.get(page);
  if (rt === undefined) {
    // target is not null: the caller has a target page
    const info = page.target!;
    const r = vidState.renderer;
    const nearest = info.nearest ||
      (info.format === 3 && r !== null && floatLinearReadsBlack(r));
    const filter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
    rt = new RenderTarget(page.width, page.height, {
      type: info.format === 3 ?
        THREE.FloatType :
        info.format === 2 ?
        THREE.HalfFloatType :
        THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      // as the canvas is: the scene's output is encoded as it is written, and
      // decoded when sampled, so the 2D pass shows what the canvas would
      colorSpace: THREE.SRGBColorSpace,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: filter,
      magFilter: filter,
    });
    gpuTargets.set(page, rt);
  }
  return rt;
}

// The frame count that each target was last cleared in
const _targetCleared = new WeakMap<D2DTexture, number>();
let _targetFrame = 0;

/** Called once a frame, so a target's first view of it clears its colour */
export function rTargetNextFrame(): void {
  _targetFrame++;
}

/**
 * Whether the view being drawn into the bound target is the first this frame,
 * which clears the target's colour.
 */
export function rTargetFirstView(): boolean {
  const page = _boundTarget;
  if (page === null || _targetCleared.get(page) === _targetFrame) return false;
  _targetCleared.set(page, _targetFrame);
  return true;
}

/**
 * Notes the target a scene is drawn into (the view pass), or null for the
 * canvas again, so the scene's own polygons don't sample it.
 */
export function rTargetBind(page: D2DTexture | null): void {
  _boundTarget = page;
}

/** Frees the GPU side of the pages that were released */
function dropReleased(): void {
  for (let i = 0; i < d2dReleased.length; i++) {
    const id = d2dReleased[i].id;
    const gpu = gpuPages[id];
    if (gpu !== undefined) {
      // a target's texture goes with its target, below
      if (d2dReleased[i].target === null) gpu.texture.dispose();
      for (const m of gpu.materials) m?.dispose();
      gpuPages[id] = undefined;
    }
    const rt = gpuTargets.get(d2dReleased[i]);
    if (rt !== undefined) {
      rt.dispose();
      gpuTargets.delete(d2dReleased[i]);
    }
  }
  d2dReleased.length = 0;
}

/** Marks a buffer's first count elements for upload */
function upload(
  attribute: THREE.BufferAttribute,
  range: { start: number; count: number },
  count: number,
): void {
  range.count = count;
  attribute.updateRanges.length = 0;
  attribute.updateRanges.push(range);
  attribute.needsUpdate = true;
}

// The run of batches that is drawn next: how many meshes, and their clip
let _groupCount = 0;
let _groupClip = false;
let _gx0 = 0;
let _gy0 = 0;
let _gx1 = 0;
let _gy1 = 0;
let _scissored = false;
// The render target the pass draws into (WebXR), or null for the canvas
let _target: RenderTarget | null = null;

/** Renders the group's meshes, in one call, under the group's clip */
function flushGroup(r: RendererLike, p: Draw2DPass, ratio: number): void {
  // WebGL2 clears no further than the scissor, which a clipped group sets
  if (_target === null && _groupClip) vidClearScreen();
  if (_groupClip) {
    if (_target !== null) {
      // a target's scissor is in its pixels, from its top left
      _target.scissor.set(_gx0, _gy0, _gx1 - _gx0, _gy1 - _gy0);
      _target.scissorTest = true;
    } else {
      r.setScissor(
        (_gx0 + 0.25) / ratio,
        (_gy0 + 0.25) / ratio,
        (_gx1 - _gx0 + 0.25) / ratio,
        (_gy1 - _gy0 + 0.25) / ratio,
      );
      r.setScissorTest(true);
    }
    _scissored = true;
  } else if (_scissored) {
    if (_target !== null) {
      _target.scissorTest = false;
    } else {
      r.setScissorTest(false);
    }
    _scissored = false;
  }
  if (_target === null) vidRenderToScreen(p.scene, p.camera);
  else r.render(p.scene, p.camera);
  for (let k = 0; k < _groupCount; k++) p.meshes[k].visible = false;
  _groupCount = 0;
}

// WebXR: what the pass draws into (the size of the list, so one pixel is one
// pixel of the old overlay canvas), and whether a frame is in it
let hudTarget: RenderTarget | null = null;
let hudDrawn = false;

/** The target for a list of this size, made again when the size changed */
function hudTargetFor(width: number, height: number): RenderTarget {
  if (hudTarget !== null) {
    if (hudTarget.width === width && hudTarget.height === height) {
      return hudTarget;
    }
    hudTarget.dispose();
  }
  // The pass writes the bytes it was given (no output conversion), so the
  // texture has no colour space: the HUD quad decodes them (webxr.ts)
  hudTarget = new RenderTarget(width, height, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  hudDrawn = false;
  return hudTarget;
}

/** The 2D layer's target for the headset quad (vid_state.ts vidGetXRHud). */
export function rDraw2DXRHud(): XRHudSource | null {
  // the target is its own source: it has the texture, width and height
  return hudTarget === null || hudDrawn === false ? null : hudTarget;
}

/**
 * Draws the frame's 2D command list over the finished 3D view: into the canvas,
 * or in WebXR into the HUD target. Call it once the view is finished (after
 * endFrame). The water warp is the 3D view's only; gamma and contrast are
 * applied to each quad here (d2dSetBrightness), outside WebXR.
 */
export function rDraw2D(): void {
  const r = vidState.renderer;
  if (r === null) return;

  dropReleased();

  const xr = isXRActive();
  if (xr === false && hudTarget !== null) {
    hudTarget.dispose();
    hudTarget = null;
    hudDrawn = false;
  }
  if (d2dPassSkipped()) return;

  const quads = d2dList.quads;
  const batchCount = d2dList.batchCount;
  if (xr === false && (quads === 0 || batchCount === 0)) return;
  if (xr && !(d2dList.width > 0 && d2dList.height > 0)) return;

  const p = pass === null ? createPass() : pass;
  p.uSize.value.set(d2dList.width, d2dList.height);
  // Gamma and contrast reach the 2D layer as they do in QuakeSpasm and
  // Ironwail, which correct the finished frame. Here each quad is corrected
  // before it blends (exact where it is opaque, approximate where it is not),
  // and by materials that do it only when a setting is off 1, so the pass costs
  // nothing at the defaults. In WebXR the HUD is a layer in the world, which
  // the gamma pass doesn't reach either.
  const gamma = rGammaValue(d2dList.gamma);
  const contrast = rContrastValue(d2dList.contrast);
  const corrected = xr === false && (gamma !== 1 || contrast !== 1);
  p.uGamma.value = gamma;
  p.uContrast.value = contrast;
  const correctedOffset = corrected ? D2D_CORRECTED : 0;
  if (quads > 0) {
    upload(p.pos, p.posRange, quads * 8);
    upload(p.uv, p.uvRange, quads * 8);
    upload(p.color, p.colorRange, quads * 16);
  }

  let bufW: number;
  let bufH: number;
  let ratio = 1;
  const oldTarget = r.getRenderTarget();
  if (xr) {
    // The HUD target holds the whole layer: transparent where nothing was drawn
    // (an empty list too: the last frame must not stay on the quad)
    _target = hudTargetFor(d2dList.width, d2dList.height);
    bufW = _target.width;
    bufH = _target.height;
    r.setRenderTarget(_target);
    const clearAlpha = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.setClearColor(0x000000, clearAlpha);
  } else {
    _target = null;
    // the whole canvas: rSetupGL left the 3D view's viewport set. Three takes
    // logical pixels and floors the product with the pixel ratio; the quarter
    // keeps a whole number of pixels from falling to the one below.
    r.getDrawingBufferSize(_bufferSize);
    ratio = r.getPixelRatio();
    bufW = _bufferSize.x;
    bufH = _bufferSize.y;
    r.setViewport(0, 0, (bufW + 0.25) / ratio, (bufH + 0.25) / ratio);
  }

  const sx = bufW / d2dList.width;
  const sy = bufH / d2dList.height;
  const batches = d2dList.batches;

  // Canvas 2D mixed encoded bytes, as a blend on the canvas does: it takes
  // display values (video.ts vidSetCanvasOutput), and so does WebXR's target.
  const autoClear = r.autoClear;
  r.autoClear = false;
  _groupCount = 0;
  _scissored = false;

  // A run of batches with one clip is one render call: three's cost of a call
  // (a render pass on WebGPU) is the pass's main one
  for (let b = 0; b < batchCount; b++) {
    const o = b * D2D_BATCH_INTS;
    const gpu = gpuPage(batches[o + D2D_B_TEX]);
    if (gpu === null) continue; // its page was released

    const clip = batches[o + D2D_B_CLIP] !== 0;
    let x0 = 0;
    let y0 = 0;
    let x1 = 0;
    let y1 = 0;
    if (clip) {
      x0 = Math.round(batches[o + D2D_B_CX] * sx);
      y0 = Math.round(batches[o + D2D_B_CY] * sy);
      x1 = Math.round((batches[o + D2D_B_CX] + batches[o + D2D_B_CW]) * sx);
      y1 = Math.round((batches[o + D2D_B_CY] + batches[o + D2D_B_CH]) * sy);
    }
    if (
      _groupCount > 0 &&
      (clip !== _groupClip || x0 !== _gx0 || y0 !== _gy0 || x1 !== _gx1 ||
        y1 !== _gy1)
    ) {
      flushGroup(r, p, ratio);
    }
    if (_groupCount === 0) {
      _groupClip = clip;
      _gx0 = x0;
      _gy0 = y0;
      _gx1 = x1;
      _gy1 = y1;
    }

    const blend = batches[o + D2D_B_BLEND];
    let material = gpu.materials[blend + correctedOffset];
    if (material === undefined) {
      material = glCreateDraw2DMaterial(
        gpu.texture,
        p.uSize,
        blend,
        gpu.target,
        corrected ? p : null,
      );
      gpu.materials[blend + correctedOffset] = material;
    }
    const mesh = batchMesh(p, _groupCount++);
    mesh.material = material;
    mesh.geometry.setDrawRange(
      batches[o + D2D_B_START] * 6,
      batches[o + D2D_B_COUNT] * 6,
    );
    mesh.visible = true;
  }
  if (_groupCount > 0) flushGroup(r, p, ratio);

  if (_scissored) {
    if (_target !== null) {
      _target.scissorTest = false;
    } else {
      r.setScissorTest(false);
    }
  }
  if (_target !== null) {
    r.setRenderTarget(oldTarget);
    hudDrawn = true;
    _target = null;
  }
  r.autoClear = autoClear;
}

/**
 * Draws what the 2D list holds now, over the canvas as it is, and empties the
 * list: the 2D a CSQC program drew before a `renderscene` goes under the scene. Not in WebXR,
 * where the HUD is one layer drawn over the view.
 * @returns whether anything was drawn
 */
export function rDraw2DFlush(): boolean {
  if (isXRActive() || d2dList.quads === 0 || d2dPassSkipped()) return false;
  rDraw2D();
  d2dFlushList();
  return true;
}

/**
 * Web-only (see context_loss.ts). The pages' pixels are kept in core, so the
 * textures are sent again.
 */
export function rDraw2DContextRestored(): void {
  for (const gpu of gpuPages) {
    // a target has no texels to send, and no scene is kept to replay: it is
    // blank until its program draws it again (CSQC_RendererRestarted)
    if (gpu !== undefined && gpu.target === false) {
      gpu.texture.needsUpdate = true;
    }
  }
  if (pass !== null) pass.index.needsUpdate = true;
}
