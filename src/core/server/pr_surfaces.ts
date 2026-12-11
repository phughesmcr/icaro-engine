// Origin: Quakespasm-Spiked Quake/pr_ext.c
/**
 * DP_QC_GETSURFACE: QuakeC's queries of a brush entity's faces. A surface
 * number counts from 0 within the entity's own model.
 *
 * @module
 */

import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import {
  prGlobalEdict,
  prGlobalFloat,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
} from "../progs/progs.ts";
import {
  mod_brush,
  type Model,
  type MSurface,
  SURF_PLANEBACK,
} from "../model/mod_types.ts";
import { serverContext } from "../host/server_context.ts";

// the entity's model, when it is a brush model
function prBrushModel(): Model | null {
  const modelindex = Math.trunc(prGlobalEdict(OFS_PARM0).v.modelindex);
  const model = serverContext.sv?.models[modelindex] ?? null;
  return model !== null && model.type === mod_brush ? model : null;
}

// the surface the second parameter numbers in that model, or null
function prSurface(model: Model | null): MSurface | null {
  const index = Math.trunc(prGlobalFloat(OFS_PARM1));
  if (model === null || index < 0 || index >= model.nummodelsurfaces) {
    return null;
  }
  return model.surfaces![model.firstmodelsurface + index];
}

// the position of a surface's vertex n (a view, not a copy)
function prSurfaceVertex(
  model: Model,
  surf: MSurface,
  n: number,
): Float32Array {
  const edge = model.surfedges![surf.firstedge + n];
  const vertex = edge >= 0 ? model.edges![edge].v[0] : model.edges![-edge].v[1];
  return model.vertexes![vertex].position;
}

function prReturnVector(x: number, y: number, z: number): void {
  prSetGlobalFloat(OFS_RETURN, x);
  prSetGlobalFloat(OFS_RETURN + 1, y);
  prSetGlobalFloat(OFS_RETURN + 2, z);
}

/**
 * float(entity e, float s) getsurfacenumpoints = #434
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacenumpoints
 */
export function pfGetsurfacenumpoints(): void {
  prSetGlobalFloat(OFS_RETURN, prSurface(prBrushModel())?.numedges ?? 0);
}

/**
 * vector(entity e, float s, float n) getsurfacepoint = #435
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacepoint
 */
export function pfGetsurfacepoint(): void {
  const model = prBrushModel();
  const surf = prSurface(model);
  const n = Math.trunc(prGlobalFloat(OFS_PARM2));
  if (surf === null || n < 0 || n >= surf.numedges) {
    prReturnVector(0, 0, 0);
    return;
  }
  const p = prSurfaceVertex(model!, surf, n);
  prReturnVector(p[0], p[1], p[2]);
}

/**
 * vector(entity e, float s) getsurfacenormal = #436
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacenormal
 */
export function pfGetsurfacenormal(): void {
  const surf = prSurface(prBrushModel());
  if (surf === null) {
    prReturnVector(0, 0, 0);
    return;
  }
  const n = surf.plane!.normal;
  const side = (surf.flags & SURF_PLANEBACK) !== 0 ? -1 : 1;
  prReturnVector(side * n[0], side * n[1], side * n[2]);
}

/**
 * string(entity e, float s) getsurfacetexture = #437
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacetexture
 */
export function pfGetsurfacetexture(): void {
  const surf = prSurface(prBrushModel());
  const name = surf?.texinfo?.texture?.name ?? null;
  prSetGlobalInt(OFS_RETURN, name === null ? 0 : prSetTempString(name));
}

const clipped = new Float32Array(3);

// Clips point into the surface's polygon. When the squared distance to it
// beats bestdist, leaves it in `best` and returns that distance. As in
// Quakespasm-Spiked and FTEQW the point is mirrored through the plane rather
// than dropped onto it, which gives the same distance.
// Quakespasm-Spiked pr_ext.c getsurface_clippointpoly
function prClipPointToSurface(
  model: Model,
  surf: MSurface,
  point: Float32Array,
  best: Float32Array,
  bestdist: number,
): number {
  const normal = surf.plane!.normal;
  const away = point[0] * normal[0] + point[1] * normal[1] +
    point[2] * normal[2] - surf.plane!.dist;
  if (away * away >= bestdist) return bestdist;

  const c = clipped;
  for (let i = 0; i < 3; i++) c[i] = point[i] + away * normal[i];
  const side = (surf.flags & SURF_PLANEBACK) !== 0 ? 1 : -1;
  for (let e = surf.numedges - 1; e >= 0; e--) {
    const edge = model.surfedges![surf.firstedge + e];
    const v = model.edges![Math.abs(edge)].v;
    const v1 = model.vertexes![edge < 0 ? v[0] : v[1]].position;
    const v2 = model.vertexes![edge < 0 ? v[1] : v[0]].position;
    const dx = v1[0] - v2[0], dy = v1[1] - v2[1], dz = v1[2] - v2[2];
    // the edge's outward normal in the plane
    let x = side * (dy * normal[2] - dz * normal[1]);
    let y = side * (dz * normal[0] - dx * normal[2]);
    let z = side * (dx * normal[1] - dy * normal[0]);
    const length = Math.hypot(x, y, z);
    if (length === 0) continue;
    x /= length;
    y /= length;
    z /= length;
    const inside = (v1[0] - c[0]) * x + (v1[1] - c[1]) * y +
      (v1[2] - c[2]) * z;
    if (inside < 0) {
      c[0] += inside * x;
      c[1] += inside * y;
      c[2] += inside * z;
    }
  }

  const dx = c[0] - point[0], dy = c[1] - point[1], dz = c[2] - point[2];
  const dist = dx * dx + dy * dy + dz * dz;
  if (dist >= bestdist) return bestdist;
  best.set(c);
  return dist;
}

const found = new Float32Array(3);

/**
 * float(entity e, vector p) getsurfacenearpoint = #438: the surface within 16
 * units that is closest to the point, or -1
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacenearpoint
 */
export function pfGetsurfacenearpoint(): void {
  prSetGlobalFloat(OFS_RETURN, -1);
  const model = prBrushModel();
  if (model === null) return;
  const point = prGlobalVector(OFS_PARM1);
  let bestdist = 256;
  let best = -1;
  for (let i = 0; i < model.nummodelsurfaces; i++) {
    const surf = model.surfaces![model.firstmodelsurface + i];
    const dist = prClipPointToSurface(model, surf, point, found, bestdist);
    if (dist < bestdist) {
      bestdist = dist;
      best = i;
    }
  }
  prSetGlobalFloat(OFS_RETURN, best);
}

/**
 * vector(entity e, float s, vector p) getsurfaceclippedpoint = #439
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfaceclippedpoint
 */
export function pfGetsurfaceclippedpoint(): void {
  const point = prGlobalVector(OFS_PARM2);
  found.set(point);
  const model = prBrushModel();
  const surf = prSurface(model);
  if (surf !== null) {
    prClipPointToSurface(model!, surf, point, found, 0x7fffffff);
  }
  prReturnVector(found[0], found[1], found[2]);
}
