// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_brush.c; Ironwail Quake/r_brush.c; QuakeSpasm Quake/r_world.c; Ironwail Quake/gl_shaders.h; FTEQW engine/client/r_surf.c
// the lightmap blocks: allocBlock,
// glCreateSurfaceLightmap, rAddDynamicLights, R_BuildLightMap,
// rRenderDynamicLightmaps, rBlendLightmaps
// gl_overbright: QuakeSpasm Quake/r_brush.c (R_BuildLightMap,
// R_RebuildAllLightmaps) and r_world.c (the world shader's doubling), which
// Ironwail Quake/gl_shaders.h keeps on always.
// Style planes and lightmap arrays: Ironwail Quake/r_brush.c
// GL_FillSurfaceLightmap.
//
// Split out of gl_rsurf.ts. glBuildLightmaps (gl_rsurf.ts) builds and
// disposes this atlas through rDisposeLightmapAtlas, rSetLightmapFormat,
// glCreateSurfaceLightmap and rBuildLightmapPlanes.

import * as THREE from "three";
import { Sys_Error } from "../platform/sys.ts";
import { WORLD_ARRAY_MAX_LAYERS } from "./gl_world_arrays.ts";
import {
  glSetDynamicLightmaps,
  glSetFullbrights,
  glSetFullLight,
  glSetLightmapOnly,
  glSetLightmapScale,
  glSetLightstyles,
  type LightmapTextures,
} from "./gl_materials.ts";
import { MAX_DLIGHTS, MAX_MODELS } from "../core/common/engine_defs.ts";
import {
  dLightStyleValue,
  gl_fullbrights,
  gl_overbright,
  r_dynamic,
  r_fullbright,
  r_lightmap,
} from "./glquake.ts";
import { MAXLIGHTMAPS } from "../core/model/bspfile.ts";
import {
  glpoly_t,
  type msurface_t,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
} from "../core/model/mod_types.ts";
import { dotProduct } from "../core/common/mathlib.ts";
import {
  type RendererBackendLike,
  type RendererLike,
  VID_RegisterContextRestoredHook,
  vid_state,
} from "../platform/vid_state.ts";
import { rState } from "./r_state.ts";
import { stainChangedSurfaces } from "../core/client/part_stain.ts";
import { r_bound } from "../core/draw/r_bind.ts";

/** three's WebGLBackend, whose copyTextureToTexture rUploadLightmapRect calls. */
interface WebGLLightmapBackend extends RendererBackendLike {
  copyTextureToTexture(
    srcTexture: THREE.Texture,
    dstTexture: THREE.Texture,
    srcRegion: { min: { x: number; y: number }; max: { x: number; y: number } },
    dstPosition: { x: number; y: number; z: number },
  ): void;
}

// Constants

export const BLOCK_WIDTH = 256;
export const BLOCK_HEIGHT = 256;
// Deliberate deviation, from QuakeSpasm r_brush.c: GLQuake had a fixed 64
// blocks and Sys_Error'd "AllocBlock: full" past them, which maps with many
// large surfaces hit now that extents go to 2000 (mod_types.ts). allocBlock
// adds blocks on demand up to MAX_SANITY_LIGHTMAPS. MAX_LIGHTMAPS is only how
// many blocks are allocated at start-up, so id-sized maps allocate none.
export const MAX_LIGHTMAPS = 64;
export const MAX_SANITY_LIGHTMAPS = 1 << 20;

const GL_LUMINANCE = 0x1909;
const GL_RGBA = 0x1908;

// Module-level state (skytexturenum, mirrortexturenum, lightmapCount and
// glLightmapFormat are in r_state.ts)

// 1 (GL_LUMINANCE), or 4 (GL_RGBA) when a model has .lit coloured lighting
/** @see WinQuake/gl_rsurf.c lightmap_bytes */
let lightmapBytes = 1;

// rFrameCount of the last frame that wrote a dynamic light into the dlight
// planes: the shader samples them only in that frame
let _dlightWriteFrame = -1;

/**
 * The blocklights value of r_fullbright or a world with no light data: id's
 * 255 * 256, or 128 * 256 with gl_overbright so the shader's doubling shows
 * the texture at x1 (to 1/255), as QuakeSpasm's texture-only
 * r_fullbright_cheatsafe path does (gl_rmain.c R_SetupView).
 */
