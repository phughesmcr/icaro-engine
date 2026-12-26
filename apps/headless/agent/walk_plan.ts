// Origin: Icaro
// Queries of the agent's walk graph (walk_grid.ts builds it): the node nearest
// a point, and A* paths. They reuse each graph's scratch arrays, and allocate
// only on its first plan and to make room for the links they add. The path
// they return is overwritten by the next query on the same graph.

import {
  svHullPointContents,
  svRecursiveHullCheck,
} from "../../../src/sim/world_hull.ts";
import { Trace } from "../../../src/sim/trace.ts";
import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import { CONTENTS_SOLID } from "../../../src/sim/model/bspfile.ts";
import type { NavAvoid, NavGraph, NavNodes, NavPath } from "./walk_graph.ts";
import { MAX_NUDGE } from "./walk_samples.ts";
import { traceReset } from "./walk_traces.ts";

const NEAREST_K = 8;
const nearNode = new Int32Array(NEAREST_K);
const nearScore = new Float64Array(NEAREST_K);
const losTrace = new Trace();
const losStart = new Float32Array(3);
const losEnd = new Float32Array(3);

// Line of sight (hull 0) from p to node i in graph's world
function nodeVisible(graph: NavNodes, p: Vec3Read, i: number): boolean {
  const hull = graph.worldmodel.hulls[0];
  losStart[0] = p[0];
  losStart[1] = p[1];
  losStart[2] = p[2];
  if (
    svHullPointContents(hull, hull.firstclipnode, losStart) === CONTENTS_SOLID
  ) {
    losStart[2] += 16; // an item origin on the floor
  }
  losEnd[0] = graph.nodePos[i * 3];
  losEnd[1] = graph.nodePos[i * 3 + 1];
  losEnd[2] = graph.nodePos[i * 3 + 2];
  traceReset(losTrace, losEnd);
  svRecursiveHullCheck(
    hull,
    hull.firstclipnode,
    0,
    1,
    losStart,
    losEnd,
    losTrace,
  );
  return losTrace.startsolid !== true && losTrace.allsolid !== true &&
    losTrace.fraction === 1;
}

/**
 * The node closest to p (a player origin; an item origin on the floor works
 * too) within maxdist units, preferring nodes in line of sight and at the
 * same height. -1 if there is none.
 */
export function navNearestNode(
  graph: NavNodes,
  p: Vec3Read,
  maxdist = 256,
): number {
  const G = graph.grid;
  const cx = Math.round(p[0] / G) - graph.cellX0;
  const cy = Math.round(p[1] / G) - graph.cellY0;
  // a node can sit MAX_NUDGE units off its cell's sample point
  const r = Math.ceil((maxdist + MAX_NUDGE) / G) + 1;
  const pos = graph.nodePos;
  let count = 0;
  const max2 = maxdist * maxdist;

  for (
    let y = Math.max(0, cy - r);
    y <= Math.min(graph.cellH - 1, cy + r);
    y++
  ) {
    for (
      let x = Math.max(0, cx - r);
      x <= Math.min(graph.cellW - 1, cx + r);
      x++
    ) {
      const c = x + y * graph.cellW;
      for (let j = graph.cellStart[c]; j < graph.cellStart[c + 1]; j++) {
        const i = graph.cellNodes[j];
        const dx = pos[i * 3] - p[0],
          dy = pos[i * 3 + 1] - p[1],
          dz = pos[i * 3 + 2] - p[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > max2) {
          continue;
        }
        // height differences count double: prefer this floor
        const score = d2 + 3 * dz * dz;
        if (count === NEAREST_K && score >= nearScore[NEAREST_K - 1]) {
          continue;
        }

        let k = count < NEAREST_K ? count++ : NEAREST_K - 1;
        while (k > 0 && nearScore[k - 1] > score) {
          nearScore[k] = nearScore[k - 1];
          nearNode[k] = nearNode[k - 1];
          k--;
        }

        nearScore[k] = score;
        nearNode[k] = i;
      }
    }
  }

  if (count === 0) {
    return -1;
  }
  for (let k = 0; k < count; k++) {
    if (nodeVisible(graph, p, nearNode[k]) === true) {
      return nearNode[k];
    }
  }
  return nearNode[0];
}

/** What a plan works on, by node; a graph's plans share it */
interface PlanScratch {
  /** the cost of the best way found to each node */
  readonly g: Float32Array;
  /** the node before it on that way, and the link from there */
  readonly parent: Int32Array;
  readonly plink: Int32Array;
  /** the plan that last reached each node, and that last left it */
  readonly stamp: Uint32Array;
  readonly closed: Uint32Array;
  /** this plan's number */
  gen: number;
  /** the open list, a binary heap by heapF */
  heapNode: Int32Array;
  heapF: Float32Array;
}

const FIRST_HEAP = 1024; // room in the open list, doubled as needed
const scratches = new WeakMap<NavGraph, PlanScratch>();

/** The graph's scratch, made at its first plan */
function scratchOf(graph: NavGraph): PlanScratch {
  let scratch = scratches.get(graph);
  if (scratch === undefined) {
    const { nodeCount } = graph;
    scratch = {
      g: new Float32Array(nodeCount),
      parent: new Int32Array(nodeCount),
      plink: new Int32Array(nodeCount),
      stamp: new Uint32Array(nodeCount),
      closed: new Uint32Array(nodeCount),
      gen: 0,
      heapNode: new Int32Array(FIRST_HEAP),
      heapF: new Float32Array(FIRST_HEAP),
    };
    scratches.set(graph, scratch);
  }
  return scratch;
}

