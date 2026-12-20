// localServer() (src/host/local_server.ts): what the client, the menus,
// the input modules and the WebRTC lobby read of this tab's server.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";

const { sv, svs, Client } = await import("../../src/server/state.ts");
const {
  localServer,
  localServerCommand,
  localServerCommandText,
  localServerForward,
  localServerLink,
  setLocalServer,
  setLocalServerLink,
} = await import("../../src/host/local_server.ts");
const { cmdTokenizeString } = await import(
  "../../src/console/cmd.ts"
);
const { inWebPort } = await import(
  "../../src/platform/ports/in_web_port.ts"
);
await import("../../src/net/socket.ts");
const { netPort } = await import("../../src/net/framing.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);
const { wireInput } = await import("../../src/wire/client.ts");
wireInput(null);

function withServer(fn) {
  const saved = {
    active: sv.active,
    name: sv.name,
    maxclients: svs.maxclients,
    spawncount: svs.spawncount,
    clients: svs.clients,
  };
  try {
    fn();
  } finally {
    sv.active = saved.active;
    sv.name = saved.name;
    svs.maxclients = saved.maxclients;
    svs.spawncount = saved.spawncount;
    svs.clients = saved.clients;
    setLocalServer(null);
  }
}

Deno.test("the default view reads the server on this thread", () => {
  withServer(() => {
    sv.active = true;
    sv.name = "e1m1";
    svs.maxclients = 2;
    svs.spawncount = 7;
    svs.clients = [new Client(), new Client(), new Client()];
    svs.clients[1].active = true;
    // past maxclients: not counted
    svs.clients[2].active = true;

    const server = localServer();
    assertEqual(server.active, true);
    assertEqual(server.name, "e1m1");
    assertEqual(server.maxClients, 2);
    assertEqual(server.spawnCount, 7);
    assertEqual(server.activeClients, 1);

    sv.active = false;
    assertEqual(localServer().active, false);
  });
});

Deno.test("an installed view replaces the in-thread server everywhere", () => {
  withServer(() => {
    sv.active = false;
    svs.maxclients = 1;
    const worker = {
      active: true,
      name: "start",
      maxClients: 4,
      spawnCount: 3,
      activeClients: 2,
    };
    setLocalServer(worker);
    assertEqual(localServer(), worker);
    assertEqual(inWebPort.server.active, true);
    assertEqual(inWebPort.server.maxClients, 4);
    assertEqual(netPort.getServer(), worker);

    setLocalServer(null);
    assertEqual(localServer().active, false);
    assertEqual(inWebPort.server.active, false);
    assertEqual(inWebPort.server.maxClients, 1);
  });
});

Deno.test("a link forwards the command being run, each argument quoted", () => {
  const sent = [];
  const link = {
    rooms: false,
    command: (text) => sent.push(text),
    spawn() {},
    shutdown() {},
    autosave() {},
    lastSave: null,
  };
  let ran = 0;
  const command = localServerCommand(() => ran++);
  cmdTokenizeString('changelevel "e1m2;quit" extra');
  assertEqual(localServerCommandText(), '"changelevel" "e1m2;quit" "extra"');

  // in-thread: runs here, sends nothing
  assertEqual(localServerForward(), false);
  command();
  assertEqual(ran, 1);

  setLocalServerLink(null, link);
  try {
    assertEqual(localServerLink(), link);
    command();
    assertEqual(ran, 1, "ran on the page too");
    assertEqual(sent.join("|"), '"changelevel" "e1m2;quit" "extra"');
  } finally {
    setLocalServerLink(null, null);
  }
  assertEqual(localServerLink(), null);
});

Deno.test("listen and maxplayers go to a server in a Worker, and the page listens by the player count", async () => {
  const { netListenF, maxPlayersF } = await import("../../src/net/commands.ts");
  const { netState } = await import("../../src/net/globals.ts");
  const { cbufInit, cbufExecute } = await import("../../src/console/cmd.ts");
  const sent = [];
  const link = {
    command: (text) => sent.push(text),
    spawn() {},
    shutdown() {},
    autosave() {},
    lastSave: null,
  };
  const queued = () => {
    const lines = [];
    cbufExecute((line) => lines.push(line.trim()));
    return lines.join("|");
  };
  const view = (active) => ({
    active,
    name: "start",
    maxClients: 4,
    spawnCount: 1,
    activeClients: 1,
  });
  const listening = netState.listening;
  cbufInit();
  setLocalServerLink(view(false), link);
  try {
    netState.listening = false;
    cmdTokenizeString("maxplayers 4");
    maxPlayersF();
    assertEqual(sent.join("|"), '"maxplayers" "4"', "forwarded as typed");
    assertEqual(queued(), "listen 1", "the page's WebRTC driver listens");

    netState.listening = true;
    cmdTokenizeString("maxplayers 1");
    maxPlayersF();
    assertEqual(queued(), "listen 0");

    sent.length = 0;
    cmdTokenizeString("maxplayers");
    maxPlayersF();
    assertEqual(sent.join("|"), '"maxplayers"', "a query is forwarded");
    assertEqual(queued(), "", "and changes nothing here");

    netState.listening = false;
    setLocalServerLink(view(true), link);
    cmdTokenizeString("maxplayers 4");
    maxPlayersF();
    assertEqual(queued(), "", "a running game keeps its listening");

    sent.length = 0;
    cmdTokenizeString("listen 1");
    netListenF();
    assertEqual(sent.join("|"), '"listen" "1"');
    assertEqual(netState.listening, true);
  } finally {
    setLocalServerLink(null, null);
    netState.listening = listening;
    cbufInit();
  }
});