export function rFullLight(overbright: boolean): number {
  return overbright === true ? 128 * 256 : 255 * 256;
}

/**
 * R_BuildLightMap's "bound and shift" for one channel: blocklights holds 8.8
 * light, a sample times its style (256 is normal). GLQuake shifts by 7, so
 * sample 128 is full light and brighter samples clamp. QuakeSpasm's
 * gl_overbright shifts by 8 and the shader doubles it, which keeps samples up
 * to 255. Returns the light, 0 to 255 (C stores 255 - light).
 */
export function rLightmapByte(t: number, overbright: boolean): number {
  t >>= overbright === true ? 8 : 7;
  return t > 255 ? 255 : t;
}

// Deliberate deviation: GLQuake's 18*18 only fits 256-unit extents (WinQuake's
// limit), not GLQuake's own 512, and writes past it were dropped. Size it for
// one whole lightmap block as QuakeSpasm does: 2000-unit extents (mod_types.ts
// MAX_SURFACE_EXTENTS) give at most 126x126 (the block now holds more of them) luxels. Only the dynamic lights
// are summed here. glBuildLightmaps makes
// it three times bigger (r, g, b a luxel) the first time a map has a .lit.
let blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT);

// Cached buffers for rAddDynamicLights (Golden Rule #4)
const _dlightImpact = new Float32Array(3);
const _dlightLocal = new Float32Array(2);

