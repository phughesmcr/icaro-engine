// nav_graph.ts: loading the 2021 rerelease's navigation graph for the running
// map, tying its edicts to entities, and the nearest-node grid. The graphs
// are written here from invented values (tests/support/kex_nav_writer.ts);
// the map is Icaro's base's. No id data.

import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
} from "../support/assert.ts";
import { writeNav } from "../support/kex_nav_writer.ts";
import { TD_Mount, TD_MountBase } from "../support/test_data.ts";
import { GD_BASE_MAPS, GD_MAPS } from "../../src/platform/deno/game_data.ts";
import { type KexNav, parseKexNav } from "../../src/fs/nav/kex_nav.ts";
import {
  buildNavGrid,
  NAV_MATCH_EXACT,
  NAV_MATCH_FOOTPRINT,
  NAV_MATCH_NEAREST,
  NAV_MATCH_NONE,
  type NavCandidates,
  navNearestEdictNode,
  resolveNavEdicts,
  type ServerNav,
  svLoadNav,
} from "../../src/server/nav_graph.ts";
import { handPack } from "../support/hand_pack.ts";
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

type Box = [mins: number[], maxs: number[]];

// A graph of one node per edict, each with one link that waits on it
function edictGraph(boxes: Box[]) {
  return parseKexNav(writeNav(
    15,
    boxes.map(([mins, maxs], i) => ({
      origin: [i * 64, 0, 0],
      links: [{ to: i, edict: { mins, maxs, keys: [0] } }],
    })),
  ));
}

function candidates(
  list: [entity: number, model: number, ...Box][],
): NavCandidates {
  return {
    count: list.length,
    entity: new Int32Array(list.map((c) => c[0])),
    model: new Int32Array(list.map((c) => c[1])),
    box: new Float32Array(list.flatMap((c) => [...c[2], ...c[3]])),
  };
}

// A graph's box is the entity's widened by 2 on every side
const widen = (mins: number[], maxs: number[]): Box => [
  mins.map((v) => v - 2),
  maxs.map((v) => v + 2),
];

Deno.test("nav edicts match by size, then place, footprint or nearness", () => {
  const graph = edictGraph([
    widen([0, 0, 0], [64, 64, 128]), // a door where it spawned
    widen([256, 0, -96], [384, 128, 8]), // a plat that rides down
    widen([1000, 1000, 0], [1008, 1032, 32]), // a button that moves
    widen([0, 0, 0], [500, 500, 500]), // no entity this size
    [[511, -1, -1], [577, 7, 65]], // a trigger's box: widened by 1
  ]);
  const match = resolveNavEdicts(
    graph,
    candidates([
      [3, 2, [512, 0, 0], [576, 64, 128]], // the door's size, elsewhere
      [4, 3, [0, 0, 0], [64, 64, 128]], // the door
      [5, 4, [256, 0, 0], [384, 128, 104]], // the plat, at the top
      [6, 5, [300, 0, -96], [428, 128, 8]], // the plat's size, nearer
      [7, 6, [2000, 0, 0], [2008, 32, 32]], // the button's size, far
      [8, 7, [900, 1000, 0], [908, 1032, 32]], // and near
      [9, 0, [512, 0, 0], [576, 6, 64]], // a trigger: no model
      [10, 0, [990, 1000, 0], [998, 1032, 32]], // a trigger, nearer still
    ]),
  );
  assertJson([...match.entity], [4, 5, 8, -1, 9], "entities");
  assertJson([...match.model], [3, 4, 7, 0, 0], "model indices");
  assertJson(
    [...match.match],
    [
      NAV_MATCH_EXACT,
      NAV_MATCH_FOOTPRINT,
      NAV_MATCH_NEAREST,
      NAV_MATCH_NONE,
      NAV_MATCH_EXACT,
    ],
    "how each matched",
  );
});

