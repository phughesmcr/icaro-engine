// Origin: Icaro
// The nodes of a walk graph (walk_grid.ts, step 1): a map's floors sampled on
// a grid, and which nodes stand near a box.

import { STEPSIZE } from "../../../src/sim/limits.ts";
import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
} from "../../../src/sim/model/bspfile.ts";
import {
  type DModel,
  type Model,
  surfaceVertex,
} from "../../../src/sim/model/types.ts";
import {
  type PlaneTable,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  type SurfaceTable,
} from "../../../src/sim/model/types_brush.ts";
import { playerMaxs, playerMins } from "../../../src/sim/pmove/pmove_state.ts";
import type { NavEnt } from "./walk_entities.ts";
import {
  NAV_NODE_MOVER,
  NAV_NODE_PLAT,
  NAV_NODE_SLIME,
  NAV_NODE_WATER,
  type NavNodes,
} from "./walk_graph.ts";
import {
  CLIP_MOVER,
  isLiquid,
  type NavClip,
  navFits,
  navTrace,
  navTraceShared,
  type NavTraceWorld,
  pointContents0,
} from "./walk_traces.ts";

export const FLOOR_Z = 0.7; // steepest walkable plane, as in svFlyMove

// Nudges tried when the player doesn't fit at a grid point
const NUDGES = [
  0,
  0,
  8,
  0,
  -8,
  0,
  0,
  8,
  0,
  -8,
  8,
  8,
  -8,
  8,
  8,
  -8,
  -8,
  -8,
  16,
  0,
  -16,
  0,
  0,
  16,
  0,
  -16,
];
export const MAX_NUDGE = Math.max(...NUDGES); // on either axis

/** A model with a map's geometry loaded */
export type BrushModel = Model & {
  surfaces: SurfaceTable;
  planes: PlaneTable;
  vertexes: Float32Array;
  submodels: DModel[];
};

export function isBrushModel(model: Model): model is BrushModel {
  return model.surfaces !== null && model.planes !== null &&
    model.vertexes !== null && model.submodels !== null;
}

/** The nodes on a map's floors, and where each was sampled */
export interface NavSamples {
  readonly nodes: NavNodes;
  /** each node's cell */
  readonly nodeCell: readonly number[];
  /** the clip whose top each node stands on, or null for the world */
  readonly nodeClip: readonly (NavClip | null)[];
}

// Vertices of surface s in the xy plane, into xs/ys; returns the count
function surfacePolygon(
  model: BrushModel,
  s: number,
  xs: Float64Array,
  ys: Float64Array,
): number {
  const n = model.surfaces.numedges[s];
  for (let i = 0; i < n; i++) {
    const v = surfaceVertex(model, s, i, 1);
    xs[i] = model.vertexes[v];
    ys[i] = model.vertexes[v + 1];
  }

  return n;
}

// Point in a convex polygon (either winding), edges included
function inPolygon(
  xs: Float64Array,
  ys: Float64Array,
  n: number,
  x: number,
  y: number,
): boolean {
  let pos = false, neg = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const c = (xs[i] - xs[j]) * (y - ys[j]) - (ys[i] - ys[j]) * (x - xs[j]);
    if (c > 0.01) pos = true;
    else if (c < -0.01) neg = true;
    if (pos === true && neg === true) {
      return false;
    }
  }

  return true;
}