// GLRect equivalent
/** @see WinQuake/gl_rsurf.c glRect_t */
class GLRect {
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

// Per-block state, indexed by lightmap block number. Each array holds at
// least lightmapCount blocks; glGrowLightmaps adds more (QuakeSpasm's
// realloc of lightmaps[] in AllocBlock).
/** @see WinQuake/gl_rsurf.c lightmap_polys */
export const lightmapPolys: (glpoly_t | null)[] = [];
/** @see WinQuake/gl_rsurf.c lightmap_modified */
const lightmapModified: boolean[] = [];
/** @see WinQuake/gl_rsurf.c lightmap_rectchange */
const lightmapRectChange: GLRect[] = [];

// QuakeSpasm: AllocBlock only fills the newest block, so one column-height
// array is enough (allocated[column] = height used so far).
const allocated = new Int32Array(BLOCK_WIDTH);
/** @see QuakeSpasm Quake/r_brush.c last_lightmap_allocated */
let lastLightmapAllocated = 0;

/**
 * Makes sure the per-block arrays hold at least count blocks. Runs at start-up
 * for MAX_LIGHTMAPS blocks and again from allocBlock at map load if a map
 * needs more, never per frame.
 */
function glGrowLightmaps(count: number): void {
  while (lightmapPolys.length < count) {
    lightmapPolys.push(null);
    lightmapModified.push(false);
    lightmapRectChange.push(new GLRect());
  }
}

glGrowLightmaps(MAX_LIGHTMAPS);

// rRenderDynamicLightmaps (multitexture path)

/** @see WinQuake/gl_rsurf.c R_RenderDynamicLightmaps */
export function rRenderDynamicLightmaps(fa: msurface_t): void {
  ++rState.cBrushPolys;

  if (fa.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) {
    return;
  }

  if (fa.polys) {
    fa.polys.chain = lightmapPolys[fa.lightmaptexturenum];
    lightmapPolys[fa.lightmaptexturenum] = fa.polys;
  }

  rUpdateSurfaceLightmap(fa);
}

/** Grows block i's changed rectangle to hold the surface's luxels. */
function rMarkLightmapRect(fa: msurface_t): void {
  lightmapModified[fa.lightmaptexturenum] = true;
  rGrowRect(lightmapRectChange[fa.lightmaptexturenum], fa);
}

function rGrowRect(theRect: GLRect, fa: msurface_t): void {
  if (fa.light_t < theRect.t) {
    if (theRect.h) {
      theRect.h += theRect.t - fa.light_t;
    }
    theRect.t = fa.light_t;
  }

  if (fa.light_s < theRect.l) {
    if (theRect.w) {
      theRect.w += theRect.l - fa.light_s;
    }
    theRect.l = fa.light_s;
  }

  const smax = (fa.extents[0] >> fa.lmshift) + 1;
  const tmax = (fa.extents[1] >> fa.lmshift) + 1;
  if ((theRect.w + theRect.l) < (fa.light_s + smax)) {
    theRect.w = (fa.light_s - theRect.l) + smax;
  }
  if ((theRect.h + theRect.t) < (fa.light_t + tmax)) {
    theRect.h = (fa.light_t - theRect.t) + tmax;
  }
}

/**
 * The second half of rRenderDynamicLightmaps: rewrites the surface's part of
 * the dlight plane when a dynamic light is on it or has just left. A changed
 * lightstyle needs nothing: the shader reads the styles' values (id compares
 * them with its cached_light and rebuilds the surface). Lit water
 * (rDrawTurbSurface) uses this alone: its polys are warp polygons, not
 * lightmap chain polys.
 */
export function rUpdateSurfaceLightmap(fa: msurface_t): void {
  if (fa.dlightframe !== rState.rFrameCount && !fa.cached_dlight) return;
  if (!r_dynamic.value) return;
  rMarkLightmapRect(fa);
  rBuildDynamicLightmap(fa);
}

// rAddDynamicLights

/** @see WinQuake/gl_rsurf.c R_AddDynamicLights */
export function rAddDynamicLights(surf: msurface_t): void {
  const clDlights = r_bound.r_frame !== null ? r_bound.r_frame.dlights : null;
  if (!clDlights) return;

  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;
  // C reads surf->texinfo and surf->plane unchecked: R_MarkLights only
  // marks faces, which have both
  const tex = surf.texinfo ?? null;
  if (tex === null) return;

  for (let lnum = 0; lnum < MAX_DLIGHTS; lnum++) {
    if (!(surf.dlightbits[lnum >> 5] & (1 << (lnum & 31)))) {
      continue; // not lit by this light
    }

    const dl = clDlights[lnum];
    let rad = dl.radius;
    let dist = dotProduct(dl.origin, surf.plane!.normal) - surf.plane!.dist;
    rad -= Math.abs(dist);
    let minlight = dl.minlight;
    if (rad < minlight) {
      continue;
    }
    minlight = rad - minlight;

    // Use cached buffers to avoid per-call allocations (Golden Rule #4)
    const impact = _dlightImpact;
    for (let i = 0; i < 3; i++) {
      impact[i] = dl.origin[i] - surf.plane!.normal[i] * dist;
    }

    const local = _dlightLocal;
    const lmvecs = surf.lmvecs ?? tex.vecs;
    local[0] = dotProduct(impact, lmvecs[0]) + lmvecs[0][3];
    local[1] = dotProduct(impact, lmvecs[1]) + lmvecs[1][3];

    local[0] -= surf.texturemins[0];
    local[1] -= surf.texturemins[1];

    // texels a sample, and world units a texel. QSS measures every face
    // without DECOUPLED_LM in texture texels (mod_lightscale_broken, as
    // vanilla), but takes a sample for 16 of them even when LMSHIFT says
    // otherwise; this measures the texels the face has.
    const step = 1 << surf.lmshift;
    let sunits = 1;
    let tunits = 1;
    if (surf.lmvecs != null) {
      sunits = 1 / Math.hypot(lmvecs[0][0], lmvecs[0][1], lmvecs[0][2]);
      tunits = 1 / Math.hypot(lmvecs[1][0], lmvecs[1][1], lmvecs[1][2]);
    }

    for (let t = 0; t < tmax; t++) {
      // gl_rsurf.c R_AddDynamicLights: sd and td are int, so the float
      // difference truncates toward zero.
      let td = ((local[1] - t * step) * tunits) | 0;
      if (td < 0) td = -td;

      for (let s = 0; s < smax; s++) {
        let sd = ((local[0] - s * step) * sunits) | 0;
        if (sd < 0) sd = -sd;

        if (sd > td) {
          dist = sd + (td >> 1);
        } else {
          dist = td + (sd >> 1);
        }

        if (dist < minlight) {
          if (lightmapBytes === 4) {
            // QuakeSpasm (lit support via lordhavoc): each channel
            // scaled by the dlight's colour (cred, cgreen, cblue)
            const bl = (t * smax + s) * 3;
            blocklights[bl] += ((rad - dist) * dl.color[0] * 256) | 0;
            blocklights[bl + 1] += ((rad - dist) * dl.color[1] * 256) | 0;
            blocklights[bl + 2] += ((rad - dist) * dl.color[2] * 256) | 0;
          } else {
            blocklights[t * smax + s] += ((rad - dist) * 256) | 0;
          }
        }
      }
    }
  }
}

// R_BuildLightMap
//
// The style half of id's is in the world shader (gl_materials.ts) over the
// samples rFillSurfaceLightmap lays out; the dynamic light half is here.

/**
 * Writes the surface's dynamic light into the dlight plane, scaled and bounded
 * as R_BuildLightMap does (RGB when a model has a .lit), or clears it when no
 * dynamic light is on it this frame.
 */
export function rBuildDynamicLightmap(surf: msurface_t): void {
  const lit = surf.dlightframe === rState.rFrameCount;
  surf.cached_dlight = lit;
  const dest = _lightmapShared[LM_DLIGHT];
  if (dest === null) return;

  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;
  const channels = lightmapBytes === 4 ? 3 : 1;
  if (lit) {
    blocklights.fill(0, 0, smax * tmax * channels);
    rAddDynamicLights(surf);
    _dlightWriteFrame = rState.rFrameCount;
  }

  const overbright = gl_overbright.value !== 0;
  let di = surf.lightmaptexturenum * BLOCK_BYTES +
    (surf.light_t * BLOCK_WIDTH + surf.light_s) * 4;
  let bl = 0; // index into blocklights
  for (let t = 0; t < tmax; t++, di += (BLOCK_WIDTH - smax) * 4) {
    for (let s = 0; s < smax; s++, di += 4) {
      if (!lit) {
        dest[di] = dest[di + 1] = dest[di + 2] = 0;
        continue;
      }
      const r = rLightmapByte(blocklights[bl], overbright);
      dest[di] = r;
      if (channels === 3) {
        dest[di + 1] = rLightmapByte(blocklights[bl + 1], overbright);
        dest[di + 2] = rLightmapByte(blocklights[bl + 2], overbright);
      } else {
        dest[di + 1] = r;
        dest[di + 2] = r;
      }
      bl += channels;
      if (surf.stain !== null && surf.stained) {
        const i = (t * smax + s) * 3;
        dest[di] = rStain(dest[di], surf.stain[i]);
        dest[di + 1] = rStain(dest[di + 1], surf.stain[i + 1]);
        dest[di + 2] = rStain(dest[di + 2], surf.stain[i + 2]);
      }
    }
  }
}

/** @see FTEQW engine/client/r_surf.c Surf_StoreLightmap_RGB "merge in stain" */
function rStain(light: number, stain: number): number {
  return (127 + light * stain) >> 8;
}

/** The surface's lightmaps: its styles up to the first 255. */
function rStyleCount(surf: msurface_t): number {
  let count = 0;
  while (count < MAXLIGHTMAPS && surf.styles[count] !== 255) count++;
  return count;
}

/**
 * Writes the surface's samples into the style planes of its block, in the
 * layouts gl_materials.ts documents (Ironwail r_brush.c
 * GL_FillSurfaceLightmap). A surface without samples stays dark. A map with
 * RGB samples adds a surface's mono samples to all three channels, as
 * QuakeSpasm's R_BuildLightMap does. A stain darkens them (rStain); a map
 * with only mono planes (r_stains was 0 as it loaded) takes the stain's mean,
 * where FTE's lightmaps have colour unless r_dynamic is 0 too.
 */
function rFillSurfaceLightmap(surf: msurface_t): void {
  const samples = surf.samples;
  if (samples == null) return;
  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;
  const size = smax * tmax;
  const offset = surf.sampleOffset || 0;
  const styles = rStyleCount(surf);

  const first = surf.lightmaptexturenum * BLOCK_BYTES +
    (surf.light_t * BLOCK_WIDTH + surf.light_s) * 4;
  const stain = surf.stained ? surf.stain : null;
  for (let i = 0; i < size; i++) {
    const d = first +
      (((i / smax) | 0) * BLOCK_WIDTH + i % smax) * 4;
    for (let m = 0; m < styles; m++) {
      const sample = offset + m * size + i;
      if (lightmapBytes === 1) {
        _lightmapShared[0]![d + m] = stain === null ? samples[sample] : rStain(
          samples[sample],
          ((stain[i * 3] + stain[i * 3 + 1] + stain[i * 3 + 2]) / 3) | 0,
        );
        continue;
      }
      for (let c = 0; c < 3; c++) {
        let value = surf.rgbsamples === true ?
          samples[offset + (m * size + i) * 3 + c] :
          samples[sample];
        if (stain !== null) value = rStain(value, stain[i * 3 + c]);
        if (styles <= 2) _lightmapShared[m]![d + c] = value;
        else _lightmapShared[c]![d + m] = value;
      }
    }
  }
}

// rBlendLightmaps

// by block: the style planes' rectangle that a stain changed
const _stainRects: GLRect[] = [];
const _stainBlocks: number[] = [];

/**
 * Rewrites the surfaces whose stains changed in the style planes (the dlight
 * plane takes its stain as it is built) and uploads what moved.
 */
function rUpdateStains(): void {
  const changed = stainChangedSurfaces;
  if (changed.length === 0) return;
  for (let n = 0; n < changed.length; n++) {
    const surf = changed[n];
    surf.stainChanged = false;
    rFillSurfaceLightmap(surf);
    const i = surf.lightmaptexturenum;
    let rect = _stainRects[i];
    if (rect === undefined) {
      rect = _stainRects[i] = { l: BLOCK_WIDTH, t: BLOCK_HEIGHT, w: 0, h: 0 };
    }
    if (rect.h === 0) _stainBlocks.push(i);
    rGrowRect(rect, surf);
  }
  changed.length = 0;

  for (let n = 0; n < _stainBlocks.length; n++) {
    const i = _stainBlocks[n];
    const rect = _stainRects[i];
    for (let p = 0; p < lightmapPlanes; p++) {
      rUploadLightmapRect(i, rect, vid_state.renderer, p);
    }
    rect.l = BLOCK_WIDTH;
    rect.t = BLOCK_HEIGHT;
    rect.w = 0;
    rect.h = 0;
  }
  _stainBlocks.length = 0;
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
  glSetLightstyles(dLightStyleValue, overbright ? 256 : 128);

  // C code: r_fullbright.value || !cl.worldmodel->lightdata. This checks the
  // world's lightdata, not a surface's samples: a surface without samples in a
  // lit world is dark, not fullbright.
  const world = r_bound.r_world !== null ? r_bound.r_world.worldmodel : null;
  const full = r_fullbright.value !== 0 ||
    (world !== null && world !== undefined && world.lightdata == null);
  glSetFullLight(
    full ? rLightmapByte(rFullLight(overbright), overbright) / 255 : 0,
  );

  glSetDynamicLightmaps(_dlightWriteFrame === rState.rFrameCount);
}

// rUploadLightmapRect
//
// The upload half of R_BlendLightmaps for lightmap block i. GLQuake sends only
// the changed rows:
// 	glTexSubImage2D (GL_TEXTURE_2D, 0, 0, theRect->t, BLOCK_WIDTH, theRect->h, ...)
// Only the dlight plane changes after the map loads. Three.js has no sub-image
// upload on the texture itself, so on WebGL2 hand those rows of the block to the backend's copyTextureToTexture, which sends CPU data with one
// texSubImage2D (rUploadLightmapRows); on WebGPU, or without a renderer
// (tests, server), re-upload the block.
//
// The world's batches sample the lightmap arrays (rBuildWorldMeshes), whose
// layers share the block textures' data, so the same rows serve both. A block's own texture is then uploaded only if something else samples
// it (lightmapGpuUsed: a brush entity, lit water, a world batch that kept a
// texture of its own): a block the array alone shows is sent once, not twice.
// WebGL2 sends the rect's rows into the array's layer. Three.js has no row
// range for an array layer on WebGPU: addLayerUpdate re-sends the whole layer,
// 64 KB, which is what the block texture's re-upload sends too, so WebGPU is
// not slower than before for a block it shows only through the array.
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
  const n = Math.floor(i / WORLD_ARRAY_MAX_LAYERS);
  const array = _lightmapArrays[plane][n];
  if (array !== undefined) {
    const layer = i % WORLD_ARRAY_MAX_LAYERS;
    if (r === null) {
      array.needsUpdate = true;
    } else if (webgl) {
      rUploadLightmapRows(tex, array, layer, theRect, r);
    } else if (_lightmapArrayFresh[plane][n]) {
      // not yet sent whole by us (a layer update would send only that layer).
      // The renderer may have drawn it already, and initTexture alone skips a
      // texture whose version it has.
      array.needsUpdate = true;
      r.initTexture!(array);
      _lightmapArrayFresh[plane][n] = false;
    } else {
      array.addLayerUpdate(layer);
      array.needsUpdate = true;
    }
    if (lightmapGpuUsed[i] !== 1) return;
  }

