// Builds navigation graphs (apps/headless/agent/walk_grid.ts) for maps in the
// repository's data
// (src/platform/deno/game_data.ts) and prints node and link counts and build times.
//
//   deno run --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE tools/agent/nav_build.js [-maps a,b] [-grid 32] [-runs N]
//       [-json out_dir] [-skill 1] [-deathmatch]
//
// -json writes <out_dir>/<map>.nav.json (needs --allow-write). Without
// -maps it builds every maps/*.bsp in the paks (-maps also finds loose ones,
// such as LibreQuake's lqdm maps). "first" is the first build in this
// process (hull flattening and JIT included: what a browser pays at map
// load); "median" is over -runs builds.
//
// Not part of the engine or the test suite.

import {
  comAddPakSequence,
  comEnsureFile,
  comListFiles,
  comSetLooseFileBasePaths,
} from "../../src/fs/game_files.ts";
import { comInitArgv } from "../../src/console/args.ts";
import { memoryInit } from "../../src/console/flush_command.ts";
import { modSetLoadClientAssets } from "../../src/sim/model/known.ts";
import { modForName, modInit } from "../../src/sim/model/load.ts";
import {
  NAV_LINK_DOOR,
  NAV_LINK_DROP,
  NAV_LINK_PLAT,
  NAV_LINK_TELEPORT,
  NAV_NODE_EXIT,
  navBuild,
  navComponents,
} from "../../apps/headless/agent/walk_grid.ts";
import { arg, median } from "../bench/args.js";
import { noClientPorts, wireServerPorts } from "../../src/wire/server.ts";
import { GD_ID1_DIR, GD_PAK_PATH } from "../../src/platform/deno/game_data.ts";

wireServerPorts(noClientPorts);

const args = Deno.args;
const RUNS = Math.max(1, Number(arg("-runs", "1")));
const JSON_DIR = arg("-json", null);
const opts = {
  grid: Number(arg("-grid", "32")),
  skill: Number(arg("-skill", "1")),
  deathmatch: args.includes("-deathmatch"),
};

// Quiet the engine's console output (hull traces' "backup past 0" too)
const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
console.debug = () => {};

comInitArgv(["nav_build"]);
memoryInit();
modInit();
modSetLoadClientAssets(false); // no .lit or MD5 replacements
if (await comAddPakSequence(GD_PAK_PATH) === 0) {
  throw new Error(GD_PAK_PATH + " missing");
}
comSetLooseFileBasePaths([GD_ID1_DIR]);

let maps = arg("-maps", null);
if (maps !== null) {
  maps = maps.split(",");
} else {
  maps = [];
  for (const f of comListFiles("maps", "bsp", 32768)) {
    maps.push(f);
  }
}

function count_flag(arr, n, flag) {
  let c = 0;
  for (let i = 0; i < n; i++) {
    if ((arr[i] & flag) !== 0) c++;
  }
  return c;
}

function to_json(g) {
  const links = [];
  for (let a = 0; a < g.nodeCount; a++) {
    for (let l = g.linkStart[a]; l < g.linkStart[a + 1]; l++) {
      links.push([
        a,
        g.linkTo[l],
        g.linkFlags[l],
        g.linkEnt[l],
        Math.round(g.linkCost[l] * 10) / 10,
      ]);
    }
  }
  const nodes = [];
  for (let i = 0; i < g.nodeCount; i++) {
    nodes.push([
      g.nodePos[i * 3],
      g.nodePos[i * 3 + 1],
      Math.round(g.nodePos[i * 3 + 2] * 100) / 100,
      g.nodeFlags[i],
      g.nodeEnt[i],
    ]);
  }
  const ents = g.ents.map((e) => ({ ...e }));
  return {
    version: 1,
    map: g.name,
    grid: g.grid,
    opts: g.opts,
    nodes,
    links,
    ents,
  };
}

const rows = [];
for (const map of maps) {
  const name = "maps/" + map + ".bsp";
  if (await comEnsureFile(name) !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const t = performance.now();
  const model = modForName(name, true);
  const load_ms = performance.now() - t;

  const times = [];
  let g = null;
  for (let r = 0; r < RUNS; r++) {
    g = navBuild(model, opts);
    times.push(g.buildMs);
  }

  const comp = navComponents(g);
  const sizes = new Map();
  for (let i = 0; i < g.nodeCount; i++) {
    sizes.set(comp[i], (sizes.get(comp[i]) || 0) + 1);
  }
  let biggest = 0;
  for (const s of sizes.values()) if (s > biggest) biggest = s;

  rows.push({
    map,
    load_ms: load_ms.toFixed(1),
    first_ms: times[0].toFixed(1),
    median_ms: median(times).toFixed(1),
    nodes: g.nodeCount,
    links: g.linkCount,
    drop: count_flag(g.linkFlags, g.linkCount, NAV_LINK_DROP),
    door: count_flag(g.linkFlags, g.linkCount, NAV_LINK_DOOR),
    plat: count_flag(g.linkFlags, g.linkCount, NAV_LINK_PLAT),
    tele: count_flag(g.linkFlags, g.linkCount, NAV_LINK_TELEPORT),
    exit: count_flag(g.nodeFlags, g.nodeCount, NAV_NODE_EXIT),
    comps: sizes.size,
    biggest,
    traces: g.traces,
  });

  if (JSON_DIR !== null) {
    await Deno.writeTextFile(
      JSON_DIR + "/" + map + ".nav.json",
      JSON.stringify(to_json(g)),
    );
  }
}

console.log = realLog;
if (rows.length === 0) {
  console.log("nothing built");
  Deno.exit(0);
}
const cols = Object.keys(rows[0]);
console.log(`grid=${opts.grid} runs=${RUNS} (ms)`);
console.log(
  cols.map((c, i) => i === 0 ? c.padEnd(8) : c.padStart(10)).join(""),
);
for (const r of rows) {
  console.log(
    cols.map((c, i) =>
      i === 0 ? String(r[c]).padEnd(8) : String(r[c]).padStart(10)
    ).join(""),
  );
}
