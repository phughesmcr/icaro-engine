// Determinism hooks (src/platform/sys.ts): sysSetRandomSeed makes the server's
// gameplay randomness reproducible, and sysSetClockOverride replaces the wall
// clock. A seeded headless e1m1 run must end in the same state every time,
// and a different seed must give a different one.

import { assert, assertExists } from "../support/assert.ts";
import { comSetLooseFileBasePaths } from "../../src/fs/game_files.ts";
import { comInitArgv } from "../../src/console/args.ts";
import { locInit } from "../../src/console/loc.ts";
import { cbufInit, cmdInit } from "../../src/console/cmd.ts";
import { hostInitCommands } from "../../src/host/commands/register.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import {
  campaign,
  coop,
  deathmatch,
  horde,
  skill,
  sv_cheats,
} from "../../src/sim/rules_cvars.ts";
import { cvarRegisterVariable } from "../../src/console/cvar.ts";
import { memoryInit } from "../../src/console/flush_command.ts";
import { edFindFunction } from "../../src/vm/edict.ts";
import { prInit } from "../../src/vm/progs_init.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
} from "../../src/vm/opcodes.ts";
import { type Edict, prEdictToProg } from "../../src/vm/edict_mem.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { svClearDatagram } from "../../src/server/datagram.ts";
import { svInit } from "../../src/server/server_init.ts";
import { svSpawnServer } from "../../src/server/spawn.ts";
import { svPhysics } from "../../src/server/physics.ts";
import { sv, svs } from "../../src/server/state.ts";
import { FL_MONSTER } from "../../src/sim/edict_constants.ts";
import { modInit, rInitTextures } from "../../src/sim/model/load.ts";
import {
  sysDoubleTime,
  sysFloatTime,
  sysRandom,
  sysSetClockOverride,
  sysSetRandomSeed,
} from "../../src/platform/sys.ts";
import {
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_MAPS,
} from "../../src/platform/deno/game_data.ts";
import { TD_Mount } from "../support/test_data.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

const FRAMES = 300; // 30 seconds of game time at 0.1 s per frame

let engineReady: Promise<void> | null = null;

// Brings up the server side once, as tools/bench/server_bench.js does
function initEngine() {
  if (engineReady !== null) {
    return engineReady;
  }

  engineReady = (async () => {
    const realLog = console.log;
    Reflect.set(globalThis, "__ICARO_QUIET_LOGS", true);
    console.log = () => {};
    try {
      comInitArgv(["determinism_test"]);
      memoryInit();
      cbufInit();
      cmdInit();
      hostInitCommands(quakeGame);
      prInit(quakeGame.progs);
      modInit();
      rInitTextures();
      svInit(null);
      cvarRegisterVariable(campaign);
      cvarRegisterVariable(horde);
      cvarRegisterVariable(sv_cheats);

      // id1's loose files (the browser's static/)
      const root = GD_DATA_DIR + "id1/";
      await TD_Mount();
      locInit();
      comSetLooseFileBasePaths([
        ...(GD_ID1_DIR !== root ? [GD_ID1_DIR] : []),
        root,
      ]);
    } finally {
      console.log = realLog;
    }
  })();
  return engineReady;
}

// Calls a QuakeC function with up to four arguments (edicts or floats)
function callQC(name: string, ...args: (Edict | number)[]) {
  const f = edFindFunction(name);
  if (f === null) {
    throw new Error("QuakeC function " + name + " not found");
  }
  const parms = [OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_PARM3];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg === "number") {
      qcvm.prGlobalsFloat[parms[i]] = arg;
    } else {
      qcvm.prGlobalsInt[parms[i]] = prEdictToProg(arg);
    }
  }

  prExecuteProgram(qcvm.prFunctions.indexOf(f));
}

const fnv = (h: number, x: number) => Math.imul(h ^ x, 16777619) >>> 0;
const timeFloat = new Float64Array(1);
const timeBits = new Int32Array(timeFloat.buffer);

// FNV-1a over sv.time, the QuakeC globals and every field of every live
// edict, plus monster origins and health for readable failures
function stateHash() {
  timeFloat[0] = sv.time;
  let h = fnv(fnv(0x811c9dc5, timeBits[0]), timeBits[1]);
  for (let i = 0; i < qcvm.prGlobalsInt.length; i++) {
    h = fnv(h, qcvm.prGlobalsInt[i]);
  }
  const monsters = [];
  assertExists(sv.edicts);
  for (let e = 0; e < sv.numEdicts; e++) {
    const ent = sv.edicts[e];
    h = fnv(h, ent.free ? 1 : 0);
    if (ent.free) {
      continue;
    }
    const fields = ent._intView;
    for (let i = 0; i < fields.length; i++) {
      h = fnv(h, fields[i]);
    }
    if ((ent.v.flags & FL_MONSTER) !== 0) {
      monsters.push(
        e + ":" + Array.from(ent.v.origin, (x) => x.toFixed(1)).join(",") +
          ":" + ent.v.health,
      );
    }
  }

  return { hash: h, monsters: monsters.join(" ") };
}

