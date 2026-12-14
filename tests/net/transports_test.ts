// src/net/transports.ts: the local driver that takes loopback's place.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";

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
  const ours = { address: "page" };
  const local = {
    name: "MessagePort",
    initialized: false,
    side: "client",
    init: () => true,
    listen: () => {},
    searchForHosts: () => {},
    connect: () => null,
    checkNewConnections: () => null,
    qGetMessage: () => 0,
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
    canSendMessage: () => true,
    canSendUnreliableMessage: () => true,
    close: () => {},
    shutdown: () => {},
    isConnection: (sock) => sock === ours,
  };
  try {
    netSetLocalDriver(local);
    netInit();
    assertEqual(net.netDrivers[0] === local, true, "driver 0");
    assertEqual(local.initialized, true, "initialized");
    assertEqual(netIsLocalClientSocket(ours), true, "client end");
    assertEqual(netIsLocalServerSocket(ours), false, "not a server");
    assertEqual(netIsLocalClientSocket({}), false, "another socket");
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
