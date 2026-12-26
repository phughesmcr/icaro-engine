// Navigation graph (apps/headless/agent/walk_grid.ts) on the data's level map
// (GD_MAPS.level in
// src/platform/deno/game_data.ts; the expectations are LibreQuake's lq_e1m1): the built
// graph, paths from the player start to the exit and to items, and waypoint
// sanity. The teleporter is on another map, TELEPORT_MAP. Build time is
// tools/bench/nav_bench.ts's.

// walk_grid.ts first: it must load on its own, as the browser and tools use it
import { navBuild } from "../../agent/walk_grid.ts";
import {
  NAV_LINK_DOOR,
  NAV_LINK_DROP,
  NAV_LINK_JUMP,
  NAV_LINK_PLAT,
  NAV_LINK_SWIM,
  NAV_LINK_TELEPORT,
  NAV_NODE_EXIT,
  NAV_NODE_TELEPORT,
  navComponents,
  type NavGraph,
  navLinkAll,
  type NavPath,
} from "../../agent/walk_graph.ts";
import {
  navFindPath,
  navFindPathNodes,
  navNearestNode,
} from "../../agent/walk_plan.ts";
import { comEnsureFile } from "../../../../src/fs/game_files.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";
import { comInitArgv } from "../../../../src/console/args.ts";
import { memoryInit } from "../../../../src/console/flush_command.ts";
import { modForName, modInit } from "../../../../src/sim/model/load.ts";
import type { Model } from "../../../../src/sim/model/types.ts";
import { cls } from "../../../../src/client/session.ts";
import { ca_dedicated } from "../../../../src/host/client_port.ts";
import type { Vec3Read } from "../../../../src/sim/mathlib.ts";
import {
  assert,
  assertEqual,
  assertExists,
} from "../../../../tests/support/assert.ts";
import { TD_Mount } from "../../../../tests/support/test_data.ts";
import "../../../../tests/support/model_bind.ts";

const MAP = GD_MAPS.level;

// lq_e1m1's trigger_teleports are deathmatch-only (spawnflags 1792), so the
// walk graph has none. lq_e1m2's first one is untargeted and always there.
const TELEPORT_MAP = "lq_e1m2";

// lq_e1m1's info_player_start, and items where the server puts them
const START = [968, 1456, 88];
const ITEMS = {
  item_armor2: [528, 16, 160],
  weapon_nailgun: [-1872, 640, 192],
  item_artifact_super_damage: [-1040, 464, 216],
  item_health: [-912, -672, 32],
};

// Quiet the engine's console output ("backup past 0" from hull traces)
async function quietly<T>(fn: () => T | Promise<T>): Promise<T> {
  const log = console.log, debug = console.debug;
  console.log = () => {};
  console.debug = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    console.debug = debug;
  }
}

const worlds = new Map<string, Model>();
async function load_map(map: string): Promise<Model> {
  const loaded = worlds.get(map);
  if (loaded !== undefined) return loaded;
  const file = "maps/" + map + ".bsp";
  const state = cls.state;
  return await quietly(async () => {
    comInitArgv(["nav_test"]);
    memoryInit();
    modInit();
    // the repository's data alone (TD_Mount)
    await TD_Mount();
    assert(await comEnsureFile(file) === true, map + " present");
    cls.state = ca_dedicated; // no textures: as the Deno server loads maps
    try {
      const world = modForName(file, true);
      worlds.set(map, world);
      return world;
    } finally {
      cls.state = state;
    }
  });
}

const loadLevel = () => load_map(MAP);

let graph: NavGraph | null = null;
// The whole graph, every node linked
async function build(): Promise<NavGraph> {
  if (graph === null) {
    const w = await loadLevel();
    graph = await quietly(() => build_linked(w));
  }

  return graph;
}

function build_linked(world: Model): NavGraph {
  const g = navBuild(world);
  navLinkAll(g);
  return g;
}

// The path between two points, which there must be
function path_to(
  g: NavGraph,
  from: Vec3Read,
  to: Vec3Read,
  what: string,
): NavPath {
  const path = navFindPath(g, from, to);
  assertExists(path, `no path to ${what}`);
  return path;
}

function pathFlags(path: NavPath): number {
  let f = 0;
  for (let i = 0; i < path.count; i++) {
    f |= path.flags[i];
  }
  return f;
}

