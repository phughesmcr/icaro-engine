/**
 * The 2021 rerelease's navigation graph for the running map
 * (docs/design/rerelease-bots-nav.md, "Loading for a map"). `svSpawnServer`
 * loads `bots/navigation/<map>.nav` once the map's entities have spawned,
 * ties each of the graph's edicts to the brush entity it stands for, and
 * builds a grid for nearest-node queries. The graph lives in `sv.nav`, so
 * the next spawn drops it. Nothing reads it yet: `ex_walkpathtogoal` (PR 3)
 * and bots (PR 4) will.
 *
 * KEX is closed source; how it matches its edicts to entities is unknown,
 * so the matching here is Icaro's (inferred from the shipped graphs).
 *
 * Origin: Icaro
 *
 * @module
 */

import { conDPrintf, conPrintf } from "../console/print.ts";
import {
  type KexNav,
  KexNavError,
  kexNavFileName,
  parseKexNav,
} from "../fs/nav/kex_nav.ts";
import { comFindFile } from "../fs/game_files.ts";
import { prEdictNum } from "../vm/progs.ts";
import { sv } from "./state.ts";

/** How a graph edict found its entity: `NAV_MATCH_*`. */
export const NAV_MATCH_NONE = 0;
/** The entity's box, where it spawned, is the edict's box. */
export const NAV_MATCH_EXACT = 1;
/** Same size and the same horizontal footprint (a plat, a lift, a door). */
export const NAV_MATCH_FOOTPRINT = 2;
/** Same size, elsewhere: the nearest (a button, a train, a secret door). */
export const NAV_MATCH_NEAREST = 3;

/** Units the graph's boxes reach beyond a brush model's bounds. */
const BOX_MARGIN = 2;
/** Per axis, how far a box's size may differ from the entity's. */
const SIZE_TOLERANCE = 2.5;
/**
 * Per coordinate, how far a box may sit from the entity's and still match.
 * A trigger's boxes are widened by 1, not `BOX_MARGIN`.
 */
const POSITION_TOLERANCE = 1.5;
/** Grid cell size, in world units. */
const NAV_CELL = 256;
/**
 * Most cells on a side: a BSP2 map's 131072 units, and some to spare. Nodes
 * beyond (a broken file's) go in the edge cells.
 */
const NAV_MAX_CELLS = 1024;

/** Brush entities a graph edict may stand for. */
export interface NavCandidates {
  count: number;
  /** Edict number per candidate. */
  entity: Int32Array;
  /** `modelindex` per candidate. */
  model: Int32Array;
  /** mins then maxs per candidate: origin plus the entity's mins and maxs. */
  box: Float32Array;
}

/** Each graph edict's entity, as `resolveNavEdicts` found it. */
export interface NavEdictMatch {
  /** Edict number per graph edict, or -1. */
  readonly entity: Int32Array;
  /**
   * The entity's `modelindex` at spawn per graph edict, or 0: a reader can
   * check the edict is still the same entity (a loaded game replaces them).
   */
  readonly model: Int32Array;
  /** `NAV_MATCH_*` per graph edict. */
  readonly match: Uint8Array;
}

/**
 * Node indices bucketed by a horizontal grid of `NAV_CELL` units:
 * `cellNodes[cellStart[c]]` to `cellNodes[cellStart[c + 1] - 1]` are cell
 * `c`'s, with `c = y * cellsX + x`.
 */
export interface NavGrid {
  readonly minX: number;
  readonly minY: number;
  readonly cellsX: number;
  readonly cellsY: number;
  readonly cellStart: Int32Array;
  readonly cellNodes: Uint16Array;
}

/** A map's graph, ready for the server. */
export interface ServerNav extends NavEdictMatch {
  /** The file it came from, for messages. */
  readonly name: string;
  readonly graph: KexNav;
  readonly grid: NavGrid;
}

/**
 * Ties each graph edict to a candidate whose box is the edict's box less
 * `BOX_MARGIN` (within `SIZE_TOLERANCE` per axis): the one at the same
 * place, else one with the same horizontal footprint, else the nearest by
 * centre. Ties go to the lowest candidate. A candidate with no model (a
 * trigger) matches only in place. An edict with no such candidate gets -1. (inferred: the boxes are KEX's, at some position the
 * entity takes)
 */
