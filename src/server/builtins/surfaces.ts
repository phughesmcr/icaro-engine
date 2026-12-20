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
} from "../../vm/opcodes.ts";
import { prGlobalEdict } from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
} from "../../vm/progs.ts";
import { prSetTempString } from "../../vm/progs_strings.ts";
import { mod_brush, type Model, surfaceVertex } from "../../sim/model/types.ts";
import { SURF_PLANEBACK } from "../../sim/model/types_brush.ts";
import { progsDeps } from "../../vm/progs.ts";

// the entity's model, when it is a brush model
function prBrushModel(): Model | null {
  const modelindex = Math.trunc(prGlobalEdict(OFS_PARM0).v.modelindex);
  const model = progsDeps.sv?.models[modelindex] ?? null;
  return model !== null && model.type === mod_brush ? model : null;
}

// the surface the second parameter numbers in that model, or -1
function prSurface(model: Model | null): number {
  const index = Math.trunc(prGlobalFloat(OFS_PARM1));
  if (model === null || index < 0 || index >= model.nummodelsurfaces) {
    return -1;
  }
  return model.firstmodelsurface + index;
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
  const model = prBrushModel();
  const surf = prSurface(model);
  prSetGlobalFloat(
    OFS_RETURN,
    surf < 0 ? 0 : model!.surfaces!.numedges[surf],
  );
}

/**
 * vector(entity e, float s, float n) getsurfacepoint = #435
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacepoint
 */
export function pfGetsurfacepoint(): void {
  const model = prBrushModel();
  const surf = prSurface(model);
  const n = Math.trunc(prGlobalFloat(OFS_PARM2));
  if (surf < 0 || n < 0 || n >= model!.surfaces!.numedges[surf]) {
    prReturnVector(0, 0, 0);
    return;
  }
  const vertexes = model!.vertexes!;
  const p = surfaceVertex(model!, surf, n);
  prReturnVector(vertexes[p], vertexes[p + 1], vertexes[p + 2]);
}

/**
 * vector(entity e, float s) getsurfacenormal = #436
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacenormal
 */
export function pfGetsurfacenormal(): void {
  const model = prBrushModel();
  const surf = prSurface(model);
  if (surf < 0) {
    prReturnVector(0, 0, 0);
    return;
  }
  const { plane, flags } = model!.surfaces!;
  const normal = model!.planes!.normal;
  const n = plane[surf] * 3;
  const side = (flags[surf] & SURF_PLANEBACK) !== 0 ? -1 : 1;
  prReturnVector(side * normal[n], side * normal[n + 1], side * normal[n + 2]);
}

/**
 * string(entity e, float s) getsurfacetexture = #437
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getsurfacetexture
 */
export function pfGetsurfacetexture(): void {
  const model = prBrushModel();
  const surf = prSurface(model);
  const name = surf < 0 ?
    null :
    model!.texinfo!.texture[model!.surfaces!.texinfo[surf]]?.name ?? null;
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
  surf: number,
  point: Float32Array,
  best: Float32Array,
  bestdist: number,
): number {
  const { plane, flags, firstedge, numedges } = model.surfaces!;
  const planes = model.planes!;
  const normal = planes.normal, n = plane[surf] * 3;
  const nx = normal[n], ny = normal[n + 1], nz = normal[n + 2];
  const away = point[0] * nx + point[1] * ny + point[2] * nz -
    planes.dist[plane[surf]];
  if (away * away >= bestdist) return bestdist;

  const c = clipped;
  c[0] = point[0] + away * nx;
  c[1] = point[1] + away * ny;
  c[2] = point[2] + away * nz;
  const side = (flags[surf] & SURF_PLANEBACK) !== 0 ? 1 : -1;
  const vertexes = model.vertexes!;
  for (let e = numedges[surf] - 1; e >= 0; e--) {
    const edge = model.surfedges![firstedge[surf] + e];
    // v2 is the corner, v1 the edge's other end
    const v1 = model.edges![Math.abs(edge) * 2 + (edge < 0 ? 0 : 1)] * 3;
    const v2 = surfaceVertex(model, surf, e);
    const x1 = vertexes[v1], y1 = vertexes[v1 + 1], z1 = vertexes[v1 + 2];
    const dx = x1 - vertexes[v2];
    const dy = y1 - vertexes[v2 + 1];
    const dz = z1 - vertexes[v2 + 2];
    // the edge's outward normal in the plane
    let x = side * (dy * nz - dz * ny);
    let y = side * (dz * nx - dx * nz);
    let z = side * (dx * ny - dy * nx);
    const length = Math.hypot(x, y, z);
    if (length === 0) continue;
    x /= length;
    y /= length;
    z /= length;
    const inside = (x1 - c[0]) * x + (y1 - c[1]) * y + (z1 - c[2]) * z;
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
    const surf = model.firstmodelsurface + i;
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
  if (surf >= 0) {
    prClipPointToSurface(model!, surf, point, found, 0x7fffffff);
  }
  prReturnVector(found[0], found[1], found[2]);
}
