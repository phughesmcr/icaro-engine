// Origin: Icaro
// Links the nodes of a walk graph (walk_grid.ts, step 2), one node at a time.

import { STEPSIZE } from "../../../src/sim/limits.ts";
import type { NavDoor } from "./walk_entities.ts";
import {
  NAV_LINK_DOOR,
  NAV_LINK_EXIT,
  NAV_LINK_JUMP,
  NAV_LINK_MOVER,
  NAV_LINK_PLAT,
  NAV_LINK_SLIME,
  NAV_LINK_TELEPORT,
  NAV_LINK_WATER,
  NAV_NODE_DOOR,
  NAV_NODE_EXIT,
  NAV_NODE_SLIME,
  NAV_NODE_TELEPORT,
  NAV_NODE_WATER,
  type NavGraphData,
} from "./walk_graph.ts";
import { createMoves, type NavTrigger, WALK_TELEPORTED } from "./walk_moves.ts";
import { boxTouches, type NavSamples, standsOn } from "./walk_samples.ts";
import type { NavTraceWorld } from "./walk_traces.ts";

const MAX_WATER_DROP = 4096; // longest fall or sink into liquid linked
const TELEPORT_COST = 16;

/** What linking needs to know of a graph's nodes */
export interface NavLinkInput {
  readonly world: NavTraceWorld;
  readonly samples: NavSamples;
  /** the teleporter each NAV_NODE_TELEPORT node is in (markNodes) */
  readonly nodeTele: Int16Array;
  /** in NavGraph.ents order */
  readonly triggers: readonly NavTrigger[];
}

/** Doubles the room for links */
function growLinks(graph: NavGraphData): void {
  const size = graph.linkTo.length * 2;
  const { linkTo, linkFlags, linkEnt, linkCost } = graph;
  graph.linkTo = new Int32Array(size);
  graph.linkTo.set(linkTo);
  graph.linkFlags = new Uint16Array(size);
  graph.linkFlags.set(linkFlags);
  graph.linkEnt = new Int16Array(size);
  graph.linkEnt.set(linkEnt);
  graph.linkCost = new Float32Array(size);
  graph.linkCost.set(linkCost);
}

