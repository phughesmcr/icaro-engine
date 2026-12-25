// server/commands/register.ts: a realm with the server's registrar and not the
// page's (svInitClientCommands) has the page registrar's client commands, and
// each makes its page half's checks.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import type {
  CmdExecutionContext,
  CmdSource,
} from "../../../src/console/cmd_state.ts";

// Load the renderer's module cycle in its safe order (tests/support/host_commands.ts).
await import("../../../src/render/world_surfaces.ts");
const print = await import("../../../src/console/print.ts");
const { sprintf } = await import("../../../src/console/sprintf.ts");
const cmd = await import("../../../src/console/cmd.ts");
const { cmdState, srcClient, srcCommand } = await import(
  "../../../src/console/cmd_state.ts"
);
const { resetConsole } = await import("../../support/console.ts");
const { CLIENT_OK } = await import("../../../src/platform/trust.ts");
const { svInitClientCommands, svInitCommands } = await import(
  "../../../src/server/commands/register.ts"
);
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const { icaroGame } = await import("../../../src/games/icaro/game.ts");
const { Client, sv, svs, svUser } = await import(
  "../../../src/server/state.ts"
);
const { qcvm } = await import("../../../src/vm/progs.ts");
const { Edict } = await import("../../../src/vm/edict_mem.ts");
const { FL_GODMODE } = await import("../../../src/sim/edict_constants.ts");
const { zeroedGlobals } = await import("../../support/vm_words.ts");

const printed: string[] = [];
print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(args.length === 0 ? String(fmt) : sprintf(fmt, ...args)),
  () => {},
);

const FORWARDED = "Cmd_ForwardToServer: client not initialized";

/** Registers a realm's commands on a cleared command system. */
function realm(register: () => void) {
  resetConsole();
  cmd.cbufInit();
  cmd.cmdInit();
  register();
}

/** The client commands registered, in order, with their flags. */
function clientCommands() {
  const out = [];
  for (const f of cmdState.cmdFunctions.values()) {
    if ((f.flags & CLIENT_OK) !== 0) out.push(f.name + " " + f.flags);
  }
  return out;
}

function serverRealm(game = quakeGame) {
  realm(() => {
    svInitCommands();
    svInitClientCommands(game);
  });
}

/** What running text from source prints. */
function run(
  text: string,
  source: CmdSource,
  client: CmdExecutionContext["client"] = null,
) {
  printed.length = 0;
  cmd.cmdExecuteString(text, source, { client });
  return printed.join("");
}

/** A client with a message buffer and a player edict. */
function player(name: string) {
  const client = new Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  client.name = name;
  return Object.assign(client, { edict: new Edict(1, 106) });
}

/** Runs fn with sv.active and svs.maxclients set (no clients to list). */
function withServer(active: boolean, fn: () => void) {
  const saved = [sv.active, svs.maxclients] as const;
  sv.active = active;
  svs.maxclients = 0;
  try {
    fn();
  } finally {
    [sv.active, svs.maxclients] = saved;
  }
}

Deno.test("the server's registrar has the page registrar's client commands, flags and order", async () => {
  // hostInitCommands reaches the server's registrar through the wiring
  await import("../../support/server_calls.ts");
  const { hostInitCommands } = await import(
    "../../../src/host/commands/register.ts"
  );
  for (const game of [quakeGame, icaroGame]) {
    serverRealm(game);
    const server = clientCommands();
    realm(() => hostInitCommands(game));
    const page = clientCommands();
    assertEqual(server.join(), page.join(), game.manifest.name);
    assert(server.includes("give " + CLIENT_OK), game.manifest.name + ": give");
    assertEqual(new Set(server).size, server.length, "each once");
  }
});

Deno.test("a server-only realm forwards the console's commands, with no client to forward them to", () => {
  serverRealm();
  svUser.svPlayer = null;
  withServer(false, () => {
    for (
      const line of [
        "status",
        "name someone",
        "pause",
        "tell someone hi",
        "color 1 2",
        "rate 2500",
        "kill",
        "god",
        "notarget",
        "fly",
        "noclip",
        "setpos 0 0 0",
        "give h 100",
        "ping",
        "kick someone",
      ]
    ) {
      assert(run(line, srcCommand).includes(FORWARDED), line);
    }
  });
});

