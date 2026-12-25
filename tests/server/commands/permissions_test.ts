// server/commands/permissions.ts. Icaro rooms are public links, so a guest can't
// act as the host: no cheats unless sv_guestcheats is 1, whatever deathmatch
// is. The player on the loopback connection keeps id's powers.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { FL_GODMODE, MOVETYPE_WALK } from "../../../src/sim/edict_constants.ts";
import {
  guestClient,
  guestSocket,
  hostClient,
  queued,
  quietly,
  reset,
  runAs,
  setup,
} from "../../support/guest_server.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const cvar = await import("../../../src/console/cvar.ts");
const cvar_registry = await import("../../../src/console/cvar_registry.ts");
const { hostClientIsGuest } = await import(
  "../../../src/server/commands/permissions.ts"
);
const sv_user = await import("../../../src/server/client_messages.ts");
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");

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

Deno.test("Host_ClientIsGuest: the loopback player isn't a guest, a network client is", async () => {
  await setup();
  reset();
  assertExists(hostClient);
  assertExists(guestClient);
  assertEqual(hostClientIsGuest(hostClient), false, "host");
  assertEqual(hostClientIsGuest(guestClient), true, "guest");
  guestClient.privileged = true;
  assertEqual(hostClientIsGuest(guestClient), false, "privileged");
});

Deno.test("no console command reads a command client", async () => {
  await setup();
  assertExists(guestClient);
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

Deno.test("guests get no cheats in co-op unless sv_guestcheats is 1", async () => {
  await setup();
  assertExists(hostClient?.edict);
  assertExists(guestClient?.edict);
  const pr = qcvm.prGlobalStruct;
  assertExists(pr);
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
  assertExists(guestClient);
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