/** Samples the floors of the world, and the tops of its doors and plats */
export function sampleFloors(
  worldmodel: BrushModel,
  world: NavTraceWorld,
  ents: readonly NavEnt[],
  grid: number,
): NavSamples {
  const { surfaces, planes, mins: wmins, maxs: wmaxs } = worldmodel;
  const { clips } = world;
  const { start: tStart, end: tEnd, hit: tr } = navTraceShared;
  const G = grid;
  const gx0 = Math.floor(wmins[0] / G) - 1, gy0 = Math.floor(wmins[1] / G) - 1;
  const gw = Math.floor(wmaxs[0] / G) + 2 - gx0,
    gh = Math.floor(wmaxs[1] / G) + 2 - gy0;
  // each cell's nodes, as a list: its last node, and from each to the one before
  const cellLast = new Int32Array(gw * gh).fill(-1);
  const cellPrev: number[] = [];
  const px: number[] = [], py: number[] = [], pz: number[] = [];
  const nodeCell: number[] = [];
  const nodeClip: (NavClip | null)[] = [];
  const xs = new Float64Array(64), ys = new Float64Array(64);

  /** Whether a node in the cell stands within 20 units of height z */
  function sampledAt(cell: number, z: number): boolean {
    for (let j = cellLast[cell]; j !== -1; j = cellPrev[j]) {
      if (Math.abs(pz[j] - z) < 20) return true;
    }
    return false;
  }

  /**
   * Settles the player onto the floor from sx, sy, sz, and adds a node there.
   * False if they don't fit, so the next nudge is worth a try.
   */
  function settle(cell: number, sx: number, sy: number, sz: number): boolean {
    // The box rests up to a step above the face where it
    // overlaps a ledge, so start a step up; under a low
    // ceiling, start just above the face instead
    tStart[0] = sx;
    tStart[1] = sy;
    tStart[2] = sz + STEPSIZE + 1;
    tEnd[0] = sx;
    tEnd[1] = sy;
    tEnd[2] = sz - 16;
    let hitClip = navTrace(world, true);
    if (tr.startsolid === true || tr.allsolid === true) {
      tStart[2] = sz + 1;
      hitClip = navTrace(world, true);
    }

    if (
      tr.startsolid === true || tr.allsolid === true ||
      tr.fraction === 1 || tr.plane.normal[2] <= FLOOR_Z
    ) {
      return false;
    }
    if (navFits(world, tr.endpos) !== true) {
      return false;
    }
    const ez = tr.endpos[2];
    const fc = pointContents0(world, sx, sy, ez - 23);
    if (fc === CONTENTS_LAVA || sampledAt(cell, ez) === true) {
      return true;
    }

    cellPrev.push(cellLast[cell]);
    cellLast[cell] = px.length;
    px.push(sx);
    py.push(sy);
    pz.push(ez);
    nodeCell.push(cell);
    // the floor actually reached: next to another door's top,
    // that door may be the one stood on
    const clip = hitClip !== -1 ? clips[hitClip] : null;
    nodeClip.push(clip?.kind === CLIP_MOVER ? clip : null);
    return true;
  }

  function sampleSurface(s: number, clip: NavClip | null): void {
    const plane = surfaces.plane[s], flags = surfaces.flags[s];
    const nx = planes.normal[plane * 3], ny = planes.normal[plane * 3 + 1];
    let nz = planes.normal[plane * 3 + 2];
    const slope = nz;
    if ((flags & SURF_PLANEBACK) !== 0) {
      nz = -nz;
    }
    if (nz <= FLOOR_Z || (flags & (SURF_DRAWSKY | SURF_DRAWTURB)) !== 0) {
      return;
    }
    if (surfaces.numedges[s] > xs.length) {
      return;
    }

    const n = surfacePolygon(worldmodel, s, xs, ys);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (xs[i] < x0) x0 = xs[i];
      if (xs[i] > x1) x1 = xs[i];
      if (ys[i] < y0) y0 = ys[i];
      if (ys[i] > y1) y1 = ys[i];
    }

    const pd = planes.dist[plane];
    const dz = clip !== null ? clip.offset[2] : 0;
    // Kept inside the grid's outer cells: a door can lie outside the world's
    // box, where the player never is
    const gxEnd = Math.min(Math.floor(x1 / G), gx0 + gw - 2);
    const gyEnd = Math.min(Math.floor(y1 / G), gy0 + gh - 2);
    for (let gx = Math.max(Math.ceil(x0 / G), gx0 + 1); gx <= gxEnd; gx++) {
      for (let gy = Math.max(Math.ceil(y0 / G), gy0 + 1); gy <= gyEnd; gy++) {
        const x = gx * G, y = gy * G;
        if (inPolygon(xs, ys, n, x, y) !== true) {
          continue;
        }
        const cell = (gx - gx0) + (gy - gy0) * gw;
        const fz = (pd - nx * x - ny * y) / slope + dz;

        if (sampledAt(cell, fz + 24) === true) {
          continue;
        }

        for (let k = 0; k < NUDGES.length; k += 2) {
          const sx = x + NUDGES[k], sy = y + NUDGES[k + 1];
          const sz = (pd - nx * sx - ny * sy) / slope + dz + 24;
          if (settle(cell, sx, sy, sz) === true) break;
        }
      }
    }
  }

  for (let i = 0; i < worldmodel.nummodelsurfaces; i++) {
    sampleSurface(worldmodel.firstmodelsurface + i, null);
  }

  for (const c of clips) {
    if (c.kind !== CLIP_MOVER) {
      continue;
    }
    const sm = worldmodel.submodels[ents[c.ent].model];
    for (let i = 0; i < sm.numfaces; i++) {
      sampleSurface(sm.firstface + i, c);
    }
  }

  const nodeCount = px.length;
  const nodePos = new Float32Array(nodeCount * 3);
  const nodeFlags = new Uint8Array(nodeCount);
  const nodeEnt = new Int16Array(nodeCount).fill(-1);
  for (let i = 0; i < nodeCount; i++) {
    nodePos[i * 3] = px[i];
    nodePos[i * 3 + 1] = py[i];
    nodePos[i * 3 + 2] = pz[i];
    let f = 0;
    if (isLiquid(pointContents0(world, px[i], py[i], pz[i]))) {
      f |= NAV_NODE_WATER;
    }
    if (pointContents0(world, px[i], py[i], pz[i] - 23) === CONTENTS_SLIME) {
      f |= NAV_NODE_SLIME;
    }
    const clip = nodeClip[i];
    if (clip !== null) {
      f |= NAV_NODE_MOVER;
      nodeEnt[i] = clip.ent;
      if (ents[clip.ent].classname === "func_plat") {
        f |= NAV_NODE_PLAT;
      }
    }

    nodeFlags[i] = f;
  }

  return {
    nodes: {
      worldmodel,
      grid,
      nodeCount,
      nodePos,
      nodeFlags,
      nodeEnt,
      cellX0: gx0,
      cellY0: gy0,
      cellW: gw,
      cellH: gh,
      ...indexCells(gw * gh, nodeCell),
    },
    nodeCell,
    nodeClip,
  };
}

