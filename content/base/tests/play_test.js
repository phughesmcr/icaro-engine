// Icaro's base alone (docs/base-content.md, step 6): the whole engine under
// Deno on the base pak and nothing else, no LibreQuake and no id data. `map
// start` runs the committed progs.dat (content/base/qc/): the player spawns at info_player_start,
// stands on the floor, walks, jumps, and reaches `next` through the
// trigger_changelevel. hostInit runs once per process, so this is its own
// file and its tests run in order.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessWaitSignon,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { prGetString } from "../../../src/vm/progs.ts";
import { sv, svs } from "../../../src/host/server_defs.ts";
import { FL_ONGROUND } from "../../../src/sim/edict_constants.ts";
import { Base_Build, Base_Progs } from "../gen/build.js";
import { Base_ReadSources } from "../gen/sources.js";
import { BASE_MAP_NAMES, Map_Describe } from "../gen/map.js";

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
const start = Map_Describe(sources, BASE_MAP_NAMES[0]);

// What the engine says about itself while the tests run: a hostError, a
// missing file or a QuakeC error shows up here
const lines = [];
const realLog = console.log;
const quiet = globalThis.__ICARO_QUIET_LOGS;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = (...args) => lines.push(args.join(" "));
conSetAgentHook((txt) => lines.push(txt));
try {
  await headlessInit(contentGame, { pak: pakPath, menuPorts: null });
} finally {
  console.log = realLog;
  globalThis.__ICARO_QUIET_LOGS = quiet;
}
// hostInit's own lines (no audio device) are not the game's
lines.length = 0;

function player() {
  return sv.edicts[1];
}

function step(n) {
  for (let i = 0; i < n; i++) headlessFrame();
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
  await headlessMap("start");
  assertEqual(sv.active, true, "the server is running");
  assertEqual(sv.name, "start", "map name");
  assertEqual(svs.clients[0].spawned, true, "the client has spawned");

  const p = player();
  assertEqual(prGetString(p.v.classname), "player", "classname");
  assertEqual(p.v.health, 100, "health from SetNewParms");
  assertEqual(p.v.movetype, 3, "MOVETYPE_WALK");
  assertEqual(prGetString(p.v.model), "progs/player.mdl", "model");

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

Deno.test("base play: the player walks forward and jumps", () => {
  const p = player();
  const x0 = p.v.origin[0];
  cbufAddText("+forward\n");
  step(20);
  assert(
    p.v.origin[0] > x0 + 20,
    "walked east from " + x0 + " to " + p.v.origin[0],
  );
  assert((p.v.flags & FL_ONGROUND) !== 0, "still on the ground walking");
  cbufAddText("-forward\n");
  step(30);

  // a jump leaves the floor with the QuakeC's JUMP_SPEED and wings out, and
  // lands again
  const z0 = p.v.origin[2];
  cbufAddText("+jump\n");
  let maxZ = z0;
  let sawAir = false;
  for (let i = 0; i < 15; i++) {
    step(1);
    maxZ = Math.max(maxZ, p.v.origin[2]);
    if (p.v.frame === FRAME_AIR) sawAir = true;
  }
  cbufAddText("-jump\n");
  assert(maxZ > z0 + 20, "jumped from " + z0 + " to " + maxZ);
  assert(sawAir, "the air frame showed in the jump");
  step(60);
  assert((p.v.flags & FL_ONGROUND) !== 0, "landed");
  assertEqual(p.v.frame, FRAME_STAND, "standing again");
  assert(Math.abs(p.v.origin[2] - z0) < 1, "back on the floor at " + z0);
  assertEqual(problems().join("\n"), "", "no problem lines walking");
});

Deno.test("base play: walking into the exit changes the map to next", async () => {
  // face the exit and walk: the trigger is east of the start
  const p = player();
  assert(start.exit.mins[0] > p.v.origin[0], "the exit is east of the player");
  cbufAddText("+forward\n");
  let frames = 0;
  while (sv.name === "start" && frames < 400) {
    step(1);
    frames++;
  }
  cbufAddText("-forward\n");
  assert(frames < 400, "walking east never changed the map");
  await headlessWaitSignon();
  assertEqual(sv.name, "next", "map name after the exit");
  assertEqual(sv.active, true, "the server is running");

  // the player came along: spawned in the new map with its parms
  step(30);
  const q = player();
  assertEqual(prGetString(q.v.classname), "player", "classname in next");
  assertEqual(q.v.health, 100, "health through SetChangeParms");
  assert((q.v.flags & FL_ONGROUND) !== 0, "standing in next");
  assertEqual(problems().join("\n"), "", "no problem lines changing map");
});