Deno.test("status and kick run from the console while a server runs, and say is the server's", () => {
  serverRealm();
  withServer(true, () => {
    const status = run("status", srcCommand);
    assert(status.includes("host:"), "status is printed: " + status);
    assert(!status.includes(FORWARDED), "status isn't forwarded");
    assert(!run("kick someone", srcCommand).includes(FORWARDED), "kick");
  });
  const log = console.log;
  const said: string[] = [];
  console.log = (s) => said.push(String(s));
  try {
    assert(!run("say hello", srcCommand).includes(FORWARDED), "say");
  } finally {
    console.log = log;
  }
  assert(said.join().includes("> hello"), "the console says it: " + said);
});

Deno.test("name and color with no argument leave a client's settings", () => {
  serverRealm();
  const client = player("someone");
  client.colors = 0x2d;
  svUser.svPlayer = client.edict;
  run("name", srcClient, client);
  assertEqual(client.name, "someone", "name");
  run("color", srcClient, client);
  assertEqual(client.colors, 0x2d, "color");
});

Deno.test("a client's command runs its server half", () => {
  serverRealm();
  const client = player("someone");
  client.privileged = true; // not a guest: cheats are allowed
  svUser.svPlayer = client.edict;
  const saved = qcvm.prGlobalStruct;
  qcvm.prGlobalStruct = zeroedGlobals(); // deathmatch 0
  try {
    run("god", srcClient, client);
    assert((client.edict.v.flags & FL_GODMODE) !== 0, "god");
    run("rate 2500", srcClient, client);
    assertEqual(client.rate.bytesPerSec, 2500, "rate");
  } finally {
    qcvm.prGlobalStruct = saved;
    svUser.svPlayer = null;
  }
});

Deno.test("the console kicks under the host player's name, the client on the local connection", async () => {
  serverRealm();
  const { useSockets } = await import("../../support/net_sockets.ts");
  const loop = await import("../../../src/net/loopback.ts");
  const restoreSockets = useSockets(4);
  const host = player("Ranger");
  const guest = player("Guest");
  host.active = guest.active = true;
  const saved = [svs.maxclients, svs.clients, sv.active] as const;
  svs.maxclients = 2; // the net counts players
  loop.loopConnect("local");
  const connection = loop.loopCheckNewConnections();
  assertExists(connection);
  host.netconnection = connection;
  assert(loop.loopIsServerSocket(connection), "on loopback");
  svs.clients = [host, guest];
  sv.active = true;
  try {
    run("kick Guest", srcCommand);
    const said = new TextDecoder().decode(
      guest.message.data.subarray(0, guest.message.cursize),
    );
    assert(said.includes("Kicked by Ranger"), said);
    assertEqual(guest.active, false, "dropped");
  } finally {
    [svs.maxclients, svs.clients, sv.active] = saved;
    loop.loopClose(connection);
    restoreSockets();
  }
});

Deno.test("a page's stand-in registers the commands the server's registrar does", async () => {
  await import("../../support/server_calls.ts");
  const { hostInitCommands } = await import(
    "../../../src/host/commands/register.ts"
  );
  const { pageServer } = await import("../../../src/host/page_server.ts");
  const { hostServerState } = await import(
    "../../../src/host/server_port.ts"
  );
  const all = () =>
    [...cmdState.cmdFunctions.values()].map((f) => f.name + " " + f.flags);
  const saved = hostServerState.server;
  try {
    realm(() => hostInitCommands(quakeGame));
    const server = all();
    hostServerState.server = pageServer;
    realm(() => hostInitCommands(quakeGame));
    assertEqual(all().join(), server.join(), "names, flags and order");
  } finally {
    hostServerState.server = saved;
  }
});