  // WebGPUBackend.copyTextureToTexture is a GPU-to-GPU
  // GPUCommandEncoder.copyTextureToTexture, which fails validation for a
  // CPU-only DataTexture backed by a 1x1 placeholder GPUTexture, so WebGPU
  // sends the 256x256 RGBA block via needsUpdate (device.queue.writeTexture).
  if (r == null || !webgl) {
    tex.needsUpdate = true;
    return;
  }

  rUploadLightmapRows(tex, tex, 0, theRect, r);
}

/**
 * Web-only (see gl_contextloss.ts). After a WebGL context restore every lightmap
 * texture must be uploaded again from scratch. Three.js does that from the
 * texture's image data, which is current: mark every block fully modified and
 * bump each texture's version so the whole image is sent as a fresh texture.
 */
export function rLightmapsContextRestored(): void {
  for (let i = 0; i < rState.lightmapCount; i++) {
    lightmapModified[i] = true;
    const theRect = lightmapRectChange[i];
    theRect.l = 0;
    theRect.t = 0;
    theRect.w = BLOCK_WIDTH;
    theRect.h = BLOCK_HEIGHT;

    for (const textures of _planeTextures) {
      const tex = textures[i];
      if (tex != null) tex.needsUpdate = true;
    }
  }
  // forEach skips the arrays no batch made
  for (const arrays of _lightmapArrays) {
    arrays.forEach((array) => array!.needsUpdate = true);
  }
  _lightmapArrays.forEach((arrays, p) =>
    arrays.forEach((_, n) => _lightmapArrayFresh[p][n] = true)
  );
}

