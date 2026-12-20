// src/net/socket_pool.ts: netNewQSocket and netFreeQSocket.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { useSockets } from "../support/net_sockets.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net_qsocket = await import("../../src/net/socket_pool.ts");
const { netPort } = await import("../../src/net/framing.ts");
const { netState } = await import("../../src/net/globals.ts");
const { netRefuseSecret, netForgetRefused } = await import(
  "../../src/net/driver.ts"
);
const { svs } = await import("../../src/server/state.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

Deno.test("netSecretRefused matches a kicked secret and nothing else", () => {
  const secret = new Uint8Array(16).fill(5);
  try {
    assertEqual(net_qsocket.netSecretRefused(secret), false, "nobody kicked");
    netRefuseSecret(secret);
    netRefuseSecret(new Uint8Array(16).fill(6));
    assertEqual(net_qsocket.netSecretRefused(secret.slice()), true, "kicked");
    assertEqual(
      net_qsocket.netSecretRefused(new Uint8Array(16).fill(7)),
      false,
      "another",
    );
    assertEqual(net_qsocket.netSecretRefused(null), false, "no secret");
    // the drivers turn it away, so each can say why: the pool only allocates
    const restoreSockets = useSockets(2);
    const maxclients = svs.maxclients;
    svs.maxclients = 4;
    try {
      const sock = net_qsocket.netNewQSocket(1, 0, secret);
      assertEqual(sock !== null, true, "netNewQSocket doesn't check it");
      net_qsocket.netFreeQSocket(sock);
    } finally {
      svs.maxclients = maxclients;
      restoreSockets();
    }
  } finally {
    netForgetRefused();
  }
  assertEqual(netState.netRefusedSecrets.length, 0, "forgotten");
});

Deno.test("a full room asks the server's holdsPlace, and lets in the guest it names", () => {
  const restoreSockets = useSockets(4);
  const maxclients = svs.maxclients;
  const holdsPlace = netPort.holdsPlace;
  const active = netState.netActiveConnections;
  const secret = new Uint8Array(16).fill(4);
  const asked = [];
  svs.maxclients = 1;
  netState.netActiveConnections = 1;
  netPort.holdsPlace = (s) => {
    asked.push(s);
    return s !== null && s[0] === 4;
  };
  try {
    const guest = net_qsocket.netNewQSocket(1, 0, secret);
    assertEqual(guest !== null, true, "its guest");
    assertEqual(guest.resumeAdmitted, true, "admitted to resume");
    assertEqual(netState.netResumeQueued, 1, "counted");
    assertEqual(
      net_qsocket.netNewQSocket(1, 0, new Uint8Array(16).fill(2)),
      null,
      "a stranger",
    );
    assertEqual(net_qsocket.netNewQSocket(1), null, "no secret");
    assertEqual(asked.length, 3, "asked once per hello");
  } finally {
    netState.netResumeQueued = 0;
    netState.netActiveConnections = active;
    netPort.holdsPlace = holdsPlace;
    svs.maxclients = maxclients;
    restoreSockets();
  }
});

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
