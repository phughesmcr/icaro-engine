// Origin: Icaro
/**
 * The 2D pass: draws the frame's command list (core/draw/draw2d.ts) over the
 * finished 3D view, in one orthographic pass into the game canvas. It replaces
 * the Canvas 2D overlay that gl_draw.ts drew the HUD, menus and console on.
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
 */

import * as THREE from "three";
import type { NodeMaterial } from "three/webgpu";
import { uniform } from "three/tsl";
import {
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
  d2dGetTexture,
  d2dList,
  d2dReleased,
} from "../core/draw/draw2d.ts";
import {
  isXRActive,
  vidRegisterContextRestoredHook,
  vidState,
} from "../platform/vid_state.ts";
import { glCreateDraw2DMaterial } from "./gl_materials.ts";

interface Draw2DPass {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  geometry: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  uSize: ReturnType<typeof uniform<"vec2", THREE.Vector2>>;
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
  texture: THREE.DataTexture;
  material: NodeMaterial;
  /** The page's version that was uploaded */
  version: number;
}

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

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", pos);
  geometry.setAttribute("uv", uv);
  geometry.setAttribute("color", color);
  geometry.setIndex(index);

  const mesh = new THREE.Mesh(geometry);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  pass = {
    scene,
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    geometry,
    mesh,
    uSize: uniform(new THREE.Vector2(1, 1)),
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

/** The page's GPU texture and material, made on first use */
function gpuPage(p: Draw2DPass, id: number): GpuPage | null {
  const page = d2dGetTexture(id);
  if (page === null) return null;

  let gpu = gpuPages[id];
  if (gpu === undefined) {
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
      material: glCreateDraw2DMaterial(texture, p.uSize),
      version: page.version,
    };
    gpuPages[id] = gpu;
  } else if (gpu.version !== page.version) {
    gpu.version = page.version;
    gpu.texture.needsUpdate = true;
  }
  return gpu;
}

/** Frees the GPU side of the pages that were released */
function dropReleased(): void {
  for (let i = 0; i < d2dReleased.length; i++) {
    const id = d2dReleased[i].id;
    const gpu = gpuPages[id];
    if (gpu !== undefined) {
      gpu.texture.dispose();
      gpu.material.dispose();
      gpuPages[id] = undefined;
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

/**
 * Draws the frame's 2D command list into the canvas, over the 3D view. Call it
 * once the view is finished (after endFrame: gamma and the water warp are the
 * 3D view's only). Does nothing in WebXR, where the list goes to the HUD quad.
 */
export function rDraw2D(): void {
  const r = vidState.renderer;
  if (r === null || isXRActive()) return;

  dropReleased();

  const quads = d2dList.quads;
  const batchCount = d2dList.batchCount;
  if (quads === 0 || batchCount === 0) return;

  const p = pass === null ? createPass() : pass;
  p.uSize.value.set(d2dList.width, d2dList.height);
  upload(p.pos, p.posRange, quads * 8);
  upload(p.uv, p.uvRange, quads * 8);
  upload(p.color, p.colorRange, quads * 16);

  // the whole canvas: rSetupGL left the 3D view's viewport set. Three takes
  // logical pixels and floors the product with the pixel ratio; the quarter
  // keeps a whole number of pixels from falling to the one below.
  r.getDrawingBufferSize(_bufferSize);
  const ratio = r.getPixelRatio();
  const bufW = _bufferSize.x;
  const bufH = _bufferSize.y;
  r.setViewport(0, 0, (bufW + 0.25) / ratio, (bufH + 0.25) / ratio);

  const sx = bufW / d2dList.width;
  const sy = bufH / d2dList.height;
  const batches = d2dList.batches;

  // The 3D view went through three's output pass: it renders into a linear
  // frame buffer target that is encoded to sRGB on its way to the canvas, so a
  // blend there would mix linear values. Canvas 2D mixed the encoded bytes, so
  // draw the 2D layer straight onto the canvas: no output conversion, no tone
  // mapping, and so no frame buffer target.
  const autoClear = r.autoClear;
  const colorSpace = r.outputColorSpace;
  const toneMapping = r.toneMapping;
  r.autoClear = false;
  r.outputColorSpace = THREE.LinearSRGBColorSpace;
  r.toneMapping = THREE.NoToneMapping;
  let scissored = false;

  for (let b = 0; b < batchCount; b++) {
    const o = b * D2D_BATCH_INTS;
    const gpu = gpuPage(p, batches[o + D2D_B_TEX]);
    if (gpu === null) continue; // its page was released

    if (batches[o + D2D_B_CLIP] !== 0) {
      const x0 = Math.round(batches[o + D2D_B_CX] * sx);
      const y0 = Math.round(batches[o + D2D_B_CY] * sy);
      const x1 = Math.round(
        (batches[o + D2D_B_CX] + batches[o + D2D_B_CW]) * sx,
      );
      const y1 = Math.round(
        (batches[o + D2D_B_CY] + batches[o + D2D_B_CH]) * sy,
      );
      r.setScissor(
        (x0 + 0.25) / ratio,
        (y0 + 0.25) / ratio,
        (x1 - x0 + 0.25) / ratio,
        (y1 - y0 + 0.25) / ratio,
      );
      r.setScissorTest(true);
      scissored = true;
    } else if (scissored) {
      r.setScissorTest(false);
      scissored = false;
    }

    p.mesh.material = gpu.material;
    p.geometry.setDrawRange(
      batches[o + D2D_B_START] * 6,
      batches[o + D2D_B_COUNT] * 6,
    );
    r.render(p.scene, p.camera);
  }

  if (scissored) r.setScissorTest(false);
  r.autoClear = autoClear;
  r.outputColorSpace = colorSpace;
  r.toneMapping = toneMapping;
}

/**
 * Web-only (see gl_contextloss.ts). The pages' pixels are kept in core, so the
 * textures are sent again.
 */
function rDraw2DContextRestored(): void {
  for (const gpu of gpuPages) {
    if (gpu !== undefined) gpu.texture.needsUpdate = true;
  }
  if (pass !== null) pass.index.needsUpdate = true;
}

vidRegisterContextRestoredHook(rDraw2DContextRestored);