VID_RegisterContextRestoredHook(rLightmapsContextRestored);

/** @see WinQuake/gl_rsurf.c R_BlendLightmaps */
export function rBlendLightmaps(): void {
  rUpdateLightmapUniforms();
  rUpdateStains();

  // GLQuake returns here when gl_texsort is 0 (gl_rsurf.c R_BlendLightmaps:
  // "if (!gl_texsort.value) return;"), because rDrawSequentialPoly then
  // uploads each changed block itself as it binds it (the
  // glTexSubImage2D in its lightmapped and underwater branches). The port's
  // rDrawSequentialPoly binds no lightmap, and rDrawBrushModel marks blocks
  // through rRenderDynamicLightmaps whatever gl_texsort is, so the upload
  // loop below runs in both modes. Without it light styles and dynamic
  // lights froze with gl_texsort 0. There is no separate blend pass to
  // skip: the lightmaps are textures on the world materials.

  // In Three.js, lightmaps are applied as texture maps on materials
  // rather than blended separately. This function updates the shader's
  // lightmap uniforms and uploads the dynamic lights.

  for (let i = 0; i < rState.lightmapCount; i++) {
    // Check if this lightmap was modified (by world or brush entity surfaces)
    // Don't require lightmapPolys[i] to be set - brush entities may use
    // lightmap atlases that have no visible world surfaces this frame.
    if (lightmapModified[i]) {
      lightmapModified[i] = false;
      const theRect = lightmapRectChange[i];

      rUploadLightmapRect(i, theRect, vid_state.renderer);
      theRect.l = BLOCK_WIDTH;
      theRect.t = BLOCK_HEIGHT;
      theRect.h = 0;
      theRect.w = 0;
    }

    // Lightmap polys are blended via material in Three.js path
    // No need for explicit GL blend state
  }
}

