// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_brush.c; Ironwail Quake/r_brush.c; FTEQW engine/client/r_surf.c
// The lightmap blocks' Quake side (stage 6, docs/design/stage-6-contracts.md):
// allocBlock and glCreateSurfaceLightmap place each surface,
// rFillLightmapPlanes writes the samples into the planes' bytes (Ironwail
// GL_FillSurfaceLightmap), rUpdateSurfaceLightmap writes the dynamic lights
// (R_AddDynamicLights, R_BuildLightMap) and marks the changed rectangle, and
// the stains darken both (FTEQW Surf_StoreLightmap_RGB). gl_overbright:
// QuakeSpasm Quake/r_brush.c R_BuildLightMap. No three.js: the backend
// (render/lightmap.ts) makes the textures over these bytes and uploads the
// changed rectangles.

import { sysError } from "../../platform/sys.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/render_port.ts";
import { MAX_DLIGHTS, MAX_MODELS } from "../../sim/limits.ts";
import { MAXLIGHTMAPS } from "../../sim/model/bspfile.ts";
import {
  type MSurface,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
} from "../../sim/model/types.ts";
import { dotProduct } from "../../sim/mathlib.ts";
import { stainChangedSurfaces } from "../../fx/stain.ts";
import { gl_overbright, r_dynamic } from "./refdef.ts";

// Constants

export const BLOCK_WIDTH = 256;
export const BLOCK_HEIGHT = 256;
// Deliberate deviation, from QuakeSpasm r_brush.c: GLQuake had a fixed 64
// blocks and Sys_Error'd "AllocBlock: full" past them, which maps with many
// large surfaces hit now that extents go to 2000 (types.ts). allocBlock
// adds blocks on demand up to MAX_SANITY_LIGHTMAPS. MAX_LIGHTMAPS is only how
// many blocks are allocated at start-up, so id-sized maps allocate none.
export const MAX_LIGHTMAPS = 64;
export const MAX_SANITY_LIGHTMAPS = 1 << 20;

const GL_LUMINANCE = 0x1909;
const GL_RGBA = 0x1908;

/**
 * The blocks in use and their format: gl_rsurf.c's lightmap_count and
 * gl_lightmap_format (were rState.lightmapCount and glLightmapFormat).
 */
export const lightmapState: { count: number; format: number } = {
  count: 0,
  format: GL_LUMINANCE,
};

// 1 (GL_LUMINANCE), or 4 (GL_RGBA) when a model has .lit coloured lighting
/** @see WinQuake/gl_rsurf.c lightmap_bytes */
export let lightmapBytes = 1;

// rFrameCount of the last frame that wrote a dynamic light into the dlight
// planes: the shader samples them only in that frame
export let dlightWriteFrame = -1;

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
// one whole lightmap block as QuakeSpasm does: 2000-unit extents (types.ts
// MAX_SURFACE_EXTENTS) give at most 126x126 (the block now holds more of them) luxels. Only the dynamic lights
// are summed here. glBuildLightmaps makes
// it three times bigger (r, g, b a luxel) the first time a map has a .lit.
let blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT);

// Cached buffers for rAddDynamicLights (Golden Rule #4)
const _dlightImpact = new Float32Array(3);
const _dlightLocal = new Float32Array(2);

// GLRect equivalent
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

// Per-block state, indexed by lightmap block number. Each array holds at
// least lightmapCount blocks; glGrowLightmaps adds more (QuakeSpasm's
// realloc of lightmaps[] in AllocBlock).
/** @see WinQuake/gl_rsurf.c lightmap_modified */
export const lightmapModified: boolean[] = [];
/** @see WinQuake/gl_rsurf.c lightmap_rectchange */
export const lightmapRectChange: GLRect[] = [];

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
  while (lightmapModified.length < count) {
    lightmapModified.push(false);
    lightmapRectChange.push(new GLRect());
  }
}

glGrowLightmaps(MAX_LIGHTMAPS);

/** Grows block i's changed rectangle to hold the surface's luxels. */
function rMarkLightmapRect(fa: MSurface): void {
  lightmapModified[fa.lightmaptexturenum] = true;
  rGrowRect(lightmapRectChange[fa.lightmaptexturenum], fa);
}

