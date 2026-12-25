// host/ and server/commands/client.ts: rate, kick, pause and status. A guest (a client that
// joined over a network driver) can't kick or pause, and its status shows no
// one else's address.

import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
} from "../../support/assert.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { TC_ClientHost } from "../../support/client_host_bind.ts";
import { fakeLocalServerLink } from "../../support/host_fakes.ts";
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
const { ClientStatic } = await import("../../../src/client/session.ts");
const { SizeBuf, szAlloc } = await import("../../../src/net/sizebuf.ts");
const { ca_connected, clientHostState } = await import(
  "../../../src/host/client_port.ts"
);
const { SV_RATE_DEFAULT } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const local_server = await import("../../../src/host/local_server.ts");
const { netDrivers } = await import("../../../src/net/socket.ts");
const { openSocket, useSockets } = await import(
  "../../support/net_sockets.ts"
);

Deno.test("rate sets a client's budget within the clamp (QW SV_Rate_f)", () => {
  const client = new server.Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  assertEqual(client.rate.bytesPerSec, SV_RATE_DEFAULT, "default");
  for (
    const [text, rate] of [["2500", 2500], ["1", 500], ["9999999", 100000]]
  ) {
    cmd.cmdExecuteString("rate " + text, cmd_state.srcClient, { client });
    assertEqual(client.rate.bytesPerSec, rate, "rate " + text);
  }
  assertEqual(client.message.cursize, 0, "setting it says nothing");
  cmd.cmdExecuteString("rate", cmd_state.srcClient, { client });
  assert(client.message.cursize > 0, "asking is answered");
});

Deno.test("a guest can't kick the host (or anyone) in co-op", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
  const pr = qcvm.prGlobalStruct;
  assertExists(pr);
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
  assertExists(hostClient);
  assertExists(guestClient);
  assertExists(guestSocket);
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

Deno.test("a kick refuses the player's connection before dropping it", async () => {
  await setup();
  assertExists(guestClient);
  assertExists(guestSocket);
  reset();
  const saved = netDrivers[guestSocket.driver];
  const calls: string[] = [];
  netDrivers[guestSocket.driver] = {
    ...saved,
    initialized: true,
    canSendMessage: () => false,
    refuse: (sock) => calls.push("refuse " + sock.address),
    close: (sock) => calls.push("close " + sock.address),
  };
  const restoreSockets = useSockets(1);
  guestClient.netconnection = openSocket({
    driver: guestSocket.driver,
    address: guestSocket.address,
  });
  try {
    cmd.cmdExecuteString("kick Guest", cmd_state.srcCommand);
    assertEqual(calls.join(), "refuse rtc:GUEST,close rtc:GUEST", "order");
  } finally {
    netDrivers[guestSocket.driver] = saved;
    restoreSockets();
    guestClient.netconnection = guestSocket; // svDropClient cleared it
    reset();
  }
});

Deno.test("the console can't kick the local client", async () => {
  await setup();
  assertExists(hostClient);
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
  assertExists(hostClient);
  assertExists(guestClient);
  assertExists(guestSocket);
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
  assertExists(hostClient);
  assertExists(guestClient);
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
    const rd = server.sv.reliableDatagram;
    const setpause = (on: number) => [24, on].join(); // svc_setpause, the byte
    const tail = () =>
      Array.from(rd.data.subarray(Math.max(0, rd.cursize - 2), rd.cursize))
        .join();
    runAs(hostClient, "pause");
    assertEqual(server.sv.paused, true, "host pauses");
    assertEqual(tail(), setpause(1), "tells everyone");
    runAs(hostClient, "pause");
    assertEqual(server.sv.paused, false, "host unpauses");
    assertEqual(tail(), setpause(0), "tells everyone");
    server.sv.paused = false;
    cvar.cvarSet("pausable", "0");
    runAs(hostClient, "pause");
    assertEqual(server.sv.paused, false, "pausable 0 refuses the host");
  } finally {
    cvar.cvarSet("pausable", oldPausable);
    reset();
  }
});