// allocBlock
//
// Returns a texture number and the position inside it

/** @see WinQuake/gl_rsurf.c AllocBlock */
function allocBlock(
  w: number,
  h: number,
  outX: { value: number },
  outY: { value: number },
): number {
  // ericw (QuakeSpasm) -- rather than searching starting at lightmap 0 every
  // time, start at the last lightmap we allocated a surface in. This makes
  // allocBlock much faster on large levels, at a cost of not quite packing
  // lightmaps as tightly (uses ~5% more lightmaps).
  for (
    let texnum = lastLightmapAllocated;
    texnum < MAX_SANITY_LIGHTMAPS;
    texnum++
  ) {
    if (texnum === rState.lightmapCount) {
      rState.lightmapCount++;
      glGrowLightmaps(rState.lightmapCount);
      // QuakeSpasm callocs each new block; blocks here are reused
      // across maps, so clear the old map's state instead. (Its texels are
      // glBuildLightmaps' new buffers.)
      lightmapPolys[texnum] = null;
      lightmapModified[texnum] = false;
      // as we're only tracking one texture, we don't need multiple
      // copies of allocated any more.
      allocated.fill(0);
    }

    let best = BLOCK_HEIGHT;

    for (let i = 0; i < BLOCK_WIDTH - w; i++) {
      let best2 = 0;
      let j;

      for (j = 0; j < w; j++) {
        if (allocated[i + j] >= best) {
          break;
        }
        if (allocated[i + j] > best2) {
          best2 = allocated[i + j];
        }
      }

      if (j === w) {
        // this is a valid spot
        outX.value = i;
        outY.value = best = best2;
      }
    }

    if (best + h > BLOCK_HEIGHT) {
      continue;
    }

    for (let i = 0; i < w; i++) {
      allocated[outX.value + i] = best + h;
    }

    lastLightmapAllocated = texnum;
    return texnum;
  }

  Sys_Error("AllocBlock: full");
}

