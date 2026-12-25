// Headless benchmark of the agent API's navigation graph: building it
// (build_ms), the first plan on it, from the player start to the first exit
// (plan_ms, which links the nodes it reaches), and linking the rest (link_ms).
// Also hashes the whole graph (node positions, links and their flags) so a
// change can be checked byte for byte.
//
//   deno run --allow-read --allow-env tools/bench/nav_bench.ts [-runs N] [-maps a,b]
//       [-base rerelease] [-hipnotic | -rogue | -game <dir>] [-json]
//
// Not part of the engine or the test suite. Needs the gitignored game data
// for the rerelease, mission packs and -game dirs (see server_bench.ts).

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import { modForName, modInit } from "../../src/sim/model/load.ts";
import type { Model } from "../../src/sim/model/types.ts";
import type { NavGraph } from "../../apps/headless/agent/walk_graph.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { arg, median } from "./args.ts";
import { bench_mount } from "./mount.ts";

const args = Deno.args;
const RUNS = Number(arg("-runs", "5"));
const MAPS = arg("-maps", GD_BENCH_MAPS.build.join(",")).split(",");
const JSON_OUT = args.includes("-json");

const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};
console.debug = () => {}; // "backup past 0" from hull traces

// walk_grid.ts first: it must load on its own
const { navBuild } = await import("../../apps/headless/agent/walk_grid.ts");
const { navLinkAll } = await import("../../apps/headless/agent/walk_graph.ts");
const { navFindPath } = await import("../../apps/headless/agent/walk_plan.ts");
const { cls } = await import("../../src/client/session.ts");
const { ca_dedicated } = await import("../../src/host/client_port.ts");

await bench_mount(args, () => {
  cmdInit();
  modInit();
});
cls.state = ca_dedicated; // no textures: as the Deno server loads maps

// FNV-1a over a typed array's bytes
function hashArray(h: number, a: ArrayBufferView): number {
  const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
  return h;
}

// The map's info_player_start, or its first entity with an origin
function playerStart(world: Model): number[] | null {
  const lump: string[] = world.entities?.match(/\{[^}]*\}/g) ?? [];
  const placed = lump.filter((e) => e.includes('"origin"'));
  const start = placed.find((e) => e.includes('"info_player_start"')) ??
    placed[0];
  const origin = /"origin"\s*"([^"]*)"/.exec(start ?? "")?.[1];
  return origin?.trim().split(/\s+/).map(Number) ?? null;
}

// The centre of the map's first exit, or null
function firstExit(graph: NavGraph): number[] | null {
  const exit = graph.ents.find((e) => e.classname === "trigger_changelevel");
  return exit?.mins.map((v, k) => (v + exit.maxs[k]) / 2) ?? null;
}

interface NodeLinks {
  /** Where each node's links begin, then the number of links */
  start: Int32Array;
  to: Int32Array;
  flags: Uint16Array;
}

// Every node's links in node order
function linksByNode(graph: NavGraph): NodeLinks {
  const start = new Int32Array(graph.nodeCount + 1);
  const to = new Int32Array(graph.linkCount);
  const flags = new Uint16Array(graph.linkCount);
  let count = 0;
  for (let n = 0; n < graph.nodeCount; n++) {
    const from = graph.linkStart[n], end = graph.linkEnd[n];
    start[n] = count;
    to.set(graph.linkTo.subarray(from, end), count);
    flags.set(graph.linkFlags.subarray(from, end), count);
    count += end - from;
  }
  start[graph.nodeCount] = count;
  return { start, to, flags };
}

interface NavResult {
  cold_ms: number;
  build_ms: number;
  plan_ms: number;
  link_ms: number;
  nodes: number;
  links: number;
  hash: string;
}

const results: Record<string, NavResult> = {};
for (const map of MAPS) {
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const world = modForName("maps/" + map + ".bsp", true);
  const start = playerStart(world);
  const times: number[] = [];
  const planTimes: number[] = [];
  const linkTimes: number[] = [];
  let graph: NavGraph | null = null;
  let cold = 0;
  for (let r = 0; r < RUNS + 1; r++) {
    const t0 = performance.now();
    graph = navBuild(world);
    const t1 = performance.now();
    const exit = firstExit(graph);
    if (start !== null && exit !== null) navFindPath(graph, start, exit);
    const t2 = performance.now();
    navLinkAll(graph);
    const t3 = performance.now();
    if (r === 0) { // the first run is cold (JIT, first allocations)
      cold = t1 - t0;
      if (RUNS > 0) continue;
    }
    times.push(t1 - t0);
    planTimes.push(t2 - t1);
    linkTimes.push(t3 - t2);
  }

  if (graph === null) throw new Error("-runs must be 0 or more");
  const links = linksByNode(graph);
  let h = 2166136261;
  for (
    const a of [
      graph.nodePos.subarray(0, graph.nodeCount * 3),
      links.start,
      links.to,
      links.flags,
    ]
  ) h = hashArray(h, a);

  results[map] = {
    cold_ms: +cold.toFixed(2),
    build_ms: +median(times).toFixed(2),
    plan_ms: +median(planTimes).toFixed(2),
    link_ms: +median(linkTimes).toFixed(2),
    nodes: graph.nodeCount,
    links: graph.linkCount,
    hash: h.toString(16),
  };
}

console.log = realLog;
if (JSON_OUT) {
  console.log(JSON.stringify(results, null, "\t"));
} else {
  console.log(
    "map".padEnd(12) + "cold_ms".padStart(9) + "build_ms".padStart(10) +
      "plan_ms".padStart(10) + "link_ms".padStart(10) +
      "nodes".padStart(8) + "links".padStart(8) + "  hash",
  );
  for (const [map, r] of Object.entries(results)) {
    console.log(
      map.padEnd(12) + String(r.cold_ms).padStart(9) +
        String(r.build_ms).padStart(10) + String(r.plan_ms).padStart(10) +
        String(r.link_ms).padStart(10) + String(r.nodes).padStart(8) +
        String(r.links).padStart(8) + "  " + r.hash,
    );
  }
}
