/**
 * BSPX lightmap scale lumps for `Mod_LoadFaces`: `DECOUPLED_LM`, else
 * `LMSHIFT` and `LMOFFSET` with the worldspawn `lightmap_scale` default, and
 * `LMSTYLE16` or `LMSTYLE`.
 *
 * Origin: Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import type { CvarDesc } from "../../platform/vid_state.ts";
import { Con_Warning } from "../common/common.ts";
import { ComParser } from "../common/parse.ts";
import { type BspLoadContext, findBspxLump } from "./bsp_bspx.ts";
import { MAXLIGHTMAPS } from "./bspfile.ts";
import { MAX_LIGHTMAP_SAMPLES, type msurface_t } from "./mod_types.ts";

/**
 * Non-zero loads a map without its BSPX lightmap scale lumps and its
 * `lightmap_scale`.
 *
 * @see Quakespasm-Spiked Quake/gl_model.c mod_ignorelmscale
 */
export const mod_ignorelmscale: CvarDesc = {
  name: "mod_ignorelmscale",
  string: "0",
  value: 0,
};

/** log2 of the 16 texels a lightmap sample covers in a vanilla map. */
const VANILLA_LMSHIFT = 4;

// struct decoupled_lm_info_s: u16 lmsize[2], u32 lmoffset, float lmvecs[2][4]
const SIZEOF_DECOUPLED_LM = 40;

/** What a map says about its faces' lightmaps, when it is not vanilla's. */
export interface FaceLightmaps {
  readonly defaultShift: number;
  /** One `LMSHIFT` byte a face. */
  readonly shifts: Uint8Array | null;
  /** File offsets of the `LMOFFSET`, `DECOUPLED_LM` and styles lumps. */
  readonly offsets: number | null;
  readonly decoupled: number | null;
  readonly styles: number | null;
  /** Bytes a style: 2 for `LMSTYLE16`, 1 for `LMSTYLE`. */
  readonly styleSize: number;
  readonly stylesPerFace: number;
}

/**
 * The value of a worldspawn key, with or without a leading underscore.
 *
 * @see Quakespasm-Spiked Quake/gl_model.c Mod_ParseWorldspawnKey
 */
export function worldspawnKey(
  entities: string | null,
  wanted: string,
): string | null {
  if (entities === null) return null;
  const parser = new ComParser(entities);
  if (!parser.next() || parser.token !== "{") return null;
  // (String: tsc narrows the getter to the "{" above)
  while (parser.next() && String(parser.token) !== "}") {
    const key = parser.token.startsWith("_") ?
      parser.token.slice(1) :
      parser.token;
    if (!parser.next()) break;
    if (key === wanted) return parser.token;
  }
  return null;
}

/** The map's `lightmap_scale` (texels a sample) as a shift. */
function R_WorldspawnShift(entities: string | null): number {
  const value = worldspawnKey(entities, "lightmap_scale");
  if (value === null || value === "") return VANILLA_LMSHIFT;
  const scale = /^\s*[+-]?\d+$/.test(value) ? parseInt(value, 10) : -1;
  if (scale < 0) {
    Con_Warning(
      "Incorrect value for lightmap_scale field - %s - should be " +
        "texels-per-luxel (and power-of-two), use 16 (or omit) to match " +
        "vanilla quake.\n",
      value,
    );
    return VANILLA_LMSHIFT;
  }
  // an explicit 0 silently means the default
  if (scale === 0) return VANILLA_LMSHIFT;
  // C counts the halvings; the cap keeps 1 << shift a positive int
  return Math.min(Math.floor(Math.log2(scale)), 15);
}

/**
 * Finds the lumps that change how a map's faces are lit, or `null` for none (a
 * vanilla map, or `mod_ignorelmscale`). Lumps of the wrong size are ignored.
 *
 * @see Quakespasm-Spiked Quake/gl_model.c Mod_LoadFaces
 */