// glCreateSurfaceLightmap

/** @see WinQuake/gl_rsurf.c GL_CreateSurfaceLightmap */
export function glCreateSurfaceLightmap(surf: msurface_t): void {
  // QuakeSpasm/Ironwail: SURF_DRAWTILED (sky, TEX_SPECIAL liquids); a lit
  // liquid gets a lightmap (rIsLitTurb)
  if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTILED)) {
    return;
  }

  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;

  const outX = { value: 0 };
  const outY = { value: 0 };
  surf.lightmaptexturenum = allocBlock(smax, tmax, outX, outY);
  surf.light_s = outX.value;
  surf.light_t = outY.value;
  // rFillSurfaceLightmap writes it once every block is allocated
  surf.cached_dlight = false;
}

// glBuildLightmaps
//
// Builds the lightmap texture with all the surfaces from all brush models.
// In Three.js, we create THREE.DataTexture objects for each lightmap atlas.

// A block's planes (gl_materials.ts): the style planes 0 to 2, of which a map
// has lightmapPlanes, and the dynamic lights'.
const LM_DLIGHT = 3;
const BLOCK_BYTES = BLOCK_WIDTH * BLOCK_HEIGHT * 4;
let lightmapPlanes = 1;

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
// by plane: the data every block texture and array views, one RGBA block a
// layer; null for a plane the map doesn't have
const _lightmapShared: (Uint8Array | null)[] = [null, null, null, null];
// by plane and array: not yet uploaded whole by us (a layer update would send
// only one layer of it)
const _lightmapArrayFresh: boolean[][] = [[], [], [], []];
// 1 for a block something other than the array samples (rUploadLightmapRect)
export const lightmapGpuUsed: number[] = [];

/** The raw bytes, filtered: no mipmaps, no color space. */
function rSetLightmapSampling(tex: THREE.Texture): void {
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
}

/** Block n's textures, or null without that block. */
export function rBlockLightmap(n: number): LightmapTextures | null {
  const first = lightmapTextures[n];
  if (first == null) return null;
  const styles: THREE.Texture[] = [first];
  for (let p = 1; p < lightmapPlanes; p++) styles.push(_planeTextures[p][n]);
  return {
    mono: lightmapBytes === 1,
    styles,
    dlight: lightmapDlightTextures[n] ?? null,
  };
}

