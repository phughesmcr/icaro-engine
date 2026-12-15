// src/net/driver.ts: the silent-connection timeout, the lost flag and shutdown.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { openSocket, openSockets, useSockets } from "../support/net_sockets.ts";
import { withStubDrivers } from "../support/net_stub_drivers.ts";

const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
const { netGetMessage, netSendUnreliableMessage, netSendMessage, netShutdown } =
  await import("../../src/net/driver.ts");
const { setNetTime } = await import("../../src/net/commands.ts");
const { netInit } = await import("../../src/net/driver.ts");
const { netPort } = await import("../../src/net/framing.ts");
const { netState } = await import("../../src/net/globals.ts");
const { MAX_SERVER_CLIENTS } = await import("../../src/sim/limits.ts");

Deno.test("a connection silent for over net_messagetimeout's 65 s is closed", () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  net.netDrivers[FAKE_DRIVER] = {
    initialized: true,
    qGetMessage: () => 0,
    close: () => {},
  };
  const restoreSockets = useSockets(2);
  const socket = (quiet) =>
    openSocket({
      driver: FAKE_DRIVER,
      lastMessageTime: setNetTime() - quiet,
    });
  try {
    assertEqual(netGetMessage(socket(60)), 0, "60 s");
    const dead = socket(70);
    assertEqual(netGetMessage(dead), -1, "70 s");
    assertEqual(dead.lost, true, "lost");
    assertEqual(
      dead.lostReason,
      "timed out, nothing came for net_messagetimeout",
      "reason for the server's log",
    );
  } finally {
    restoreSockets();
    net.netDrivers[FAKE_DRIVER] = savedDriver;
  }
});

// netGetMessage and NET_Send* flag a socket whose connection died with
// sock.lost, which clDisconnect uses to tell a lost connection (reconnect)
// from a deliberate disconnect (src/client/net/reconnect.ts).
Deno.test("a dead connection flags the socket lost", () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  let alive = true;
  net.netDrivers[FAKE_DRIVER] = {
    initialized: true,
    qGetMessage: () => alive ? 0 : -1,
    qSendMessage: () => alive ? 1 : -1,
    sendUnreliableMessage: () => alive ? 1 : -1,
  };

  const sock = new net.NetSocket();
  sock.lost = false;
  try {
    sock.driver = FAKE_DRIVER;
    sock.lastMessageTime = Number.MAX_SAFE_INTEGER; // no timeout

    assertEqual(netGetMessage(sock), 0, "quiet");
    assertEqual(sock.lost, false, "alive");

    alive = false;
    assertEqual(netGetMessage(sock), -1, "read fails");
    assertEqual(sock.lost, true, "read marks lost");

    // A send that fails while the driver still holds the connection open
    // (a message too large) is not a lost connection
    const conn = { connected: true, error: null };
    sock.driverdata = conn;
    sock.lost = false;
    assertEqual(
      netSendMessage(sock, net_framing.netMessage),
      -1,
      "the failed send returns -1",
    );
    assertEqual(
      sock.lost,
      false,
      "a failed send on a live connection is not lost",
    );

    conn.connected = false;
    assertEqual(
      netSendUnreliableMessage(sock, net_framing.netMessage),
      -1,
      "unreliable send fails",
    );
    assertEqual(sock.lost, true, "unreliable send marks lost");

    sock.lost = false;
    conn.connected = true;
    conn.error = new Error("reset");
    assertEqual(
      netSendMessage(sock, net_framing.netMessage),
      -1,
      "send fails",
    );
    assertEqual(sock.lost, true, "send after a driver error marks lost");
  } finally {
    net.netDrivers[FAKE_DRIVER] = savedDriver;
  }
});

Deno.test("NET_Shutdown closes the open sockets, newest first", () => {
  const restoreSockets = useSockets(3);
  try {
    withStubDrivers(null, null, (_s0, s1) => {
      const closed = [];
      s1.driver.close = (sock) => closed.push(sock.address);
      s1.driver.shutdown = () => closed.push("driver");
      net.netDrivers[0].initialized = false;
      for (const address of ["a", "b", "c"]) openSocket({ driver: 1, address });
      netShutdown();
      assertEqual(closed.join(), "c,b,a,driver", "closing order");
      assertEqual(openSockets().length, 0, "open sockets");
    });
  } finally {
    restoreSockets();
  }
});

Deno.test("NET_Init takes a socket more than the server's client limit, or than any server's", () => {
  const saved = netPort.svs;
  try {
    netPort.svs = { maxclientslimit: 4, maxclients: 1, clients: [] };
    netInit();
    assertEqual(netState.netNumSockets, 5, "with client slots");
    netPort.svs = null;
    netInit();
    assertEqual(netState.netNumSockets, MAX_SERVER_CLIENTS + 1, "a page");
  } finally {
    netPort.svs = saved;
    netShutdown();
  }
});
