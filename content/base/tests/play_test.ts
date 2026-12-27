// Icaro's base alone (docs/wiki/base-content.md): the whole engine under
// Deno on the base pak and nothing else, no LibreQuake and no id data. `map
// start` runs the committed progs.dat (content/base/qc/): the player spawns at info_player_start,
// stands on the floor, walks and jumps in `next`, and reaches `start` through its
// trigger_changelevel. hostInit runs once per process, so this is its own
// file and its tests run in order.

import {
  assert,
  assertEqual,
  assertExists,
} from "../../../tests/support/assert.ts";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HEADLESS_FRAMETIME,
  headlessInit,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { cls } from "../../../src/client/session.ts";
import { SIGNONS } from "../../../src/host/client_port.ts";
import { hostFrameStep } from "../../../src/host/frame.ts";
import {
  evalOnServer,
  type LoadModule,
} from "../../../tests/support/server_eval.ts";
import { FL_ONGROUND } from "../../../src/sim/edict_constants.ts";
import { Base_Build, Base_Progs } from "../gen/build.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { BASE_ROOM_NAMES, Map_Describe, Map_StartOrigins } from "../gen/map.ts";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

// progs.dat's FRAME_STAND and FRAME_AIR (content/base/qc/defs.qc)
const FRAME_STAND = 0;
const FRAME_AIR = 1;

// The base pak in a temporary folder, the file headless_init mounts
const sources = Base_ReadSources(BASE_DIR);
const dir = Deno.makeTempDirSync({ prefix: "icaro-base-play-" });
globalThis.addEventListener("unload", () => {
  rmSync(dir, { recursive: true, force: true });
});
const pakPath = join(dir, "pak0.pak");
writeFileSync(pakPath, Base_Build(sources, Base_Progs(sources)));
const next = Map_Describe(sources, BASE_ROOM_NAMES[0]);
const startOrigin = Map_StartOrigins(sources, "info_player_start")[0];

// What the engine says about itself while the tests run: a hostError, a
// missing file or a QuakeC error shows up here
const lines: string[] = [];
const realLog = console.log;
const global = globalThis as { __ICARO_QUIET_LOGS?: boolean };
const quiet = global.__ICARO_QUIET_LOGS;
global.__ICARO_QUIET_LOGS = true;
console.log = (...args) => lines.push(args.join(" "));
conSetAgentHook((txt) => lines.push(txt));
try {
  await headlessInit(contentGame, {
    pak: pakPath,
    menuPorts: null,
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../../../apps/headless/dev/server_worker_entry.ts",
      import.meta.url,
    ),
  });
} finally {
  console.log = realLog;
  global.__ICARO_QUIET_LOGS = quiet;
}
// hostInit's own lines (no audio device) are not the game's
lines.length = 0;

const started = headlessServerWorker();
assertExists(started, "the server's Worker");
const worker = started;
globalThis.addEventListener("unload", () => worker.stop());