// Every step of a path is a move the link types allow
function checkWaypoints(g: NavGraph, path: NavPath, label: string): void {
  for (let i = 1; i < path.count; i++) {
    const f = path.flags[i];
    const dx = path.pos[i * 3] - path.pos[i * 3 - 3];
    const dy = path.pos[i * 3 + 1] - path.pos[i * 3 - 2];
    const dz = path.pos[i * 3 + 2] - path.pos[i * 3 - 1];
    const h = Math.sqrt(dx * dx + dy * dy);
    if ((f & (NAV_LINK_TELEPORT | NAV_LINK_PLAT)) !== 0) {
      continue;
    }
    assert(
      h <= g.grid * Math.SQRT2 + 33,
      `${label}: step ${i} is ${h.toFixed(1)} units across`,
    );
    if ((f & NAV_LINK_SWIM) !== 0) {
      continue;
    }
    // walking climbs at most a step (18) per 16-unit sub-step
    const maxRise = (f & NAV_LINK_JUMP) !== 0 ? 40 : 18 * Math.ceil(h / 16);
    assert(
      dz <= maxRise + 0.1,
      `${label}: step ${i} rises ${dz.toFixed(1)} (flags ${f})`,
    );
  }
}

Deno.test("Nav_Build: lq_e1m1 builds into a connected graph", async () => {
  const w = await loadLevel();
  const g = await build();
  assert(
    g.nodeCount > 2000 && g.nodeCount < 20000,
    `node count ${g.nodeCount}`,
  );
  assert(g.linkCount > g.nodeCount * 3, `link count ${g.linkCount}`);

  // most nodes in one component
  const comp = navComponents(g);
  const sizes = new Map<number, number>();
  for (let i = 0; i < g.nodeCount; i++) {
    sizes.set(comp[i], (sizes.get(comp[i]) ?? 0) + 1);
  }
  const biggest = Math.max(...sizes.values());
  assert(
    biggest > g.nodeCount * 0.9,
    `largest component ${biggest} of ${g.nodeCount}`,
  );

  // the nodes' links are in range, and are all of them
  let total = 0;
  for (let i = 0; i < g.nodeCount; i++) {
    assert(
      g.linkStart[i] >= 0 && g.linkStart[i] <= g.linkEnd[i] &&
        g.linkEnd[i] <= g.linkCount,
      `links of node ${i}`,
    );
    total += g.linkEnd[i] - g.linkStart[i];
  }
  assert(total === g.linkCount, `${total} links of ${g.linkCount}`);
  for (let l = 0; l < g.linkCount; l++) {
    assert(
      g.linkTo[l] >= 0 && g.linkTo[l] < g.nodeCount,
      `link ${l} to ${g.linkTo[l]}`,
    );
  }

  // a second build gives the same graph
  const g2 = await quietly(() => build_linked(w));
  assert(
    g2.nodeCount === g.nodeCount && g2.linkCount === g.linkCount,
    "rebuild counts",
  );
  for (let i = 0; i < g.nodePos.length; i++) {
    assert(g2.nodePos[i] === g.nodePos[i], "rebuild node_pos");
  }
  for (let l = 0; l < g.linkCount; l++) {
    assert(
      g2.linkTo[l] === g.linkTo[l] && g2.linkFlags[l] === g.linkFlags[l],
      "rebuild links",
    );
  }
});

