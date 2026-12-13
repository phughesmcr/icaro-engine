// Origin: Icaro; FTEQW engine/client/pr_csqc.c
/**
 * The scene's polygons: what a client program's 3D `R_BeginPolygon` calls add
 * between `clearscene` and `renderscene`, and what the renderer draws with the
 * view (src/render/scene_poly_draw.ts). Vertices are kept as triangles in
 * buffers allocated once, in runs that share one picture, blend mode and
 * culling; the renderer makes one draw a run. Nothing is allocated per frame.
 *
 * FTE keeps them in a dynamic scene list. This holds SCENE_POLY_MAX_VERTS
 * vertices; the rest of a frame's are dropped with one warning.
 * @module
 */
import type { D2DImage } from "../../platform/ports/render_port.ts";

/** The most vertices a frame holds (a triangle takes three) */
export const SCENE_POLY_MAX_VERTS = 16384;

/** The most runs a frame holds */
export const SCENE_POLY_MAX_RUNS = 64;

/** Int32s a run takes in ScenePolyList.runs */
export const SCENE_POLY_RUN_INTS = 5;
/** The picture's page (D2DTexture.id), or -1 for a flat colour */
export const SPR_PAGE = 0;
/** A D2D_BLEND_* mode */
export const SPR_BLEND = 1;
/** 1 draws both faces */
export const SPR_TWOSIDED = 2;
/** The first vertex, and how many */
export const SPR_START = 3;
export const SPR_COUNT = 4;

/** What the renderer reads; the arrays are filled up to verts and runCount */
export interface ScenePolyList {
  /** x, y, z of a vertex, in world units */
  readonly pos: Float32Array;
  /** u, v of a vertex, in 0..1 of its page */
  readonly uv: Float32Array;
  /** r, g, b, a of a vertex, bytes */
  readonly color: Uint8Array;
  readonly runs: Int32Array;
  verts: number;
  runCount: number;
  /** Raised each time the list changes */
  serial: number;
}

/** The frame's list. Read by the renderer; written only by this module. */
export const scenePolyList: ScenePolyList = {
  pos: new Float32Array(SCENE_POLY_MAX_VERTS * 3),
  uv: new Float32Array(SCENE_POLY_MAX_VERTS * 2),
  color: new Uint8Array(SCENE_POLY_MAX_VERTS * 4),
  runs: new Int32Array(SCENE_POLY_MAX_RUNS * SCENE_POLY_RUN_INTS),
  verts: 0,
  runCount: 0,
  serial: 0,
};

let _warned = false;

/** Forgets the scene's polygons (`clearscene`, and the end of a frame) */
export function scenePolyClear(): void {
  if (scenePolyList.verts === 0) return;
  scenePolyList.verts = 0;
  scenePolyList.runCount = 0;
  scenePolyList.serial++;
}

function warnFull(): void {
  if (_warned) return;
  _warned = true;
  console.warn("scene polygons full: dropping vertices");
}

/**
 * Adds a polygon as a triangle fan. verts holds x, y, z, s, t for each of n
 * vertices (s and t in fractions of the picture, held to 0..1), colors a
 * 0xAABBGGRR each.
 * @returns false when the list could not hold all of it
 */
export function scenePolyAddFan(
  image: D2DImage | null,
  verts: Float32Array,
  colors: Uint32Array,
  n: number,
  blend: number,
  twoSided: boolean,
): boolean {
  if (n < 3) return true;
  const list = scenePolyList;
  const need = (n - 2) * 3;
  if (list.verts + need > SCENE_POLY_MAX_VERTS) {
    warnFull();
    return false;
  }

  const page = image === null ? -1 : image.tex.id;
  const two = twoSided ? 1 : 0;
  const last = (list.runCount - 1) * SCENE_POLY_RUN_INTS;
  if (
    list.runCount === 0 || list.runs[last + SPR_PAGE] !== page ||
    list.runs[last + SPR_BLEND] !== blend ||
    list.runs[last + SPR_TWOSIDED] !== two
  ) {
    if (list.runCount >= SCENE_POLY_MAX_RUNS) {
      warnFull();
      return false;
    }
    const o = list.runCount * SCENE_POLY_RUN_INTS;
    list.runs[o + SPR_PAGE] = page;
    list.runs[o + SPR_BLEND] = blend;
    list.runs[o + SPR_TWOSIDED] = two;
    list.runs[o + SPR_START] = list.verts;
    list.runs[o + SPR_COUNT] = 0;
    list.runCount++;
  }

  let u0 = 0;
  let v0 = 0;
  let du = 0;
  let dv = 0;
  if (image !== null) {
    u0 = image.x / image.tex.width;
    v0 = image.y / image.tex.height;
    du = image.width / image.tex.width;
    dv = image.height / image.tex.height;
  }

  let at = list.verts;
  for (let i = 1; i + 1 < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = k === 0 ? 0 : i + k - 1;
      const s = verts[v * 5 + 3];
      const t = verts[v * 5 + 4];
      list.pos[at * 3] = verts[v * 5];
      list.pos[at * 3 + 1] = verts[v * 5 + 1];
      list.pos[at * 3 + 2] = verts[v * 5 + 2];
      list.uv[at * 2] = u0 + (s > 0 ? (s < 1 ? s : 1) : 0) * du;
      list.uv[at * 2 + 1] = v0 + (t > 0 ? (t < 1 ? t : 1) : 0) * dv;
      const c = colors[v];
      list.color[at * 4] = c & 255;
      list.color[at * 4 + 1] = (c >>> 8) & 255;
      list.color[at * 4 + 2] = (c >>> 16) & 255;
      list.color[at * 4 + 3] = c >>> 24;
      at++;
    }
  }
  list.runs[(list.runCount - 1) * SCENE_POLY_RUN_INTS + SPR_COUNT] += need;
  list.verts = at;
  list.serial++;
  return true;
}