export function parseFaceLightmaps(
  ctx: BspLoadContext,
  numfaces: number,
): FaceLightmaps | null {
  if (mod_ignorelmscale.value !== 0 || numfaces === 0) return null;

  let defaultShift = VANILLA_LMSHIFT;
  let shifts: Uint8Array | null = null;
  let offsets: number | null = null;
  let decoupled: number | null = null;

  const dlm = findBspxLump(ctx, "DECOUPLED_LM");
  if (dlm !== null && dlm.filelen === numfaces * SIZEOF_DECOUPLED_LM) {
    decoupled = dlm.fileofs;
  } else {
    const shift = findBspxLump(ctx, "LMSHIFT");
    if (shift !== null && shift.filelen === numfaces) {
      shifts = ctx.bytes.subarray(shift.fileofs, shift.fileofs + numfaces);
    }
    const offset = findBspxLump(ctx, "LMOFFSET");
    if (offset !== null && offset.filelen === numfaces * 4) {
      offsets = offset.fileofs;
    }
    defaultShift = R_WorldspawnShift(ctx.mod.entities);
  }

  let styles: number | null = null;
  let styleSize = 2;
  let stylesPerFace = 0;
  for (const [name, size] of [["LMSTYLE16", 2], ["LMSTYLE", 1]] as const) {
    const lump = findBspxLump(ctx, name);
    if (
      lump !== null && lump.filelen > 0 &&
      lump.filelen % (size * numfaces) === 0
    ) {
      styles = lump.fileofs;
      styleSize = size;
      stylesPerFace = lump.filelen / (size * numfaces);
      break;
    }
  }

  if (
    defaultShift === VANILLA_LMSHIFT && shifts === null && offsets === null &&
    decoupled === null && styles === null
  ) {
    return null;
  }
  return {
    defaultShift,
    shifts,
    offsets,
    decoupled,
    styles,
    styleSize,
    stylesPerFace,
  };
}

/**
 * Applies the lumps to one face, before `calcSurfaceExtents`: its sample size,
 * styles and, with `DECOUPLED_LM`, its own lightmap vectors and size. Returns
 * the face's light offset (`lightofs` unless a lump replaces it).
 */
export function applyFaceLightmaps(
  ctx: BspLoadContext,
  lumps: FaceLightmaps,
  surfnum: number,
  s: msurface_t,
  lightofs: number,
): number {
  const view = ctx.view;
  s.lmshift = lumps.shifts !== null ?
    lumps.shifts[surfnum] :
    lumps.defaultShift;
  // Deliberate deviation: the C shifts by whatever the byte says
  if (s.lmshift > 15) s.lmshift = 15;

  if (lumps.styles !== null) {
    // Deliberate deviation: Quakespasm-Spiked mixes up to 16 styles a face;
    // the world shader mixes four, so the rest are dropped. Their samples
    // follow the first four's, which stay where they were.
    const first = lumps.styles +
      surfnum * lumps.stylesPerFace * lumps.styleSize;
    for (let i = 0; i < MAXLIGHTMAPS; i++) {
      let style = 255;
      if (i < lumps.stylesPerFace) {
        if (lumps.styleSize === 1) {
          style = view.getUint8(first + i);
        } else {
          style = view.getUint16(first + i * 2, true);
          // 0xffff ends the list; no light style reaches 254
          if (style === 0xffff) style = 255;
          else if (style > 254) style = 254;
        }
      }
      s.styles[i] = style;
    }
  }

  if (lumps.decoupled === null) {
    return lumps.offsets !== null ?
      view.getInt32(lumps.offsets + surfnum * 4, true) :
      lightofs;
  }

  // Quakespasm-Spiked's lmvecs map a point to samples; ours map it to
  // lightmap texels, 16 a sample, so the vectors are scaled to match.
  const o = lumps.decoupled + surfnum * SIZEOF_DECOUPLED_LM;
  const vecs = [new Float32Array(4), new Float32Array(4)];
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 4; j++) {
      vecs[i][j] = view.getFloat32(o + 8 + (i * 4 + j) * 4, true) * 16;
    }
  }
  s.lmvecs = vecs;
  s.lmshift = VANILLA_LMSHIFT;
  let samplesS = view.getUint16(o, true);
  let samplesT = view.getUint16(o + 2, true);
  const offset = view.getInt32(o + 4, true);
  const bad = samplesS < 1 || samplesT < 1 ||
    samplesS > MAX_LIGHTMAP_SAMPLES || samplesT > MAX_LIGHTMAP_SAMPLES;
  if (bad) {
    samplesS = samplesT = 1;
  }
  s.texturemins[0] = s.texturemins[1] = 0;
  s.extents[0] = (samplesS - 1) << VANILLA_LMSHIFT;
  s.extents[1] = (samplesT - 1) << VANILLA_LMSHIFT;
  return bad ? -1 : offset;
}

/** Whether the face's samples, all its styles', lie inside the light data. */
export function faceSamplesFit(
  s: msurface_t,
  lightofs: number,
  numsamples: number,
): boolean {
  let styles = 0;
  while (styles < MAXLIGHTMAPS && s.styles[styles] !== 255) styles++;
  const size = ((s.extents[0] >> s.lmshift) + 1) *
    ((s.extents[1] >> s.lmshift) + 1);
  return lightofs >= 0 && lightofs + styles * size <= numsamples;
}