/** Lightmap array n's textures, or null without blocks for it. */
export function rArrayLightmap(n: number): LightmapTextures | null {
  const first = rLightmapArray(n);
  if (first === null) return null;
  const styles: THREE.Texture[] = [first];
  for (let p = 1; p < lightmapPlanes; p++) {
    styles.push(rLightmapArray(n, p)!);
  }
  return {
    mono: lightmapBytes === 1,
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
  const first = n * WORLD_ARRAY_MAX_LAYERS;
  const layers = Math.min(
    rState.lightmapCount - first,
    WORLD_ARRAY_MAX_LAYERS,
  );
  const shared = _lightmapShared[plane];
  if (shared === null || layers <= 0) return null;
  const arr = new THREE.DataArrayTexture(
    shared.subarray(first * BLOCK_BYTES, (first + layers) * BLOCK_BYTES),
    BLOCK_WIDTH,
    BLOCK_HEIGHT,
    layers,
  );
  arr.name = plane === LM_DLIGHT ? "world_dlightmaps" : "world_lightmaps";
  rSetLightmapSampling(arr);
  _lightmapArrayFresh[plane][n] = true;
  _lightmapArrays[plane][n] = arr;
  return arr;
}

/** glBuildLightmaps: disposes the atlas of the last map. */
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
    _lightmapShared[p] = null;
  }
  for (const fresh of _lightmapArrayFresh) fresh.length = 0;
  _stainRects.length = 0;
  _dlightWriteFrame = -1;
  lightmapGpuUsed.length = 0;

  // clear allocation (QuakeSpasm: blocks are added again by AllocBlock)
  lastLightmapAllocated = 0;
  rState.lightmapCount = 0;
}

/**
 * glBuildLightmaps: luminance, or RGBA for a map with .lit coloured lighting.
 */
export function rSetLightmapFormat(litfile: boolean): void {
  if (litfile) {
    rState.glLightmapFormat = GL_RGBA;
    lightmapBytes = 4;
    if (blocklights.length < BLOCK_WIDTH * BLOCK_HEIGHT * 3) {
      blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT * 3);
    }
  } else {
    rState.glLightmapFormat = GL_LUMINANCE;
    lightmapBytes = 1;
  }
}

/**
 * glBuildLightmaps, once glCreateSurfaceLightmap has placed every surface:
 * the planes' data, the surfaces' samples and the block textures.
 */
export function rBuildLightmapPlanes(
  clRef: NonNullable<typeof r_bound.r_world>,
  litfile: boolean,
): void {
  // The planes the map needs: its mono samples fit one; coloured ones take a
  // plane a style up to 3 (four styles share the transposed three)
  let styles = 1;
  for (let j = 1; litfile && j < MAX_MODELS; j++) {
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
    if (!m) break;
    if (m.surfaces == null || (m.name && m.name.charAt(0) === "*")) continue;
    for (let i = 0; i < m.numsurfaces; i++) {
      const surf = m.surfaces[i];
      if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTILED)) continue;
      styles = Math.max(styles, rStyleCount(surf));
    }
  }
  lightmapPlanes = Math.min(styles, 3);

  // each plane's data is one buffer, which its lightmap arrays share
  const count = rState.lightmapCount;
  for (let p = 0; p < _planeTextures.length; p++) {
    if (count > 0 && (p < lightmapPlanes || p === LM_DLIGHT)) {
      _lightmapShared[p] = new Uint8Array(BLOCK_BYTES * count);
    }
  }

  // the samples of every surface glCreateSurfaceLightmap placed
  for (let j = 1; count > 0 && j < MAX_MODELS; j++) {
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
    if (!m) break;
    if (m.surfaces == null || (m.name && m.name.charAt(0) === "*")) continue;
    for (let i = 0; i < m.numsurfaces; i++) {
      const surf = m.surfaces[i];
      if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTILED)) continue;
      rFillSurfaceLightmap(surf);
    }
  }

  for (let i = 0; i < count; i++) {
    lightmapModified[i] = false;
    lightmapRectChange[i].l = BLOCK_WIDTH;
    lightmapRectChange[i].t = BLOCK_HEIGHT;
    lightmapRectChange[i].w = 0;
    lightmapRectChange[i].h = 0;

    for (let p = 0; p < _planeTextures.length; p++) {
      const shared = _lightmapShared[p];
      if (shared === null) continue;
      const texture = new THREE.DataTexture(
        shared.subarray(i * BLOCK_BYTES, (i + 1) * BLOCK_BYTES),
        BLOCK_WIDTH,
        BLOCK_HEIGHT,
      );
      rSetLightmapSampling(texture);
      _planeTextures[p][i] = texture;
    }
  }
}
