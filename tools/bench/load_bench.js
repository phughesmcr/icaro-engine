// Cold model-load benchmark: Mod_ForName on brush/alias/sprite models from the
// repository's data (gamedata/game_data.ts),
// forcing a reload each run.
//
//   deno run --allow-read tools/bench/load_bench.js [-runs N]

import { COM_EnsureFile } from "../../src/core/pak/pak.ts";
import { Cmd_Init } from "../../src/core/console/cmd.ts";
import { Mod_FindName } from "../../src/core/model/mod_shared.ts";
import {
  Mod_ForName,
  Mod_Init,
  R_InitTextures,
} from "../../src/core/model/model.ts";
import { GD_BENCH_MAPS } from "../../gamedata/game_data.ts";
import { median } from "./args.js";
import { bench_mount } from "./mount.js";

const args = Deno.args;
const i = args.indexOf("-runs");
const RUNS = i >= 0 ? Number(args[i + 1]) : 15;
const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
await bench_mount([], () => {
  Cmd_Init();
  Mod_Init();
  R_InitTextures();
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
  if (await COM_EnsureFile(n) !== true) continue;
  const t = [];
  for (let r = 0; r < RUNS; r++) {
    const mod = Mod_FindName(n);
    mod.needload = true;
    if (mod.cache !== undefined && mod.cache !== null) mod.cache.data = null;
    const t0 = performance.now();
    Mod_ForName(n, true);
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