/** One frame with one server tick inside it, as a lockstep agent's */
async function frame() {
  await hostFrameStep(HEADLESS_FRAMETIME + 1e-6, worker.step);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function step(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await frame();
}

/** Frames until the client has all its signon messages */
async function signedOn() {
  for (let i = 0; cls.signon !== SIGNONS; i++) {
    assert(i < 1000, "no signon");
    await frame();
  }
}

/**
 * The server's state, read in its Worker (the dev entry's eval), or null while
 * it isn't running
 */
async function readServer(load: LoadModule) {
  const { sv, svs } = await load("src/server/state.ts");
  const { prGetString } = await load("src/vm/progs_strings.ts");
  if (sv.active !== true || sv.edicts === null) return null;
  const { v } = sv.edicts[1];
  return {
    name: sv.name,
    spawned: svs.clients[0].spawned,
    classname: prGetString(v.classname),
    model: prGetString(v.model),
    health: v.health,
    movetype: v.movetype,
    flags: v.flags,
    frame: v.frame,
    origin: [...v.origin],
  };
}

async function server() {
  const state = await evalOnServer(worker, readServer);
  assertExists(state, "the server is running");
  return state;
}

function problems() {
  // quake.rc execs config.cfg and autoexec.cfg, which are the player's own
  // files and not in the pak
  return lines.filter((l) =>
    /error|couldn't|can't|not found|no such|failed|bad |unknown/i.test(l) &&
    /^couldn't exec (config|autoexec)\.cfg/.test(l.trim()) === false
  );
}

Deno.test("base play: map start spawns the player at info_player_start, standing", async () => {
  cbufAddText("map start\n");
  await signedOn();
  let p = await server();
  assertEqual(p.name, "start", "map name");
  assertEqual(p.spawned, true, "the client has spawned");
  assertEqual(p.classname, "player", "classname");
  assertEqual(p.health, 100, "health from SetNewParms");
  assertEqual(p.movetype, 3, "MOVETYPE_WALK");
  assertEqual(p.model, "progs/player.mdl", "model");

  await step(30);
  p = await server();
  assert((p.flags & FL_ONGROUND) !== 0, "the player is on the ground");
  assertEqual(p.frame, FRAME_STAND, "standing frame");
  assertEqual(p.origin[0], startOrigin[0], "x");
  assertEqual(p.origin[1], startOrigin[1], "y");
  // the player's hull is 56 high with its origin 24 above its feet: standing
  // on the floor, the origin is 24 units up
  assert(
    Math.abs(p.origin[2] - startOrigin[2]) < 1,
    "z " + p.origin[2],
  );
  assertEqual(problems().join("\n"), "", "no problem lines while spawning");
});

Deno.test("base play: the player walks forward and jumps", async () => {
  // a room with nothing in the way
  cbufAddText("map next\n");
  await signedOn();
  await step(30);
  const x0 = (await server()).origin[0];
  cbufAddText("+forward\n");
  await step(20);
  let p = await server();
  assert(
    p.origin[0] > x0 + 20,
    "walked east from " + x0 + " to " + p.origin[0],
  );
  assert((p.flags & FL_ONGROUND) !== 0, "still on the ground walking");
  cbufAddText("-forward\n");
  await step(30);

  // a jump leaves the floor with the QuakeC's JUMP_SPEED and wings out, and
  // lands again
  const z0 = (await server()).origin[2];
  cbufAddText("+jump\n");
  let maxZ = z0;
  let sawAir = false;
  for (let i = 0; i < 15; i++) {
    await step(1);
    p = await server();
    maxZ = Math.max(maxZ, p.origin[2]);
    if (p.frame === FRAME_AIR) sawAir = true;
  }
  cbufAddText("-jump\n");
  assert(maxZ > z0 + 20, "jumped from " + z0 + " to " + maxZ);
  assert(sawAir, "the air frame showed in the jump");
  await step(60);
  p = await server();
  assert((p.flags & FL_ONGROUND) !== 0, "landed");
  assertEqual(p.frame, FRAME_STAND, "standing again");
  assert(Math.abs(p.origin[2] - z0) < 1, "back on the floor at " + z0);
  assertEqual(problems().join("\n"), "", "no problem lines walking");
});

Deno.test("base play: walking into the exit changes the map to start", async () => {
  // face the exit and walk: the trigger is east of the start
  const x = (await server()).origin[0];
  assertExists(next.exit, "the exit");
  assert(next.exit.mins[0] > x, "the exit is east of the player");
  cbufAddText("+forward\n");
  let frames = 0;
  while (cls.signon === SIGNONS && frames < 400) {
    await frame();
    frames++;
  }
  cbufAddText("-forward\n");
  assert(frames < 400, "walking east never changed the map");
  await signedOn();

  // the player came along: spawned in the new map with its parms
  await step(30);
  const q = await server();
  assertEqual(q.name, "start", "map name after the exit");
  assertEqual(q.classname, "player", "classname in start");
  assertEqual(q.health, 100, "health through SetChangeParms");
  assert((q.flags & FL_ONGROUND) !== 0, "standing in start");
  assertEqual(problems().join("\n"), "", "no problem lines changing map");
});
