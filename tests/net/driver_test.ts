// src/net/driver.ts: the silent-connection timeout, the lost flag and shutdown.

import { assertEqual } from "../support/assert.ts";
import { openSocket, openSockets, useSockets } from "../support/net_sockets.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";
import type { SizeBufLike } from "../../src/net/framing.ts";
import { clock, withStubDrivers } from "../support/net_stub_drivers.ts";

const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
const {
  netGetMessage,
  netSendMessage,
  netSendToAll,
  netSendUnreliableMessage,
  netShutdown,
} = await import("../../src/net/driver.ts");
const { setNetTime } = await import("../../src/net/commands.ts");
const { netInit } = await import("../../src/net/driver.ts");
const { netState } = await import("../../src/net/globals.ts");
const { Client, ServerStatic } = await import("../../src/server/state.ts");
const { MAX_BROWSER_HOST_CLIENTS } = await import("../../src/sim/limits.ts");

Deno.test("a connection silent for over net_messagetimeout's 65 s is closed", () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  net.netDrivers[FAKE_DRIVER] = fakeNetDriver({
    qGetMessage: () => 0,
    close: () => {},
  });
  const restoreSockets = useSockets(2);
  const socket = (quiet: number) =>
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
  /** This driver's connection, a socket's driverdata */
  interface FakeConnection {
    connected: boolean;
    error: Error | null;
  }
  net.netDrivers[FAKE_DRIVER] = fakeNetDriver({
    qGetMessage: () => alive ? 0 : -1,
    qSendMessage: () => alive ? 1 : -1,
    sendUnreliableMessage: () => alive ? 1 : -1,
    // what the driver says of its own connection (NetDriver.isDead)
    isDead: (s) => {
      const conn = s.driverdata as FakeConnection;
      return conn.connected === false || conn.error !== null;
    },
  });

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
    const conn: FakeConnection = { connected: true, error: null };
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

    // A driver that can't say is dead once its driverdata is null
    delete net.netDrivers[FAKE_DRIVER].isDead;
    sock.lost = false;
    netSendMessage(sock, net_framing.netMessage);
    assertEqual(sock.lost, false, "no isDead: driverdata is still there");
    sock.driverdata = null;
    netSendMessage(sock, net_framing.netMessage);
    assertEqual(sock.lost, true, "no isDead: driverdata null is dead");
  } finally {
    net.netDrivers[FAKE_DRIVER] = savedDriver;
  }
});

Deno.test("NET_Shutdown closes the open sockets, newest first", () => {
  const restoreSockets = useSockets(3);
  try {
    withStubDrivers((_s0, s1) => {
      const closed: string[] = [];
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
  const saved = netState.svs;
  try {
    netState.svs = Object.assign(new ServerStatic(), {
      maxclientslimit: 4,
      maxclients: 1,
      clients: [],
    });
    netInit();
    assertEqual(netState.netNumSockets, 5, "with client slots");
    netState.svs = null;
    netInit();
    assertEqual(netState.netNumSockets, MAX_BROWSER_HOST_CLIENTS + 1, "a page");
  } finally {
    netState.svs = saved;
    netShutdown();
  }
});

// WinQuake's NET_SendToAll loops until each client can send, pumping
// NET_GetMessage; here nothing drains while it loops (bufferedAmount, socket
// events and MessagePort messages need the event loop), so it sends once.
Deno.test("netSendToAll sends once to each client, even one that is backed up, and doesn't wait", () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  const savedSvs = netState.svs;
  const log: string[] = [];
  let reads = 0;
  net.netDrivers[FAKE_DRIVER] = fakeNetDriver({
    // a read takes a second on the fake clock: the old loop would spin
    // through them until its blocktime ran out
    qGetMessage: () => {
      reads++;
      clock.now += 1;
      return 0;
    },
    canSendMessage: (sock) => sock.address !== "backed up",
    qSendMessage: (sock, data) => {
      log.push(sock.address + ":" + data.data[0]);
      return sock.address === "dead" ? -1 : 1;
    },
  });
  const restoreSockets = useSockets(5);
  const client = (address: string, active = true) =>
    Object.assign(new Client(), {
      active,
      netconnection: openSocket({ driver: FAKE_DRIVER, address }),
    });
  const data = new Uint8Array(4);
  data[0] = 7;
  const msg: SizeBufLike = {
    allowoverflow: false,
    overflowed: false,
    data,
    cursize: 1,
    maxsize: 4,
  };
  try {
    const dead = client("dead");
    netState.svs = Object.assign(new ServerStatic(), {
      maxclients: 5,
      clients: [
        client("ok"),
        client("backed up"),
        new Client(),
        client("gone", false),
        dead,
      ],
    });
    const start = clock.now;
    const failed = netSendToAll(msg);
    assertEqual(log.join(), "ok:7,backed up:7,dead:7", "each once, in order");
    assertEqual(reads, 0, "nothing read and thrown away");
    assertEqual(clock.now, start, "no waiting");
    assertEqual(failed, 1, "the one it couldn't send to");
    assertEqual(dead.netconnection.lost, true, "and its connection is flagged");
  } finally {
    netState.svs = savedSvs;
    restoreSockets();
    net.netDrivers[FAKE_DRIVER] = savedDriver;
  }
});