function rGrowRect(theRect: GLRect, fa: MSurface): void {
  if (fa.lightT < theRect.t) {
    if (theRect.h) {
      theRect.h += theRect.t - fa.lightT;
    }
    theRect.t = fa.lightT;
  }

  if (fa.lightS < theRect.l) {
    if (theRect.w) {
      theRect.w += theRect.l - fa.lightS;
    }
    theRect.l = fa.lightS;
  }

  const smax = (fa.extents[0] >> fa.lmshift) + 1;
  const tmax = (fa.extents[1] >> fa.lmshift) + 1;
  if ((theRect.w + theRect.l) < (fa.lightS + smax)) {
    theRect.w = (fa.lightS - theRect.l) + smax;
  }
  if ((theRect.h + theRect.t) < (fa.lightT + tmax)) {
    theRect.h = (fa.lightT - theRect.t) + tmax;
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
export function rUpdateSurfaceLightmap(
  fa: MSurface,
  frame: RenderFrame | null,
  frameCount: number,
): void {
  if (fa.dlightframe !== frameCount && !fa.cachedDlight) return;
  if (!r_dynamic.value) return;
  rMarkLightmapRect(fa);
  rBuildDynamicLightmap(fa, frame, frameCount);
}

// rAddDynamicLights

/** @see WinQuake/gl_rsurf.c R_AddDynamicLights */
export function rAddDynamicLights(
  surf: MSurface,
  frame: RenderFrame | null,
): void {
  const clDlights = frame !== null ? frame.dlights : null;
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
// The style half of id's is in the world shader (materials.ts) over the
// samples rFillSurfaceLightmap lays out; the dynamic light half is here.

/**
 * Writes the surface's dynamic light into the dlight plane, scaled and bounded
 * as R_BuildLightMap does (RGB when a model has a .lit), or clears it when no
 * dynamic light is on it this frame.
 */
export function rBuildDynamicLightmap(
  surf: MSurface,
  frame: RenderFrame | null,
  frameCount: number,
): void {
  const lit = surf.dlightframe === frameCount;
  surf.cachedDlight = lit;
  const dest = lightmapShared[LM_DLIGHT];
  if (dest === null) return;

  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;
  const channels = lightmapBytes === 4 ? 3 : 1;
  if (lit) {
    blocklights.fill(0, 0, smax * tmax * channels);
    rAddDynamicLights(surf, frame);
    dlightWriteFrame = frameCount;
  }

  const overbright = gl_overbright.value !== 0;
  let di = surf.lightmaptexturenum * BLOCK_BYTES +
    (surf.lightT * BLOCK_WIDTH + surf.lightS) * 4;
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
export function rStyleCount(surf: MSurface): number {
  let count = 0;
  while (count < MAXLIGHTMAPS && surf.styles[count] !== 255) count++;
  return count;
}

/**
 * Writes the surface's samples into the style planes of its block, in the
 * layouts materials.ts documents (Ironwail r_brush.c
 * GL_FillSurfaceLightmap). A surface without samples stays dark. A map with
 * RGB samples adds a surface's mono samples to all three channels, as
 * QuakeSpasm's R_BuildLightMap does. A stain darkens them (rStain); a map
 * with only mono planes (r_stains was 0 as it loaded) takes the stain's mean,
 * where FTE's lightmaps have colour unless r_dynamic is 0 too.
 */
function rFillSurfaceLightmap(surf: MSurface): void {
  const samples = surf.samples;
  if (samples == null) return;
  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;
  const size = smax * tmax;
  const offset = surf.sampleOffset || 0;
  const styles = rStyleCount(surf);

  const first = surf.lightmaptexturenum * BLOCK_BYTES +
    (surf.lightT * BLOCK_WIDTH + surf.lightS) * 4;
  const stain = surf.stained ? surf.stain : null;
  for (let i = 0; i < size; i++) {
    const d = first +
      (((i / smax) | 0) * BLOCK_WIDTH + i % smax) * 4;
    for (let m = 0; m < styles; m++) {
      const sample = offset + m * size + i;
      if (lightmapBytes === 1) {
        lightmapShared[0]![d + m] = stain === null ? samples[sample] : rStain(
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
        if (styles <= 2) lightmapShared[m]![d + c] = value;
        else lightmapShared[c]![d + m] = value;
      }
    }
  }
}

// by block: the style planes' rectangle that a stain changed
export const stainRects: GLRect[] = [];
/** The blocks stainRects holds a rectangle for, in the order they changed. */
export const stainBlocks: number[] = [];

/**
 * Rewrites the surfaces whose stains changed in the style planes (the dlight
 * plane takes its stain as it is built), and grows stainRects over them. The
 * backend's rUpdateStains uploads those rectangles and empties them.
 */
export function rFillStains(): void {
  const changed = stainChangedSurfaces;
  if (changed.length === 0) return;
  for (let n = 0; n < changed.length; n++) {
    const surf = changed[n];
    surf.stainChanged = false;
    rFillSurfaceLightmap(surf);
    const i = surf.lightmaptexturenum;
    let rect = stainRects[i];
    if (rect === undefined) {
      rect = stainRects[i] = { l: BLOCK_WIDTH, t: BLOCK_HEIGHT, w: 0, h: 0 };
    }
    if (rect.h === 0) stainBlocks.push(i);
    rGrowRect(rect, surf);
  }
  changed.length = 0;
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
    if (texnum === lightmapState.count) {
      lightmapState.count++;
      glGrowLightmaps(lightmapState.count);
      // QuakeSpasm callocs each new block; blocks here are reused
      // across maps, so clear the old map's state instead. (Its texels are
      // glBuildLightmaps' new buffers.)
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

  sysError("AllocBlock: full");
}

// glCreateSurfaceLightmap

/** @see WinQuake/gl_rsurf.c GL_CreateSurfaceLightmap */
export function glCreateSurfaceLightmap(surf: MSurface): void {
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
  surf.lightS = outX.value;
  surf.lightT = outY.value;
  // rFillSurfaceLightmap writes it once every block is allocated
  surf.cachedDlight = false;
}

// A block's planes (materials.ts): the style planes 0 to 2, of which a map
// has lightmapPlanes, and the dynamic lights'.
export const LM_DLIGHT = 3;
export const BLOCK_BYTES = BLOCK_WIDTH * BLOCK_HEIGHT * 4;
export let lightmapPlanes = 1;
// by plane: the data every block texture and array views, one RGBA block a
// layer; null for a plane the map doesn't have
export const lightmapShared: (Uint8Array | null)[] = [null, null, null, null];

/**
 * glBuildLightmaps: luminance, or RGBA for a map with .lit coloured lighting.
 */
export function rSetLightmapFormat(litfile: boolean): void {
  if (litfile) {
    lightmapState.format = GL_RGBA;
    lightmapBytes = 4;
    if (blocklights.length < BLOCK_WIDTH * BLOCK_HEIGHT * 3) {
      blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT * 3);
    }
  } else {
    lightmapState.format = GL_LUMINANCE;
    lightmapBytes = 1;
  }
}

/**
 * glBuildLightmaps, once glCreateSurfaceLightmap has placed every surface:
 * the planes the map needs, their data and the surfaces' samples. The
 * backend's rBuildLightmapPlanes then makes the block textures over it.
 */
export function rFillLightmapPlanes(
  clRef: RenderWorld,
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
  const count = lightmapState.count;
  for (let p = 0; p < lightmapShared.length; p++) {
    if (count > 0 && (p < lightmapPlanes || p === LM_DLIGHT)) {
      lightmapShared[p] = new Uint8Array(BLOCK_BYTES * count);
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
  }
}

/**
 * glBuildLightmaps: forgets the last map's blocks and their bytes (the
 * backend's rDisposeLightmapAtlas disposes their textures).
 */
export function rResetLightmapBlocks(): void {
  for (let p = 0; p < lightmapShared.length; p++) lightmapShared[p] = null;
  stainRects.length = 0;
  dlightWriteFrame = -1;

  // clear allocation (QuakeSpasm: blocks are added again by AllocBlock)
  lastLightmapAllocated = 0;
  lightmapState.count = 0;
}
