// The custom stats' "//st" and "//sts" lines (Ironwail cl_main.c
// CL_SetStat_f, CL_SetStatString_f) and svc_updatestat as the client reads
// them from a local server, on Icaro's own base. The server's side of them
// is tests/server/custom_stats_test.ts. The server runs in its Worker with the
// dev entry, whose eval writes the player's items and the client's message.
// hostInit runs once per process, so this is its own file and its tests run
// in order.

import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import { TD_WithBasePak } from "../../../support/test_data.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../../apps/headless/host.ts";
import { frames, framesUntil } from "../../../support/worker_frames.ts";
import { contentGame } from "../../../../src/games/client_registry.ts";
import {
  cmdAddCommand,
  cmdExecuteString,
} from "../../../../src/console/cmd.ts";
import { cvarSet, cvarVariableString } from "../../../../src/console/cvar.ts";
import { SERVER_OK } from "../../../../src/platform/trust.ts";
import { SV_SERVERINFO_SIZE } from "../../../../src/sim/serverinfo.ts";
import { infoGetKey } from "../../../../src/console/info_string.ts";
import { cl, cls } from "../../../../src/client/session.ts";
import { clParseStuffText } from "../../../../src/client/net/parse/stufftext.ts";
import { STAT_ITEMS, STAT_PING } from "../../../../src/sim/limits.ts";
import {
  svc_stufftext,
  svc_updatestat,
} from "../../../../src/games/shared/protocol.ts";

const logs = globalThis as { __ICARO_QUIET_LOGS?: boolean };
const realLog = console.log;
const quiet = logs.__ICARO_QUIET_LOGS;
logs.__ICARO_QUIET_LOGS = true;
console.log = () => {};
try {
  await TD_WithBasePak((pak: string) =>
    headlessInit(contentGame, {
      pak,
      serverWorker: true,
      serverWorkerEntry: new URL(
        "../../../../apps/headless/dev/server_worker_entry.ts",
        import.meta.url,
      ),
      menuPorts: null,
    })
  );
  await headlessMap("start");
} finally {
  console.log = realLog;
  logs.__ICARO_QUIET_LOGS = quiet;
}

const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());

let probed = 0;
cmdAddCommand("stats_probe", () => probed++);
// one a remote server may run
let remoteProbed = 0;
cmdAddCommand("svi_probe", () => remoteProbed++, SERVER_OK);

/** The modules the functions below load in the server's Worker */
interface ServerModules {
  "src/net/msg_write.ts": typeof import("../../../../src/net/msg_write.ts");
  "src/server/serverinfo.ts":
    typeof import("../../../../src/server/serverinfo.ts");
  "src/server/state.ts": typeof import("../../../../src/server/state.ts");
}
type Load = <P extends keyof ServerModules>(
  path: P,
) => Promise<ServerModules[P]>;

/** Runs fn(load, ...args) in the server's Worker (the dev entry's eval) */
const onServer = <A extends unknown[], R>(
  fn: (load: Load, ...args: A) => Promise<R>,
  ...args: A
) => serverWorker.probe("eval", [fn.toString(), ...args]) as Promise<R>;

type SvcMessage = [svc: number, stat: number | string, ...fields: number[]];

/**
 * Writes svc_* messages to the client's reliable message on the server: each
 * of parts is [svc, ...fields], a field a number (a long after the first
 * byte) or a string.
 */
const send = (parts: SvcMessage[]) =>
  onServer(async (load, parts) => {
    const { svs } = await load("src/server/state.ts");
    const write = await load("src/net/msg_write.ts");
    const { message } = svs.clients[0];
    for (const [svc, stat, ...fields] of parts) {
      write.msgWriteByte(message, svc);
      if (typeof stat === "string") write.msgWriteString(message, stat);
      else write.msgWriteByte(message, stat);
      for (const f of fields) write.msgWriteLong(message, f);
    }
  }, parts);

// a stat no test uses; its updates mark that the client read what came first
const MARK = 250;
let marks = 0;

/** Sends parts and a mark, and frames until the client read them and ran its
 * command buffer */
async function sendRead(parts: SvcMessage[]) {
  marks++;
  await send([...parts, [svc_updatestat, MARK, marks]]);
  await framesUntil(() => cl.stats[MARK] === marks, 500, "no mark");
  await frames(2);
}

