// Icaro's base alone (docs/base-content.md, step 6): the whole engine under
// Deno on the base pak and nothing else, no LibreQuake and no id data. `map
// start` runs the base's progs.dat: the player spawns at info_player_start,
// stands on the floor, walks, jumps, and reaches `next` through the
// trigger_changelevel. Host_Init runs once per process, so this is its own
// file and its tests run in order.

import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../server/headless_host.js";
import { Cbuf_AddText } from "../src/core/cmd.ts";
import { Con_SetAgentHook } from "../src/core/console.ts";
import { PR_GetString } from "../src/core/progs.ts";
import { FL_ONGROUND, sv, svs } from "../src/core/server/server.ts";
import { Base_Build } from "../tools/base/build.js";
import { Qc_ProgsForTest } from "../tools/base/qc.js";
import { Base_ReadSources } from "../tools/base/sources.js";
import { BASE_MAP_NAMES, Map_Describe } from "../tools/base/map.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));

// progs.dat's FRAME_STAND and FRAME_AIR (base/qc/defs.qc)
const FRAME_STAND = 0;
const FRAME_AIR = 1;

function assert(cond, message) {
  if (cond !== true) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

// The game's progs.dat is compiled from base/qc/ by the compiler at hand
// (tools/base/qc.js); without one, or without the permission to run it
// (`deno task test`; `deno task base-test` has it), the tests ignore themselves
const progs = Qc_ProgsForTest();
const skip = progs.bytes === undefined;
if (skip) console.log("SKIPPED base play: " + progs.skipped);
const test = (name, fn) => Deno.test({ name, ignore: skip, fn });

// The base pak in a temporary folder, the file headless_init mounts
const sources = Base_ReadSources(BASE_DIR);
const dir = Deno.makeTempDirSync({ prefix: "icaro-base-play-" });
const pakPath = join(dir, "pak0.pak");
if (skip === false) writeFileSync(pakPath, Base_Build(sources, progs.bytes));
const start = Map_Describe(sources, BASE_MAP_NAMES[0]);

// What the engine says about itself while the tests run: a Host_Error, a
// missing file or a QuakeC error shows up here
const lines = [];
const realLog = console.log;
const quiet = globalThis.__ICARO_QUIET_LOGS;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = (...args) => lines.push(args.join(" "));
Con_SetAgentHook((txt) => lines.push(txt));
try {
  if (skip === false) await headless_init({ pak: pakPath });
} finally {
  console.log = realLog;
  globalThis.__ICARO_QUIET_LOGS = quiet;
}
// Host_Init's own lines (no audio device) are not the game's
lines.length = 0;

function player() {
  return sv.edicts[1];
}

function step(n) {
  for (let i = 0; i < n; i++) headless_frame();
}

function problems() {
  // quake.rc execs config.cfg and autoexec.cfg, which are the player's own
  // files and not in the pak
  return lines.filter((l) =>
    /error|couldn't|can't|not found|no such|failed|bad |unknown/i.test(l) &&
    /^couldn't exec (config|autoexec)\.cfg/.test(l.trim()) === false
  );
}

test("base play: map start spawns the player at info_player_start, standing", async () => {
  await headless_map("start");
  assertEqual(sv.active, true, "the server is running");
  assertEqual(sv.name, "start", "map name");
  assertEqual(svs.clients[0].spawned, true, "the client has spawned");

  const p = player();
  assertEqual(PR_GetString(p.v.classname), "player", "classname");
  assertEqual(p.v.health, 100, "health from SetNewParms");
  assertEqual(p.v.movetype, 3, "MOVETYPE_WALK");
  assertEqual(PR_GetString(p.v.model), "progs/player.mdl", "model");

  step(30);
  assert((p.v.flags & FL_ONGROUND) !== 0, "the player is on the ground");
  assertEqual(p.v.frame, FRAME_STAND, "standing frame");
  assertEqual(p.v.origin[0], start.start.origin[0], "x");
  assertEqual(p.v.origin[1], start.start.origin[1], "y");
  // the player's hull is 56 high with its origin 24 above its feet: standing
  // on the floor, the origin is 24 units up
  assert(
    Math.abs(p.v.origin[2] - start.start.origin[2]) < 1,
    "z " + p.v.origin[2],
  );
  assertEqual(problems().join("\n"), "", "no problem lines while spawning");
});

test("base play: the player walks forward and jumps", () => {
  const p = player();
  const x0 = p.v.origin[0];
  Cbuf_AddText("+forward\n");
  step(20);
  assert(
    p.v.origin[0] > x0 + 20,
    "walked east from " + x0 + " to " + p.v.origin[0],
  );
  assert((p.v.flags & FL_ONGROUND) !== 0, "still on the ground walking");
  Cbuf_AddText("-forward\n");
  step(30);

  // a jump leaves the floor with the QuakeC's JUMP_SPEED and wings out, and
  // lands again
  const z0 = p.v.origin[2];
  Cbuf_AddText("+jump\n");
  let maxZ = z0;
  let sawAir = false;
  for (let i = 0; i < 15; i++) {
    step(1);
    maxZ = Math.max(maxZ, p.v.origin[2]);
    if (p.v.frame === FRAME_AIR) sawAir = true;
  }
  Cbuf_AddText("-jump\n");
  assert(maxZ > z0 + 20, "jumped from " + z0 + " to " + maxZ);
  assert(sawAir, "the air frame showed in the jump");
  step(60);
  assert((p.v.flags & FL_ONGROUND) !== 0, "landed");
  assertEqual(p.v.frame, FRAME_STAND, "standing again");
  assert(Math.abs(p.v.origin[2] - z0) < 1, "back on the floor at " + z0);
  assertEqual(problems().join("\n"), "", "no problem lines walking");
});

test("base play: walking into the exit changes the map to next", async () => {
  // face the exit and walk: the trigger is east of the start
  const p = player();
  assert(start.exit.mins[0] > p.v.origin[0], "the exit is east of the player");
  Cbuf_AddText("+forward\n");
  let frames = 0;
  while (sv.name === "start" && frames < 400) {
    step(1);
    frames++;
  }
  Cbuf_AddText("-forward\n");
  assert(frames < 400, "walking east never changed the map");
  await headless_wait_signon();
  assertEqual(sv.name, "next", "map name after the exit");
  assertEqual(sv.active, true, "the server is running");

  // the player came along: spawned in the new map with its parms
  step(30);
  const q = player();
  assertEqual(PR_GetString(q.v.classname), "player", "classname in next");
  assertEqual(q.v.health, 100, "health through SetChangeParms");
  assert((q.v.flags & FL_ONGROUND) !== 0, "standing in next");
  assertEqual(problems().join("\n"), "", "no problem lines changing map");
});

Deno.test("base play: cleanup", () => {
  rmSync(dir, { recursive: true, force: true });
});