export function resolveNavEdicts(
  graph: KexNav,
  candidates: NavCandidates,
): NavEdictMatch {
  const count = graph.edictCount;
  const entity = new Int32Array(count).fill(-1);
  const model = new Int32Array(count);
  const match = new Uint8Array(count);
  const box = graph.edictBox;
  const cbox = candidates.box;
  for (let e = 0; e < count; e++) {
    const b = e * 6;
    let best = -1;
    let bestMatch = NAV_MATCH_NONE;
    let bestDist = Infinity;
    for (let c = 0; c < candidates.count; c++) {
      const k = c * 6;
      let sized = true;
      for (let i = 0; i < 3; i++) {
        const size = box[b + 3 + i] - box[b + i] - 2 * BOX_MARGIN;
        const csize = cbox[k + 3 + i] - cbox[k + i];
        if (Math.abs(size - csize) > SIZE_TOLERANCE) sized = false;
      }
      if (sized === false) continue;
      let footprint = true;
      let exact = true;
      for (let i = 0; i < 6; i++) {
        const margin = i < 3 ? -BOX_MARGIN : BOX_MARGIN;
        const near =
          Math.abs(box[b + i] - (cbox[k + i] + margin)) <= POSITION_TOLERANCE;
        if (near === false) {
          exact = false;
          if (i !== 2 && i !== 5) footprint = false;
        }
      }
      const kind = exact === true ?
        NAV_MATCH_EXACT :
        footprint === true ?
        NAV_MATCH_FOOTPRINT :
        NAV_MATCH_NEAREST;
      // A model-less candidate (a trigger) doesn't move, so it matches only
      // in place: elsewhere its box is a moving entity's of the same size
      // (a secret door's, beside its trigger_secret)
      if (kind !== NAV_MATCH_EXACT && candidates.model[c] === 0) continue;
      let dist = 0;
      for (let i = 0; i < 3; i++) {
        const d = (box[b + i] + box[b + 3 + i]) -
          (cbox[k + i] + cbox[k + 3 + i]);
        dist += d * d;
      }
      if (
        best === -1 || kind < bestMatch ||
        (kind === bestMatch && dist < bestDist)
      ) {
        best = c;
        bestMatch = kind;
        bestDist = dist;
      }
    }
    if (best !== -1) {
      entity[e] = candidates.entity[best];
      model[e] = candidates.model[best];
      match[e] = bestMatch;
    }
  }
  return { entity, model, match };
}

/** Buckets a graph's nodes by `NAV_CELL` cells of x and y. */
export function buildNavGrid(graph: KexNav): NavGrid {
  const n = graph.nodeCount;
  const origin = graph.nodeOrigin;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = origin[i * 3];
    const y = origin[i * 3 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  // a broken file's far or NaN origins don't stretch the grid
  const limit = (NAV_MAX_CELLS / 2) * NAV_CELL;
  minX = Math.floor(Math.max(-limit, minX));
  minY = Math.floor(Math.max(-limit, minY));
  maxX = Math.min(limit, maxX);
  maxY = Math.min(limit, maxY);
  if (!(minX <= maxX)) minX = maxX = 0;
  if (!(minY <= maxY)) minY = maxY = 0;
  const cellsX = Math.min(
    NAV_MAX_CELLS,
    Math.floor((maxX - minX) / NAV_CELL) + 1,
  );
  const cellsY = Math.min(
    NAV_MAX_CELLS,
    Math.floor((maxY - minY) / NAV_CELL) + 1,
  );
  const cells = cellsX * cellsY;
  const cellOf = new Int32Array(n);
  const cellStart = new Int32Array(cells + 1);
  for (let i = 0; i < n; i++) {
    // NaN goes to cell 0 too
    const cx = Math.min(
      cellsX - 1,
      Math.max(0, Math.floor((origin[i * 3] - minX) / NAV_CELL)),
    ) | 0;
    const cy = Math.min(
      cellsY - 1,
      Math.max(0, Math.floor((origin[i * 3 + 1] - minY) / NAV_CELL)),
    ) | 0;
    cellOf[i] = cy * cellsX + cx;
    cellStart[cellOf[i] + 1]++;
  }
  for (let c = 0; c < cells; c++) cellStart[c + 1] += cellStart[c];
  const fill = cellStart.slice(0, cells);
  const cellNodes = new Uint16Array(n);
  for (let i = 0; i < n; i++) cellNodes[fill[cellOf[i]]++] = i;
  return { minX, minY, cellsX, cellsY, cellStart, cellNodes };
}

/** The squared distance of the best node so far in `navNearestEdictNode`. */
let nearestDist = 0;
/** The best node so far in `navNearestEdictNode`, or -1. */
let nearestNode = -1;

/** Checks one cell's nodes against the best so far. */
function nearestInCell(
  nav: ServerNav,
  cell: number,
  x: number,
  y: number,
  z: number,
  accept: ((node: number) => boolean) | null,
): void {
  const { cellStart, cellNodes } = nav.grid;
  const origin = nav.graph.nodeOrigin;
  for (let j = cellStart[cell]; j < cellStart[cell + 1]; j++) {
    const node = cellNodes[j];
    const dx = origin[node * 3] - x;
    const dy = origin[node * 3 + 1] - y;
    const dz = origin[node * 3 + 2] - z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d >= nearestDist) continue;
    if (accept !== null && accept(node) === false) continue;
    nearestDist = d;
    nearestNode = node;
  }
}

