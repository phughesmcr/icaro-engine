// Custom stats (QC #232 clientstat), server to client, over loopback on
// Icaro's own base: Ironwail's SV_CalcStats/SV_WriteStats and its "//st" and
// "//sts" stuffed lines (docs/design/csqc-design-2026-12.md, "Custom stats").
// Host_Init runs once per process, so this is its own file and its tests run
// in order.

import { assertEqual } from "./support/assert.js";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../src/app/headless_host.ts";
import { contentGame } from "../src/app/client_games.ts";
import { Cbuf_AddText, Cmd_AddCommand } from "../src/core/console/cmd.ts";
import { cl, cls } from "../src/core/client/client.ts";
import { CL_ParseStuffText } from "../src/core/client/cl_parse.ts";
import * as net from "../src/core/net/net.ts";
import { EDICT_TO_PROG, PR_AppendString } from "../src/core/progs/progs.ts";
import { ED_FindField } from "../src/core/progs/pr_edict.ts";
import {
  ev_entity,
  ev_float,
  ev_string,
  ev_vector,
} from "../src/core/progs/pr_comp.ts";
import { sv, sv_customstats, svs } from "../src/core/server/server.ts";
import { server_context } from "../src/core/host/server_context.ts";
import {
  MAX_CL_STATS,
  STAT_ITEMS,
  STAT_PING,
} from "../src/core/common/engine_defs.ts";
import { svc_stufftext, svc_updatestat } from "../src/games/shared/protocol.ts";
import {
  MSG_WriteByte,
  MSG_WriteLong,
  MSG_WriteString,
} from "../src/core/common/common.ts";
import { Base_Build, Base_Progs } from "../base/gen/build.js";
import { Base_ReadSources } from "../base/gen/sources.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));
const ev_ext_integer = 8;

const sources = Base_ReadSources(BASE_DIR);
const dir = Deno.makeTempDirSync({ prefix: "icaro-custom-stats-" });
// removed when the file's tests end, whichever of them ran
globalThis.addEventListener(
  "unload",
  () => rmSync(dir, { recursive: true, force: true }),
);
const pakPath = join(dir, "pak0.pak");
writeFileSync(pakPath, Base_Build(sources, Base_Progs(sources)));

const realLog = console.log;
const quiet = globalThis.__ICARO_QUIET_LOGS;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
try {
  await headless_init(contentGame, { pak: pakPath });
} finally {
  console.log = realLog;
  globalThis.__ICARO_QUIET_LOGS = quiet;
}

let probed = 0;
Cmd_AddCommand("stats_probe", () => probed++);

function step(n) {
  for (let i = 0; i < n; i++) headless_frame();
}

const field = (name) => ED_FindField(name).ofs;

/** Registers a stat read from a player field, as PF_clientstat does */
function register(idx, type, name) {
  sv_customstats.push({ idx, type, fld: field(name) });
}

// The values go in fields the base's QuakeC leaves alone
function setValues() {
  const e = sv.edicts[1];
  e._floatView[field("max_health")] = 12.5;
  e._floatView[field("ammo_shells")] = 7;
  e._intView[field("ideal_yaw")] = 123456789;
  e._intView[field("enemy")] = EDICT_TO_PROG(sv.edicts[1]);
  e._floatView.set([1, -2.5, 3e6], field("avelocity"));
  e._intView[field("noise")] = PR_AppendString('say "hi"; stats_probe');
}

function registerAll() {
  register(32, ev_float, "max_health"); // a fraction
  register(20, ev_float, "ammo_shells"); // below 32: svc_updatestat
  register(33, ev_ext_integer, "ideal_yaw");
  register(34, ev_entity, "enemy");
  register(35, ev_vector, "avelocity");
  // PF_clientstat refuses strings, as every reference does
  register(50, ev_string, "noise");
}

