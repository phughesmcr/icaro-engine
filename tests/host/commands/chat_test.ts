// host/ and server/commands/chat.ts. Guests' chat and name changes are flood protected as
// QuakeWorld's server does (QW/server/sv_user.c SV_Say, sv_main.c
// SV_ExtractFromUserinfo), and their color changes like their names.

import type { Client } from "../../../src/server/state.ts";
import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import { printed } from "../../support/host_commands.ts";
import {
  guestClient,
  hostClient,
  queued,
  reset,
  runAs,
  setup,
} from "../../support/guest_server.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const { hostChatLine } = await import("../../../src/server/commands/chat.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const server = await import("../../../src/server/state.ts");
const { netState } = await import("../../../src/net/globals.ts");

/** The chat lines that reached the host's client since the last reset. */
function chatLines(): number {
  assertExists(hostClient);
  return queued(hostClient).split("\x01").length - 1;
}

/** Runs color as client c; returns the bytes it queued for every client. */
function colorAs(c: Client, args: string): number {
  sizebuf.szClear(server.sv.reliableDatagram);
  runAs(c, "color " + args);
  return server.sv.reliableDatagram.cursize;
}

Deno.test("Host_ChatLine keeps MAXCMDLINE and strips the quote only when there is one (Ironwail)", () => {
  assertEqual(
    hostChatLine('me: "hello"', true),
    'me: "hello\n',
    "closing quote of a quoted message",
  );
  assertEqual(
    hostChatLine("me: hello", true),
    "me: hello\n",
    "no closing quote: last character kept",
  );
  assertEqual(
    hostChatLine('me: a"', false),
    'me: a"\n',
    "unquoted message keeps its quote",
  );
  assertEqual(
    hostChatLine("me: hi\r\n", false),
    "me: hi\n",
    "CR and LF",
  );
  const long = "me: " + "x".repeat(100);
  assertEqual(
    hostChatLine(long, false),
    long + "\n",
    "no 64-byte cut",
  );
  const tooLong = hostChatLine("x".repeat(400), false);
  assertEqual(tooLong.length, 255, "MAXCMDLINE - 1");
  assertEqual(tooLong.endsWith("\n"), true, "newline");
});

Deno.test("say reaches every player and tell only the one named", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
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

Deno.test("a guest's chat is flood protected as QuakeWorld's SV_Say", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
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
  assertExists(hostClient);
  assertExists(guestClient);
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

    // QW doesn't limit a paused server
    server.sv.paused = true;
    runAs(guestClient, "name Paused");
    assertEqual(guestClient.name, "Paused", "no limit while paused");
    server.sv.paused = false;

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

Deno.test("a guest's color changes are rate limited like its name changes", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
  const oldTime = netState.netTime;
  const colors = server.svs.clients.map((c) => c.colors);
  const edicts = server.svs.clients.map(({ edict }) => {
    assertExists(edict);
    return edict;
  });
  const teams = edicts.map((e) => e.v.team);
  try {
    reset();
    hostClient.colors = 0;
    guestClient.colors = 0;
    netState.netTime = 400;
    for (let i = 1; i <= 6; i++) colorAs(guestClient, String(i));
    assertEqual(guestClient.colors, 6 * 17, "six changes in 5 seconds pass");
    assertEqual(colorAs(guestClient, "7"), 0, "no broadcast when refused");
    assertEqual(guestClient.colors, 6 * 17, "the seventh is refused");
    assertEqual(guestClient.edict?.v.team, 7, "team unchanged");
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
      edicts[i].v.team = teams[i];
    });
    guestClient.name = "Guest";
    reset();
  }
});