Deno.test("Nav_Build: lq_e1m1 entities mark doors, plats, buttons and the exit", async () => {
  const g = await build();
  let doorLinks = 0, platLinks = 0, teleLinks = 0, dropLinks = 0, jumpLinks = 0;
  for (let l = 0; l < g.linkCount; l++) {
    if ((g.linkFlags[l] & NAV_LINK_DROP) !== 0) dropLinks++;
    if ((g.linkFlags[l] & NAV_LINK_JUMP) !== 0) jumpLinks++;
    if ((g.linkFlags[l] & NAV_LINK_DOOR) !== 0) doorLinks++;
    if ((g.linkFlags[l] & NAV_LINK_PLAT) !== 0) platLinks++;
    if ((g.linkFlags[l] & NAV_LINK_TELEPORT) !== 0) teleLinks++;
  }

  assert(doorLinks > 0, "door links");
  assert(platLinks > 0, "plat ride links");
  assert(dropLinks > 0, "drop links");
  assert(jumpLinks > 0, "jump links");
  assert(teleLinks === 0, "its teleporters are deathmatch-only");

  // a ride costs the way it goes, and a wait
  for (let a = 0; a < g.nodeCount; a++) {
    for (let l = g.linkStart[a]; l < g.linkEnd[a]; l++) {
      if ((g.linkFlags[l] & NAV_LINK_PLAT) === 0) continue;
      const rise = Math.abs(
        g.nodePos[g.linkTo[l] * 3 + 2] - g.nodePos[a * 3 + 2],
      );
      assert(rise > 24, `ride ${l} goes ${rise} units`);
      assertEqual(g.linkCost[l], Math.fround(rise + 64), `ride ${l}'s cost`);
    }
  }

  const exit = g.ents.find((e) => e.classname === "trigger_changelevel");
  assertExists(exit, "no exit");
  assert(exit.map === GD_MAPS.next && exit.nodes > 0, "exit nodes");

  // a door raised by a button
  const gate = g.ents.filter((e) => "opens" in e)
    .find((e) => e.classname === "func_door" && e.targetname === "brapala");
  assertExists(gate, "no door brapala");
  assert(gate.opens === "trigger", "brapala opens by trigger");
  assert(
    gate.activators.some((a) => a.classname === "func_button"),
    "brapala's button",
  );
});

Deno.test("Nav_Build: a teleporter links to its destination", async () => {
  const w = await load_map(TELEPORT_MAP);
  const g = await quietly(() => build_linked(w));
  let teleLinks = 0;
  for (let l = 0; l < g.linkCount; l++) {
    if ((g.linkFlags[l] & NAV_LINK_TELEPORT) !== 0) teleLinks++;
  }
  assert(teleLinks > 0, "teleport links");
  const tele = g.ents.filter((e) => e.classname === "trigger_teleport")
    .find((e) => e.destNode >= 0 && e.nodes > 0);
  assertExists(tele, "teleporter has a destination node");

  // a node in the teleporter leads straight to the destination
  const te = g.ents.indexOf(tele);
  let inside = -1;
  for (let i = 0; i < g.nodeCount && inside < 0; i++) {
    if (
      (g.nodeFlags[i] & NAV_NODE_TELEPORT) !== 0 && g.nodeEnt[i] === te
    ) inside = i;
  }
  assert(inside >= 0, "teleporter nodes");
  const tp = navFindPathNodes(g, inside, tele.destNode);
  assert(
    tp !== null && tp.count === 2 &&
      (tp.flags[1] & NAV_LINK_TELEPORT) !== 0 && tp.cost === 16,
    "teleport hop",
  );
});

Deno.test("Nav_FindPath: lq_e1m1 start to the exit", async () => {
  const g = await build();
  const exit = g.ents.find((e) => e.classname === "trigger_changelevel");
  assertExists(exit, "no exit");
  const centre = [0, 1, 2].map((k) => (exit.mins[k] + exit.maxs[k]) / 2);
  const t = performance.now();
  const path = path_to(g, START, centre, "the exit");
  const ms = performance.now() - t;
  console.log(
    `${MAP} start to exit: ${path.count} waypoints, cost ${
      path.cost.toFixed(0)
    }, ${ms.toFixed(2)} ms`,
  );
  const last = path.node[path.count - 1];
  assert(
    (g.nodeFlags[last] & NAV_NODE_EXIT) !== 0,
    "path ends in the exit trigger",
  );
  assert(
    (pathFlags(path) & NAV_LINK_DOOR) !== 0,
    "path goes through a door",
  );
  checkWaypoints(g, path, "exit");

  // starts at the node nearest the start
  const first = path.node[0];
  const d = Math.hypot(
    g.nodePos[first * 3] - START[0],
    g.nodePos[first * 3 + 1] - START[1],
    g.nodePos[first * 3 + 2] - START[2],
  );
  assert(d < 32, `first waypoint ${d.toFixed(1)} units from the start`);
});

Deno.test("Nav_FindPath: lq_e1m1 start to items", async () => {
  const g = await build();
  for (const [name, p] of Object.entries(ITEMS)) {
    const path = path_to(g, START, p, name);
    const k = path.count - 1;
    const d = Math.hypot(path.pos[k * 3] - p[0], path.pos[k * 3 + 1] - p[1]);
    assert(d < 64, `${name}: path ends ${d.toFixed(1)} units away`);
    checkWaypoints(g, path, name);
  }
});

