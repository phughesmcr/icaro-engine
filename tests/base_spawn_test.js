// Where the base's QuakeC (base/qc/client.qc) puts players in a game with more
// than one: spawn selection and the telefrag. A file of its own because the
// host needs 16 client slots (base_play_test.js plays alone). The loopback
// client is player 0; the others are guests with no connection, spawned as
// Host_Spawn_f does and moved by SV_ClientThink and SV_Physics, so no host
// frame runs while they are in. Host_Init runs once per process, so the tests
// run in order.

import { assert, assertEqual } from "./support/assert.js";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { headless_init, headless_map } from "../server/headless_host.ts";
import { Cvar_SetValue, Cvar_VariableValue } from "../src/core/cvar.ts";
import { Con_SetAgentHook } from "../src/core/console.ts";
import { host_state } from "../src/core/host_state.ts";
import { EDICT_TO_PROG, PR_GetString } from "../src/core/progs.ts";
import { ED_NewString } from "../src/core/pr_edict.ts";
import { PR_ExecuteProgram } from "../src/core/pr_exec.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { client_t, sv, svs } from "../src/core/server/server.ts";
import { SV_LinkEdict } from "../src/core/server/world.ts";
import { SV_Physics } from "../src/core/server/sv_phys.ts";
import { SV_ClientThink } from "../src/core/server/sv_user.ts";
import { Base_Build, Base_Progs } from "../tools/base/build.js";
import { Base_ReadSources } from "../tools/base/sources.js";
import { BASE_MAP_NAMES, Map_Describe } from "../tools/base/map.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));
const MAX_PLAYERS = 16;

const sources = Base_ReadSources(BASE_DIR);
const dir = Deno.makeTempDirSync({ prefix: "icaro-base-spawn-" });
const pakPath = join(dir, "pak0.pak");
writeFileSync(pakPath, Base_Build(sources, Base_Progs(sources)));
const start = Map_Describe(sources, BASE_MAP_NAMES[0]);

const lines = [];
const realLog = console.log;
const quiet = globalThis.__ICARO_QUIET_LOGS;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = (...args) => lines.push(args.join(" "));
Con_SetAgentHook((txt) => lines.push(txt));
try {
  await headless_init({ pak: pakPath, argv: ["-listen", `${MAX_PLAYERS}`] });
} finally {
  console.log = realLog;
  globalThis.__ICARO_QUIET_LOGS = quiet;
}

const saved = ["coop", "deathmatch"].map((
  name,
) => [name, Cvar_VariableValue(name)]);

/** Loads a map with player 0 alone in it */
async function load(map, coop) {
  for (let i = 1; i < svs.maxclients; i++) svs.clients[i].active = false;
  Cvar_SetValue("coop", coop);
  Cvar_SetValue("deathmatch", coop === 1 ? 0 : 1);
  await headless_map(map);
}

function player(i) {
  return svs.clients[i].edict;
}

function run_qc(i, func) {
  host_state.host_client = svs.clients[i];
  qcvm.pr_global_struct.time = sv.time;
  qcvm.pr_global_struct.self = EDICT_TO_PROG(player(i));
  PR_ExecuteProgram(func);
}

function join_guest(i) {
  const client = svs.clients[i];
  Object.assign(client, new client_t());
  client.active = true;
  client.spawned = true;
  client.name = "guest" + i;
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  client.message.allowoverflow = true;
  client.edict = sv.edicts[i + 1];
  client.edict.clearFields();
  client.edict.v.colormap = i + 1;
  client.edict.v.netname = ED_NewString(client.name);
  run_qc(i, qcvm.pr_global_struct.ClientConnect);
  run_qc(i, qcvm.pr_global_struct.PutClientInServer);
  discard_messages();
}

/** No host frame sends what the game writes here, so drop it */
function discard_messages() {
  for (const client of svs.clients) client.message.cursize = 0;
  sv.datagram.cursize = 0;
  sv.reliable_datagram.cursize = 0;
}

/** Server frames with every player in `walking` holding forward, facing yaw */
function frames(n, walking = [], yaw = 180) {
  for (let f = 0; f < n; f++) {
    for (let i = 0; i < svs.maxclients; i++) {
      const client = svs.clients[i];
      if (client.active === false) continue;
      host_state.host_client = client;
      host_state.sv_player = client.edict;
      // the host frame that sends the spawn angles would clear fixangle
      client.edict.v.fixangle = 0;
      client.edict.v.v_angle[1] = yaw;
      client.cmd.forwardmove = walking.includes(i) ? 200 : 0;
      client.cmd.sidemove = 0;
      client.cmd.upmove = 0;
      SV_ClientThink();
    }
    SV_Physics();
    discard_messages();
  }
}

