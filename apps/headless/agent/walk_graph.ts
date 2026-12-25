// Origin: Icaro
// The agent's walk graph: its nodes, links and paths, and what their flags
// mean. walk_grid.ts builds one and says how; walk_plan.ts plans on it.

import type { Model } from "../../../src/sim/model/types.ts";
import type { NavEnt, NavSpawnFilter } from "./walk_entities.ts";

// Node flags
export const NAV_NODE_WATER = 1; // origin is in liquid
export const NAV_NODE_SLIME = 2; // feet are in slime
export const NAV_NODE_DOOR = 4; // player box touches a door's closed position
export const NAV_NODE_PLAT = 8; // stands on a plat (top or bottom position)
export const NAV_NODE_TELEPORT = 16; // inside a trigger_teleport
export const NAV_NODE_EXIT = 32; // inside a trigger_changelevel
export const NAV_NODE_BUTTON = 64; // player box touches a func_button
export const NAV_NODE_MOVER = 128; // stands on a door or plat, not the world

// Link flags
export const NAV_LINK_DROP = 1; // falls more than a step: one-way
export const NAV_LINK_DOOR = 2; // passes through a door's closed position
export const NAV_LINK_PLAT = 4; // rides a plat up or down
export const NAV_LINK_TELEPORT = 8; // through a teleporter
export const NAV_LINK_MOVER = 16; // walks on a door or plat (a bridge)
export const NAV_LINK_SLIME = 32; // touches slime
export const NAV_LINK_WATER = 64; // touches water
export const NAV_LINK_SWIM = 128; // swims up out of liquid
export const NAV_LINK_EXIT = 256; // passes through a trigger_changelevel
export const NAV_LINK_JUMP = 512; // needs a jump (up a ledge or over a gap)

/** navBuild options with the defaults filled in */
export interface NavOptsFull extends NavSpawnFilter {
  /** sample spacing, units */
  grid: number;
  /** longest drop linked */
  maxdrop: number;
  /** highest jump linked; 0 for none */
  jump: number;
}

/** The path a query returns, overwritten by the next query on its graph */
export interface NavPath {
  count: number;
  cost: number;
  node: Int32Array;
  /** xyz triples */
  pos: Float32Array;
  /** the link flags used to reach each waypoint */
  flags: Uint16Array;
}

/** What queries go around if they can (NavGraph.avoid) */
export interface NavAvoid {
  /** NavGraph.ents indices: the links through them, and into nodes they mark */
  readonly ents: readonly number[];
  readonly links: readonly number[];
  /** what each adds to a link's cost */
  readonly cost: number;
}

/** The places the player can stand, and which are near each other */
export interface NavNodes {
  /** the map they are in */
  worldmodel: Model;
  grid: number;
  nodeCount: number;
  /** xyz triples */
  nodePos: Float32Array;
  nodeFlags: Uint8Array;
  /** the entity that marks each node, or that it stands on: NavGraph.ents index, or -1 */
  nodeEnt: Int16Array;
  /** Cells are CSR arrays: cell c's nodes are cellNodes[cellStart[c]] up to cellStart[c + 1] */
  cellX0: number;
  cellY0: number;
  cellW: number;
  cellH: number;
  cellStart: Int32Array;
  cellNodes: Int32Array;
}

/** A walk graph whose links nothing can add to yet (createLinker) */
export interface NavGraphData extends NavNodes {
  name: string;
  opts: NavOptsFull;
  /** the links so far: the arrays below can be longer */
  linkCount: number;
  linkStart: Int32Array;
  linkEnd: Int32Array;
  linkTo: Int32Array;
  linkFlags: Uint16Array;
  linkEnt: Int16Array;
  linkCost: Float32Array;
  avoid: NavAvoid | null;
  ents: NavEnt[];
  path: NavPath;
}

/**
 * A walk graph (navBuild). Node n's links are linkStart[n] up to linkEnd[n];
 * both are -1 until a query or navLinkAll links it.
 */
export interface NavGraph extends NavGraphData {
  /** Adds the links of a node that has none yet */
  linkNode: (node: number) => void;
}

/** Links every node, for a reader of the whole graph: slow on a large map */
export function navLinkAll(graph: NavGraph): void {
  for (let n = 0; n < graph.nodeCount; n++) {
    if (graph.linkEnd[n] === -1) graph.linkNode(n);
  }
}

/**
 * Connected components with links taken as two-way; for diagnostics. Returns
 * an Int32Array of component ids (allocates).
 */
export function navComponents(graph: NavGraph): Int32Array {
  navLinkAll(graph);
  const N = graph.nodeCount;
  const parent = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    parent[i] = i;
  }
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }

    return i;
  };

  for (let a = 0; a < N; a++) {
    for (let l = graph.linkStart[a]; l < graph.linkEnd[a]; l++) {
      const ra = find(a), rb = find(graph.linkTo[l]);
      if (ra !== rb) {
        parent[ra] = rb;
      }
    }
  }

  for (let i = 0; i < N; i++) {
    parent[i] = find(i);
  }
  return parent;
}