/** Doubles the room in the open list until it holds count entries */
function growHeap(scratch: PlanScratch, count: number): void {
  const { heapNode, heapF } = scratch;
  let size = heapNode.length;
  while (size < count) size *= 2;
  scratch.heapNode = new Int32Array(size);
  scratch.heapNode.set(heapNode);
  scratch.heapF = new Float32Array(size);
  scratch.heapF.set(heapF);
}

// Straight-line distance. Teleport links (cost 16) make it overestimate,
// so a path that could use a teleporter may not be the shortest
function heuristic(graph: NavNodes, a: number, b: number): number {
  const pos = graph.nodePos;
  const dx = pos[b * 3] - pos[a * 3],
    dy = pos[b * 3 + 1] - pos[a * 3 + 1],
    dz = pos[b * 3 + 2] - pos[a * 3 + 2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** What going around avoid adds to link l's cost */
function avoidCost(graph: NavGraph, avoid: NavAvoid, l: number): number {
  let cost = avoid.links.includes(l) ? avoid.cost : 0;
  if (
    avoid.ents.includes(graph.linkEnt[l]) ||
    avoid.ents.includes(graph.nodeEnt[graph.linkTo[l]])
  ) {
    cost += avoid.cost;
  }
  return cost;
}

/**
 * A* from node start to node goal. Returns graph.path (count, cost, node,
 * pos as xyz triples, and flags: the link flags used to reach each waypoint)
 * or null. graph.path is overwritten by the next query: copy what you keep.
 */
export function navFindPathNodes(
  graph: NavGraph,
  start: number,
  goal: number,
): NavPath | null {
  if (
    start < 0 || goal < 0 || start >= graph.nodeCount ||
    goal >= graph.nodeCount
  ) {
    return null;
  }

  const scratch = scratchOf(graph);
  const { g, parent, plink, stamp, closed } = scratch;
  let hn = scratch.heapNode, hf = scratch.heapF;
  const ls = graph.linkStart, le = graph.linkEnd;
  let lt = graph.linkTo, lc = graph.linkCost;
  const avoid = graph.avoid;
  const gen = ++scratch.gen;

  stamp[start] = gen;
  g[start] = 0;
  parent[start] = -1;
  plink[start] = -1;
  let size = 0;
  // push
  hn[0] = start;
  hf[0] = heuristic(graph, start, goal);
  size = 1;

  let found = false;
  while (size > 0) {
    // pop
    const n = hn[0];
    size--;
    if (size > 0) {
      const ln = hn[size], lf = hf[size];
      let i = 0;
      while (true) {
        let c = i * 2 + 1;
        if (c >= size) break;
        if (c + 1 < size && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= lf) break;
        hn[i] = hn[c];
        hf[i] = hf[c];
        i = c;
      }

      hn[i] = ln;
      hf[i] = lf;
    }

    if (closed[n] === gen) {
      continue;
    }
    closed[n] = gen;
    if (n === goal) {
      found = true;
      break;
    }

    if (le[n] === -1) {
      graph.linkNode(n);
      lt = graph.linkTo; // they may have grown
      lc = graph.linkCost;
    }
    if (size + le[n] - ls[n] > hn.length) {
      growHeap(scratch, size + le[n] - ls[n]);
      hn = scratch.heapNode;
      hf = scratch.heapF;
    }

    const gn = g[n];
    for (let l = ls[n]; l < le[n]; l++) {
      const m = lt[l];
      if (closed[m] === gen) {
        continue;
      }
      const ng = gn + lc[l] +
        (avoid !== null ? avoidCost(graph, avoid, l) : 0);
      if (stamp[m] === gen && ng >= g[m]) {
        continue;
      }
      stamp[m] = gen;
      g[m] = ng;
      parent[m] = n;
      plink[m] = l;

      // push (lazy: stale entries are skipped by closed[])
      const f = ng + heuristic(graph, m, goal);
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hf[p] <= f) break;
        hn[i] = hn[p];
        hf[i] = hf[p];
        i = p;
      }

      hn[i] = m;
      hf[i] = f;
    }
  }

  if (found !== true) {
    return null;
  }

  const path = graph.path;
  let count = 0;
  for (let n = goal; n !== -1; n = parent[n]) {
    count++;
  }
  path.count = count;
  path.cost = g[goal];
  let k = count - 1;
  for (let n = goal; n !== -1; n = parent[n], k--) {
    path.node[k] = n;
    path.pos[k * 3] = graph.nodePos[n * 3];
    path.pos[k * 3 + 1] = graph.nodePos[n * 3 + 1];
    path.pos[k * 3 + 2] = graph.nodePos[n * 3 + 2];
    path.flags[k] = plink[n] >= 0 ? graph.linkFlags[plink[n]] : 0;
  }

  return path;
}

/**
 * A path from point from to point to (player origins), through the nodes
 * nearest each. Returns graph.path (see navFindPathNodes) or null.
 */
export function navFindPath(
  graph: NavGraph,
  from: Vec3Read,
  to: Vec3Read,
): NavPath | null {
  const a = navNearestNode(graph, from);
  if (a < 0) {
    return null;
  }
  const b = navNearestNode(graph, to);
  if (b < 0) {
    return null;
  }
  return navFindPathNodes(graph, a, b);
}
