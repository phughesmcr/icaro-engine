// localServer() (src/core/host/local_server.ts): what the client, the menus,
// the input modules and the WebRTC lobby read of this tab's server.

import { assertEqual } from "../../support/assert.js";

const { sv, svs, client_t } = await import(
  "../../../src/core/server/server.ts"
);
const { localServer, setLocalServer } = await import(
  "../../../src/core/host/local_server.ts"
);
const { input_port } = await import(
  "../../../src/platform/ports/input_port.ts"
);
await import("../../../src/core/net/net.ts");
const { net_port } = await import("../../../src/platform/net/net_framing.ts");

function withServer(fn) {
  const saved = {
    active: sv.active,
    name: sv.name,
    maxclients: svs.maxclients,
    maxclientslimit: svs.maxclientslimit,
    spawncount: svs.spawncount,
    clients: svs.clients,
  };
  try {
    fn();
  } finally {
    sv.active = saved.active;
    sv.name = saved.name;
    svs.maxclients = saved.maxclients;
    svs.maxclientslimit = saved.maxclientslimit;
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
    svs.maxclientslimit = 4;
    svs.spawncount = 7;
    svs.clients = [new client_t(), new client_t(), new client_t()];
    svs.clients[1].active = true;
    // past maxclients: not counted
    svs.clients[2].active = true;

    const server = localServer();
    assertEqual(server.active, true);
    assertEqual(server.name, "e1m1");
    assertEqual(server.maxClients, 2);
    assertEqual(server.maxClientsLimit, 4);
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
      maxClientsLimit: 16,
      spawnCount: 3,
      activeClients: 2,
    };
    setLocalServer(worker);
    assertEqual(localServer(), worker);
    assertEqual(input_port.server.active, true);
    assertEqual(input_port.server.maxClients, 4);
    assertEqual(net_port.getServer(), worker);

    setLocalServer(null);
    assertEqual(localServer().active, false);
    assertEqual(input_port.server.active, false);
    assertEqual(input_port.server.maxClients, 1);
  });
});
