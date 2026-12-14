// src/net/socket_pool.ts: netNewQSocket and netFreeQSocket.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { useSockets } from "../support/net_sockets.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net_qsocket = await import("../../src/net/socket_pool.ts");
const { svs } = await import("../../src/server/state.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

Deno.test("a socket is refused once every one is open, until one is freed", () => {
  const restoreSockets = useSockets(2);
  const maxclients = svs.maxclients;
  svs.maxclients = 4;
  try {
    const first = net_qsocket.netNewQSocket(1);
    const second = net_qsocket.netNewQSocket(1);
    assertEqual(first !== null && second !== null, true, "two sockets");
    assertEqual(net_qsocket.netNewQSocket(1), null, "a third");
    net_qsocket.netFreeQSocket(first);
    assertEqual(first.disconnected, true, "freed");
    assertEqual(net_qsocket.netNewQSocket(1) !== null, true, "room again");
  } finally {
    svs.maxclients = maxclients;
    restoreSockets();
  }
});