/** Spatial index: nodes by grid cell (CSR) */
function indexCells(
  ncells: number,
  nodeCell: readonly number[],
): Pick<NavNodes, "cellStart" | "cellNodes"> {
  const cellStart = new Int32Array(ncells + 1);
  for (let i = 0; i < nodeCell.length; i++) {
    cellStart[nodeCell[i] + 1]++;
  }
  for (let i = 0; i < ncells; i++) {
    cellStart[i + 1] += cellStart[i];
  }
  const fill = cellStart.slice(0, ncells);
  const cellNodes = new Int32Array(nodeCell.length);
  for (let i = 0; i < nodeCell.length; i++) {
    cellNodes[fill[nodeCell[i]]++] = i;
  }
  return { cellStart, cellNodes };
}

/** The nodes within reach units of a box, seen from above */
export function* nodesNear(
  nodes: NavNodes,
  mins: Vec3Read,
  maxs: Vec3Read,
  reach: number,
): Generator<number> {
  const { grid: G, cellX0, cellY0, cellW, cellH, cellStart, cellNodes } = nodes;
  const r = reach + MAX_NUDGE;
  const x0 = Math.max(Math.ceil((mins[0] - r) / G) - cellX0, 0);
  const x1 = Math.min(Math.floor((maxs[0] + r) / G) - cellX0, cellW - 1);
  const y0 = Math.max(Math.ceil((mins[1] - r) / G) - cellY0, 0);
  const y1 = Math.min(Math.floor((maxs[1] + r) / G) - cellY0, cellH - 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const cell = x + y * cellW;
      for (let j = cellStart[cell]; j < cellStart[cell + 1]; j++) {
        yield cellNodes[j];
      }
    }
  }
}

/** Whether node i's player box, grown by grow, touches a box */
export function boxTouches(
  { nodePos }: NavNodes,
  i: number,
  mins: Vec3Read,
  maxs: Vec3Read,
  grow: number,
): boolean {
  for (let k = 0; k < 3; k++) {
    const p = nodePos[i * 3 + k];
    if (
      p + playerMaxs[k] + grow < mins[k] ||
      p + playerMins[k] - grow > maxs[k]
    ) {
      return false;
    }
  }

  return true;
}

/** Whether node i stands on the top of brush entity e */
export function standsOn(samples: NavSamples, i: number, e: number): boolean {
  return samples.nodeClip[i]?.ent === e;
}
