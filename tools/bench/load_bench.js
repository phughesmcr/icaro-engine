// Cold model-load benchmark: modForName on brush/alias/sprite models from the
// repository's data (src/platform/deno/game_data.ts),
// forcing a reload each run.
//
//   deno run --allow-read tools/bench/load_bench.js [-runs N]

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import { modFindName } from "../../src/sim/model/known.ts";
import {
  modForName,
  modInit,
  rInitTextures,
} from "../../src/sim/model/load.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { median } from "./args.js";
import { bench_mount } from "./mount.js";

const args = Deno.args;
const i = args.indexOf("-runs");
const RUNS = i >= 0 ? Number(args[i + 1]) : 15;
const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
await bench_mount([], () => {
  cmdInit();
  modInit();
  rInitTextures();
});

const names = [
  ...GD_BENCH_MAPS.load,
  "progs/player.mdl",
  "progs/soldier.mdl",
  "progs/ogre.mdl",
  "progs/s_light.spr",
];
const out = {};
for (const n of names) {
  if (await comEnsureFile(n) !== true) continue;
  const t = [];
  for (let r = 0; r < RUNS; r++) {
    const mod = modFindName(n);
    mod.needload = true;
    if (mod.cache !== undefined && mod.cache !== null) mod.cache.data = null;
    const t0 = performance.now();
    modForName(n, true);
    t.push(performance.now() - t0);
  }

  const first = t[0];
  out[n] = {
    first_ms: +first.toFixed(2),
    median_ms: +median(t).toFixed(2),
  };
}

console.log = realLog;
for (const [k, v] of Object.entries(out)) {
  console.log(k.padEnd(22), "median", v.median_ms, "first", v.first_ms);
}
