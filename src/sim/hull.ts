// Origin: WinQuake/world.c; QW/client/pmovetst.c
// The walk of a collision hull's clipnodes and the box hull: one copy for the
// server (world.ts) and for player movement (pmove.ts), which have a
// copy each in the C.

import { vectorCopy } from "./mathlib.ts";
import type { Vec3Read } from "./mathlib.ts";
import { CONTENTS_EMPTY, CONTENTS_SOLID } from "./model/bspfile.ts";
import { Hull, HullTree } from "./model/types_brush.ts";

/** 1/32 epsilon to keep floating point happy */
export const DIST_EPSILON = 0.03125;

/**
 * What the walk reads and writes of a trace, so that the server's `Trace` and
 * pmove's `PmTrace` both fit.
 * @see WinQuake/world.h trace_t
 * @see QW/client/pmove.h pmtrace_t
 */
export interface HullTrace {
  allsolid: boolean;
  startsolid: boolean;
  inopen: boolean;
  inwater: boolean;
  fraction: number;
  endpos: Float32Array;
  plane: { normal: Float32Array; dist: number };
}

/**
 * What differs between the C's two walks: the server stops on a bad node
 * number and prints a debug line when a trace backs up to nothing, pmove
 * logs the node and goes on.
 */
export interface HullHooks {
  /**
   * A node number outside the hull; `where` is "HullPointContents" or
   * "RecursiveHullCheck". If it returns, the walk treats the node as solid
   * (a point) or empty (a trace). `tree` is the one walked, which names its
   * .bsp.
   */
  badNode(where: string, tree: HullTree): void;
  /** Called with the text of a trace that backed up past 0 or met a NaN, or null */
  debug: ((text: string) => void) | null;
}

/** Logs a bad node and goes on; never prints the backed-up traces: pmove's */
export const hullLogHooks: HullHooks = {
  badNode(where: string, _tree: HullTree): void {
    console.error(`PM_${where}: bad node number`);
  },
  debug: null,
};

// BOX HULL

// Icaro: built at load, and by svInitBoxHull and pmInitBoxHull as well (the
// C builds each in its own init). Unbuilt, every child is node 0, so a trace
// against a box loops for ever.
/**
 * @see WinQuake/world.c box_hull
 * @see QW/client/pmovetst.c box_hull
 */
const boxHull = new Hull();
const boxTree = new HullTree(6);
boxHull.tree = boxTree;
boxHull.firstclipnode = 0;
boxHull.lastclipnode = 5;
boxTree.setBox();

/**
 * Set up the planes and clipnodes so that the six floats of a bounding box
 * can just be stored out and get a proper Hull structure.
 * @see WinQuake/world.c SV_InitBoxHull
 * @see QW/client/pmovetst.c PM_InitBoxHull
 */
export function hullInitBox(): void {
  boxTree.setBox();
}

/**
 * To keep everything totally uniform, bounding boxes are turned into small
 * BSP trees instead of being compared directly.
 *
 * Deliberate deviation: the C has a box hull for the server and another for
 * pmove; here both use this one, good until the next call. Every caller
 * traces against it right after asking for it, and the walk never calls out.
 * @see WinQuake/world.c SV_HullForBox
 * @see QW/client/pmovetst.c PM_HullForBox
 */
export function hullForBox(mins: Vec3Read, maxs: Vec3Read): Hull {
  boxTree.dist[0] = maxs[0];
  boxTree.dist[1] = mins[0];
  boxTree.dist[2] = maxs[1];
  boxTree.dist[3] = mins[1];
  boxTree.dist[4] = maxs[2];
  boxTree.dist[5] = mins[2];

  return boxHull;
}

// POINT TESTING IN HULLS

function treePointContents(
  tree: HullTree,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p: Vec3Read,
  hooks: HullHooks,
): number {
  const p0 = p[0], p1 = p[1], p2 = p[2];
  const type = tree.type, dist = tree.dist, normal = tree.normal;

  while (num >= 0) {
    if (num < firstclipnode || num > lastclipnode) {
      hooks.badNode("HullPointContents", tree);
      return CONTENTS_SOLID;
    }

    const t = type[num];
    let d: number;
    if (t === 0) {
      d = p0 - dist[num];
    } else if (t === 1) {
      d = p1 - dist[num];
    } else if (t === 2) {
      d = p2 - dist[num];
    } else {
      d = normal[num * 3] * p0 + normal[num * 3 + 1] * p1 +
        normal[num * 3 + 2] * p2 - dist[num];
    }
    if (d < 0) {
      num = tree.child1[num];
    } else {
      num = tree.child0[num];
    }
  }

  return num;
}

/**
 * @see WinQuake/world.c SV_HullPointContents
 * @see QW/client/pmovetst.c PM_HullPointContents
 */
export function hullPointContents(
  hull: Hull,
  num: number,
  p: Vec3Read,
  hooks: HullHooks,
): number {
  return treePointContents(
    hull.tree!,
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p,
    hooks,
  );
}

// LINE TESTING IN HULLS

// One scratch vector for the `mid` of each depth of the recursion. Grown on
// demand, because valid BSP hulls can be deeper than the common case.
const hullMidPool: Float32Array[] = [];
for (let i = 0; i < 32; i++) hullMidPool[i] = new Float32Array(3);

// The walk's p1f and p2f come in hullFracs, two to a depth: as arguments of a
// call that isn't inlined, V8 allocates a number on the heap for each.
let hullFracs = new Float64Array(256);

// Growing drops the values: every caller up the stack has read its own
function setFracs(depth: number, p1f: number, p2f: number): void {
  const i = depth * 2;
  if (i >= hullFracs.length) hullFracs = new Float64Array(i * 2);
  hullFracs[i] = p1f;
  hullFracs[i + 1] = p2f;
}