Deno.test("custom stats: stat items mirrors the clientdata, ping keeps its field", async () => {
  await onServer(async (load) => {
    const { sv } = await load("src/server/state.ts");
    if (sv.edicts === null) throw new Error("no server");
    sv.edicts[1].v.items = 4097;
  });
  await framesUntil(() => cl.items === 4097, 500, "no clientdata");
  assertEqual(cl.items, 4097, "cl.items");
  assertEqual(cl.stats[STAT_ITEMS], 4097, "stats[STAT_ITEMS]");

  assertEqual(STAT_PING, STAT_ITEMS, "the numbers collide");
  // every value server_ping takes: the server in its Worker sends its own
  // ping whenever it changes, which may come after this one
  const pings: number[] = [];
  let ping = cl.serverPing;
  Object.defineProperty(cl, "serverPing", {
    configurable: true,
    get: () => ping,
    set: (value: number) => {
      ping = value;
      pings.push(value);
    },
  });
  try {
    await sendRead([[svc_updatestat, STAT_PING, 250]]);
  } finally {
    Reflect.deleteProperty(cl, "serverPing");
    cl.serverPing = ping;
  }
  assert(pings.includes(250), "server_ping took " + pings.join());
  assertEqual(cl.stats[STAT_ITEMS], 4097, "items kept");
});

Deno.test('custom stats: "//st" lines never reach the command buffer', async () => {
  const stuff = (text: string) => sendRead([[svc_stufftext, text]]);
  // the server is local, so anything it stuffs would run
  await stuff("stats_probe\n");
  assertEqual(probed, 1, "control: a stuffed command runs");
  probed = 0;

  // a fraction keeps its float, and its integer is truncated
  await stuff("//st 32 12.5\n");
  assertEqual(cl.statsf[32], 12.5, "float");
  assertEqual(cl.stats[32], 12, "float truncated");
  await stuff("//st 40 5; stats_probe\n");
  assertEqual(cl.stats[40], 5, "the number before the ;");
  await stuff('//sts 41 "x\nstats_probe\ny"\n');
  assertEqual(cl.statss[41], "x\nstats_probe\ny", "a quoted newline");
  await stuff('//sts 42 "stats_probe\n');
  assertEqual(cl.statss[42], "stats_probe", "no closing quote");
  await stuff("// st 43 6 44 7\n//STS 45 stats_probe\n");
  assertEqual(cl.stats[43], 6, "first pair");
  assertEqual(cl.stats[44], 7, "second pair");
  assertEqual(cl.statss[45], "stats_probe", "any case");
  // a line split over two svc_stufftexts
  clParseStuffText("//st 46 ");
  clParseStuffText("1e+06\n");
  assertEqual(cl.statsf[46], 1e6, "a split line");
  assertEqual(probed, 0, "no stat line ran a command");

  await stuff("//st 47 1\nstats_probe\n//other\nstats_probe\n");
  assertEqual(probed, 2, "other lines still run");

  // a remote server's stat lines are data too
  const netcon = cls.netcon;
  cls.netcon = null;
  try {
    clParseStuffText("//st 48 3; stats_probe\n");
  } finally {
    cls.netcon = netcon;
  }
  await frames(2);
  assertEqual(cl.stats[48], 3, "remote stat");
  assertEqual(probed, 2, "remote stat ran nothing");
});

