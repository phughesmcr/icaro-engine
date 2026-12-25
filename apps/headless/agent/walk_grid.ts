// Origin: Icaro
// Navigation graph for agents: walkable points sampled from a map's BSP,
// linked where the player can walk or drop between them, with A* queries.
//
// Web-only addition: not in id's C. Quake has no navigation mesh (the 2021
// rerelease's bot .nav files, src/fs/nav/kex_nav.ts, are commercial
// data and cover only its own maps), so the graph is generated here from the
// loaded world model, at map load in agent games
// (apps/headless/agent/level_graph.ts builds it on the level
// event, and apps/headless/agent/macros.ts's goto follows it).
// Nothing here touches window or document.
//
// How the graph is built (navBuild), a file a step, on what walk_entities.ts
// reads and walk_traces.ts traces:
//   1. Floor faces (plane normal z > 0.7, not sky or liquid) of the world,
//      and the tops of doors and plats in their map positions, are sampled
//      on a grid (opts.grid, default 32 units). Each sample is settled onto
//      the floor with a hull 1 (player box) trace, and dropped if the player
//      box doesn't fit there. Samples nudged up to 16 units from the grid
//      point keep narrow places connected.
//   2. Each node is linked to the nodes in the 8 neighbouring grid cells
//      that the player can walk to, when a query first reaches it: most of a
//      large map's floor can be out of the player's reach (terrain under the
//      sky, say), and links cost far more than nodes. The move is simulated in steps of at
//      most 16 units (step up 18, move, settle down), as SV_StepMove does,
//      so stairs work and gaps in the floor break the link. A walk that
//      falls more than 18 units is a drop: a one-way link. From a node in
//      liquid, a higher neighbour near the surface is a swim link. A
//      neighbour the walk can't reach may be a jump link: up a ledge of up
//      to opts.jump (40) units, or over a short gap.
//   3. Entities from the entity lump mark nodes and links: func_door and
//      func_door_secret (links through a closed door's position), func_plat
//      (ride links between the plat's top and bottom positions),
//      trigger_teleport (links to the destination), trigger_changelevel
//      (exit nodes) and func_button (nodes that touch one).
//
// Brush entities are not in the world's clipping hull, so traces check
// their submodel hulls too: func_wall always blocks; doors and plats are
// only floors (a closed door doesn't block a link through it, but a bridge
// can be walked on), and a lowered plat also blocks nodes inside it.
//
// Coordinates are player origins (feet + 24), as the server stores them.
//
// walk_graph.ts describes the finished graph, and walk_plan.ts plans on it.

import type { Model } from "../../../src/sim/model/types.ts";
import { playerMaxs } from "../../../src/sim/pmove/pmove_state.ts";
import { type NavEntities, navEntities } from "./walk_entities.ts";
import type {
  NavGraph,
  NavGraphData,
  NavNodes,
  NavOptsFull,
} from "./walk_graph.ts";
import { createLinker } from "./walk_links.ts";
import { markNodes } from "./walk_marks.ts";
import type { NavTrigger } from "./walk_moves.ts";
import { navNearestNode } from "./walk_plan.ts";
import {
  isBrushModel,
  MAX_NUDGE,
  nodesNear,
  sampleFloors,
} from "./walk_samples.ts";
import { indexClips, navClips, type NavTraceWorld } from "./walk_traces.ts";

const FIRST_LINKS = 1024; // room for links, doubled as needed

const DEFAULT_OPTS: NavOptsFull = {
  grid: 32, // sample spacing, units
  maxdrop: 256, // longest drop linked (fall damage starts near 270)
  jump: 40, // highest jump linked (a standing jump peaks near 45); 0 for none
  skill: 1, // entity lump filter, as edLoadFromFile
  deathmatch: false,
};

/**
 * Finds each teleporter's destination node (NavTeleporter.destNode). Returns
 * the triggers a walk can pass through.
 */
function findTriggers(
  nodes: NavNodes,
  { ents, byTargetname }: NavEntities,
): NavTrigger[] {
  const triggers: NavTrigger[] = [];
  for (const [ent, rec] of ents.entries()) {
    if (rec.classname === "trigger_changelevel") {
      triggers.push({ ent, rec });
      continue;
    }

    if (
      rec.classname !== "trigger_teleport" || rec.targetname !== null ||
      rec.target === null
    ) {
      continue;
    }
    const named = byTargetname.get(rec.target);
    const to = named !== undefined ? ents[named[0]] : undefined;
    if (to?.classname !== "info_teleport_destination") {
      continue;
    }
    rec.destNode = navNearestNode(nodes, to.dest, 128);
    if (rec.destNode >= 0) {
      triggers.push({ ent, rec });
    }
  }
  return triggers;
}

/** The nodes a move into an exit can start from, in order */
function nodesNearExits(
  nodes: NavNodes,
  triggers: readonly NavTrigger[],
): number[] {
  const near = new Set<number>();
  for (const { rec: { classname, mins, maxs } } of triggers) {
    if (classname !== "trigger_changelevel") {
      continue;
    }
    // a move goes to the next cell, and its ends can be nudged apart
    const reach = playerMaxs[0] + nodes.grid + 2 * MAX_NUDGE;
    for (const i of nodesNear(nodes, mins, maxs, reach)) near.add(i);
  }
  return [...near].sort((a, b) => a - b);
}

/**
 * Builds the walk graph for a loaded brush model (sv.worldmodel or
 * cl.worldmodel). opts: those left out take DEFAULT_OPTS.
 */
export function navBuild(
  worldmodel: Model,
  opts: Partial<NavOptsFull> = {},
): NavGraph {
  if (!isBrushModel(worldmodel)) {
    throw new Error(worldmodel.name + " is not a map");
  }
  const o = { ...DEFAULT_OPTS, ...opts };
  const { submodels, hulls, mins, maxs } = worldmodel;
  const entities = navEntities(worldmodel.entities, submodels, o);
  const { ents } = entities;
  const clips = navClips(ents, submodels);
  const world: NavTraceWorld = {
    hull0: hulls[0],
    hull1: hulls[1],
    clips,
    index: indexClips(clips, mins, maxs),
  };

  const samples = sampleFloors(worldmodel, world, ents, o.grid);
  const { nodes } = samples;
  const nodeTele = markNodes(world, samples, ents);
  const triggers = findTriggers(nodes, entities);

  const { nodeCount } = nodes;
  const data: NavGraphData = {
    ...nodes,
    name: worldmodel.name,
    opts: o,
    linkCount: 0,
    linkStart: new Int32Array(nodeCount).fill(-1),
    linkEnd: new Int32Array(nodeCount).fill(-1),
    linkTo: new Int32Array(FIRST_LINKS),
    linkFlags: new Uint16Array(FIRST_LINKS),
    linkEnt: new Int16Array(FIRST_LINKS),
    linkCost: new Float32Array(FIRST_LINKS),
    avoid: null,
    ents,
    path: {
      count: 0,
      cost: 0,
      node: new Int32Array(nodeCount),
      pos: new Float32Array(nodeCount * 3),
      flags: new Uint16Array(nodeCount),
    },
  };
  // the same object: the linker adds links to the graph it is part of
  const graph: NavGraph = Object.assign(data, {
    linkNode: createLinker(data, { world, samples, nodeTele, triggers }),
  });

  // Linking marks the nodes that a move into an exit ends at, and the marks
  // have to be there before any query: link the nodes near exits now. In node
  // order, as the last mark on a node stays
  for (const i of nodesNearExits(nodes, triggers)) graph.linkNode(i);

  return graph;
}
