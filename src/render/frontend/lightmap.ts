// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_brush.c; Ironwail Quake/r_brush.c; FTEQW engine/client/r_surf.c
// The lightmap blocks' Quake side:
// allocBlock and glCreateSurfaceLightmap place each surface,
// rFillLightmapPlanes writes the samples into the planes' bytes (Ironwail
// GL_FillSurfaceLightmap), rUpdateSurfaceLightmap writes the dynamic lights
// (R_AddDynamicLights, R_BuildLightMap; with r_dlightpixel the mask of the
// lights that may reach the surface, which the shader adds per pixel) and marks
// the changed rectangle, and
// the stains darken both (FTEQW Surf_StoreLightmap_RGB). The backend drops
// the style planes' bytes once the card has them (rStylePlaneSource), and
// rEnsureStylePlanes fills them again from the models' light data. gl_overbright:
// QuakeSpasm Quake/r_brush.c R_BuildLightMap. No three.js: the backend
// (render/lightmap.ts) makes the textures over these bytes and uploads the
// changed rectangles.

import { sysError } from "../../platform/sys.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import { MAX_DLIGHTS, MAX_MODELS } from "../../sim/limits.ts";
import { MAXLIGHTMAPS } from "../../sim/model/bspfile.ts";
import {
  DLIGHT_WORDS,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  type SurfaceTable,
} from "../../sim/model/types_brush.ts";
import { type Model } from "../../sim/model/types.ts";
import { r_stains, stainChangedSurfaces, stainMaps } from "../../fx/stain.ts";
import {
  BLOCK_BYTES,
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  type LightmapChanges,
  LM_DLIGHT,
  MAX_SANITY_LIGHTMAPS,
  type StylePlaneSource,
  type ViewRecord,
} from "../../platform/ports/scene_port.ts";
import { r_dynamic, r_litwater } from "./refdef.ts";
import { gl_overbright, r_fullbright } from "../shared/cvars.ts";
import { lightmapChangeClear } from "../shared/tables.ts";

// Constants

// Deliberate deviation, from QuakeSpasm r_brush.c: GLQuake had a fixed 64
// blocks and Sys_Error'd "AllocBlock: full" past them, which maps with many
// large surfaces hit now that extents go to 2000 (types.ts). allocBlock
// adds blocks on demand up to MAX_SANITY_LIGHTMAPS. MAX_LIGHTMAPS is id's
// count, which limits nothing here.
export const MAX_LIGHTMAPS = 64;

const GL_LUMINANCE = 0x1909;
const GL_RGBA = 0x1908;

/**
 * The blocks in use and their format: gl_rsurf.c's lightmap_count and
 * gl_lightmap_format (were rState.lightmapCount and glLightmapFormat).
 */
export const lightmapState: {
  count: number;
  format: number;
  /**
   * Whether the map was built with r_dlightpixel on: the dlight plane holds a
   * mask of lights (the shader adds them per pixel) and not their light, and
   * the world's materials were made to read it so. Set by buildLightmaps; the
   * cvar changing makes the front-end build the map again.
   */
  pixel: boolean;
  /**
   * With pixel: a light slot's place in the list the shader reads
   * (dlightsFill packs the live lights), or -1 for a light not listed
   */
  dlightIndex: Int8Array;
} = {
  count: 0,
  format: GL_LUMINANCE,
  pixel: false,
  dlightIndex: new Int8Array(0), // dlightsFill makes it
};

// 1 (GL_LUMINANCE), or 4 (GL_RGBA) when a model has .lit coloured lighting
/** @see WinQuake/gl_rsurf.c lightmap_bytes */
export let lightmapBytes = 1;

// rFrameCount of the last frame that wrote a dynamic light into the dlight
// planes: the shader samples them only in that frame (view.dynamicLightmaps)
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
// are summed here. buildLightmaps makes
// it three times bigger (r, g, b a luxel) the first time a map has a .lit.
let blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT);

// Cached buffers for rAddDynamicLights (Golden Rule #4)
const _dlightImpact = new Float32Array(3);
const _dlightLocal = new Float32Array(2);