// Spawns e1m1 with the given seed, sets two monsters on each other so the AI
// moves (SV_MoveToGoal, SV_NewChaseDir) and fights (QuakeC random()), and
// runs FRAMES server frames. Math.random throws meanwhile, so any gameplay
// randomness that bypasses sysRandom fails the test.
async function runSeeded(seed: number) {
  await initEngine();
  const realLog = console.log;
  const realRandom = Math.random;
  const saved = [deathmatch, coop, skill].map((v) =>
    [v, v.value, v.string] as const
  );
  console.log = () => {};
  Math.random = () => {
    throw new Error("Math.random called during a seeded server run");
  };

  try {
    deathmatch.value = 0;
    deathmatch.string = "0";
    coop.value = 0;
    coop.string = "0";
    skill.value = 1;
    skill.string = "1";

    sysSetRandomSeed(seed);
    const spawns = svs.spawncount;
    svSpawnServer(GD_MAPS.level);
    assert(sv.active === true, "could not spawn " + GD_MAPS.level);
    // rtc_lobby.ts tells a spawn by it
    assert(svs.spawncount === spawns + 1, "spawncount counts the spawn");

    hostTiming.hostFrametime = 0.1;
    // let monsters drop to the floor and start their idle think
    for (let f = 0; f < 10; f++) {
      svClearDatagram();
      svPhysics();
    }

    const monsters = [];
    assertExists(sv.edicts);
    for (let e = 1; e < sv.numEdicts; e++) {
      const ent = sv.edicts[e];
      if (
        ent.free !== true && (ent.v.flags & FL_MONSTER) !== 0 &&
        ent.v.health > 0
      ) {
        monsters.push(ent);
      }
    }

    assert(monsters.length >= 2, "e1m1 has fewer than two monsters");
    const fighters = [monsters[0], monsters[1]];
    const startOrigins = fighters.map((ent) => Array.from(ent.v.origin));
    // monster infighting, as QuakeC's T_Damage starts it
    callQC("T_Damage", monsters[0], monsters[1], monsters[1], 1);
    callQC("T_Damage", monsters[1], monsters[0], monsters[0], 1);

    for (let f = 0; f < FRAMES; f++) {
      svClearDatagram();
      svPhysics();
    }

    const moved = fighters.some((ent, i) =>
      ent.v.origin.some((x, k) => x !== startOrigins[i][k])
    );
    assert(
      moved,
      "neither fighting monster moved, so SV_MoveToGoal was not exercised",
    );

    return stateHash();
  } finally {
    console.log = realLog;
    Math.random = realRandom;
    sysSetRandomSeed(null);
    for (const [v, value, string] of saved) {
      v.value = value;
      v.string = string;
    }
  }
}

Deno.test("Sys_Random repeats its sequence for a seed and differs between seeds", () => {
  try {
    const draw = (seed: number) => {
      sysSetRandomSeed(seed);
      const out = [];
      for (let i = 0; i < 64; i++) {
        const r = sysRandom();
        assert(r >= 0 && r < 1, "Sys_Random out of range: " + r);
        out.push(r);
      }

      return out.join(",");
    };

    assert(draw(1) === draw(1), "seed 1 gave two different sequences");
    assert(draw(1) !== draw(2), "seeds 1 and 2 gave the same sequence");
    assert(draw(0) !== draw(1), "seeds 0 and 1 gave the same sequence");
  } finally {
    sysSetRandomSeed(null);
  }
});

Deno.test("Sys_Random uses Math.random until seeded and after Sys_SetRandomSeed( null )", () => {
  const realRandom = Math.random;
  try {
    Math.random = () => 0.25;
    assert(
      sysRandom() === 0.25,
      "unseeded Sys_Random did not call Math.random",
    );
    sysSetRandomSeed(7);
    assert(sysRandom() !== 0.25, "seeded Sys_Random called Math.random");
    sysSetRandomSeed(null);
    assert(
      sysRandom() === 0.25,
      "Sys_SetRandomSeed( null ) did not restore Math.random",
    );
  } finally {
    Math.random = realRandom;
    sysSetRandomSeed(null);
  }
});

Deno.test("Sys_SetClockOverride replaces the wall clock until cleared", () => {
  try {
    let t = 12.5;
    sysSetClockOverride(() => t);
    assert(
      sysFloatTime() === 12.5 && sysDoubleTime() === 12.5,
      "override not used",
    );
    t += 0.1;
    assert(sysFloatTime() === t, "override not read on each call");
    sysSetClockOverride(null);
    const now = performance.now() / 1000;
    assert(Math.abs(sysFloatTime() - now) < 1, "wall clock not restored");
  } finally {
    sysSetClockOverride(null);
  }
});

Deno.test("seeded headless e1m1 runs end in the same state, and other seeds do not", async () => {
  const a = await runSeeded(1234);
  const b = await runSeeded(1234);
  assert(
    a.hash === b.hash,
    "same seed, different state:\n" + a.monsters + "\n" + b.monsters,
  );

  const c = await runSeeded(99);
  assert(c.hash !== a.hash, "seeds 1234 and 99 ended in the same state");
  assert(
    c.monsters !== a.monsters,
    "seeds 1234 and 99 left the monsters in the same places and health",
  );
});