Deno.test("setpause sets the pause and does nothing twice; a guest can't, pausable 0 refuses", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
  if (cvar.cvarFindVar("pausable") === null) {
    cvar.cvarRegisterVariable(new cvar_registry.Cvar("pausable", "1"));
  }
  const oldPausable = cvar.cvarVariableString("pausable");
  try {
    reset();
    cvar.cvarSet("pausable", "1");
    const rd = server.sv.reliableDatagram;
    runAs(guestClient, "setpause 1");
    assertEqual(server.sv.paused, false, "guest refused");
    runAs(hostClient, "setpause 1");
    assertEqual(server.sv.paused, true, "host pauses");
    const told = rd.cursize;
    runAs(hostClient, "setpause 1");
    assertEqual(server.sv.paused, true, "twice is still paused");
    assertEqual(rd.cursize, told, "and nothing more is sent");
    runAs(hostClient, "setpause 0");
    runAs(hostClient, "setpause 0");
    assertEqual(server.sv.paused, false, "twice is still running");
    runAs(hostClient, "setpause bogus");
    assertEqual(server.sv.paused, false, "a bad argument changes nothing");
    runAs(hostClient, "pause");
    assertEqual(server.sv.paused, true, "pause still toggles");
    runAs(hostClient, "pause");
    assertEqual(server.sv.paused, false, "pause still toggles back");
    cvar.cvarSet("pausable", "0");
    runAs(hostClient, "setpause 1");
    assertEqual(server.sv.paused, false, "pausable 0 refuses");
  } finally {
    cvar.cvarSet("pausable", oldPausable);
    reset();
  }
});

Deno.test("a guest's status shows only its own address", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
  reset();
  try {
    // addresses as status prints them, one line under each player
    const shows = (text: string, address: string) =>
      text.includes("   " + address + "\n");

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
  assertExists(guestClient);
  assertExists(guestSocket);
  reset();
  const host = clientHostState.host;
  // a client that isn't dedicated: hostDedicated reads its cls.state
  clientHostState.host = TC_ClientHost({
    cls: Object.assign(new ClientStatic(), { state: ca_connected }),
    cl_name: { string: "Ranger" },
  });
  try {
    cmd.cmdExecuteString("kick Guest", cmd_state.srcCommand);
    assert(queued(guestClient).includes("Kicked by Ranger"), "by name");
  } finally {
    clientHostState.host = host;
    guestClient.netconnection = guestSocket; // svDropClient cleared it
    reset();
  }
});

Deno.test("the console's kick goes to a Worker's server as typed, not as a client command", async () => {
  await setup();
  reset();
  const host = clientHostState.host;
  const message = new SizeBuf();
  szAlloc(message, 64);
  clientHostState.host = TC_ClientHost({
    cls: Object.assign(new ClientStatic(), {
      state: ca_connected,
      demoplayback: false,
      message,
    }),
    cl_name: { string: "Ranger" },
  });
  // the page's server never runs: the Worker's does, or another host's
  server.sv.active = false;
  const sent: string[] = [];
  let running = true;
  local_server.setLocalServerLink({
    ...local_server.localServer(),
    get active() {
      return running;
    },
  }, fakeLocalServerLink({ command: (text) => sent.push(text) }));
  try {
    cmd.cmdExecuteString("kick # 2 bye  now", cmd_state.srcCommand);
    cmd.cmdExecuteString('kick "Some one" "so long"', cmd_state.srcCommand);
    assertJson(
      sent,
      ["kick # 2 bye  now", 'kick "Some one" "so long"'],
      "as typed",
    );
    assertEqual(message.cursize, 0, "no client command");

    // joined to someone else's server, the Worker's is stopped
    running = false;
    cmd.cmdExecuteString("kick # 2", cmd_state.srcCommand);
    assertEqual(sent.length, 2, "nothing more over the link");
    assert(message.cursize > 0, "a client command");
  } finally {
    local_server.setLocalServerLink(null, null);
    server.sv.active = true;
    clientHostState.host = host;
    reset();
  }
});

Deno.test("with no client on its thread, the server's console kicks as its host player, else as Console", async () => {
  await setup();
  assertExists(hostClient);
  assertExists(guestClient);
  assertExists(guestSocket);
  const host = clientHostState.host;
  const { name } = hostClient;
  clientHostState.host = null;
  try {
    for (const hasHost of [true, false]) {
      reset();
      hostClient.name = "Ranger";
      hostClient.active = hasHost;
      cmd.cmdExecuteString("kick Guest", cmd_state.srcCommand);
      const by = "Kicked by " + (hasHost ? "Ranger" : "Console");
      assert(queued(guestClient).includes(by), by);
      guestClient.netconnection = guestSocket; // svDropClient cleared it
    }
  } finally {
    clientHostState.host = host;
    hostClient.name = name;
    hostClient.active = true;
    reset();
  }
});