// Quakespasm-Spiked's serverinfo: "//fullserverinfo" in the serverinfo
// message, "//svi" for each change (server/serverinfo.ts), and `serverinfo`
// typed here going to the server in its Worker (hostServerinfoF)
Deno.test("serverinfo: the server's keys reach the client as data", async () => {
  assert(
    cl.serverinfo.includes("\\hostname\\"),
    "fullserverinfo: " + cl.serverinfo,
  );
  assertEqual(infoGetKey(cl.serverinfo, "skill"), "1", "a cvar's key");

  cmdExecuteString("serverinfo dq 1");
  await framesUntil(
    () => infoGetKey(cl.serverinfo, "dq") === "1",
    500,
    "no //svi",
  );
  const oldTeamplay = cvarVariableString("teamplay");
  try {
    // a serverinfo cvar's name sets the cvar, which tells the clients
    cmdExecuteString("serverinfo teamplay 2");
    assertEqual(cvarVariableString("teamplay"), "2", "the page's cvar");
    await framesUntil(
      () => infoGetKey(cl.serverinfo, "teamplay") === "2",
      500,
      "no cvar //svi",
    );
  } finally {
    cvarSet("teamplay", oldTeamplay);
  }
  // refused, and a private key the clients aren't sent
  cmdExecuteString("serverinfo *version 2");
  cmdExecuteString("serverinfo _secret 1");
  cmdExecuteString("serverinfo dq 2");
  await framesUntil(
    () => infoGetKey(cl.serverinfo, "dq") === "2",
    500,
    "no dq 2",
  );
  assertEqual(infoGetKey(cl.serverinfo, "*version"), "", "a * key is refused");
  assertEqual(infoGetKey(cl.serverinfo, "_secret"), "", "a _ key isn't sent");
  const onServerInfo = await onServer(async (load) => {
    const { svs } = await load("src/server/state.ts");
    return svs.serverinfo;
  });
  assert(
    onServerInfo.includes("\\_secret\\1"),
    "the server keeps it: " + onServerInfo,
  );

  // the lines are data: what follows a ";" is never run, as it would be
  // from the command buffer, from this local server or a remote one
  probed = 0;
  await sendRead([[svc_stufftext, "stats_probe\n"]]);
  assertEqual(probed, 1, "control: a local line runs");
  await sendRead([[svc_stufftext, '//svi "lq" "y"; stats_probe\n']]);
  assertEqual(infoGetKey(cl.serverinfo, "lq"), "y", "local //svi");
  assertEqual(probed, 1, "local //svi ran nothing");
  /** Parses text as a remote server's, and runs the command buffer */
  const remote = async (text: string) => {
    const netcon = cls.netcon;
    cls.netcon = null;
    try {
      clParseStuffText(text);
    } finally {
      cls.netcon = netcon;
    }
    await frames(2);
  };
  await remote("svi_probe\n");
  assertEqual(remoteProbed, 1, "control: a remote server's command runs");
  await remote('//svi "lq" "x"; svi_probe\n');
  assertEqual(infoGetKey(cl.serverinfo, "lq"), "x", "remote //svi");
  assertEqual(remoteProbed, 1, "remote //svi ran nothing");
  clParseStuffText('//svi "lq"\n');
  assertEqual(infoGetKey(cl.serverinfo, "lq"), "", "no value removes the key");
  clParseStuffText('//fullserverinfo "\\a\\b"\n');
  assertEqual(cl.serverinfo, "\\a\\b", "fullserverinfo replaces the copy");
});

Deno.test("serverinfo: the longest serverinfo signs on, and stuffed text still runs", async () => {
  // a new key that fills the server's serverinfo to its cap (server/serverinfo.ts)
  const info = await onServer(async (load, size) => {
    const { svs } = await load("src/server/state.ts");
    const info = await load("src/server/serverinfo.ts");
    const pad = size - 2 - svs.serverinfo.length - 2 - "pad".length;
    info.svUpdateServerinfo("pad", "p".repeat(pad + 1)); // refused
    info.svUpdateServerinfo("pad", "p".repeat(pad));
    return svs.serverinfo;
  }, SV_SERVERINFO_SIZE);
  assertEqual(info.length, SV_SERVERINFO_SIZE - 2, "at the cap");
  try {
    await framesUntil(
      () => infoGetKey(cl.serverinfo, "pad") !== "",
      500,
      "no //svi pad",
    );
    // the level's serverinfo message brings it again
    cl.serverinfo = "";
    cmdExecuteString("changelevel start");
    await framesUntil(
      () => cls.signon === 4 && cl.serverinfo === info,
      2000,
      "no fullserverinfo: " + cl.serverinfo.length,
    );
    probed = 0;
    await sendRead([[svc_stufftext, "stats_probe\n"]]);
    assertEqual(probed, 1, "a later stuffed command runs");
  } finally {
    await onServer(async (load) => {
      const info = await load("src/server/serverinfo.ts");
      info.svUpdateServerinfo("pad", "");
    });
  }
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
      message = e instanceof Error ? e.message : String(e);
    }
    assertEqual(message.includes(name), true, line.trim() + " " + message);
  }
});