Deno.test("Nav_FindPath: links the nodes it reaches, and plans as on the whole graph", async () => {
  const whole = await build();
  const g = await quietly(async () => navBuild(await loadLevel()));
  assert(
    whole.nodeFlags.every((f, i) => g.nodeFlags[i] === f) &&
      whole.nodeEnt.every((e, i) => g.nodeEnt[i] === e),
    "nodes are marked before any query",
  );

  for (const [name, p] of Object.entries(ITEMS)) {
    const path = await quietly(() => path_to(g, START, p, name));
    const want = path_to(whole, START, p, name);
    assert(
      path.count === want.count && path.cost === want.cost,
      `${name}: cost ${path.cost}, not ${want.cost}`,
    );
    for (let i = 0; i < path.count; i++) {
      assert(
        path.node[i] === want.node[i] && path.flags[i] === want.flags[i],
        `${name}: waypoint ${i}`,
      );
    }
    if (name === "item_armor2") {
      const linked = g.linkEnd.filter((end) => end !== -1).length;
      assert(
        linked > 0 && linked < g.nodeCount / 2,
        `the first plan linked ${linked} of ${g.nodeCount} nodes`,
      );
    }
  }
});

Deno.test("Nav_FindPath: goes around what is avoided if it can", async () => {
  const g = await build();
  const plain = path_to(g, START, ITEMS.item_armor2, "the armor");
  const { cost } = plain;
  // the link into a waypoint halfway
  const k = plain.count >> 1;
  const from = plain.node[k - 1], to = plain.node[k];
  const link = g.linkTo.subarray(0, g.linkEnd[from])
    .indexOf(to, g.linkStart[from]);
  assert(link !== -1, "the path's link");

  g.avoid = { ents: [], links: [link], cost: 1000000 };
  try {
    const path = path_to(g, START, ITEMS.item_armor2, "the armor");
    const nodes = [...path.node.subarray(0, path.count)];
    assert(
      nodes.every((n, i) => n !== from || nodes[i + 1] !== to),
      "another way",
    );
    assert(path.cost >= cost && path.cost < 1000000, `cost ${path.cost}`);
  } finally {
    g.avoid = null;
  }
  assert(
    navFindPath(g, START, ITEMS.item_armor2)?.cost === cost,
    "the first path again",
  );
});

Deno.test("Nav_FindPath: unreachable and off-map targets give null", async () => {
  const g = await build();
  assert(navNearestNode(g, [99999, 99999, 0]) === -1, "off-map nearest");
  assert(
    navFindPath(g, START, [99999, 99999, 0]) === null,
    "off-map path",
  );

  // a node the start can't reach (outside its forward closure)
  const s = navNearestNode(g, START);
  const seen = new Uint8Array(g.nodeCount);
  const stack = [s];
  seen[s] = 1;
  for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
    for (let l = g.linkStart[n]; l < g.linkEnd[n]; l++) {
      const m = g.linkTo[l];
      if (seen[m] === 0) {
        seen[m] = 1;
        stack.push(m);
      }
    }
  }

  const unreachable = seen.indexOf(0);
  assert(unreachable >= 0, "some node is unreachable");
  assert(
    navFindPathNodes(g, s, unreachable) === null,
    "path to an unreachable node",
  );
});

Deno.test("Nav_FindPath: queries reuse the graph's path buffer", async () => {
  const g = await build();
  const a = path_to(g, START, ITEMS.item_armor2, "the armor");
  const count = a.count;
  const b = path_to(g, START, ITEMS.weapon_nailgun, "the nailgun");
  assert(a === b && a === g.path, "same path object");
  assert(b.count !== count, "overwritten by the second query");

  // a trivial path: start to itself
  const s = navNearestNode(g, START);
  const p = navFindPathNodes(g, s, s);
  assert(p !== null && p.count === 1 && p.cost === 0, "path to itself");

  // bad node indices
  assert(
    navFindPathNodes(g, -1, s) === null &&
      navFindPathNodes(g, s, g.nodeCount) === null,
    "out-of-range nodes",
  );
});