function checkValues(when) {
  assertEqual(cl.statsf[32], 12.5, when + ": float");
  assertEqual(cl.stats[32], 12, when + ": float truncated");
  assertEqual(cl.stats[20], 7, when + ": svc_updatestat");
  assertEqual(cl.statsf[20], 7, when + ": svc_updatestat float");
  assertEqual(cl.stats[33], 123456789, when + ": integer");
  assertEqual(cl.stats[34], 1, when + ": entity number");
  assertEqual(cl.statsf[35], 1, when + ": vector x");
  assertEqual(cl.statsf[36], -2.5, when + ": vector y");
  assertEqual(cl.statsf[37], 3e6, when + ": vector z, %g exponent");
  assertEqual(cl.stats[37], 3000000, when + ": vector z truncated");
  assertEqual(cl.statss[50], "say 'hi'; stats_probe", when + ": string");
  assertEqual(probed, 0, when + ": no stat ran a command");
}

/** The reliable messages sent to the client over `frames` frames */
function reliableMessages(frames) {
  const sock = svs.clients[0].netconnection;
  const driver = net.net_drivers[sock.driver];
  const send = driver.QSendMessage;
  const sent = [];
  driver.QSendMessage = (s, data) => {
    if (s === sock) {
      sent.push(
        String.fromCharCode(...data.data.subarray(0, data.cursize)),
      );
    }
    return send.call(driver, s, data);
  };
  try {
    step(frames);
  } finally {
    driver.QSendMessage = send;
  }
  return sent;
}

Deno.test("custom stats: nothing registered, nothing sent", async () => {
  await headless_map("start");
  step(30);
  assertEqual(sv_customstats.length, 0, "the base registers none");
  setValues();
  assertEqual(reliableMessages(20).length, 0, "idle reliable messages");
});

Deno.test("custom stats: a round trip of each type, sent only on change", () => {
  registerAll();
  const first = reliableMessages(5);
  assertEqual(first.length, 1, "one message");
  assertEqual(first[0].includes("//st 32 12.5\n"), true, "float line");
  assertEqual(first[0].includes("//st 20 "), false, "20 is svc_updatestat");
  assertEqual(first[0].includes('//sts 50 "'), true, "string line");
  step(5);
  checkValues("first map");
  assertEqual(reliableMessages(10).length, 0, "unchanged values");

  sv.edicts[1]._floatView[field("max_health")] = 0;
  sv.edicts[1]._intView[field("noise")] = 0;
  step(5);
  assertEqual(cl.statsf[32], 0, "back to zero");
  assertEqual(cl.statss[50], "", "back to the empty string");
});

Deno.test("custom stats: stat items mirrors the clientdata, ping keeps its field", () => {
  sv.edicts[1].v.items = 4097;
  step(5);
  assertEqual(cl.items, 4097, "cl.items");
  assertEqual(cl.stats[STAT_ITEMS], 4097, "stats[STAT_ITEMS]");

  assertEqual(STAT_PING, STAT_ITEMS, "the numbers collide");
  const { message } = svs.clients[0];
  MSG_WriteByte(message, svc_updatestat);
  MSG_WriteByte(message, STAT_PING);
  MSG_WriteLong(message, 250);
  step(1);
  assertEqual(cl.server_ping, 250, "server_ping");
  assertEqual(cl.stats[STAT_ITEMS], 4097, "items kept");
});

Deno.test("custom stats: a new map gets the same values again", async () => {
  setValues();
  step(5);
  checkValues("before changelevel");
  Cbuf_AddText("changelevel next\n");
  step(2);
  await headless_wait_signon();
  step(5);
  assertEqual(sv.name, "next", "map");
  assertEqual(sv_customstats.length, 0, "new progs clear the registry");
  assertEqual(cl.statsf[32], 0, "client floats cleared");
  assertEqual(cl.statss[50], "", "client strings cleared");
  setValues();
  registerAll();
  step(5);
  checkValues("after changelevel");
});