// The C recurses for every branch; the cases that end in a tail call (both
// points on one side, passing the node) loop here instead.
function treeHullCheck(
  tree: HullTree,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: HullTrace,
  hooks: HullHooks,
  depth: number,
): boolean {
  const type = tree.type, dist = tree.dist, normal = tree.normal;
  let p1f = hullFracs[depth * 2];
  const p2f = hullFracs[depth * 2 + 1];

  while (true) {
    // check for empty
    if (num < 0) {
      if (num !== CONTENTS_SOLID) {
        trace.allsolid = false;
        if (num === CONTENTS_EMPTY) {
          trace.inopen = true;
        } else {
          trace.inwater = true;
        }
      } else {
        trace.startsolid = true;
      }

      return true; // empty
    }

    if (num < firstclipnode || num > lastclipnode) {
      hooks.badNode("RecursiveHullCheck", tree);
      return true;
    }

    // find the point distances
    const ty = type[num];
    const pd = dist[num];
    let t1: number, t2: number;
    if (ty < 3) {
      t1 = p1[ty] - pd;
      t2 = p2[ty] - pd;
    } else {
      const n0 = normal[num * 3],
        n1 = normal[num * 3 + 1],
        n2 = normal[num * 3 + 2];
      t1 = n0 * p1[0] + n1 * p1[1] + n2 * p1[2] - pd;
      t2 = n0 * p2[0] + n1 * p2[1] + n2 * p2[2] - pd;
    }

    if (t1 >= 0 && t2 >= 0) {
      num = tree.child0[num];
      continue;
    }

    if (t1 < 0 && t2 < 0) {
      num = tree.child1[num];
      continue;
    }

    // put the crosspoint DIST_EPSILON pixels on the near side
    let frac: number;
    if (t1 < 0) {
      frac = (t1 + DIST_EPSILON) / (t1 - t2);
    } else {
      frac = (t1 - DIST_EPSILON) / (t1 - t2);
    }
    if (frac < 0) {
      frac = 0;
    }
    if (frac > 1) {
      frac = 1;
    }

    let midf = p1f + (p2f - p1f) * frac;
    // Use pre-allocated scratch vector from pool (indexed by recursion depth)
    let mid = hullMidPool[depth];
    if (mid === undefined) {
      mid = new Float32Array(3);
      hullMidPool[depth] = mid;
    }
    mid[0] = p1[0] + frac * (p2[0] - p1[0]);
    mid[1] = p1[1] + frac * (p2[1] - p1[1]);
    mid[2] = p1[2] + frac * (p2[2] - p1[2]);

    const side = (t1 < 0) ? 1 : 0;
    const near = side === 0 ? tree.child0[num] : tree.child1[num];
    const far = side === 0 ? tree.child1[num] : tree.child0[num];

    // move up to the node
    setFracs(depth + 1, p1f, midf);
    if (
      !treeHullCheck(
        tree,
        firstclipnode,
        lastclipnode,
        near,
        p1,
        mid,
        trace,
        hooks,
        depth + 1,
      )
    ) {
      return false;
    }

    if (
      treePointContents(tree, firstclipnode, lastclipnode, far, mid, hooks) !==
        CONTENTS_SOLID
    ) {
      // go past the node
      num = far;
      p1f = midf;
      p1 = mid;
      depth++;
      continue;
    }

    if (trace.allsolid) {
      return false; // never got out of the solid area
    }

    // the other side of the node is solid, this is the impact point
    if (side === 0) {
      trace.plane.normal[0] = normal[num * 3];
      trace.plane.normal[1] = normal[num * 3 + 1];
      trace.plane.normal[2] = normal[num * 3 + 2];
      trace.plane.dist = pd;
    } else {
      // VectorSubtract( vec3_origin, plane.normal, trace.plane.normal )
      trace.plane.normal[0] = 0 - normal[num * 3];
      trace.plane.normal[1] = 0 - normal[num * 3 + 1];
      trace.plane.normal[2] = 0 - normal[num * 3 + 2];
      trace.plane.dist = -pd;
    }

    while (
      treePointContents(
        tree,
        firstclipnode,
        lastclipnode,
        firstclipnode,
        mid,
        hooks,
      ) === CONTENTS_SOLID
    ) {
      // shouldn't really happen, but does occasionally
      frac -= 0.1;
      if (!(frac >= 0)) {
        if (frac < 0) {
          trace.fraction = midf;
          vectorCopy(mid, trace.endpos);
          if (hooks.debug !== null) hooks.debug("backup past 0\n");
          return false;
        }
        // Deviation (FTEQW's "nan in traceline"): a non-finite start or end
        // makes frac NaN, which C's frac < 0 never catches, so the loop ran
        // forever. Stop at the segment's start instead.
        trace.fraction = 0;
        vectorCopy(p1, trace.endpos);
        if (hooks.debug !== null) hooks.debug("nan in traceline\n");
        return false;
      }

      midf = p1f + (p2f - p1f) * frac;
      for (let i = 0; i < 3; i++) {
        mid[i] = p1[i] + frac * (p2[i] - p1[i]);
      }
    }

    trace.fraction = midf;
    vectorCopy(mid, trace.endpos);

    return false;
  }
}

/**
 * @see WinQuake/world.c SV_RecursiveHullCheck
 * @see QW/client/pmovetst.c PM_RecursiveHullCheck
 */
export function hullRecursiveCheck(
  hull: Hull,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: HullTrace,
  hooks: HullHooks,
): boolean {
  setFracs(0, p1f, p2f);
  return treeHullCheck(
    hull.tree!,
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p1,
    p2,
    trace,
    hooks,
    0,
  );
}