// The pages' changes (Scene.tables.lightmaps): by page, the rectangle that
// changed, l, t, w and h (w and h 0 for none), and the planes to upload, a bit
// a plane. They replace gl_rsurf.c's lightmap_modified and
// lightmap_rectchange, and the stains' own rectangles. The backend sizes them
// at map load (rFillLightmapPlanes takes them), uploads what they mark, and
// empties each page with lightmapChangeClear.
let _changes: LightmapChanges = {
  rows: new Uint8Array(0),
  dirty: new Uint8Array(0),
};

// QuakeSpasm: AllocBlock only fills the newest block, so one column-height
// array is enough (allocated[column] = height used so far).
const allocated = new Int32Array(BLOCK_WIDTH);
/** @see QuakeSpasm Quake/r_brush.c last_lightmap_allocated */
let lastLightmapAllocated = 0;

/**
 * Marks planes (a bit a plane) of the surface's page changed, and the rows the
 * surface's luxels are in.
 * @see WinQuake/gl_rsurf.c R_RenderDynamicLightmaps lightmap_modified, theRect
 */
function rMarkLightmapRows(
  surfaces: SurfaceTable,
  surf: number,
  planes: number,
): void {
  const page = surfaces.lightmaptexturenum[surf];
  _changes.dirty[page] |= planes;
  const t = page * BLOCK_HEIGHT + surfaces.lightT[surf];
  const tmax = (surfaces.extents[surf * 2 + 1] >> surfaces.lmshift[surf]) + 1;
  _changes.rows.fill(1, t, t + tmax);
}

/**
 * A liquid face with a lightmap: SURF_DRAWTURB without SURF_DRAWTILED
 * (bsp_geometry.ts loadFaces, from QuakeSpasm/Ironwail)
 */
export function rIsLitTurb(flags: number): boolean {
  return (flags & (SURF_DRAWTURB | SURF_DRAWTILED)) === SURF_DRAWTURB;
}

/** QuakeSpasm/Ironwail R_DrawBrushModels_Water's choice of program */
export function rLitWaterActive(worldmodel: Model | null | undefined): boolean {
  return worldmodel !== null && worldmodel !== undefined &&
    worldmodel.haslitwater === true && r_litwater.value !== 0;
}

/**
 * The second half of R_RenderDynamicLightmaps: rewrites the surface's part of
 * the dlight plane when a dynamic light is on it or has just left. A changed
 * lightstyle needs nothing: the shader reads the styles' values (id compares
 * them with its cached_light and rebuilds the surface).
 * @see WinQuake/gl_rsurf.c R_RenderDynamicLightmaps
 */
export function rUpdateSurfaceLightmap(
  model: Model,
  surf: number,
  frame: RenderFrame | null,
  frameCount: number,
): void {
  const surfaces = model.surfaces!;
  if (
    surfaces.dlightframe[surf] !== frameCount &&
    surfaces.cachedDlight[surf] === 0
  ) return;
  if (!r_dynamic.value) return;
  if (lightmapState.pixel) {
    // the plane is uploaded only when the mask changed
    if (rBuildDynamicMask(model, surf, frameCount)) {
      rMarkLightmapRows(surfaces, surf, 1 << LM_DLIGHT);
    }
    return;
  }
  rMarkLightmapRows(surfaces, surf, 1 << LM_DLIGHT);
  rBuildDynamicLightmap(model, surf, frame, frameCount);
}

// rAddDynamicLights