/** Puts a player at x, y on the floor */
function place(i, x, y) {
  const e = player(i);
  e.v.origin[0] = x;
  e.v.origin[1] = y;
  e.v.origin[2] = start.start.origin[2];
  SV_LinkEdict(e, false);
}

/** The pairs of active players whose hulls (32 x 32 x 56) overlap */
function overlaps() {
  const out = [];
  for (let i = 0; i < svs.maxclients; i++) {
    for (let j = i + 1; j < svs.maxclients; j++) {
      if (svs.clients[i].active === false) continue;
      if (svs.clients[j].active === false) continue;
      const a = player(i).v.origin;
      const b = player(j).v.origin;
      if (
        Math.abs(a[0] - b[0]) < 32 && Math.abs(a[1] - b[1]) < 32 &&
        Math.abs(a[2] - b[2]) < 56
      ) out.push(i + "+" + j);
    }
  }
  return out.join();
}

function at(i, origin) {
  const o = player(i).v.origin;
  return Math.abs(o[0] - origin[0]) < 1 && Math.abs(o[1] - origin[1]) < 1;
}

/** Walks the players and checks that each one gets somewhere */
function assert_all_walk(who) {
  frames(10);
  const before = who.map((i) => player(i).v.origin[0]);
  frames(15, who);
  who.forEach((i, n) => {
    const moved = before[n] - player(i).v.origin[0];
    assert(moved > 10, "player " + i + " moved " + moved);
  });
}

Deno.test("base spawn: in coop a second player joins beside the first, and both walk", async () => {
  await load("start", 1);
  assert(at(0, start.start.origin), "the first player is at the start");
  join_guest(1);
  frames(5);
  assertEqual(overlaps(), "", "overlapping players");
  assert(at(0, start.start.origin), "the first player stays at the start");
  assert_all_walk([0, 1]);
});

for (const map of ["start", "next"]) {
  Deno.test(`base spawn: a full deathmatch of ${map} has every player apart and able to walk`, async () => {
    await load(map, 0);
    for (let i = 1; i < MAX_PLAYERS; i++) {
      join_guest(i);
      frames(2);
    }
    assertEqual(overlaps(), "", "overlapping players");
    for (let i = 0; i < MAX_PLAYERS; i++) {
      assertEqual(PR_GetString(player(i).v.classname), "player", "classname");
    }
    // away from start's exit, which is to the east
    assert_all_walk([...Array(MAX_PLAYERS).keys()]);
  });
}

Deno.test("base spawn: kill respawns a player clear of the others", async () => {
  await load("start", 0);
  join_guest(1);
  join_guest(2);
  frames(2);
  for (let n = 0; n < 8; n++) {
    run_qc(1, qcvm.pr_global_struct.ClientKill);
    frames(2);
    assertEqual(overlaps(), "", "overlapping players after kill " + n);
  }
});

Deno.test("base spawn: with every spawn point taken, the player on the one used is moved to a clear one", async () => {
  await load("start", 1);
  const spots = start.spawns;
  assertEqual(spots.length, MAX_PLAYERS - 1, "coop spots besides the start");
  // players on all but the first two spots, and one between those two, which
  // is close enough to both that neither is chosen but touches neither
  for (let i = 1; i <= 13; i++) {
    join_guest(i);
    place(i, spots[i + 1][0], spots[i + 1][1]);
  }
  join_guest(14);
  place(14, (spots[0][0] + spots[1][0]) / 2, spots[0][1]);
  frames(30);
  assertEqual(overlaps(), "", "before the last player joins");
  assert(at(0, start.start.origin), "player 0 is at the start");

  join_guest(15);
  frames(30);
  assert(at(15, start.start.origin), "the new player is at the start");
  assert(
    at(0, spots[0]) || at(0, spots[1]),
    "player 0 was moved to a clear spot: " + [...player(0).v.origin],
  );
  assertEqual(overlaps(), "", "overlapping players");
});

Deno.test("base spawn: a player who left doesn't hold a spawn point", async () => {
  await load("start", 1);
  join_guest(1);
  run_qc(1, qcvm.pr_global_struct.ClientDisconnect);
  svs.clients[1].active = false;
  assertEqual(player(1).v.solid, 0, "the empty slot is not solid");
  run_qc(0, qcvm.pr_global_struct.ClientDisconnect);
  join_guest(2);
  assert(at(2, start.start.origin), "the start is free again");
});

Deno.test("base spawn: cleanup", () => {
  for (const [name, value] of saved) Cvar_SetValue(name, value);
  rmSync(dir, { recursive: true, force: true });
});