/**
 * The node nearest to a point within `maxDist` units (straight-line), among
 * those `accept` takes, or -1. Allocates nothing: pass a long-lived
 * `accept` (a trace test, say) or null.
 */
export function navNearestEdictNode(
  nav: ServerNav,
  x: number,
  y: number,
  z: number,
  maxDist: number,
  accept: ((node: number) => boolean) | null,
): number {
  const { minX, minY, cellsX, cellsY } = nav.grid;
  const cx = Math.floor((x - minX) / NAV_CELL);
  const cy = Math.floor((y - minY) / NAV_CELL);
  const rings = Math.max(
    Math.abs(cx),
    Math.abs(cx - cellsX + 1),
    Math.abs(cy),
    Math.abs(cy - cellsY + 1),
  );
  nearestDist = maxDist * maxDist;
  nearestNode = -1;
  // A node in ring r is at least (r - 1) cells away horizontally
  for (let r = 0; r <= rings; r++) {
    const reach = (r - 1) * NAV_CELL;
    if (r > 1 && reach * reach >= nearestDist) break;
    const y0 = Math.max(0, cy - r);
    const y1 = Math.min(cellsY - 1, cy + r);
    for (let gy = y0; gy <= y1; gy++) {
      const edge = gy === cy - r || gy === cy + r;
      if (edge === true) {
        const x0 = Math.max(0, cx - r);
        const x1 = Math.min(cellsX - 1, cx + r);
        for (let gx = x0; gx <= x1; gx++) {
          nearestInCell(nav, gy * cellsX + gx, x, y, z, accept);
        }
        continue;
      }
      if (cx - r >= 0 && cx - r < cellsX) {
        nearestInCell(nav, gy * cellsX + cx - r, x, y, z, accept);
      }
      if (r > 0 && cx + r >= 0 && cx + r < cellsX) {
        nearestInCell(nav, gy * cellsX + cx + r, x, y, z, accept);
      }
    }
  }
  return nearestNode;
}

/**
 * The running map's entities a graph edict may stand for, in edict order:
 * those with a brush model (`*n`), and those with no model and a box. A
 * trigger is one of the latter: it drops its model once `setmodel` has
 * sized it, and the shipped graphs tie links to shootable ones. (inferred)
 */
function brushCandidates(): NavCandidates {
  const entity: number[] = [];
  const model: number[] = [];
  const box: number[] = [];
  for (let i = 1; i < sv.numEdicts; i++) {
    const ent = prEdictNum(i);
    if (ent.free === true) continue;
    const v = ent.v;
    const { origin, mins, maxs } = v;
    const index = v.modelindex | 0;
    if (index > 0) {
      const mod = sv.models[index];
      if (mod === null || mod === undefined || mod.name.charAt(0) !== "*") {
        continue;
      }
    } else if (
      maxs[0] <= mins[0] || maxs[1] <= mins[1] || maxs[2] <= mins[2]
    ) {
      continue;
    }
    entity.push(i);
    model.push(index);
    box.push(
      origin[0] + mins[0],
      origin[1] + mins[1],
      origin[2] + mins[2],
      origin[0] + maxs[0],
      origin[1] + maxs[1],
      origin[2] + maxs[2],
    );
  }
  return {
    count: entity.length,
    entity: new Int32Array(entity),
    model: new Int32Array(model),
    box: new Float32Array(box),
  };
}

/**
 * Loads the running map's graph into `sv.nav`, or leaves it null: no file,
 * a file from a game directory lower in the search path than the map's
 * `.bsp` (as Quakespasm-Spiked's `Mod_LoadLighting` takes a `.lit`), or a
 * broken one, which says why once. Called by `svSpawnServer` once the
 * entities have spawned.
 */
export function svLoadNav(): void {
  sv.nav = null;
  const name = kexNavFileName(sv.modelname);
  if (name === null) return;
  const file = comFindFile(name);
  if (file === null) return;
  const map = comFindFile(sv.modelname);
  if (map !== null && file.pathId < map.pathId) {
    conDPrintf("ignored %s from a gamedir with lower priority\n", name);
    return;
  }
  let graph: KexNav;
  try {
    graph = parseKexNav(file.data.subarray(0, file.size));
  } catch (e) {
    if (e instanceof KexNavError) {
      conPrintf("%s: %s\n", name, e.message);
      return;
    }
    throw e;
  }
  const edicts = resolveNavEdicts(graph, brushCandidates());
  sv.nav = { name, graph, grid: buildNavGrid(graph), ...edicts };
  conDPrintf(
    "%s loaded: %d nodes, %d links\n",
    name,
    graph.nodeCount,
    graph.linkCount,
  );
}