/** @see WinQuake/gl_rsurf.c R_AddDynamicLights */
export function rAddDynamicLights(
  model: Model,
  surf: number,
  frame: RenderFrame | null,
): void {
  const clDlights = frame !== null ? frame.dlights : null;
  if (!clDlights) return;

  const surfaces = model.surfaces!; // and the rest, as it has the surface
  const shift = surfaces.lmshift[surf];
  const smax = (surfaces.extents[surf * 2] >> shift) + 1;
  const tmax = (surfaces.extents[surf * 2 + 1] >> shift) + 1;
  const plane = surfaces.plane[surf];
  const n = model.planes!.normal, planeDist = model.planes!.dist[plane];
  const decoupled = surfaces.lmvecs !== null;
  const lmvecs = surfaces.lmvecs ?? model.texinfo!.vecs;
  const u = (decoupled ? surf : surfaces.texinfo[surf]) * 8, v = u + 4;

  for (let lnum = 0; lnum < MAX_DLIGHTS; lnum++) {
    const bits = surfaces.dlightbits[surf * DLIGHT_WORDS + (lnum >> 5)];
    if ((bits & (1 << (lnum & 31))) === 0) {
      continue; // not lit by this light
    }

    const dl = clDlights[lnum];
    let rad = dl.radius;
    let dist = dl.origin[0] * n[plane * 3] + dl.origin[1] * n[plane * 3 + 1] +
      dl.origin[2] * n[plane * 3 + 2] - planeDist;
    rad -= Math.abs(dist);
    let minlight = dl.minlight;
    if (rad < minlight) {
      continue;
    }
    minlight = rad - minlight;

    // Use cached buffers to avoid per-call allocations (Golden Rule #4)
    const impact = _dlightImpact;
    for (let i = 0; i < 3; i++) {
      impact[i] = dl.origin[i] - n[plane * 3 + i] * dist;
    }

    const local = _dlightLocal;
    local[0] = impact[0] * lmvecs[u] + impact[1] * lmvecs[u + 1] +
      impact[2] * lmvecs[u + 2] + lmvecs[u + 3];
    local[1] = impact[0] * lmvecs[v] + impact[1] * lmvecs[v + 1] +
      impact[2] * lmvecs[v + 2] + lmvecs[v + 3];

    local[0] -= surfaces.texturemins[surf * 2];
    local[1] -= surfaces.texturemins[surf * 2 + 1];

    // texels a sample, and world units a texel. QSS measures every face
    // without DECOUPLED_LM in texture texels (mod_lightscale_broken, as
    // vanilla), but takes a sample for 16 of them even when LMSHIFT says
    // otherwise; this measures the texels the face has.
    const step = 1 << shift;
    let sunits = 1;
    let tunits = 1;
    if (decoupled) {
      sunits = 1 / Math.hypot(lmvecs[u], lmvecs[u + 1], lmvecs[u + 2]);
      tunits = 1 / Math.hypot(lmvecs[v], lmvecs[v + 1], lmvecs[v + 2]);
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
 * r_dlightpixel: writes which dynamic lights may reach the surface into its
 * part of the dlight plane (rMarkLights' bits, the PVS filter's too, as a
 * 32-bit mask a luxel, by the lights' places in the shader's list: light n and
 * n + 32 of that list share bit n, so with more than 32 lights one is kept out
 * of a surface only when neither of the pair is), or clears it when no dynamic
 * light is on it this frame. The light itself is the shader's, per pixel
 * (materials.ts, from Ironwail's clustered lights). Returns whether the plane
 * changed, which is when it needs uploading.
 *
 * Deviation: R_BuildLightMap stained the dynamic light on a stained surface;
 * the light is not in the lightmap now, so only the style light is stained.
 * @see WinQuake/gl_rsurf.c R_BuildLightMap
 */
export function rBuildDynamicMask(
  model: Model,
  surf: number,
  frameCount: number,
): boolean {
  const surfaces = model.surfaces!;
  const lit = surfaces.dlightframe[surf] === frameCount;
  surfaces.cachedDlight[surf] = lit ? 1 : 0;
  const dest = lightmapShared[LM_DLIGHT];
  if (dest === null) return false;

  const shift = surfaces.lmshift[surf];
  const smax = (surfaces.extents[surf * 2] >> shift) + 1;
  const tmax = (surfaces.extents[surf * 2 + 1] >> shift) + 1;
  let mask = 0;
  if (lit) {
    dlightWriteFrame = frameCount;
    const index = lightmapState.dlightIndex;
    for (let w = 0; w < DLIGHT_WORDS; w++) {
      let bits = surfaces.dlightbits[surf * DLIGHT_WORDS + w];
      while (bits !== 0) {
        const lowest = bits & -bits;
        bits ^= lowest;
        const slot = (w << 5) + 31 - Math.clz32(lowest);
        const at = slot < index.length ? index[slot] : -1;
        if (at >= 0) mask |= 1 << (at & 31);
      }
    }
  }
  const b0 = mask & 255,
    b1 = (mask >>> 8) & 255,
    b2 = (mask >>> 16) & 255,
    b3 = mask >>> 24;

  let di = surfaces.lightmaptexturenum[surf] * BLOCK_BYTES +
    (surfaces.lightT[surf] * BLOCK_WIDTH + surfaces.lightS[surf]) * 4;
  // every luxel of the surface holds the same four bytes: the first says
  if (
    dest[di] === b0 && dest[di + 1] === b1 && dest[di + 2] === b2 &&
    dest[di + 3] === b3
  ) return false;
  for (let t = 0; t < tmax; t++, di += (BLOCK_WIDTH - smax) * 4) {
    for (let s = 0; s < smax; s++, di += 4) {
      dest[di] = b0;
      dest[di + 1] = b1;
      dest[di + 2] = b2;
      dest[di + 3] = b3;
    }
  }
  return true;
}

/**
 * Writes the surface's dynamic light into the dlight plane, scaled and bounded
 * as R_BuildLightMap does (RGB when a model has a .lit), or clears it when no
 * dynamic light is on it this frame.
 */
export function rBuildDynamicLightmap(
  model: Model,
  surf: number,
  frame: RenderFrame | null,
  frameCount: number,
): void {
  const surfaces = model.surfaces!;
  const lit = surfaces.dlightframe[surf] === frameCount;
  surfaces.cachedDlight[surf] = lit ? 1 : 0;
  const dest = lightmapShared[LM_DLIGHT];
  if (dest === null) return;

  const shift = surfaces.lmshift[surf];
  const smax = (surfaces.extents[surf * 2] >> shift) + 1;
  const tmax = (surfaces.extents[surf * 2 + 1] >> shift) + 1;
  const channels = lightmapBytes === 4 ? 3 : 1;
  if (lit) {
    blocklights.fill(0, 0, smax * tmax * channels);
    rAddDynamicLights(model, surf, frame);
    dlightWriteFrame = frameCount;
  }

  const overbright = gl_overbright.value !== 0;
  let di = surfaces.lightmaptexturenum[surf] * BLOCK_BYTES +
    (surfaces.lightT[surf] * BLOCK_WIDTH + surfaces.lightS[surf]) * 4;
  const stain = rSurfaceStain(surfaces, surf);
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
      if (stain !== null) {
        const i = (t * smax + s) * 3;
        dest[di] = rStain(dest[di], stain[i]);
        dest[di + 1] = rStain(dest[di + 1], stain[i + 1]);
        dest[di + 2] = rStain(dest[di + 2], stain[i + 2]);
      }
    }
  }
}

/** @see FTEQW engine/client/r_surf.c Surf_StoreLightmap_RGB "merge in stain" */
function rStain(light: number, stain: number): number {
  return (127 + light * stain) >> 8;
}

/** The surface's stain while it darkens anything; only the world's have one. */
function rSurfaceStain(
  surfaces: SurfaceTable,
  surf: number,
): Uint8Array | null {
  return surfaces.stained[surf] !== 0 ? stainMaps.get(surf) ?? null : null;
}

/** The surface's lightmaps: its styles up to the first 255. */
export function rStyleCount(surfaces: SurfaceTable, surf: number): number {
  const styles = surfaces.styles, first = surf * MAXLIGHTMAPS;
  let count = 0;
  while (count < MAXLIGHTMAPS && styles[first + count] !== 255) count++;
  return count;
}

/**
 * Writes the surface's samples into the style planes of its block (`planes`,
 * whose first byte is byte `origin` of the whole planes'), in the
 * layouts materials.ts documents (Ironwail r_brush.c
 * GL_FillSurfaceLightmap). A surface without samples stays dark. A map with
 * RGB samples adds a surface's mono samples to all three channels, as
 * QuakeSpasm's R_BuildLightMap does. A stain darkens them (rStain); a map
 * with only mono planes (r_stains was 0 as it loaded) takes the stain's mean,
 * where FTE's lightmaps have colour unless r_dynamic is 0 too.
 */
function rFillSurfaceLightmap(
  model: Model,
  surf: number,
  planes: readonly (Uint8Array | null)[] = lightmapShared,
  origin = 0,
): void {
  const surfaces = model.surfaces!;
  const samples = model.lightdata;
  const offset = surfaces.sampleOffset[surf];
  if (samples === null || offset < 0) return;
  const shift = surfaces.lmshift[surf];
  const smax = (surfaces.extents[surf * 2] >> shift) + 1;
  const tmax = (surfaces.extents[surf * 2 + 1] >> shift) + 1;
  const size = smax * tmax;
  const styles = rStyleCount(surfaces, surf);

  const first = surfaces.lightmaptexturenum[surf] * BLOCK_BYTES - origin +
    (surfaces.lightT[surf] * BLOCK_WIDTH + surfaces.lightS[surf]) * 4;
  const stain = rSurfaceStain(surfaces, surf);
  for (let i = 0; i < size; i++) {
    const d = first +
      (((i / smax) | 0) * BLOCK_WIDTH + i % smax) * 4;
    for (let m = 0; m < styles; m++) {
      const sample = offset + m * size + i;
      if (lightmapBytes === 1) {
        planes[0]![d + m] = stain === null ? samples[sample] : rStain(
          samples[sample],
          ((stain[i * 3] + stain[i * 3 + 1] + stain[i * 3 + 2]) / 3) | 0,
        );
        continue;
      }
      for (let c = 0; c < 3; c++) {
        let value = model.litfile === true ?
          samples[offset + (m * size + i) * 3 + c] :
          samples[sample];
        if (stain !== null) value = rStain(value, stain[i * 3 + c]);
        if (styles <= 2) planes[m]![d + c] = value;
        else planes[c]![d + m] = value;
      }
    }
  }
}

/**
 * Rewrites the surfaces whose stains changed in the style planes (the dlight
 * plane takes its stain as it is built), and marks the style planes of their
 * pages changed. The backend's rBlendLightmaps uploads them.
 */
export function rFillStains(world: Model | null): void {
  const changed = stainChangedSurfaces;
  if (changed.length === 0 || world === null) return;
  rEnsureStylePlanes(); // r_stains turned on since the backend released them
  const surfaces = world.surfaces!; // they are its
  for (let n = 0; n < changed.length; n++) {
    const surf = changed[n];
    surfaces.stainChanged[surf] = 0;
    rFillSurfaceLightmap(world, surf);
    rMarkLightmapRows(surfaces, surf, (1 << lightmapPlanes) - 1);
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
      // QuakeSpasm callocs each new block; rFillLightmapPlanes empties the
      // pages' changes once every surface is placed, and its texels are
      // buildLightmaps' new buffers.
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
export function glCreateSurfaceLightmap(
  surfaces: SurfaceTable,
  surf: number,
): void {
  // QuakeSpasm/Ironwail: SURF_DRAWTILED (sky, TEX_SPECIAL liquids); a lit
  // liquid gets a lightmap (rIsLitTurb)
  if ((surfaces.flags[surf] & (SURF_DRAWSKY | SURF_DRAWTILED)) !== 0) {
    return;
  }

  const shift = surfaces.lmshift[surf];
  const smax = (surfaces.extents[surf * 2] >> shift) + 1;
  const tmax = (surfaces.extents[surf * 2 + 1] >> shift) + 1;

  const outX = { value: 0 };
  const outY = { value: 0 };
  surfaces.lightmaptexturenum[surf] = allocBlock(smax, tmax, outX, outY);
  surfaces.lightS[surf] = outX.value;
  surfaces.lightT[surf] = outY.value;
  // rFillSurfaceLightmap writes it once every block is allocated
  surfaces.cachedDlight[surf] = 0;
}

export let lightmapPlanes = 1;
// by plane: the data every block texture and array views, one RGBA block a
// layer; null for a plane the map doesn't have, and for a style plane the
// backend has released
export const lightmapShared: (Uint8Array | null)[] = [null, null, null, null];

/**
 * buildLightmaps: luminance, or RGBA for a map with .lit coloured lighting.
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
 * buildLightmaps, once glCreateSurfaceLightmap has placed every surface:
 * the planes the map needs, their data and the surfaces' samples. The
 * backend makes the block textures over them at SceneResources.loadWorld
 * (WorldDesc `stylePlanes`, `dlightPlane`).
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
      const flags = m.surfaces.flags[i];
      if ((flags & (SURF_DRAWSKY | SURF_DRAWTILED)) !== 0) continue;
      styles = Math.max(styles, rStyleCount(m.surfaces, i));
    }
  }
  lightmapPlanes = Math.min(styles, 3);

  // each plane's data is one buffer, which its lightmap arrays share
  const count = lightmapState.count;
  lightmapShared.fill(null);
  if (count > 0) {
    lightmapShared[LM_DLIGHT] = new Uint8Array(BLOCK_BYTES * count);
  }

  // the models whose surfaces glCreateSurfaceLightmap placed
  _placedModels.length = 0;
  for (let j = 1; count > 0 && j < MAX_MODELS; j++) {
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
    if (!m) break;
    if (m.surfaces == null || (m.name && m.name.charAt(0) === "*")) continue;
    _placedModels.push(m);
  }

  rEnsureStylePlanes();
}

// the models rEnsureStylePlanes and rFillLightmapBlock take the samples from
const _placedModels: Model[] = [];

/**
 * Makes the style planes and writes every placed surface's samples into them,
 * stained as they are now, unless the planes are there already.
 */
function rEnsureStylePlanes(): void {
  const count = lightmapState.count;
  if (count === 0 || lightmapShared[0] !== null) return;
  for (let p = 0; p < lightmapPlanes; p++) {
    lightmapShared[p] = new Uint8Array(BLOCK_BYTES * count);
  }
  rFillPlacedSurfaces(lightmapShared, -1);
}

/** Writes page `page`'s surfaces (every page's for -1) into `planes`. */
function rFillPlacedSurfaces(
  planes: readonly (Uint8Array | null)[],
  page: number,
): void {
  const origin = page < 0 ? 0 : page * BLOCK_BYTES;
  for (let j = 0; j < _placedModels.length; j++) {
    const m = _placedModels[j];
    const surfaces = m.surfaces!; // rFillLightmapPlanes took only those
    for (let i = 0; i < m.numsurfaces; i++) {
      const flags = surfaces.flags[i];
      if ((flags & (SURF_DRAWSKY | SURF_DRAWTILED)) !== 0) continue;
      if (page >= 0 && surfaces.lightmaptexturenum[i] !== page) continue;
      rFillSurfaceLightmap(m, i, planes, origin);
    }
  }
}

/** The loaded map's style planes, as the backend releases and refills them. */
export const rStylePlaneSource: StylePlaneSource = {
  resident: () => lightmapShared[0] !== null,
  // stains rewrite the planes in play: keep them while there can be one
  wanted: () => r_stains.value > 0 || stainChangedSurfaces.length > 0,
  fill: () => {
    rEnsureStylePlanes();
    return lightmapShared.slice(0, lightmapPlanes) as Uint8Array[];
  },
  fillBlock: (page, blocks) => rFillPlacedSurfaces(blocks, page),
  release: () => {
    lightmapShared.fill(null, 0, LM_DLIGHT);
  },
};

/**
 * buildLightmaps, once SceneResources.loadWorld has sized the scene's
 * lightmap changes for the pages: the table the front-end marks from now on,
 * with every page clean (the backend made its textures from the planes).
 */
export function rLightmapChangesLoad(changes: LightmapChanges): void {
  _changes = changes;
  for (let i = 0; i < lightmapState.count; i++) lightmapChangeClear(changes, i);
}

/**
 * buildLightmaps: forgets the last map's blocks and their bytes
 * (SceneResources.clearWorld has disposed their textures).
 */
export function rResetLightmapBlocks(): void {
  for (let p = 0; p < lightmapShared.length; p++) lightmapShared[p] = null;
  _placedModels.length = 0;
  dlightWriteFrame = -1;

  // clear allocation (QuakeSpasm: blocks are added again by AllocBlock)
  lastLightmapAllocated = 0;
  lightmapState.count = 0;
}

/**
 * What the world's shader reads of the lightmaps this view: the light that
 * stands in for them, and whether a dynamic light is in them. At a map's load
 * too, for the batches' first materials.
 */
export function lightmapViewFill(
  view: ViewRecord,
  worldmodel: Model | null,
  frameCount: number,
): void {
  // C code: r_fullbright.value || !cl.worldmodel->lightdata. This checks the
  // world's lightdata, not a surface's samples: a surface without samples in a
  // lit world is dark, not fullbright.
  const full = r_fullbright.value !== 0 ||
    (worldmodel !== null && worldmodel.lightdata == null);
  const overbright = gl_overbright.value !== 0;
  view.fullLight = full ?
    rLightmapByte(rFullLight(overbright), overbright) / 255 :
    0;
  view.dynamicLightmaps = dlightWriteFrame === frameCount;
  view.dlightPixel = lightmapState.pixel;
}
