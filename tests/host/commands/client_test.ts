// host/ and server/commands/client.ts: rate, kick, pause and status. A guest (a client that
// joined over a network driver) can't kick or pause, and its status shows no
// one else's address.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { qcvm } from "../../../src/vm/progs_state.ts";
import { printed } from "../../support/host_commands.ts";
import {
  guestClient,
  guestSocket,
  hostClient,
  queued,
  reset,
  runAs,
  setup,
} from "../../support/guest_server.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const cvar = await import("../../../src/console/cvar.ts");
const cvar_registry = await import("../../../src/console/cvar_registry.ts");
const server = await import("../../../src/server/state.ts");
const { ca_connected, clientHostState } = await import(
  "../../../src/host/client_port.ts"
);
const { SV_RATE_DEFAULT } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);

Deno.test("rate sets a client's budget within the clamp (QW SV_Rate_f)", () => {
  const client = new server.Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  assertEqual(client.rate, SV_RATE_DEFAULT, "default");
  for (
    const [text, rate] of [["2500", 2500], ["1", 500], ["9999999", 100000]]
  ) {
    cmd.cmdExecuteString("rate " + text, cmd_state.srcClient, { client });
    assertEqual(client.rate, rate, "rate " + text);
  }
  assertEqual(client.message.cursize, 0, "setting it says nothing");
  cmd.cmdExecuteString("rate", cmd_state.srcClient, { client });
  assert(client.message.cursize > 0, "asking is answered");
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

Deno.test("a listen server's console kicks under the host player's name (host_cmd.c)", async () => {
  await setup();
  reset();
  const host = clientHostState.host;
  // a client that isn't dedicated: hostDedicated reads its cls.state
  clientHostState.host = {
    cls: { state: ca_connected },
    cl_name: { string: "Ranger" },
  };
  try {
    cmd.cmdExecuteString("kick Guest", cmd_state.srcCommand);
    assert(queued(guestClient).includes("Kicked by Ranger"), "by name");
  } finally {
    clientHostState.host = host;
    guestClient.netconnection = guestSocket; // svDropClient cleared it
    reset();
  }
});
