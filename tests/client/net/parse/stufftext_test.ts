// The custom stats' "//st" and "//sts" lines (Ironwail cl_main.c
// CL_SetStat_f, CL_SetStatString_f) and svc_updatestat as the client reads
// them from a local server, on Icaro's own base. The server's side of them
// is tests/server/custom_stats_test.ts. hostInit runs once per process, so
// this is its own file and its tests run in order.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../../support/assert.ts";
import { TD_WithBasePak } from "../../../support/test_data.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
} from "../../../../apps/headless/host.ts";
import { contentGame } from "../../../../src/games/client_registry.ts";
import { cmdAddCommand } from "../../../../src/console/cmd.ts";
import { cl, cls } from "../../../../src/client/session.ts";
import { clParseStuffText } from "../../../../src/client/net/parse/stufftext.ts";
import { sv, svs } from "../../../../src/server/state.ts";
import { STAT_ITEMS, STAT_PING } from "../../../../src/sim/limits.ts";
import {
  svc_stufftext,
  svc_updatestat,
} from "../../../../src/games/shared/protocol.ts";
import {
  msgWriteByte,
  msgWriteLong,
  msgWriteString,
} from "../../../../src/net/msg_write.ts";

const realLog = console.log;
const quiet = globalThis.__ICARO_QUIET_LOGS;
globalThis.__ICARO_QUIET_LOGS = true;
console.log = () => {};
try {
  await TD_WithBasePak((pak) =>
    headlessInit(contentGame, { pak, menuPorts: null })
  );
  await headlessMap("start");
} finally {
  console.log = realLog;
  globalThis.__ICARO_QUIET_LOGS = quiet;
}

let probed = 0;
cmdAddCommand("stats_probe", () => probed++);

function step(n) {
  for (let i = 0; i < n; i++) headlessFrame();
}

Deno.test("custom stats: stat items mirrors the clientdata, ping keeps its field", () => {
  sv.edicts[1].v.items = 4097;
  step(5);
  assertEqual(cl.items, 4097, "cl.items");
  assertEqual(cl.stats[STAT_ITEMS], 4097, "stats[STAT_ITEMS]");

  assertEqual(STAT_PING, STAT_ITEMS, "the numbers collide");
  const { message } = svs.clients[0];
  msgWriteByte(message, svc_updatestat);
  msgWriteByte(message, STAT_PING);
  msgWriteLong(message, 250);
  step(1);
  assertEqual(cl.serverPing, 250, "server_ping");
  assertEqual(cl.stats[STAT_ITEMS], 4097, "items kept");
});

Deno.test('custom stats: "//st" lines never reach the command buffer', () => {
  const stuff = (text) => {
    msgWriteByte(svs.clients[0].message, svc_stufftext);
    msgWriteString(svs.clients[0].message, text);
    step(5);
  };
  // the server is local, so anything it stuffs would run
  stuff("stats_probe\n");
  assertEqual(probed, 1, "control: a stuffed command runs");
  probed = 0;

  // a fraction keeps its float, and its integer is truncated
  stuff("//st 32 12.5\n");
  assertEqual(cl.statsf[32], 12.5, "float");
  assertEqual(cl.stats[32], 12, "float truncated");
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
  clParseStuffText("//st 46 ");
  clParseStuffText("1e+06\n");
  assertEqual(cl.statsf[46], 1e6, "a split line");
  assertEqual(probed, 0, "no stat line ran a command");

  stuff("//st 47 1\nstats_probe\n//other\nstats_probe\n");
  assertEqual(probed, 2, "other lines still run");

  // a remote server's stat lines are data too
  const netcon = cls.netcon;
  cls.netcon = null;
  try {
    clParseStuffText("//st 48 3; stats_probe\n");
  } finally {
    cls.netcon = netcon;
  }
  step(2);
  assertEqual(cl.stats[48], 3, "remote stat");
  assertEqual(probed, 2, "remote stat ran nothing");
});

// Last: hostError ends the game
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
      clParseStuffText(line);
    } catch (e) {
      message = e.message;
    }
    assertEqual(message.includes(name), true, line.trim() + " " + message);
  }
});
