// src/net/transports.ts: the local driver that takes loopback's place.

import { assertEqual } from "../support/assert.ts";
import type { NetDriver, QSocket } from "../../src/net/framing.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net = await import("../../src/net/socket.ts");
const { netInit } = await import("../../src/net/driver.ts");
const { netSetLocalDriver, netIsLocalClientSocket, netIsLocalServerSocket } =
  await import("../../src/net/transports.ts");
const { netRegisterBrowserTransports } = await import(
  "../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

Deno.test("NET_SetLocalDriver puts a driver in loopback's place for NET_Init and the local-socket checks", () => {
  const saved = net.netDrivers[0];
  const ours = Object.assign(new net.NetSocket(), { address: "page" });
  const local: NetDriver & {
    side: "client" | "server";
    isConnection(sock: QSocket | null): boolean;
  } = {
    ...fakeNetDriver({
      name: "MessagePort",
      initialized: false,
      init: () => true,
    }),
    side: "client",
    isConnection: (sock) => sock === ours,
  };
  try {
    netSetLocalDriver(local);
    netInit();
    assertEqual(net.netDrivers[0] === local, true, "driver 0");
    assertEqual(local.initialized, true, "initialized");
    assertEqual(netIsLocalClientSocket(ours), true, "client end");
    assertEqual(netIsLocalServerSocket(ours), false, "not a server");
    assertEqual(
      netIsLocalClientSocket(new net.NetSocket()),
      false,
      "another socket",
    );
    local.side = "server";
    assertEqual(netIsLocalServerSocket(ours), true, "server end");
    assertEqual(netIsLocalClientSocket(ours), false, "not a client");

    netSetLocalDriver(null);
    netInit();
    assertEqual(net.netDrivers[0].name, "Loopback", "loopback back");
    assertEqual(netIsLocalClientSocket(ours), false, "loopback's");
  } finally {
    netSetLocalDriver(null);
    net.netDrivers[0] = saved;
  }
});
