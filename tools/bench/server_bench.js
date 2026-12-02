// Headless engine benchmark: map load, server physics + QuakeC, and hull
// traces, on the repository's data (server/game_data.js).
//
//   deno run --allow-read tools/bench/server_bench.js [-frames N] [-traces N] [-runs N] [-maps a,b] [-json]
//       [-base rerelease] [-hipnotic | -rogue | -game <dir>] [-dedicated]
//
// -base rerelease mounts <data>/rerelease/id1 instead of LibreQuake (as
// ?base=rerelease does in the client; <data> is server/data_dir.js's folder); -hipnotic, -rogue and -game mount that
// game directory on top, as game_server.js does. The gitignored data must be
// present for these.
//
// Not part of the engine or the test suite. Prints median milliseconds per
// stage so changes can be compared before and after on the same machine.

import {
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_EnsureFile,
  COM_SetLooseFileBasePaths,
} from "../../src/core/pak.ts";
import { COM_InitArgv, LOC_Init } from "../../src/core/common.ts";
import { Cbuf_Init, Cmd_Init } from "../../src/core/cmd.ts";
import { Host_InitCommands } from "../../src/core/host_cmd.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import {
  campaign,
  coop,
  deathmatch,
  horde,
  skill,
  sv_cheats,
} from "../../src/core/host.ts";
import { Cvar_RegisterVariable } from "../../src/core/cvar.ts";
import { Memory_Init } from "../../src/core/zone.ts";
import { PR_Init } from "../../src/core/pr_edict.ts";
import {
  SV_ClearDatagram,
  SV_Init,
  SV_SpawnServer,
} from "../../src/core/server/sv_main.ts";
import { SV_Physics } from "../../src/core/server/sv_phys.ts";
import { SV_Move } from "../../src/core/server/world.ts";
import { sv } from "../../src/core/server/server.ts";
import {
  Mod_Init,
  Mod_SetLoadClientAssets,
  R_InitTextures,
} from "../../src/core/gl_model.ts";
import {
  GD_BASE_DIR,
  GD_BENCH_MAPS,
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_PAK_PATH,
} from "../../server/game_data.js";
import { host_timing } from "../../src/core/host_state.ts";

const args = Deno.args;
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
}

const FRAMES = Number(arg("-frames", "2000"));
const RUNS = Number(arg("-runs", "5"));
const TRACES = Number(arg("-traces", "200000"));
const MAPS = arg("-maps", GD_BENCH_MAPS.server.join(",")).split(",");
const JSON_OUT = args.includes("-json");
// -dedicated skips the client's assets (.lit, MD5 replacements) with
// Mod_SetLoadClientAssets(false), as game_server.js does, so loads measure
// what the Deno server pays. The bench installs no ClientHost, so the host
// already runs as a dedicated server either way.
if (args.includes("-dedicated")) {
  Mod_SetLoadClientAssets(false);
}

// the game data folder (server/data_dir.js), which -base names a folder of
const root = GD_DATA_DIR;
// id1's loose files, which static/ itself was in the browser's layout
const looseRoot = GD_DATA_DIR + "id1/";
const BASE = arg("-base", null);
// without -base, the repository's data (server/game_data.js)
const basedir = BASE !== null ? root + BASE + "/" : GD_BASE_DIR;
const pak0 = BASE !== null ? basedir + "id1/pak0.pak" : GD_PAK_PATH;
const id1dir = BASE !== null ? basedir + "id1/" : GD_ID1_DIR;
const gameFlags = [];
const gameDirs = [];
for (const flag of ["-rogue", "-hipnotic"]) {
  if (args.includes(flag)) {
    gameFlags.push(flag);
    gameDirs.push(basedir + flag.slice(1));
  }
}

const GAME = arg("-game", null);
if (GAME !== null) {
  gameFlags.push("-game", GAME);
  gameDirs.push(basedir + GAME);
}

// Quiet the engine's console output
const realLog = console.log;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};

COM_InitArgv(["bench", ...gameFlags]);
Memory_Init();
Cbuf_Init();
Cmd_Init(quakeGame.defaultCfg);
Host_InitCommands(quakeGame);
PR_Init(quakeGame.progs);
Mod_Init();
R_InitTextures();
SV_Init();
Cvar_RegisterVariable(campaign);
Cvar_RegisterVariable(horde);
Cvar_RegisterVariable(sv_cheats);

if (await COM_AddPakSequence(pak0) === 0) {
  throw new Error(pak0 + " missing");
}
for (const dir of gameDirs) {
  if (await COM_AddGameDirectory(dir) === 0) {
    throw new Error(dir + "/pak0.pak missing");
  }
}
LOC_Init();
COM_SetLooseFileBasePaths([
  ...gameDirs.toReversed().map((d) => d + "/"),
  ...(id1dir !== looseRoot ? [id1dir] : []),
  looseRoot,
]);

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

// Deterministic PRNG so trace endpoints are the same every run
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const results = {};
const start = new Float32Array(3), end = new Float32Array(3);
const mins = new Float32Array([-16, -16, -24]),
  maxs = new Float32Array([16, 16, 32]);
const zero = new Float32Array(3);

for (const map of MAPS) {
  if (await COM_EnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const load = [], phys = [], trace = [];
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
    SV_SpawnServer(map);
    load.push(performance.now() - t);
    if (sv.active !== true) {
      throw new Error("could not spawn " + map);
    }

    host_timing.host_frametime = 0.1;
    t = performance.now();
    for (let f = 0; f < FRAMES; f++) {
      SV_ClearDatagram();
      SV_Physics();
    }

    phys.push(performance.now() - t);

    // Hull traces between random points inside the world bounds
    const w = sv.worldmodel;
    const rand = mulberry32(1234);
    let hits = 0;
    t = performance.now();
    for (let i = 0; i < TRACES; i++) {
      for (let k = 0; k < 3; k++) {
        const lo = w.mins[k], span = w.maxs[k] - lo;
        start[k] = lo + rand() * span;
        end[k] = lo + rand() * span;
      }

      const tr = SV_Move(
        start,
        (i & 1) !== 0 ? mins : zero,
        (i & 1) !== 0 ? maxs : zero,
        end,
        0,
        sv.edicts[0],
      );
      hits += tr.fraction < 1 ? 1 : 0;
    }

    trace.push(performance.now() - t);
    checksum = hits + sv.num_edicts * 1e6;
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
