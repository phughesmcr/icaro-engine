// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_brush.c; Ironwail Quake/r_brush.c; QuakeSpasm Quake/r_world.c; Ironwail Quake/gl_shaders.h; FTEQW engine/client/r_surf.c
// The lightmap blocks' textures: the three.js side of rBlendLightmaps. frontend/lightmap.ts places the
// surfaces (allocBlock, glCreateSurfaceLightmap) and writes the planes' bytes
// (which dynamic lights reach each surface, the stains); this file makes the
// DataTextures over them and uploads the changed rectangles.
// gl_overbright: QuakeSpasm Quake/r_brush.c (R_BuildLightMap,
// R_RebuildAllLightmaps) and r_world.c (the world shader's doubling), which
// Ironwail Quake/gl_shaders.h keeps on always.
// Style planes and lightmap arrays: Ironwail Quake/r_brush.c
// GL_FillSurfaceLightmap.
//
// The style planes' bytes are released once the card has them: only stains
// write them after the load. A lost device or context, and stains turned on,
// have the front-end fill them again from the map's light data.
//
// SceneResources.loadWorld (world_load.ts) builds the pages' textures over the
// WorldDesc's planes (rBuildLightmapPlanes) and clearWorld disposes them
// (rDisposeLightmapAtlas).

import * as THREE from "three";
import { WORLD_ARRAY_MAX_LAYERS } from "./world_arrays.ts";
import {
  glSetDynamicLightmaps,
  glSetDynamicLightMode,
  glSetFullLight,
  glSetLightmapOnly,
  glSetLightmapScale,
  glSetLightstyles,
  type LightmapTextures,
} from "./materials/lightmap_nodes.ts";
import { glSetFullbrights } from "./materials/nodes.ts";
import { r_lightmap } from "./definitions.ts";
import { gl_fullbrights } from "./shared/cvars.ts";
import { gl_overbright } from "./shared/cvars.ts";
import {
  type RendererBackendLike,
  type RendererLike,
  vidState,
} from "../platform/vid_state.ts";
import {
  BLOCK_BYTES,
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  LM_DLIGHT,
  type StylePlaneSource,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";
import { rSceneSizeLightmaps, threeTables } from "./scene_tables.ts";
import {
  lightmapChangeClear,
  lightmapChangesMarkAll,
} from "./shared/tables.ts";

/** three's WebGPUBackend, whose device rUploadLightmapRect writes with. */
interface WebGPULightmapBackend extends RendererBackendLike {
  get(texture: THREE.Texture): { texture: GPUTexture };
  device: GPUDevice;
}

/** three's WebGLBackend, whose copyTextureToTexture rUploadLightmapRect calls. */
interface WebGLLightmapBackend extends RendererBackendLike {
  copyTextureToTexture(
    srcTexture: THREE.Texture,
    dstTexture: THREE.Texture,
    srcRegion: { min: { x: number; y: number }; max: { x: number; y: number } },
    dstPosition: { x: number; y: number; z: number },
  ): void;
}

// The loaded world's pages (WorldDesc numPages), its style planes' count and,
// by plane (0 to 2 the styles, LM_DLIGHT the dynamic lights), the planes'
// bytes, which the front-end keeps writing; null for a plane the map lacks
let _pages = 0;
/** WorldDesc monoLight */
let _monoLight = true;
let _stylePlanes = 0;
const _planeData: (Uint8Array | null)[] = [null, null, null, null];

// the style planes (0 to 2): their front-end side, whether their bytes are
// released, and whether to release them after the next uploads
let _styleSource: StylePlaneSource | null = null;
let _stylesReleased = false;
let _stylesToRelease = false;
// by page, once released: 1 where the card has the style block textures
const _blocksOnCard: number[] = [];

/** The loaded world's lightmap pages (WorldDesc numPages). */
export function rLightmapPages(): number {
  return _pages;
}

// An upload's rectangle (the pages' own are in Scene.tables.lightmaps)
/** @see WinQuake/gl_rsurf.c glRect_t */
export class GLRect {
  declare l: number;
  declare t: number;
  declare w: number;
  declare h: number;
  constructor() {
    this.l = 0;
    this.t = 0;
    this.w = 0;
    this.h = 0;
  }
}

// R_CheckLightmapCvars
//
// GLQuake reads r_fullbright and gl_overbright in R_BuildLightMap and
// r_lightmap in R_BlendLightmaps, and rebuilds lightmaps when one changes
// (QuakeSpasm's R_RebuildAllLightmaps). Here the shader reads them and the
// styles' values from shared uniforms, so nothing is rebuilt.
export function rUpdateLightmapUniforms(): void {
  glSetLightmapOnly(r_lightmap.value ? 1 : 0);
  glSetFullbrights(gl_fullbrights.value !== 0 ? 1 : 0);

  const overbright = gl_overbright.value !== 0;
  glSetLightmapScale(overbright ? 2 : 1);
  // dLightStyleValue is 8.8 (256 is normal); rLightmapByte's shift
  glSetLightstyles(threeTables.styles, overbright ? 256 : 128);

  const { view } = threeTables;
  glSetFullLight(view.fullLight);
  // first: the materials a load makes are for this
  glSetDynamicLightMode(view.dlightPixel);
  // with r_dlightpixel the shader reads the lights the front-end listed
  // (dlightsFill)
  glSetDynamicLightmaps(
    view.dynamicLightmaps &&
      (view.dlightPixel === false || threeTables.dlights.count > 0),
  );
}

// rUploadLightmapRect
//
// The upload half of R_BlendLightmaps for lightmap block i. GLQuake sends the
// rows from the first changed one to the last:
// 	glTexSubImage2D (GL_TEXTURE_2D, 0, 0, theRect->t, BLOCK_WIDTH, theRect->h, ...)
// Here each run of changed rows is sent on its own (rBlendLightmaps): the
// surfaces a light touches are spread over the block. Only the dlight plane
// changes after the map loads, and the style planes of a stain. Three.js has no
// sub-image upload on the texture itself and no row range for an array layer,
// so WebGL2 hands the rows to the backend's copyTextureToTexture, which sends
// CPU data with one texSubImage (rUploadLightmapRows), and WebGPU writes them
// with queue.writeTexture (rWriteLightmapRows). Without a renderer (tests,
// server) the whole texture is marked.
//
// The world's batches sample the lightmap arrays (rBuildWorldMeshes), whose
// layers share the block textures' data, so the same rows serve both. A block's own texture is then uploaded only if something else samples
// it (lightmapGpuUsed: a brush entity, lit water, a world batch that kept a
// texture of its own): a block the array alone shows is sent once, not twice.
let _lightmapUploadSrc: THREE.DataTexture | null = null; // shares the block's image
const _lightmapSrcRegion = {
  min: { x: 0, y: 0 },
  max: { x: BLOCK_WIDTH, y: 0 },
};
const _lightmapDstPosition = { x: 0, y: 0, z: 0 };

/**
 * Sends rows t to t + h of block tex's image into dst (layer z of a lightmap
 * array, or the block's own texture at z 0) with WebGL2's texSubImage, after
 * the renderer has uploaded dst if it is still pending.
 *
 * It takes that path only for a source texture the renderer has never seen.
 * renderer.copyTextureToTexture registers its source first (a version-0 source
 * gets a placeholder with no storage), so the backend then copies through a
 * framebuffer from a zero-size attachment: GL_INVALID_FRAMEBUFFER_OPERATION on
 * every call and no update. So call the backend directly, after
 * renderer.initTexture, which is the other half of what
 * renderer.copyTextureToTexture does.
 */
function rUploadLightmapRows(
  tex: THREE.DataTexture,
  dst: THREE.Texture,
  z: number,
  theRect: GLRect,
  r: RendererLike,
): void {
  // Never passed to the renderer itself, so the backend never holds GPU state
  // for it.
  if (_lightmapUploadSrc === null) {
    _lightmapUploadSrc = new THREE.DataTexture();
  }
  _lightmapUploadSrc.image = tex.image;

  _lightmapSrcRegion.min.y = theRect.t;
  _lightmapSrcRegion.max.y = theRect.t + theRect.h;
  _lightmapDstPosition.y = theRect.t;
  _lightmapDstPosition.z = z;
  // isWebGLBackend: three's WebGL2 renderer, which has initTexture, and its
  // WebGLBackend
  r.initTexture!(dst);
  (r.backend as WebGLLightmapBackend).copyTextureToTexture(
    _lightmapUploadSrc,
    dst,
    _lightmapSrcRegion,
    _lightmapDstPosition,
  );
}

// rWriteLightmapRows' arguments, reused by every upload
const _texelDst = {
  texture: null as unknown as GPUTexture,
  origin: { x: 0, y: 0, z: 0 },
};
const _texelLayout = { offset: 0, bytesPerRow: BLOCK_WIDTH * 4 };
const _texelSize = { width: BLOCK_WIDTH, height: 0 };

/**
 * Writes rows t to t + h of block tex's image into dst (layer z of a lightmap
 * array, or the block's own texture at z 0) with WebGPU's queue.writeTexture,
 * after the renderer has uploaded dst if it is still pending. The write is on
 * the queue before the frame's commands, and leaves dst's version as it is, so
 * the renderer doesn't send it again.
 */
function rWriteLightmapRows(
  tex: THREE.DataTexture,
  dst: THREE.Texture,
  z: number,
  theRect: GLRect,
  r: RendererLike,
): void {
  r.initTexture!(dst);
  const backend = r.backend as WebGPULightmapBackend;
  _texelDst.texture = backend.get(dst).texture;
  _texelDst.origin.y = theRect.t;
  _texelDst.origin.z = z;
  _texelLayout.offset = theRect.t * _texelLayout.bytesPerRow;
  _texelSize.height = theRect.h;
  backend.device.queue.writeTexture(
    _texelDst,
    tex.image.data as Uint8Array<ArrayBuffer>,
    _texelLayout,
    _texelSize,
  );
}

export function rUploadLightmapRect(
  i: number,
  theRect: GLRect,
  r: RendererLike | null,
  plane = LM_DLIGHT,
): void {
  const tex = _planeTextures[plane][i];
  if (tex == null || tex.image == null || tex.image.data == null) {
    return;
  }
  if (theRect.h <= 0) {
    return;
  }

  const webgl = r !== null && r.backend?.isWebGLBackend === true;
  const webgpu = r !== null && r.backend?.isWebGPUBackend === true;
  const array = _lightmapArrays[plane][Math.floor(i / WORLD_ARRAY_MAX_LAYERS)];
  if (array !== undefined) {
    const layer = i % WORLD_ARRAY_MAX_LAYERS;
    if (webgl) rUploadLightmapRows(tex, array, layer, theRect, r);
    else if (webgpu) rWriteLightmapRows(tex, array, layer, theRect, r);
    else array.needsUpdate = true;
    if (lightmapGpuUsed[i] !== 1) return;
  }

  if (webgl) rUploadLightmapRows(tex, tex, 0, theRect, r);
  else if (webgpu) rWriteLightmapRows(tex, tex, 0, theRect, r);
  else tex.needsUpdate = true;
}

/**
 * Web-only (see context_loss.ts). After a WebGL context restore every lightmap
 * texture must be uploaded again from scratch. Three.js does that from the
 * texture's image data, which is current: mark every block fully modified and
 * bump each texture's version so the whole image is sent as a fresh texture.
 */
export function rLightmapsContextRestored(): void {
  rRestoreStylePlanes();
  lightmapChangesMarkAll(threeTables.lightmaps, _pages);
  for (let i = 0; i < _pages; i++) {
    for (const textures of _planeTextures) {
      const tex = textures[i];
      if (tex != null) tex.needsUpdate = true;
    }
  }
  // forEach skips the arrays no batch made
  for (const arrays of _lightmapArrays) {
    arrays.forEach((array) => array!.needsUpdate = true);
  }
}

/** @see WinQuake/gl_rsurf.c R_BlendLightmaps */
export function rBlendLightmaps(): void {
  rUpdateLightmapUniforms();

  // GLQuake returns here when gl_texsort is 0 (gl_rsurf.c R_BlendLightmaps:
  // "if (!gl_texsort.value) return;"), because R_DrawSequentialPoly then
  // uploads each changed block itself as it binds it. Nothing here binds a
  // lightmap a surface at a time, so the upload loop below runs in both modes:
  // without it light styles and dynamic lights froze with gl_texsort 0. There
  // is no separate blend pass to skip: the lightmaps are textures on the world
  // materials.

  // In Three.js, lightmaps are applied as texture maps on materials
  // rather than blended separately. This function updates the shader's
  // lightmap uniforms and uploads the planes the front-end marked: the
  // dynamic lights', and the style planes of a stain.

  // stains: the front-end has filled the planes again, or is about to write
  if (
    _stylesReleased &&
    (_styleSource!.resident() || _styleSource!.wanted())
  ) {
    rRestoreStylePlanes();
  }

  const changes = threeTables.lightmaps;
  for (let i = 0; i < _pages; i++) {
    // Check if this lightmap was modified (by world or brush entity surfaces)
    const planes = changes.dirty[i];
    if (planes === 0) continue;
    // each run of changed rows, with gaps up to LIGHTMAP_ROW_GAP taken along
    const first = i * BLOCK_HEIGHT;
    for (let t = 0; t < BLOCK_HEIGHT; t++) {
      if (changes.rows[first + t] === 0) continue;
      let end = t + 1;
      for (let y = end; y < BLOCK_HEIGHT && y - end <= LIGHTMAP_ROW_GAP; y++) {
        if (changes.rows[first + y] !== 0) end = y + 1;
      }
      _uploadRect.t = t;
      _uploadRect.h = end - t;
      for (let p = 0; p < _planeTextures.length; p++) {
        if ((planes & (1 << p)) !== 0) {
          rUploadLightmapRect(i, _uploadRect, vidState.renderer, p);
        }
      }
      t = end - 1;
    }
    lightmapChangeClear(changes, i);

    // Lightmap polys are blended via material in Three.js path
    // No need for explicit GL blend state
  }

  const r = vidState.renderer;
  if (
    _stylesToRelease && r !== null && r.initTexture !== undefined &&
    !_styleSource!.wanted()
  ) {
    rReleaseStylePlanes(r);
  }
}

/**
 * Drops the style planes' bytes, here and in the front-end, once the card has
 * the arrays and the block textures something samples (initTexture uploads
 * the ones it is still to).
 */
function rReleaseStylePlanes(r: RendererLike): void {
  for (let p = 0; p < _stylePlanes; p++) {
    // forEach skips the arrays no batch made
    _lightmapArrays[p].forEach((array) => {
      r.initTexture!(array!);
      rSetImageData(array!, null);
    });
    for (let i = 0; i < _pages; i++) {
      const tex = _planeTextures[p][i];
      if (lightmapGpuUsed[i] === 1) r.initTexture!(tex);
      rSetImageData(tex, null);
    }
    _planeData[p] = null;
  }
  for (let i = 0; i < _pages; i++) {
    _blocksOnCard[i] = lightmapGpuUsed[i] === 1 ? 1 : 0;
  }
  _styleSource!.release();
  _stylesReleased = true;
  _stylesToRelease = false;
}

/** Fills the released style planes again, under the same textures. */
function rRestoreStylePlanes(): void {
  if (!_stylesReleased) return;
  const planes = _styleSource!.fill();
  for (let p = 0; p < _stylePlanes; p++) {
    const data = _planeData[p] = planes[p];
    for (let i = 0; i < _pages; i++) {
      rSetImageData(
        _planeTextures[p][i],
        data.subarray(i * BLOCK_BYTES, (i + 1) * BLOCK_BYTES),
      );
    }
    _lightmapArrays[p].forEach((array, n) => {
      const first = n * WORLD_ARRAY_MAX_LAYERS * BLOCK_BYTES;
      const length = array!.image.depth! * BLOCK_BYTES;
      rSetImageData(array!, data.subarray(first, first + length));
    });
  }
  _stylesReleased = false;
  _stylesToRelease = true;
}

/** Changes a texture's bytes without uploading them. */
function rSetImageData(tex: THREE.Texture, data: Uint8Array | null): void {
  (tex.image as { data: Uint8Array | null }).data = data;
}

/**
 * Something is about to sample block n's own textures. With the style planes
 * released and the block not on the card, its surfaces are written again and
 * uploaded now, as they would be at the draw. A brush entity's first draw
 * does this once a page.
 */
export function rNeedLightmapBlock(n: number): void {
  const r = vidState.renderer;
  if (!_stylesReleased || _blocksOnCard[n] === 1) return;
  if (r === null || r.initTexture === undefined) return;
  const blocks: Uint8Array[] = [];
  for (let p = 0; p < _stylePlanes; p++) {
    blocks.push(new Uint8Array(BLOCK_BYTES));
  }
  _styleSource!.fillBlock(n, blocks);
  for (let p = 0; p < _stylePlanes; p++) {
    const tex = _planeTextures[p][n];
    rSetImageData(tex, blocks[p]);
    tex.needsUpdate = true;
    r.initTexture(tex);
    rSetImageData(tex, null);
  }
  _blocksOnCard[n] = 1;
}

// rBlendLightmaps' rows of a page to upload, the block's width; reused
const _uploadRect = new GLRect();
_uploadRect.w = BLOCK_WIDTH;
// Unchanged rows this many between two runs are sent with them: one upload of
// a few rows more costs less than two
const LIGHTMAP_ROW_GAP = 4;

// The lightmap pages (buildLightmaps, frontend/new_map.ts)
//
// Builds the lightmap texture with all the surfaces from all brush models.
// In Three.js, we create THREE.DataTexture objects for each lightmap atlas.

/** The blocks' first style plane. */
export const lightmapTextures: THREE.DataTexture[] = [];
/** The blocks' dynamic lights. */
export const lightmapDlightTextures: THREE.DataTexture[] = [];
const _planeTextures: THREE.DataTexture[][] = [
  lightmapTextures,
  [],
  [],
  lightmapDlightTextures,
];

// The lightmap blocks as layers of texture arrays, which the world's merged
// batches sample (a vertex names its block's layer), one set a plane. One array
// holds WORLD_ARRAY_MAX_LAYERS blocks, the layers every device allows, so array
// n has blocks n * WORLD_ARRAY_MAX_LAYERS onwards: block i is layer
// i % WORLD_ARRAY_MAX_LAYERS of it. The block textures' data are views of the
// arrays' data, so writing one updates the other.
// rBuildWorldMeshes makes an array when a batch uses it.
const _lightmapArrays: (THREE.DataArrayTexture | undefined)[][] = [
  [],
  [],
  [],
  [],
];
// 1 for a block something other than the array samples (rUploadLightmapRect)
export const lightmapGpuUsed: number[] = [];

/**
 * The raw bytes, filtered: no mipmaps, no color space. With r_dlightpixel the
 * dlight plane's bytes are a mask of lights, which the shader reads as they
 * are, so a texel of it is never blended with its neighbours.
 */
function rSetLightmapSampling(tex: THREE.Texture, plane: number): void {
  const filter = plane === LM_DLIGHT && threeTables.view.dlightPixel ?
    THREE.NearestFilter :
    THREE.LinearFilter;
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = filter;
  tex.magFilter = filter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
}

/** Block n's textures, or null without that block. */
export function rBlockLightmap(n: number): LightmapTextures | null {
  const first = lightmapTextures[n];
  if (first == null) return null;
  rNeedLightmapBlock(n);
  const styles: THREE.Texture[] = [first];
  for (let p = 1; p < _stylePlanes; p++) styles.push(_planeTextures[p][n]);
  return {
    mono: _monoLight,
    styles,
    dlight: lightmapDlightTextures[n] ?? null,
  };
}

/** Lightmap array n's textures, or null without blocks for it. */
export function rArrayLightmap(n: number): LightmapTextures | null {
  const first = rLightmapArray(n);
  if (first === null) return null;
  const styles: THREE.Texture[] = [first];
  for (let p = 1; p < _stylePlanes; p++) {
    styles.push(rLightmapArray(n, p)!);
  }
  return {
    mono: _monoLight,
    styles,
    dlight: rLightmapArray(n, LM_DLIGHT),
  };
}

/**
 * Lightmap array n of a plane over the blocks' shared data, made on first use
 * for the map (null without blocks for it, or without that plane).
 */
export function rLightmapArray(
  n = 0,
  plane = 0,
): THREE.DataArrayTexture | null {
  const made = _lightmapArrays[plane][n];
  if (made !== undefined) return made;
  if (plane !== LM_DLIGHT) rRestoreStylePlanes();
  const first = n * WORLD_ARRAY_MAX_LAYERS;
  const layers = Math.min(_pages - first, WORLD_ARRAY_MAX_LAYERS);
  const shared = _planeData[plane];
  if (shared === null || layers <= 0) return null;
  const arr = new THREE.DataArrayTexture(
    shared.subarray(first * BLOCK_BYTES, (first + layers) * BLOCK_BYTES),
    BLOCK_WIDTH,
    BLOCK_HEIGHT,
    layers,
  );
  arr.name = plane === LM_DLIGHT ? "world_dlightmaps" : "world_lightmaps";
  rSetLightmapSampling(arr, plane);
  _lightmapArrays[plane][n] = arr;
  return arr;
}

/** SceneResources.clearWorld: disposes the last map's pages' textures. */
export function rDisposeLightmapAtlas(): void {
  // Three.js materials do not own or dispose the textures they reference.
  for (let p = 0; p < _planeTextures.length; p++) {
    for (const texture of _planeTextures[p]) {
      if (texture != null) texture.dispose();
    }
    _planeTextures[p].length = 0;
    // forEach skips the arrays no batch made
    _lightmapArrays[p].forEach((array) => array!.dispose());
    _lightmapArrays[p].length = 0;
  }
  lightmapGpuUsed.length = 0;
  _blocksOnCard.length = 0;
  _styleSource = null;
  _stylesReleased = false;
  _stylesToRelease = false;
  _pages = 0;
  _stylePlanes = 0;
  _planeData.fill(null);
}

/**
 * SceneResources.loadWorld, first: the pages' block textures over the
 * WorldDesc's planes (rLightmapArray makes the arrays over them when a batch
 * needs one), and the scene's lightmap changes sized for the pages.
 */
export function rBuildLightmapPlanes(world: WorldDesc): void {
  const count = world.numPages;
  rSceneSizeLightmaps(count);
  _pages = count;
  _monoLight = world.monoLight;
  _stylePlanes = world.stylePlanes.length;
  for (let p = 0; p < LM_DLIGHT; p++) {
    _planeData[p] = p < _stylePlanes ? world.stylePlanes[p] : null;
  }
  _planeData[LM_DLIGHT] = count > 0 ? world.dlightPlane : null;
  _styleSource = count > 0 ? world.styleSource : null;
  _stylesReleased = false;
  _stylesToRelease = count > 0;
  for (let i = 0; i < count; i++) {
    for (let p = 0; p < _planeTextures.length; p++) {
      const shared = _planeData[p];
      if (shared === null) continue;
      const texture = new THREE.DataTexture(
        shared.subarray(i * BLOCK_BYTES, (i + 1) * BLOCK_BYTES),
        BLOCK_WIDTH,
        BLOCK_HEIGHT,
      );
      rSetLightmapSampling(texture, p);
      _planeTextures[p][i] = texture;
    }
  }
}

/** An lmStyles attribute: the bytes arrive in the shader over 255. */
export function rLightStylesAttribute(
  array: Uint8Array,
): THREE.BufferAttribute {
  return new THREE.BufferAttribute(array, 4, true);
}
