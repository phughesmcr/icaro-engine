// Headless benchmark of navBuild, the agent API's navigation graph. Also
// hashes the graph (node positions, links and their flags) so a change can be
// checked byte for byte.
//
//   deno run --allow-read --allow-env tools/bench/nav_bench.js [-runs N] [-maps a,b]
//       [-base rerelease] [-hipnotic | -rogue | -game <dir>] [-json]
//
// Not part of the engine or the test suite. Needs the gitignored game data
// for the rerelease, mission packs and -game dirs (see server_bench.js).

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import { modForName, modInit } from "../../src/sim/model/load.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { arg, median } from "./args.js";
import { bench_mount } from "./mount.js";

const args = Deno.args;
const RUNS = Number(arg("-runs", "5"));
const MAPS = arg("-maps", GD_BENCH_MAPS.build.join(",")).split(",");
const JSON_OUT = args.includes("-json");

const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
console.debug = () => {}; // "backup past 0" from hull traces

// walk_grid.ts first: it must load on its own
const { navBuild } = await import("../../apps/headless/agent/walk_grid.ts");
const { cls } = await import("../../src/client/session.ts");
const { ca_dedicated } = await import("../../src/host/client_port.ts");

await bench_mount(args, () => {
  cmdInit();
  modInit();
});
cls.state = ca_dedicated; // no textures: as the Deno server loads maps

// FNV-1a over a typed array's bytes
function hashArray(h, a) {
  const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
  return h;
}

const results = {};
for (const map of MAPS) {
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const world = modForName("maps/" + map + ".bsp", true);
  const times = [];
  let graph = null, cold = 0;
  for (let r = 0; r < RUNS + 1; r++) {
    const t0 = performance.now();
    graph = navBuild(world);
    const dt = performance.now() - t0;
    if (r === 0) cold = dt;
    else times.push(dt); // the first run is cold (JIT, first allocations)
  }

  let h = 2166136261;
  for (
    const a of [
      graph.nodePos.subarray(0, graph.nodeCount * 3),
      graph.linkStart.subarray(0, graph.nodeCount + 1),
      graph.linkTo.subarray(0, graph.linkCount),
      graph.linkFlags.subarray(0, graph.linkCount),
    ]
  ) h = hashArray(h, a);

  results[map] = {
    cold_ms: +cold.toFixed(2),
    build_ms: times.length > 0 ? +median(times).toFixed(2) : 0,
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
      "nodes".padStart(8) + "links".padStart(8) + "  hash",
  );
  for (const [map, r] of Object.entries(results)) {
    console.log(
      map.padEnd(12) + String(r.cold_ms).padStart(9) +
        String(r.build_ms).padStart(10) + String(r.nodes).padStart(8) +
        String(r.links).padStart(8) + "  " + r.hash,
    );
  }
}