Deno.test("custom stats: a field outside the edict is skipped", () => {
  sv_customstats.push({ idx: 60, type: ev_float, fld: 1 << 20 });
  sv_customstats.push({ idx: 61, type: ev_float, fld: -1 });
  // a vector in the last slot writes nothing past the array
  register(MAX_CL_STATS - 1, ev_vector, "avelocity");
  step(5);
  assertEqual(cl.statsf[60], 0, "past the edict");
  assertEqual(cl.statsf[61], 0, "negative");
  assertEqual(cl.statsf[MAX_CL_STATS - 1], 1, "the last stat");
});

Deno.test('custom stats: "//st" lines never reach the command buffer', () => {
  const stuff = (text) => {
    MSG_WriteByte(svs.clients[0].message, svc_stufftext);
    MSG_WriteString(svs.clients[0].message, text);
    step(5);
  };
  // the server is local, so anything it stuffs would run
  stuff("stats_probe\n");
  assertEqual(probed, 1, "control: a stuffed command runs");
  probed = 0;

  stuff("//st 40 5; stats_probe\n");
  assertEqual(cl.stats[40], 5, "the number before the ;");
  stuff('//sts 41 "x\nstats_probe\ny"\n');
  assertEqual(cl.statss[41], "x\nstats_probe\ny", "a quoted newline");
  stuff('//sts 42 "stats_probe\n');
  assertEqual(cl.statss[42], "stats_probe", "no closing quote");
  stuff("// st 43 6 44 7\n//STS 45 stats_probe\n");
  assertEqual(cl.stats[43], 6, "first pair");
  assertEqual(cl.stats[44], 7, "second pair");
  assertEqual(cl.statss[45], "stats_probe", "any case");
  // a line split over two svc_stufftexts
  CL_ParseStuffText("//st 46 ");
  CL_ParseStuffText("1e+06\n");
  assertEqual(cl.statsf[46], 1e6, "a split line");
  assertEqual(probed, 0, "no stat line ran a command");

  stuff("//st 47 1\nstats_probe\n//other\nstats_probe\n");
  assertEqual(probed, 2, "other lines still run");

  // a remote server's stat lines are data too
  const netcon = cls.netcon;
  cls.netcon = null;
  try {
    CL_ParseStuffText("//st 48 3; stats_probe\n");
  } finally {
    cls.netcon = netcon;
  }
  step(2);
  assertEqual(cl.stats[48], 3, "remote stat");
  assertEqual(probed, 2, "remote stat ran nothing");
});

Deno.test("custom stats: an entity stat that names no edict is a Host_Error", () => {
  const ofs = field("enemy");
  const ints = sv.edicts[1]._intView;
  const oldEnemy = ints[ofs];
  const oldHostError = server_context.Host_Error;
  const errors = [];
  server_context.Host_Error = (message) => {
    errors.push(message);
    throw new Error(message);
  };
  sv_customstats.length = 0;
  register(34, ev_entity, "enemy");
  ints[ofs] = 1 << 20;
  try {
    step(2);
  } catch (_) {
    // the frame ends with the Host_Error
  } finally {
    server_context.Host_Error = oldHostError;
    ints[ofs] = oldEnemy;
    sv_customstats.length = 0;
  }
  assertEqual(errors[0], "NUM_FOR_EDICT: bad pointer", "the error");
});

// Last: Host_Error ends the game
Deno.test("custom stats: an out-of-range stat number is a Host_Error", () => {
  for (
    const [line, name] of [
      ["//st 256 1\n", "CL_SetStat_f: stnum(256)"],
      ["//st -1 1\n", "CL_SetStat_f: stnum(-1)"],
      ['//sts 999 "x"\n', "CL_SetStatString_f: stnum(999)"],
    ]
  ) {
    let message = "";
    try {
      CL_ParseStuffText(line);
    } catch (e) {
      message = e.message;
    }
    assertEqual(message.includes(name), true, line.trim() + " " + message);
  }
});