/** Makes the function that adds a node's links to graph (NavGraph.linkNode) */
export function createLinker(
  graph: NavGraphData,
  { world, samples, nodeTele, triggers }: NavLinkInput,
): (node: number) => void {
  const { ents, opts, nodePos, nodeFlags, nodeEnt } = graph;
  const { cellStart, cellNodes, cellW } = graph;
  const { nodeCell, nodeClip } = samples;
  const moves = createMoves(world, nodePos, triggers, opts.jump);

  const doors: { ent: number; rec: NavDoor }[] = [];
  for (const [ent, rec] of ents.entries()) {
    if (
      rec.classname === "func_door" || rec.classname === "func_door_secret"
    ) {
      doors.push({ ent, rec });
    }
  }

  /** Adds a link from the node linkNode is at */
  function addLink(
    b: number,
    flags: number,
    ent: number,
    cost: number,
  ): void {
    const l = graph.linkCount++;
    if (l === graph.linkTo.length) growLinks(graph);
    graph.linkTo[l] = b;
    graph.linkFlags[l] = flags;
    graph.linkEnt[l] = ent;
    graph.linkCost[l] = cost;
  }

  function dist(a: number, b: number): number {
    const dx = nodePos[b * 3] - nodePos[a * 3];
    const dy = nodePos[b * 3 + 1] - nodePos[a * 3 + 1];
    const dz = nodePos[b * 3 + 2] - nodePos[a * 3 + 2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  /** The door whose closed position a or b touches, or -1 */
  function doorBetween(a: number, b: number): number {
    if (((nodeFlags[a] | nodeFlags[b]) & NAV_NODE_DOOR) === 0) {
      return -1;
    }
    for (const { ent, rec: { mins, maxs } } of doors) {
      if (
        (boxTouches(graph, a, mins, maxs, 0) === true ||
          boxTouches(graph, b, mins, maxs, 0) === true) &&
        standsOn(samples, a, ent) !== true && standsOn(samples, b, ent) !== true
      ) {
        return ent;
      }
    }
    return -1;
  }

  // the teleporters the node linkNode is at has links through
  const teleSeen = new Set<number>();

  /** Links node a to its neighbour b, if the player can get there */
  function linkNeighbour(a: number, b: number): void {
    const anyFlags = nodeFlags[a] | nodeFlags[b];
    const inWater = (nodeFlags[a] & NAV_NODE_WATER) !== 0;
    const dz = nodePos[b * 3 + 2] - nodePos[a * 3 + 2];
    // stairs climb a few steps per link; swimming up can climb more
    const maxrise = inWater ? 1024 : STEPSIZE * 2.5;
    // liquid breaks a fall (and swimming down is no fall)
    const maxdrop = (nodeFlags[b] & NAV_NODE_WATER) !== 0 ?
      MAX_WATER_DROP :
      opts.maxdrop;
    if (dz > maxrise || dz < -(maxdrop + STEPSIZE)) {
      return;
    }

    let flags = moves.walk(a, b, true, maxdrop);
    // floor under a door's closed position (e1m3's sinking
    // floor): reachable once the door has opened
    if (flags === -1 && (anyFlags & NAV_NODE_DOOR) !== 0) {
      flags = moves.walk(a, b, false, maxdrop);
      if (flags >= 0) {
        flags |= NAV_LINK_DOOR;
      }
    }

    const { touched } = moves;
    if (flags === WALK_TELEPORTED) {
      // walked or fell into a teleporter
      if (
        touched?.rec.classname === "trigger_teleport" &&
        teleSeen.has(touched.ent) !== true
      ) {
        teleSeen.add(touched.ent);
        addLink(
          touched.rec.destNode,
          NAV_LINK_TELEPORT,
          touched.ent,
          TELEPORT_COST,
        );
      }
      return;
    }

    if (flags < 0 && inWater) {
      flags = moves.swim(a, b);
    }
    if (flags < 0 && opts.jump > 0 && !inWater) {
      flags = moves.jump(a, b);
    }
    if (flags < 0) {
      return;
    }

    let ent = -1;
    let cost = dist(a, b);
    if ((flags & NAV_LINK_JUMP) !== 0) {
      cost += 32;
    }
    const door = doorBetween(a, b);
    if (door !== -1) {
      flags |= NAV_LINK_DOOR;
      ent = door;
      cost += 32;
    }

    // the mover is what b (or a) stands on: nodeEnt may name a
    // button or trigger instead
    if ((flags & NAV_LINK_MOVER) !== 0 && ent === -1) {
      ent = (nodeClip[b] ?? nodeClip[a])?.ent ?? -1;
    }
    if ((flags & NAV_LINK_EXIT) !== 0 && touched !== null) {
      // reaching b this way changes level (e1m6 falls into it)
      ent = touched.ent;
      nodeFlags[b] |= NAV_NODE_EXIT;
      nodeEnt[b] = touched.ent;
    }
    if ((anyFlags & NAV_NODE_WATER) !== 0) {
      flags |= NAV_LINK_WATER;
      cost *= 1.5;
    }

    if ((anyFlags & NAV_NODE_SLIME) !== 0) {
      flags |= NAV_LINK_SLIME;
    }
    if ((flags & NAV_LINK_SLIME) !== 0) {
      cost = cost * 4 + 64;
    }
    addLink(b, flags, ent, cost);
  }

  /** Links node a to the neighbours the player can get to from it */
  function linkMoves(a: number): void {
    // a node in a teleporter leads only to its destination
    // (one whose destination has no node walks on as usual)
    if ((nodeFlags[a] & NAV_NODE_TELEPORT) !== 0) {
      const ent = nodeTele[a], tele = ents[ent];
      if (tele.classname === "trigger_teleport" && tele.destNode >= 0) {
        addLink(tele.destNode, NAV_LINK_TELEPORT, ent, TELEPORT_COST);
        return;
      }
    }

    teleSeen.clear();
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) {
          continue;
        }
        // no node is in the grid's outer cells, so every neighbour is on it
        const near = nodeCell[a] + ox + oy * cellW;
        for (let j = cellStart[near]; j < cellStart[near + 1]; j++) {
          linkNeighbour(a, cellNodes[j]);
        }
      }
    }
  }

  /** Links a node on a plat to the same place at the plat's other height */
  function linkPlatRides(a: number): void {
    const clip = nodeClip[a];
    if (clip === null || ents[clip.ent].classname !== "func_plat") {
      return;
    }
    const cell = nodeCell[a];
    for (let j = cellStart[cell]; j < cellStart[cell + 1]; j++) {
      const b = cellNodes[j];
      const other = nodeClip[b];
      if (
        other === null || other.ent !== clip.ent ||
        other.platLow === clip.platLow
      ) {
        continue;
      }
      const cost = Math.abs(nodePos[a * 3 + 2] - nodePos[b * 3 + 2]) + 64;
      addLink(b, NAV_LINK_PLAT | NAV_LINK_MOVER, clip.ent, cost);
    }
  }

  return function linkNode(a: number): void {
    graph.linkStart[a] = graph.linkCount;
    linkMoves(a);
    linkPlatRides(a);
    graph.linkEnd[a] = graph.linkCount;
  };
}
