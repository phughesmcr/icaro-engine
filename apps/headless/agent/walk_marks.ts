// Origin: Icaro
// Marks the nodes of a walk graph (walk_grid.ts, step 3) that are at a door,
// button, teleporter or exit.

import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import { playerMaxs, playerMins } from "../../../src/sim/pmove/pmove_state.ts";
import type { NavEnt, NavMarker } from "./walk_entities.ts";
import {
  NAV_NODE_BUTTON,
  NAV_NODE_DOOR,
  NAV_NODE_EXIT,
  NAV_NODE_TELEPORT,
} from "./walk_graph.ts";
import {
  boxTouches,
  type NavSamples,
  nodesNear,
  standsOn,
} from "./walk_samples.ts";
import { navTrace, navTraceShared, type NavTraceWorld } from "./walk_traces.ts";

interface NavMark {
  classname: NavMarker["classname"];
  flag: number;
  /**
   * also marks nodes a grid step away that can walk into it (slipgates and
   * buttons sit in wall openings)
   */
  reach: boolean;
}

/** In order: the last mark on a node names its entity */
const MARKS: readonly NavMark[] = [
  { classname: "func_button", flag: NAV_NODE_BUTTON, reach: true },
  { classname: "func_door", flag: NAV_NODE_DOOR, reach: false },
  { classname: "func_door_secret", flag: NAV_NODE_DOOR, reach: false },
  { classname: "trigger_changelevel", flag: NAV_NODE_EXIT, reach: true },
  { classname: "trigger_teleport", flag: NAV_NODE_TELEPORT, reach: true },
];

// True if the player can walk from node i into the box (within reach):
// a clear trace to the nearest origin where the player box touches it
function canReach(
  world: NavTraceWorld,
  nodePos: Vec3Read,
  i: number,
  mins: Vec3Read,
  maxs: Vec3Read,
): boolean {
  const { start: tStart, end: tEnd, hit: tr } = navTraceShared;
  for (let k = 0; k < 3; k++) {
    const p = nodePos[i * 3 + k];
    const lo = mins[k] - playerMaxs[k], hi = maxs[k] - playerMins[k];
    tStart[k] = p;
    tEnd[k] = k === 2 ? p : Math.min(Math.max(p, lo), hi);
  }

  if (
    nodePos[i * 3 + 2] < mins[2] - playerMaxs[2] ||
    nodePos[i * 3 + 2] > maxs[2] - playerMins[2]
  ) {
    return false;
  }
  navTrace(world, false);
  return tr.startsolid !== true && tr.fraction === 1;
}

/**
 * Marks the nodes at each entity, and counts them on it. Returns the
 * teleporter each NAV_NODE_TELEPORT node is in, by node.
 */
export function markNodes(
  world: NavTraceWorld,
  samples: NavSamples,
  ents: readonly NavEnt[],
): Int16Array {
  const { nodes } = samples;
  const { grid, nodePos, nodeFlags, nodeEnt } = nodes;
  const nodeTele = new Int16Array(nodes.nodeCount);
  for (const { classname, flag, reach } of MARKS) {
    for (const [e, rec] of ents.entries()) {
      if (rec.classname !== classname) {
        continue;
      }
      // triggers.qc teleport_touch: a teleporter with a targetname
      // works only just after it is fired (monster spawns)
      if (rec.classname === "trigger_teleport" && rec.targetname !== null) {
        continue;
      }
      const { mins, maxs } = rec;
      for (const i of nodesNear(nodes, mins, maxs, playerMaxs[0] + grid)) {
        if (
          boxTouches(nodes, i, mins, maxs, 0) !== true &&
          (reach !== true || boxTouches(nodes, i, mins, maxs, grid) !== true ||
            canReach(world, nodePos, i, mins, maxs) !== true)
        ) {
          continue;
        }
        // a door's own top isn't "at" the door
        if (flag === NAV_NODE_DOOR && standsOn(samples, i, e) === true) {
          continue;
        }
        nodeFlags[i] |= flag;
        nodeEnt[i] = e;
        if (flag === NAV_NODE_TELEPORT) {
          nodeTele[i] = e;
        }
        rec.nodes++;
      }
    }
  }
  return nodeTele;
}
