// Headless engine benchmark: map load, server physics + QuakeC, and hull
// traces, on the repository's data (src/platform/deno/game_data.ts).
//
//   deno run --allow-read tools/bench/server_bench.ts [-frames N] [-traces N] [-runs N] [-maps a,b] [-json]
//       [-base rerelease] [-hipnotic | -rogue | -game <dir>] [-dedicated]
//
// -base rerelease mounts <data>/rerelease/id1 instead of LibreQuake (as
// ?base=rerelease does in the client; <data> is src/platform/deno/data_dir.ts's folder); -hipnotic, -rogue and -game mount that
// game directory on top, as game_server.ts does. The gitignored data must be
// present for these.
//
// Not part of the engine or the test suite. Prints median milliseconds per
// stage so changes can be compared before and after on the same machine.

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import { hostInitCommands } from "../../src/host/commands/register.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import { noClientPorts, wireServerPorts } from "../../src/wire/server.ts";
import {
  campaign,
  coop,
  deathmatch,
  horde,
  skill,
  sv_cheats,
} from "../../src/sim/rules_cvars.ts";
import { cvarRegisterVariable } from "../../src/console/cvar.ts";
import { prInit } from "../../src/vm/progs_init.ts";
import { svClearDatagram } from "../../src/server/datagram.ts";
import { svInit } from "../../src/server/server_init.ts";
import { svSpawnServer } from "../../src/server/spawn.ts";
import { svPhysics } from "../../src/server/physics.ts";
import { svMoveInto } from "../../src/sim/world.ts";
import { Trace } from "../../src/sim/trace.ts";
import { sv } from "../../src/server/state.ts";
import { modSetLoadClientAssets } from "../../src/sim/model/known.ts";
import { modInit, rInitTextures } from "../../src/sim/model/load.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { arg, median, mulberry32 } from "./args.ts";
import { bench_mount } from "./mount.ts";

const args = Deno.args;
const FRAMES = Number(arg("-frames", "2000"));
const RUNS = Number(arg("-runs", "5"));
const TRACES = Number(arg("-traces", "200000"));
const MAPS = arg("-maps", GD_BENCH_MAPS.server.join(",")).split(",");
const JSON_OUT = args.includes("-json");
// -dedicated skips the client's assets (.lit, MD5 replacements) with
// modSetLoadClientAssets(false), as game_server.ts does, so loads measure
// what the Deno server pays. The bench installs no ClientHost, so the host
// already runs as a dedicated server either way.
if (args.includes("-dedicated")) {
  modSetLoadClientAssets(false);
}

// Quiet the engine's console output
const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};

await bench_mount(args, () => {
  wireServerPorts(noClientPorts);
  cmdInit(quakeGame.manifest.defaultCfg);
  hostInitCommands(quakeGame);
  prInit(quakeGame.progs);
  modInit();
  rInitTextures();
  svInit(quakeGame);
  cvarRegisterVariable(campaign);
  cvarRegisterVariable(horde);
  cvarRegisterVariable(sv_cheats);
});

interface ServerResult {
  load_first_ms: number;
  load_ms: number;
  physics_ms: number;
  traces_ms: number;
  checksum: number;
}

const results: Record<string, ServerResult> = {};
const start = new Float32Array(3), end = new Float32Array(3);
const mins = new Float32Array([-16, -16, -24]),
  maxs = new Float32Array([16, 16, 32]);
const zero = new Float32Array(3);

for (const map of MAPS) {
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const load: number[] = [];
  const phys: number[] = [];
  const trace: number[] = [];
  let checksum = 0;
  for (let run = 0; run < RUNS; run++) {
    deathmatch.value = 0;
    deathmatch.string = "0";
    coop.value = 0;
    coop.string = "0";
    skill.value = 1;
    skill.string = "1";

    // QuakeC random() and SV_NewChaseDir use Math.random: seed it per run
    // so the checksum only changes when behaviour does
    Math.random = mulberry32(42);
    let t = performance.now();
    svSpawnServer(map);
    load.push(performance.now() - t);
    if (sv.active !== true) {
      throw new Error("could not spawn " + map);
    }

    hostTiming.hostFrametime = 0.1;
    t = performance.now();
    for (let f = 0; f < FRAMES; f++) {
      svClearDatagram();
      svPhysics();
    }

    phys.push(performance.now() - t);

    // Hull traces between random points inside the world bounds
    const { worldmodel: w, edicts } = sv;
    if (w === null || edicts === null) throw new Error("no map is running");
    const rand = mulberry32(1234);
    let hits = 0;
    const tr = new Trace();
    t = performance.now();
    for (let i = 0; i < TRACES; i++) {
      for (let k = 0; k < 3; k++) {
        const lo = w.mins[k], span = w.maxs[k] - lo;
        start[k] = lo + rand() * span;
        end[k] = lo + rand() * span;
      }

      svMoveInto(
        sv.world,
        start,
        (i & 1) !== 0 ? mins : zero,
        (i & 1) !== 0 ? maxs : zero,
        end,
        0,
        edicts[0],
        tr,
      );
      hits += tr.fraction < 1 ? 1 : 0;
    }

    trace.push(performance.now() - t);
    checksum = hits + sv.numEdicts * 1e6;
  }

  results[map] = {
    load_first_ms: +load[0].toFixed(2),
    load_ms: +median(load).toFixed(2),
    physics_ms: +median(phys).toFixed(2),
    traces_ms: +median(trace).toFixed(2),
    checksum,
  };
}

console.log = realLog;
if (JSON_OUT) {
  console.log(JSON.stringify(results, null, "\t"));
} else {
  console.log(`frames=${FRAMES} traces=${TRACES} runs=${RUNS} (medians, ms)`);
  console.log(
    "map".padEnd(10) + "load1".padStart(10) + "load".padStart(10) +
      "physics".padStart(10) + "traces".padStart(10) + "  checksum",
  );
  for (const [map, r] of Object.entries(results)) {
    console.log(
      map.padEnd(10) + String(r.load_first_ms).padStart(10) +
        String(r.load_ms).padStart(10) + String(r.physics_ms).padStart(10) +
        String(r.traces_ms).padStart(10) + "  " + r.checksum,
    );
  }
}
