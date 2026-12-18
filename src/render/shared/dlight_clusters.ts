// Origin: Ironwail Quake/gl_rlight.c; Ironwail Quake/glquake.h; Ironwail Quake/gl_shaders.h
// Which dynamic lights reach each cluster of a view's frustum, as Ironwail's
// light clustering (R_PushDlights, cluster_lights_compute_shader at commit
// d5979e2). The frustum is cut into 32 x 16 tiles on screen and 32 slices in
// depth, the slices evenly spaced in log2(depth), and each cluster gets a bit
// for every light that touches it, in two 32-bit words (up to 64 lights). The
// world's shader reads its pixel's cluster and visits only those lights.
//
// Deliberate deviation: Ironwail runs this in a compute shader and tests each
// light's sphere against each cluster's bounding box. Compute shaders are not
// in WebGL2, so this runs on the CPU: for each light it finds the tiles and
// slices the sphere reaches (the planes between tiles, the log2 of its depth
// range) and sets the box of clusters between them, which is a few more
// clusters than the exact test marks and costs the shader nothing more than
// the radius test it makes anyway.

import type { DlightList } from "../../platform/ports/scene_port.ts";
import { MAX_DLIGHTS } from "../../sim/limits.ts";

/** @see Ironwail Quake/glquake.h LIGHT_TILES_X */
export const CLUSTER_X = 32;
/** @see Ironwail Quake/glquake.h LIGHT_TILES_Y */
export const CLUSTER_Y = 16;
/** @see Ironwail Quake/glquake.h LIGHT_TILES_Z */
export const CLUSTER_Z = 32;
export const DLIGHT_CLUSTERS = CLUSTER_X * CLUSTER_Y * CLUSTER_Z;

/**
 * The depth slices of a view with near plane `near` and far plane `far`: a
 * point at depth d is in slice floor(log2(d) * scale + bias).
 * @see Ironwail Quake/gl_rmain.c R_SetupView zlogscale, zlogbias
 */
export function rClusterZScale(near: number, far: number): number {
  return CLUSTER_Z / (Math.log2(far) - Math.log2(near));
}

export function rClusterZBias(near: number, far: number): number {
  return -rClusterZScale(near, far) * Math.log2(near);
}

// the tile edges' planes through the eye, normalised: (x, z) of the normal of
// the plane through the NDC coordinate ndc = edge / tiles * 2 - 1, and 1 / its
// length; tiles + 1 of each
const _edgeX = new Float64Array((CLUSTER_X + 1) * 3);
const _edgeY = new Float64Array((CLUSTER_Y + 1) * 3);

function rEdgePlanes(
  out: Float64Array,
  tiles: number,
  scale: number,
): void {
  for (let i = 0; i <= tiles; i++) {
    const ndc = i / tiles * 2 - 1;
    const inv = 1 / Math.hypot(scale, ndc);
    out[i * 3] = scale * inv;
    out[i * 3 + 1] = ndc * inv;
  }
}

// the first and last tile rTileRange found
const _range = new Int32Array(2);

/**
 * The tiles of one axis a sphere reaches, from the first (`_range[0]`) to the
 * last (`_range[1]`). `a` is its centre along the axis and `z` its centre's
 * view-space z (the view looks down -z): a tile is reached when the sphere
 * is not wholly outside the plane on its low edge or the one on its high
 * edge. Returns the count (0 when the sphere is off screen).
 */

function rTileRange(
  planes: Float64Array,
  tiles: number,
  a: number,
  z: number,
  radius: number,
): number {
  let first = -1, last = -1;
  for (let i = 0; i < tiles; i++) {
    const lo = i * 3, hi = lo + 3;
    // inside: scale * a - ndc * depth >= 0, depth = -z
    const low = planes[lo] * a + planes[lo + 1] * z;
    const high = -(planes[hi] * a + planes[hi + 1] * z);
    if (low > -radius && high > -radius) {
      if (first < 0) first = i;
      last = i;
    }
  }
  _range[0] = first;
  _range[1] = last;
  return first < 0 ? 0 : last - first + 1;
}

/**
 * Sets the bits of the clusters the lights of `list` reach, from the view's
 * `worldToView` matrix (16 numbers, column-major, looking down -z), the
 * projection's x and y scales (`projX`, `projY`: the matrix's elements 0 and
 * 5, for a view with no off-centre offset) and its near and far planes. A
 * light with no radius, or past the near or far plane, is in no cluster.
 * @see Ironwail Quake/gl_shaders.h cluster_lights_compute_shader
 */
export function rBuildLightClusters(
  list: DlightList,
  worldToView: ArrayLike<number>,
  projX: number,
  projY: number,
  near: number,
  far: number,
): void {
  if (list.clusters.length !== DLIGHT_CLUSTERS * 2) {
    list.clusters = new Uint32Array(DLIGHT_CLUSTERS * 2);
  }
  const clusters = list.clusters;
  clusters.fill(0);
  if (list.count === 0) return;

  rEdgePlanes(_edgeX, CLUSTER_X, projX);
  rEdgePlanes(_edgeY, CLUSTER_Y, projY);
  const zscale = rClusterZScale(near, far);
  const zbias = rClusterZBias(near, far);
  const m = worldToView;
  const data = list.data;

  for (let slot = 0; slot < list.count && slot < MAX_DLIGHTS; slot++) {
    const at = slot * 8;
    const radius = data[at + 3];
    if (!(radius > 0)) continue;
    const x = data[at], y = data[at + 1], z = data[at + 2];
    const vx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const vy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const vz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const depth = -vz;
    if (depth + radius < near || depth - radius > far) continue;

    let z0 = Math.floor(
      Math.log2(Math.max(depth - radius, near)) * zscale + zbias,
    );
    let z1 = Math.floor(
      Math.log2(Math.min(depth + radius, far)) * zscale + zbias,
    );
    z0 = z0 < 0 ? 0 : z0;
    z1 = z1 > CLUSTER_Z - 1 ? CLUSTER_Z - 1 : z1;

    if (rTileRange(_edgeX, CLUSTER_X, vx, vz, radius) === 0) continue;
    const x0 = _range[0], x1 = _range[1];
    if (rTileRange(_edgeY, CLUSTER_Y, vy, vz, radius) === 0) continue;
    const y0 = _range[0], y1 = _range[1];

    const word = slot >> 5, bit = 1 << (slot & 31);
    for (let k = z0; k <= z1; k++) {
      for (let j = y0; j <= y1; j++) {
        let i = ((k * CLUSTER_Y + j) * CLUSTER_X + x0) * 2 + word;
        for (let n = x0; n <= x1; n++, i += 2) clusters[i] |= bit;
      }
    }
  }
}