Deno.test("nav edicts tie to the first of equal candidates", () => {
  const graph = edictGraph([widen([0, 0, 0], [32, 32, 32])]);
  const match = resolveNavEdicts(
    graph,
    candidates([
      [10, 2, [100, 0, 0], [132, 32, 32]],
      [11, 3, [-100, 0, 0], [-68, 32, 32]],
    ]),
  );
  assertEqual(match.entity[0], 10, "the first of two as near");
  assertEqual(match.match[0], NAV_MATCH_NEAREST, "nearest");
});

// A graph of nodes at the given origins, no links
function nodeGraph(origins: number[][]) {
  return parseKexNav(
    writeNav(15, origins.map((origin) => ({ origin, links: [] }))),
  );
}

// The graph as the server holds it, its edicts matched to no entity
function serverNav(graph: KexNav): ServerNav {
  return {
    name: "",
    graph,
    grid: buildNavGrid(graph),
    ...resolveNavEdicts(graph, candidates([])),
  };
}

function bruteNearest(
  graph: KexNav,
  x: number,
  y: number,
  z: number,
  maxDist: number,
  accept: ((node: number) => boolean) | null,
) {
  let best = -1;
  let bestDist = maxDist * maxDist;
  for (let i = 0; i < graph.nodeCount; i++) {
    const dx = graph.nodeOrigin[i * 3] - x;
    const dy = graph.nodeOrigin[i * 3 + 1] - y;
    const dz = graph.nodeOrigin[i * 3 + 2] - z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestDist && (accept === null || accept(i))) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}

Deno.test("the nav grid finds the nearest node as a scan of every node does", () => {
  let seed = 12345;
  const rand = (range: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff) * range - range / 2;
  };
  const origins = [];
  for (let i = 0; i < 120; i++) {
    origins.push([rand(6000), rand(3000), rand(800)]);
  }
  const graph = nodeGraph(origins);
  const nav = serverNav(graph);
  assert(nav.grid.cellsX > 10 && nav.grid.cellsY > 5, "spans many cells");
  const even = (node: number) => node % 2 === 0;
  for (let t = 0; t < 300; t++) {
    // points inside and well outside the nodes' extent
    const x = rand(9000);
    const y = rand(5000);
    const z = rand(1200);
    const maxDist = t % 3 === 0 ? 400 : 100000;
    const accept = t % 4 === 0 ? even : null;
    assertEqual(
      navNearestEdictNode(nav, x, y, z, maxDist, accept),
      bruteNearest(graph, x, y, z, maxDist, accept),
      `query ${t} at ${x | 0} ${y | 0} ${z | 0}`,
    );
  }
});

Deno.test("the nav grid of an empty graph finds nothing", () => {
  const graph = nodeGraph([]);
  const nav = serverNav(graph);
  assertEqual(navNearestEdictNode(nav, 0, 0, 0, 1000, null), -1, "no node");
});

Deno.test("the nav grid stays small for a broken file's far and NaN nodes", () => {
  const graph = nodeGraph([[NaN, NaN, 0], [1e30, -1e30, 0], [10, 20, 0]]);
  const nav = serverNav(graph);
  assert(nav.grid.cellsX <= 1024 && nav.grid.cellsY <= 1024, "cells");
  assertEqual(
    navNearestEdictNode(nav, 0, 0, 0, 1000, null),
    2,
    "the real node",
  );
});

