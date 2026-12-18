// Origin: FTEQW engine/server/world.c; FTEQW engine/common/pmovetst.c
/**
 * The hole a `SOLID_PORTAL` entity cuts in the world. A portal sits flush
 * with a surface, so the world behind it would stop a trace before it ever
 * reached the portal's plane. Once a trace has been clipped, this carries it
 * on through the hole: to where it leaves the hole, or to just behind the
 * portal's plane, where the caller names the portal as what it hit.
 *
 * The hole is a square `size` units across (the portal's `impulse`, as FTE
 * reads it), facing along the portal's `angles`. It reaches from just behind
 * the plane to as far in front as the trace's box reaches behind its origin.
 * A box fits it only while its origin is 24 units inside each edge.
 *
 * The server's traces (world.ts) and player movement (pmove/pmove.ts) both cut
 * it; pmove's version stops a trace that leaves the hole 1/32 short of the
 * edge (`backoff`), as FTE's does.
 *
 * @module
 */

import { angleVectors } from "./mathlib.ts";
import type { Vec3Read } from "./mathlib.ts";

/** The trace fields portalCSG reads and writes (Trace) */
export interface PortalCSGTrace {
  allsolid: boolean;
  startsolid: boolean;
  fraction: number;
  endpos: Float32Array;
  plane: { normal: Float32Array; dist: number };
}

// the six planes, normals facing in: far, near, right, left, up, down
const _planes = [
  new Float64Array(4),
  new Float64Array(4),
  new Float64Array(4),
  new Float64Array(4),
  new Float64Array(4),
  new Float64Array(4),
];
const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);

const planeDot = (p: Vec3Read, pl: Float64Array) =>
  p[0] * pl[0] + p[1] * pl[1] + p[2] * pl[2];

/**
 * If `trace` (start to end, with the box mins..maxs) was clipped inside the
 * hole of the portal at `origin`, carry it on to the hole's edge, stopping
 * `backoff` units short of it. True when the trace now ends just behind the
 * portal's plane, where the portal is what it hit.
 *
 * Deviation: FTE's pmove version also moves `endpos` (not `fraction`) when the
 * trace crosses the hole's front, which leaves the two disagreeing; here
 * neither changes.
 * @see FTEQW engine/server/world.c World_PortalCSG
 * @see FTEQW engine/common/pmovetst.c PM_PortalCSG
 */
export function portalCSG(
  origin: Vec3Read,
  angles: Vec3Read,
  size: number,
  mins: Vec3Read,
  maxs: Vec3Read,
  start: Vec3Read,
  end: Vec3Read,
  trace: PortalCSGTrace,
  backoff = 0,
): boolean {
  // only when the move hit something, the portal's parent surface
  if (trace.fraction === 1 && !trace.startsolid) return false;
  // FTE tests the size for 0 only; a NaN impulse has no hole either
  if (size === 0 || Number.isNaN(size)) return false;

  const pos = trace.startsolid ? start : trace.endpos;

  // the hole, normals facing in
  angleVectors(angles, _forward, _right, _up);
  const pl = _planes;
  for (let k = 0; k < 3; k++) {
    pl[1][k] = _forward[k];
    pl[0][k] = -_forward[k];
    pl[3][k] = _right[k];
    pl[2][k] = -_right[k];
    pl[5][k] = _up[k];
    pl[4][k] = -_up[k];
  }
  const half = size / 2;
  // an epsilon beyond the portal, to cover rounding of the angles
  pl[0][3] = planeDot(origin, pl[0]) - 4 / 32;
  pl[1][3] = planeDot(origin, pl[1]) - 4 / 32;
  for (let p = 2; p < 6; p++) pl[p][3] = planeDot(origin, pl[p]) - half;

  // inside the hole?
  for (let p = 0; p < 6; p++) {
    const plane = pl[p];
    if (p === 0) {
      // the front reaches as far as the box does behind its origin
      let near = 0;
      for (let k = 0; k < 3; k++) {
        near += (plane[k] >= 0 ? maxs[k] : mins[k]) * plane[k];
      }
      plane[3] -= near;
    } else if (p > 1) {
      // the sides are nearer, so that the box fits
      plane[3] += 24;
    }
    if (planeDot(pos, plane) - plane[3] < 0) return false; // outside
  }

  // inside: the trace shouldn't end where it did
  let bestfrac = 1;
  let hitplane = -1;
  for (let p = 0; p < 6; p++) {
    const plane = pl[p];
    const ds = planeDot(start, plane) - plane[3];
    const de = planeDot(end, plane) - plane[3];
    if (ds >= 0 && de < 0) {
      let frac = (ds - backoff) / (ds - de);
      if (frac < bestfrac) {
        if (frac < 0) frac = 0;
        bestfrac = frac;
        hitplane = p;
      }
    }
  }
  trace.startsolid = false;
  trace.allsolid = false;
  // crossing the front of the hole: don't shorten the trace
  if (hitplane === 0 && trace.fraction > bestfrac) return false;

  // lengthen it to the hole's edge
  trace.fraction = bestfrac;
  for (let k = 0; k < 3; k++) {
    trace.endpos[k] = start[k] + bestfrac * (end[k] - start[k]);
  }
  if (hitplane < 0) return false;
  const plane = pl[hitplane];
  trace.plane.normal[0] = plane[0];
  trace.plane.normal[1] = plane[1];
  trace.plane.normal[2] = plane[2];
  trace.plane.dist = plane[3];
  return hitplane === 1;
}
