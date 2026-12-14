// Icaro rooms are public links, so a guest (a client that joined over a
// network driver) can't act as the host: no kick, no pause, no cheats unless
// sv_guestcheats is 1, whatever deathmatch is. The player on the loopback
// connection keeps id's powers. Guests' chat and name changes are flood
// protected as QuakeWorld's server does (QW/server/sv_user.c SV_Say,
// sv_main.c SV_ExtractFromUserinfo), and their color changes like their names.
// A guest's status shows no one else's address.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { TD_MountBase } from "../support/test_data.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import { FL_GODMODE, MOVETYPE_WALK } from "../../src/sim/edict_constants.ts";
import { svUser } from "../../src/server/state.ts";

await import("../../src/render/world_surfaces.ts");
const print = await import("../../src/console/print.ts");
const sizebuf = await import("../../src/net/sizebuf.ts");
await import("../../src/fs/game_files.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const cvar = await import("../../src/console/cvar.ts");
const cvar_registry = await import(
  "../../src/console/cvar_registry.ts"
);
const zone = await import("../../src/console/memory_init.ts");
await import("../../src/host/startup.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { hostClientIsGuest } = await import(
  "../../src/host/commands/permissions.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
const pr_edict = await import("../../src/vm/edict.ts");
const progs = await import("../../src/vm/progs.ts");
const sv_main = await import("../../src/server/sv_main.ts");
await import("../../src/server/sv_phys.ts");
const sv_user = await import("../../src/server/player.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const server = await import("../../src/server/state.ts");
const client = await import("../../src/client/session.ts");
const client_host = await import("../../src/host/client_port.ts");
const net = await import("../../src/net/socket.ts");
const { netState } = await import("../../src/net/globals.ts");
const net_main = await import("../../src/net/net_main.ts");
const net_loop = await import("../../src/net/loopback.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

const printed = [];
print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

async function quietly(fn) {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

zone.memoryInit();
cmd.cbufInit();
cmd.cmdInit();
hostInitCommands(quakeGame);

let ready = null;
let hostClient = null;
let guestClient = null;
let guestSocket = null;

/**
 * A two-player server on start: client 0 is the player on the loopback
 * connection, client 1 a guest on a network socket (driver 1, never called:
 * the socket is marked disconnected, so dropping it sends nothing).
 */
function setup() {
  if (ready === null) ready = setupOnce();
  return ready;
}

async function setupOnce() {
  await TD_MountBase();
  client.cls.state = client_host.ca_dedicated; // map doesn't connect a local client
  server.svs.maxclients = 2;
  server.svs.maxclientslimit = 2;
  server.svs.clients = [new server.Client(), new server.Client()];

  const hadWindow = "window" in globalThis;
  if (hadWindow === false) globalThis.window = { addEventListener() {} };
  try {
    await quietly(() => net_main.netInit());
  } finally {
    if (hadWindow === false) delete globalThis.window;
  }

  printed.length = 0;
  pr_edict.prInit(quakeGame.progs);
  model_mod.modInit();
  sv_main.svInit(null);
  cmd.cmdExecuteString("map start", cmd_state.srcCommand);
  assertEqual(server.sv.active, true, "map start ran");

  net_loop.loopConnect("local");
  const loopSocket = net_loop.loopCheckNewConnections();
  assertEqual(net_loop.loopIsServerSocket(loopSocket), true, "loopback");

  guestSocket = new net.NetSocket();
  guestSocket.address = "rtc:GUEST";
  guestSocket.driver = 1;
  guestSocket.disconnected = true;

  hostClient = server.svs.clients[0];
  guestClient = server.svs.clients[1];
  const sockets = [loopSocket, guestSocket];
  const names = ["Host", "Guest"];
  for (let i = 0; i < 2; i++) {
    const c = server.svs.clients[i];
    c.netconnection = sockets[i];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = progs.prEdictNum(i + 1);
    c.name = names[i];
  }
}

/** Activates both clients, as players in the game. */
function reset() {
  for (const c of server.svs.clients) {
    c.active = true;
    c.spawned = true;
    c.name = c === hostClient ? "Host" : "Guest"; // svDropClient clears it
    c.privileged = false;
    c.edict.v.flags = 0;
    c.edict.v.movetype = MOVETYPE_WALK;
    c.lockedtill = 0;
    c.whensaid.fill(0);
    c.whensaidhead = 0;
    c.lastnametime = 0;
    c.lastnamecount = 0;
    c.lastcolortime = 0;
    c.lastcolorcount = 0;
    sizebuf.szClear(c.message);
  }
  server.sv.paused = false;
}

/** Runs text as client c's clc_stringcmd does once it is allowed. */
function runAs(c, text) {
  assertEqual(sv_user.svClientCommandAllowed(text), true, "allowed " + text);
  svUser.svPlayer = c.edict;
  printed.length = 0;
  const log = console.log; // hostSay echoes chat with sysPrintf
  console.log = () => {};
  try {
    cmd.cmdExecuteString(text, cmd_state.srcClient, { client: c });
  } finally {
    console.log = log;
  }
}

/** The text svClientPrintf has queued for c since the last reset. */
function queued(c) {
  const bytes = c.message.data.subarray(0, c.message.cursize);
  return new TextDecoder().decode(bytes);
}

Deno.test("Host_ClientIsGuest: the loopback player isn't a guest, a network client is", async () => {
  await setup();
  reset();
  assertEqual(hostClientIsGuest(hostClient), false, "host");
  assertEqual(hostClientIsGuest(guestClient), true, "guest");
  guestClient.privileged = true;
  assertEqual(hostClientIsGuest(guestClient), false, "privileged");
});

Deno.test("a guest can't kick the host (or anyone) in co-op", async () => {
  await setup();
  const pr = qcvm.prGlobalStruct;
  const oldDeathmatch = pr.deathmatch;
  try {
    for (const deathmatch of [0, 1]) {
      reset();
      pr.deathmatch = deathmatch;
      runAs(guestClient, "kick Host");
      assertEqual(hostClient.active, true, `dm ${deathmatch}: host stays`);
      runAs(guestClient, "kick # 1 bye");
      assertEqual(hostClient.active, true, `dm ${deathmatch}: by number`);
    }
    assertEqual(
      queued(guestClient).includes("Only the host can kick."),
      false,
      "deathmatch refuses silently, as id's C does",
    );
    reset();
    pr.deathmatch = 0;
    runAs(guestClient, "kick Host");
    assertEqual(
      queued(guestClient).includes("Only the host can kick."),
      true,
      "co-op tells the guest",
    );
  } finally {
    pr.deathmatch = oldDeathmatch;
    reset();
  }
});

Deno.test("the host can still kick a guest from the console", async () => {
  await setup();
  reset();
  try {
    // host_cmd.c's "can't kick yourself" compares with host_client; the
    // console's source doesn't count, whoever the context names
    printed.length = 0;
    cmd.cmdExecuteString("kick Guest", cmd_state.srcCommand, {
      client: hostClient,
    });
    assertEqual(guestClient.active, false, "guest dropped");
    assertEqual(hostClient.active, true, "host stays");
  } finally {
    guestClient.netconnection = guestSocket; // svDropClient cleared it
    reset();
  }
});

Deno.test("the console can't kick the local client", async () => {
  await setup();
  reset();
  try {
    printed.length = 0;
    cmd.cmdExecuteString("kick Host", cmd_state.srcCommand);
    assertEqual(hostClient.active, true, "host stays");
    assertEqual(printed.join(""), "Can't kick yourself.\n", "says why");
    cmd.cmdExecuteString("kick # 1 bye", cmd_state.srcCommand);
    assertEqual(hostClient.active, true, "host stays when named by number");
  } finally {
    reset();
  }
});

Deno.test("the console can kick the client whose messages were read last", async () => {
  await setup();
  reset();
  try {
    // a command's source decides who kicks: the console is no client, even
    // with one named in its context
    cmd.cmdExecuteString("kick Guest", cmd_state.srcCommand, {
      client: guestClient,
    });
    assertEqual(guestClient.active, false, "guest dropped");
    assertEqual(hostClient.active, true, "host stays");
  } finally {
    guestClient.netconnection = guestSocket; // svDropClient cleared it
    reset();
  }
});

Deno.test("say reaches every player and tell only the one named", async () => {
  await setup();
  reset();
  try {
    runAs(guestClient, "say hello all");
    assert(queued(hostClient).includes("Guest: hello all"), "host hears say");
    assert(queued(guestClient).includes("Guest: hello all"), "guest hears say");

    reset();
    runAs(guestClient, "tell Host just you");
    // id's Host_Tell_f sends all of Cmd_Args, the name told included
    assert(queued(hostClient).includes("Guest: Host just you"), "host hears");
    assertEqual(queued(guestClient).includes("just you"), false, "guest");
  } finally {
    reset();
  }
});

// Every command that reads its client, from the console: it has none, so a
// path that reached a client-only read would throw and stop the host's frame
// loop.
const CONSOLE_SWEEP = [
  "say hi",
  "say_team hi",
  "tell Guest hi",
  "name Console",
  "color 1 2",
  "rate",
  "rate 5000",
  "status",
  "ping",
  "pause",
  "kill",
  "god",
  "notarget",
  "fly",
  "noclip",
  "setpos 0 0 0",
  "give h",
  "prespawn",
  "spawn",
  "begin",
  "kick Nobody",
  "kick # 2",
  "kick Guest",
];

Deno.test("no console command reads a command client", async () => {
  await setup();
  if (cvar.cvarFindVar("teamplay") === null) {
    cvar.cvarRegisterVariable(new cvar_registry.Cvar("teamplay", "0"));
  }
  const oldTeamplay = cvar.cvarVariableString("teamplay");
  const oldState = client.cls.state;
  const failures = [];
  try {
    for (
      const state of [client_host.ca_dedicated, client_host.ca_disconnected]
    ) {
      for (const teamplay of ["0", "1"]) {
        for (const text of CONSOLE_SWEEP) {
          reset();
          client.cls.state = state;
          cvar.cvarSet("teamplay", teamplay);
          try {
            await quietly(() =>
              cmd.cmdExecuteString(text, cmd_state.srcCommand)
            );
          } catch (e) {
            failures.push(
              `${text} (state ${state}, teamplay ${teamplay}): ${e}`,
            );
          } finally {
            guestClient.netconnection = guestSocket; // kick clears it
          }
        }
      }
    }
  } finally {
    client.cls.state = oldState;
    cvar.cvarSet("teamplay", oldTeamplay);
    reset();
  }
  assertEqual(failures.join("\n"), "", "console commands");
});

Deno.test("a guest can't pause; the loopback player can", async () => {
  await setup();
  // host.ts registers pausable in hostInitLocal, which this test skips
  if (cvar.cvarFindVar("pausable") === null) {
    cvar.cvarRegisterVariable(new cvar_registry.Cvar("pausable", "1"));
  }
  const oldPausable = cvar.cvarVariableString("pausable");
  try {
    reset();
    cvar.cvarSet("pausable", "1");
    runAs(guestClient, "pause");
    assertEqual(server.sv.paused, false, "guest refused");
    assertEqual(
      queued(guestClient).includes("Only the host can pause."),
      true,
      "guest told",
    );
    runAs(hostClient, "pause");
    assertEqual(server.sv.paused, 1, "host pauses");
  } finally {
    cvar.cvarSet("pausable", oldPausable);
    reset();
  }
});

Deno.test("guests get no cheats in co-op unless sv_guestcheats is 1", async () => {
  await setup();
  const pr = qcvm.prGlobalStruct;
  const oldDeathmatch = pr.deathmatch;
  const oldGuestCheats = cvar.cvarVariableString("sv_guestcheats");
  try {
    assertEqual(oldGuestCheats, "0", "sv_guestcheats defaults to 0");
    reset();
    pr.deathmatch = 0;
    const v = guestClient.edict.v;
    const items = v.items;
    runAs(guestClient, "god");
    runAs(guestClient, "notarget");
    assertEqual(v.flags | 0, 0, "no god or notarget");
    runAs(guestClient, "fly");
    runAs(guestClient, "noclip");
    assertEqual(v.movetype, MOVETYPE_WALK, "no fly or noclip");
    runAs(guestClient, "give 8");
    assertEqual(v.items, items, "no give");
    const x = v.origin[0];
    runAs(guestClient, `setpos ${x + 64} 0 0`);
    assertEqual(v.origin[0], x, "no setpos");
    assertEqual(
      queued(guestClient).includes("Cheats are for the host only."),
      true,
      "guest told",
    );

    // the loopback player keeps them
    runAs(hostClient, "god");
    assertEqual(
      ((hostClient.edict.v.flags | 0) & FL_GODMODE) !== 0,
      true,
      "host god",
    );

    cvar.cvarSet("sv_guestcheats", "1");
    runAs(guestClient, "god");
    assertEqual(((v.flags | 0) & FL_GODMODE) !== 0, true, "opt-in god");

    // id's deathmatch gate still holds with sv_guestcheats 1
    v.flags = 0;
    pr.deathmatch = 1;
    runAs(guestClient, "god");
    assertEqual(v.flags | 0, 0, "deathmatch refuses");
  } finally {
    pr.deathmatch = oldDeathmatch;
    cvar.cvarSet("sv_guestcheats", oldGuestCheats);
    reset();
  }
});

Deno.test("a client's command never runs an alias or sets a cvar (QuakeSpasm)", async () => {
  await setup();
  reset();
  const oldGuestCheats = cvar.cvarVariableString("sv_guestcheats");
  try {
    cvar.cvarSet("sv_guestcheats", "0");
    cmd.cmdExecuteString('alias ban "sv_guestcheats 1"', cmd_state.srcCommand);
    runAs(guestClient, "ban Host"); // id's list allows "ban", no such command
    cmd.cbufExecute();
    assertEqual(cvar.cvarVariableString("sv_guestcheats"), "0", "no alias");

    // past svClientCommandAllowed, cmdExecuteString still sets no cvar
    assertEqual(
      sv_user.svClientCommandAllowed("sv_guestcheats 1"),
      false,
      "a cvar isn't on the list",
    );
    cmd.cmdExecuteString("sv_guestcheats 1", cmd_state.srcClient);
    assertEqual(cvar.cvarVariableString("sv_guestcheats"), "0", "no cvar");

    // the alias does run from the host's own console
    cmd.cmdExecuteString("ban", cmd_state.srcCommand);
    cmd.cbufExecute();
    assertEqual(cvar.cvarVariableString("sv_guestcheats"), "1", "control");
  } finally {
    cvar.cvarSet("sv_guestcheats", oldGuestCheats);
    reset();
  }
});

/** The chat lines that reached the host's client since the last reset. */
function chatLines() {
  return queued(hostClient).split("\x01").length - 1;
}

Deno.test("a guest's chat is flood protected as QuakeWorld's SV_Say", async () => {
  await setup();
  const oldTime = netState.netTime;
  try {
    reset();
    netState.netTime = 100;
    for (let i = 0; i < 4; i++) runAs(guestClient, "say hi " + i);
    assertEqual(chatLines(), 4, "four lines pass");
    runAs(guestClient, "say_team five");
    assertEqual(chatLines(), 4, "the fifth in 4 seconds is dropped");
    assertEqual(
      queued(guestClient).includes(
        "FloodProt: You can't talk for 10 seconds.",
      ),
      true,
      "guest told",
    );

    netState.netTime = 105;
    runAs(guestClient, "say still locked");
    assertEqual(chatLines(), 4, "locked for 10 seconds");
    assertEqual(
      queued(guestClient).includes("You can't talk for 5 more seconds"),
      true,
      "time left",
    );
    runAs(guestClient, "tell Host psst");
    assertEqual(queued(hostClient).includes("psst"), false, "tell too");

    netState.netTime = 110.5;
    runAs(guestClient, "say back");
    assertEqual(chatLines(), 5, "talks again after the lock");

    // the loopback player isn't limited
    for (let i = 0; i < 8; i++) runAs(hostClient, "say host " + i);
    assertEqual(chatLines(), 13, "host unlimited");

    // floodprot changes the limits, with QW's checks
    printed.length = 0;
    cmd.cmdExecuteString("floodprot 0 1 1", cmd_state.srcCommand);
    assertEqual(
      printed.join("").includes("All values must be positive numbers"),
      true,
      "floodprot can't turn it off",
    );
    cmd.cmdExecuteString("floodprot 2 4 10", cmd_state.srcCommand);
    reset();
    netState.netTime = 200;
    runAs(guestClient, "say one");
    runAs(guestClient, "say two");
    runAs(guestClient, "say three");
    assertEqual(chatLines(), 2, "floodprot 2 4 10");
  } finally {
    cmd.cmdExecuteString("floodprot 4 4 10", cmd_state.srcCommand);
    netState.netTime = oldTime;
    reset();
  }
});

Deno.test("a guest's name changes are rate limited (QuakeWorld's name spam check)", async () => {
  await setup();
  const oldTime = netState.netTime;
  try {
    reset();
    netState.netTime = 300;
    for (let i = 1; i <= 6; i++) runAs(guestClient, "name Guest" + i);
    assertEqual(guestClient.name, "Guest6", "six changes in 5 seconds pass");
    runAs(guestClient, "name Spammer");
    assertEqual(guestClient.name, "Guest6", "the seventh is refused");
    assertEqual(guestClient.active, true, "not kicked, unlike QW");
    assertEqual(
      queued(guestClient).includes("You can't change your name that often."),
      true,
      "guest told",
    );

    netState.netTime = 305.5;
    runAs(guestClient, "name Calm");
    assertEqual(guestClient.name, "Calm", "allowed after 5 seconds");

    for (let i = 1; i <= 10; i++) runAs(hostClient, "name Host" + i);
    assertEqual(hostClient.name, "Host10", "host unlimited");
  } finally {
    netState.netTime = oldTime;
    hostClient.name = "Host";
    guestClient.name = "Guest";
    reset();
  }
});

/** Runs color as client c; returns the bytes it queued for every client. */
function colorAs(c, args) {
  sizebuf.szClear(server.sv.reliableDatagram);
  runAs(c, "color " + args);
  return server.sv.reliableDatagram.cursize;
}

Deno.test("a guest's color changes are rate limited like its name changes", async () => {
  await setup();
  const oldTime = netState.netTime;
  const colors = server.svs.clients.map((c) => c.colors);
  const teams = server.svs.clients.map((c) => c.edict.v.team);
  try {
    reset();
    hostClient.colors = 0;
    guestClient.colors = 0;
    netState.netTime = 400;
    for (let i = 1; i <= 6; i++) colorAs(guestClient, String(i));
    assertEqual(guestClient.colors, 6 * 17, "six changes in 5 seconds pass");
    assertEqual(colorAs(guestClient, "7"), 0, "no broadcast when refused");
    assertEqual(guestClient.colors, 6 * 17, "the seventh is refused");
    assertEqual(guestClient.edict.v.team, 7, "team unchanged");
    assertEqual(guestClient.active, true, "not kicked");
    assertEqual(
      queued(guestClient).includes("You can't change your color that often."),
      true,
      "guest told",
    );

    // color has its own count: a signon sends name and color together
    runAs(guestClient, "name Painter");
    assertEqual(guestClient.name, "Painter", "name still allowed");

    netState.netTime = 405.5;
    assertEqual(colorAs(guestClient, "7") > 0, true, "broadcast");
    assertEqual(guestClient.colors, 7 * 17, "allowed after 5 seconds");

    // a new client's color 0 is broadcast: others may have been sent the
    // empty slot's old colors
    netState.netTime = 500;
    reset();
    guestClient.colors = 0;
    assertEqual(colorAs(guestClient, "0") > 0, true, "unchanged broadcast");
    // each repeat is a broadcast, so it counts
    for (let i = 0; i < 5; i++) colorAs(guestClient, "0");
    assertEqual(colorAs(guestClient, "0"), 0, "seventh repeat refused");

    for (let i = 1; i <= 10; i++) colorAs(hostClient, String(i));
    assertEqual(hostClient.colors, 10 * 17, "host unlimited");

    reset();
    guestClient.privileged = true;
    for (let i = 1; i <= 10; i++) colorAs(guestClient, String(i));
    assertEqual(guestClient.colors, 10 * 17, "privileged unlimited");
  } finally {
    sizebuf.szClear(server.sv.reliableDatagram);
    netState.netTime = oldTime;
    server.svs.clients.forEach((c, i) => {
      c.colors = colors[i];
      c.edict.v.team = teams[i];
    });
    guestClient.name = "Guest";
    reset();
  }
});

Deno.test("a guest's status shows only its own address", async () => {
  await setup();
  reset();
  try {
    // addresses as status prints them, one line under each player
    const shows = (text, address) => text.includes("   " + address + "\n");

    runAs(guestClient, "status");
    let out = queued(guestClient);
    assertEqual(out.includes("#1  Host"), true, "host listed");
    assertEqual(out.includes("#2  Guest"), true, "guest listed");
    assertEqual(shows(out, "LOCAL"), false, "host's address hidden");
    assertEqual(shows(out, "hidden"), true, "placeholder");
    assertEqual(shows(out, "rtc:GUEST"), true, "own address");

    reset();
    runAs(hostClient, "status");
    out = queued(hostClient);
    assertEqual(shows(out, "LOCAL"), true, "host sees its own");
    assertEqual(shows(out, "rtc:GUEST"), true, "host sees the guest's");

    reset();
    guestClient.privileged = true;
    runAs(guestClient, "status");
    out = queued(guestClient);
    assertEqual(shows(out, "LOCAL"), true, "privileged sees all");

    // the host's console, with a guest named in its context
    reset();
    printed.length = 0;
    cmd.cmdExecuteString("status", cmd_state.srcCommand, {
      client: guestClient,
    });
    out = printed.join("");
    assertEqual(shows(out, "LOCAL"), true, "console: host");
    assertEqual(shows(out, "rtc:GUEST"), true, "console: guest");
  } finally {
    reset();
  }
});