// Spawning Icaro's base's maps, then LibreQuake's level, with graphs beside
// them, as a dedicated server does (stub_game_test.ts), quietly
Deno.test({
  name:
    "a map's graph loads at spawn, finds its entities and goes with the next map",
  async fn() {
    const { comInitArgv } = await import("../../src/console/args.ts");
    const { conSetPrintFunctions } = await import(
      "../../src/console/print.ts"
    );
    const { sprintf } = await import("../../src/console/sprintf.ts");
    const { locInit } = await import("../../src/console/loc.ts");
    const { cbufInit, cmdInit } = await import(
      "../../src/console/cmd.ts"
    );
    const { hostInitCommands } = await import(
      "../../src/host/commands/register.ts"
    );
    const { campaign, horde, sv_cheats } = await import(
      "../../src/sim/rules_cvars.ts"
    );
    const { cvarRegisterVariable } = await import(
      "../../src/console/cvar.ts"
    );
    const { serverState } = await import("../support/server_state.ts");
    const { memoryInit } = await import("../../src/console/flush_command.ts");
    const { prInit } = await import("../../src/vm/progs_init.ts");
    const { prEdictNum } = await import("../../src/vm/edict_mem.ts");
    const { svInit } = await import("../../src/server/server_init.ts");
    const { svSpawnServer } = await import("../../src/server/spawn.ts");
    const { Client, sv, svs } = await import("../../src/server/state.ts");
    const { modInit, rInitTextures } = await import(
      "../../src/sim/model/load.ts"
    );
    const { modSetLoadClientAssets } = await import(
      "../../src/sim/model/known.ts"
    );
    const { comAddPack, comFindFile } = await import(
      "../../src/fs/game_files.ts"
    );
    const { quakeGame } = await import("../../src/games/quake/game.ts");

    const printed: string[] = [];
    conSetPrintFunctions(
      (fmt, ...args) => printed.push(sprintf(fmt, ...args)),
      () => {},
    );
    const realLog = console.log;
    const quiet: unknown = Reflect.get(globalThis, "__ICARO_QUIET_LOGS");
    Reflect.set(globalThis, "__ICARO_QUIET_LOGS", true);
    console.log = () => {};
    // a pack of files at a search-path id
    const mount = (
      files: [name: string, bytes: Uint8Array][],
      pathId?: number,
    ) => {
      let filepos = 0;
      const data = new Uint8Array(
        files.reduce((n, [, bytes]) => n + bytes.length, 0),
      );
      const entries = files.map(([name, bytes]) => {
        data.set(bytes, filepos);
        filepos += bytes.length;
        return { name, filepos: filepos - bytes.length, filelen: bytes.length };
      });
      comAddPack(handPack({ files: entries, data: data.buffer }), pathId);
    };
    // a two-node graph whose link waits on edict `i`, where it is now
    const navWaitingOn = (i: number) => {
      const { origin, mins, maxs } = prEdictNum(i).v;
      return writeNav(16, [
        { origin: [0, 0, 0], links: [{ to: 1 }] },
        {
          origin: [128, 0, 0],
          links: [{
            to: 0,
            edict: {
              mins: [0, 1, 2].map((k) => origin[k] + mins[k] - 2),
              maxs: [0, 1, 2].map((k) => origin[k] + maxs[k] + 2),
              keys: [0],
            },
          }],
        },
      ]);
    };
    try {
      comInitArgv(["sv_nav_test"]);
      serverState.game = quakeGame;
      memoryInit();
      cbufInit();
      cmdInit(quakeGame.manifest.defaultCfg);
      hostInitCommands(quakeGame);
      modSetLoadClientAssets(false);
      svs.maxclients = 1;
      svs.maxclientslimit = 1;
      svs.clients = [new Client()];
      prInit(quakeGame.progs);
      modInit();
      rInitTextures();
      svInit(quakeGame);
      cvarRegisterVariable(campaign);
      cvarRegisterVariable(horde);
      cvarRegisterVariable(sv_cheats);
      await TD_MountBase();
      locInit();

      const hub = GD_BASE_MAPS.hub;
      const navName = "bots/navigation/" + hub + ".nav";
      svSpawnServer(hub);
      assert(sv.active === true, "could not spawn " + hub);
      assertEqual(sv.nav, null, "no graph without a file");

      // the map's exit, for an edict to wait on: a trigger, which keeps
      // the box setmodel gave it and drops the model
      let door = -1;
      for (let i = svs.maxclients + 1; i < sv.numEdicts; i++) {
        const v = prEdictNum(i).v;
        if (prEdictNum(i).free === false && v.size[0] > 0) {
          door = i;
          break;
        }
      }
      assert(door !== -1, hub + " has no exit");
      const nav = navWaitingOn(door);

      // below the map's game directory: ignored, as a .lit would be
      const mapFile = comFindFile("maps/" + hub + ".bsp");
      assertExists(mapFile, "the map's file");
      const mapPathId = mapFile.pathId;
      assert(mapPathId > 0, "the map's path id");
      mount([[navName, nav]], mapPathId - 1);
      svSpawnServer(hub);
      assertEqual(sv.nav, null, "a graph from a lower game directory");

      // at or above it: loaded, and the edict found its entity
      mount([[navName, nav]], mapPathId);
      svSpawnServer(hub);
      assertExists(sv.nav, "no graph loaded");
      assertEqual(sv.nav.name, navName, "its file");
      assertEqual(sv.nav.graph.nodeCount, 2, "nodes");
      assertEqual(sv.nav.entity[0], door, "the edict's entity");
      assertEqual(
        sv.nav.model[0],
        prEdictNum(door).v.modelindex,
        "the entity's model",
      );
      assertEqual(sv.nav.match[0], NAV_MATCH_EXACT, "matched in place");
      assertEqual(
        navNearestEdictNode(sv.nav, 120, 10, 0, 1000, null),
        1,
        "nearest node",
      );

      // the next map, which has none, drops it
      svSpawnServer(GD_BASE_MAPS.next);
      assert(sv.active === true, "could not spawn " + GD_BASE_MAPS.next);
      assertEqual(sv.nav, null, "the last map's graph stayed");

      // a broken graph says why once and leaves none
      mount([[navName, nav.subarray(0, nav.length - 3)]]);
      printed.length = 0;
      svSpawnServer(hub);
      assertEqual(sv.nav, null, "a broken graph");
      const said = printed.filter((line) => line.includes(navName));
      assertEqual(said.length, 1, "said once: " + printed.join(""));
      assert(said[0].includes("truncated"), said[0]);

      // a door, on LibreQuake's level: an entity with a brush model
      await TD_Mount();
      const level = GD_MAPS.level;
      svSpawnServer(level);
      assert(sv.active === true, "could not spawn " + level);
      let brush = -1;
      for (let i = svs.maxclients + 1; i < sv.numEdicts; i++) {
        const ent = prEdictNum(i);
        const index = ent.v.modelindex | 0;
        if (ent.free === false && index > 0) {
          if (sv.models[index]?.name.charAt(0) === "*") {
            brush = i;
            break;
          }
        }
      }
      assert(brush !== -1, level + " has no brush entity");
      const levelNav = "bots/navigation/" + level + ".nav";
      mount([[levelNav, navWaitingOn(brush)]]);
      svSpawnServer(level);
      assertExists(sv.nav, "no graph for " + level);
      assertEqual(sv.nav.entity[0], brush, "the brush entity");
      assertEqual(sv.nav.match[0], NAV_MATCH_EXACT, "matched in place");
      assertEqual(
        sv.models[sv.nav.model[0]]?.name.charAt(0),
        "*",
        "its brush model",
      );

      // neither a freed edict nor one with a model of its own is matched
      const ent = prEdictNum(brush);
      const { modelindex } = ent.v;
      ent.free = true;
      svLoadNav();
      assert(sv.nav.entity[0] !== brush, "a freed edict");
      ent.free = false;
      ent.v.modelindex = 1; // the map's, "maps/name.bsp"
      svLoadNav();
      assert(sv.nav.entity[0] !== brush, "a model that isn't a brush one");
      ent.v.modelindex = modelindex;
    } finally {
      console.log = realLog;
      Reflect.set(globalThis, "__ICARO_QUIET_LOGS", quiet);
      conSetPrintFunctions(null, null);
      sv.active = false;
    }
  },
});
