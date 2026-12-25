// net/fake_link.ts's fake network cvars (net_fakelag, net_fakejitter, net_fakeloss,
// net_fakeseed) and the message counters net_stats prints. Its own file because
// netInit needs a fake remote transport registered before it runs.

import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertJson,
} from "../support/assert.ts";
import { fakeNetDriver, fakeWsTransport } from "../support/fake_net_driver.ts";
import type { NetSent, QSocket, SizeBufLike } from "../../src/net/framing.ts";
import type { NetSocket } from "../../src/net/socket.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
const { netConnect } = await import("../../src/net/dial.ts");
const {
  netInit,
  netClose,
  netGetMessage,
  netPoll,
  netSendMessage,
  netSendUnreliableMessage,
  netCheckNewConnections,
} = await import("../../src/net/driver.ts");
const { netSetBrowserTransports } = await import("../../src/net/transports.ts");
const net_qsocket = await import("../../src/net/socket_pool.ts");
const { netState } = await import("../../src/net/globals.ts");
const common = await import("../../src/net/sizebuf.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const cvar = await import("../../src/console/cvar.ts");
const sys = await import("../../src/platform/sys.ts");
const { SERVER_OK, URL_SAFE } = await import("../../src/platform/trust.ts");
const { urlCfgParse } = await import(
  "../../src/platform/browser/url_config.ts"
);
const { serverState } = await import("../support/server_state.ts");

const FAKE_CVARS = [
  "net_fakelag",
  "net_fakejitter",
  "net_fakeloss",
  "net_fakeseed",
];

let now = 100;
/** 1 reliable, 2 unreliable */
type MessageType = 1 | 2;

/** What the engine has handed the fake transport: a message, or the close */
interface Sent {
  type: MessageType | "close";
  id: number;
  size: number;
  time: number;
}

/** A message the client has read */
interface Received {
  type: MessageType;
  id: number;
  time: number;
}

/** What the fake transport has waiting for the client */
const inbox: { type: MessageType; data: Uint8Array }[] = [];
const outbox: Sent[] = [];
let remoteClosed = false;
/** The socket the fake transport's server side hands out next */
let incoming: NetSocket | null = null;

const driver = fakeNetDriver({
  initialized: false,
  init: () => true,
  listen: () => {},
  connect: () => net_qsocket.netNewQSocket(1),
  checkNewConnections: () => {
    const sock = incoming;
    incoming = null;
    return sock;
  },
  qGetMessage: (_sock) => {
    const message = inbox.shift();
    if (message === undefined) return remoteClosed ? -1 : 0;
    common.szClear(net_framing.netMessage);
    common.szWrite(net_framing.netMessage, message.data, message.data.length);
    return message.type;
  },
  qSendMessage: (sock, data) => record(sock, 1, data),
  sendUnreliableMessage: (sock, data) => record(sock, 2, data),
  canSendMessage: () => true,
  canSendUnreliableMessage: () => true,
  close: () => {
    outbox.push({ type: "close", id: -1, size: 0, time: now });
  },
});

function record(sock: QSocket, type: MessageType, data: SizeBufLike): NetSent {
  sock.sendSequence = (sock.sendSequence + 1) | 0;
  outbox.push({ type, id: id(data.data), size: data.cursize, time: now });
  return 1;
}

const id = (bytes: Uint8Array) => bytes[0] | (bytes[1] << 8);

function message(n: number, size = 8): SizeBufLike {
  const data = new Uint8Array(size);
  data[0] = n & 0xff;
  data[1] = n >> 8;
  return {
    allowoverflow: false,
    overflowed: false,
    data,
    maxsize: size,
    cursize: size,
  };
}

function quietly(fn: () => void): string {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args) => lines.push(args.join(" "));
  try {
    fn();
  } finally {
    console.log = original;
  }
  return lines.join("\n");
}

// input.ts loads the server state, with no client slots until hostInit:
// netNewQSocket would refuse every connection
if (serverState.svs !== null) {
  serverState.svs.maxclients = 4;
  serverState.svs.maxclientslimit = 4;
}
sys.sysSetClockOverride(() => now);
netSetBrowserTransports({
  ws: fakeWsTransport({ driver }),
});
quietly(() => {
  cmd.cbufInit();
  cmd.cmdInit();
  netInit();
});

function setFake(lag: number, jitter: number, loss: number, seed = 7): void {
  cvar.cvarSetValue("net_fakelag", lag);
  cvar.cvarSetValue("net_fakejitter", jitter);
  cvar.cvarSetValue("net_fakeloss", loss);
  cvar.cvarSetValue("net_fakeseed", seed);
}

/** netConnect's socket, from a driver that connects at once */
function connect(host: string): NetSocket {
  const sock = netConnect(host);
  assertInstanceOf(sock, net.NetSocket);
  return sock;
}

/** Runs fn with a fresh remote connection, then closes it and resets */
function withConnection(fn: (sock: NetSocket) => void): void {
  inbox.length = 0;
  outbox.length = 0;
  remoteClosed = false;
  const sock = connect("ws://example.test");
  try {
    fn(sock);
  } finally {
    quietly(() => netClose(sock));
    setFake(0, 0, 0, 1);
  }
}

/** Reads everything due now */
function drain(sock: NetSocket): Received[] {
  const got: Received[] = [];
  for (;;) {
    const type = netGetMessage(sock);
    if (type !== 1 && type !== 2) return got;
    got.push({ type, id: id(net_framing.netMessage.data), time: now });
  }
}

const STEPS = 400;
const STEP = 0.005;

/** A message, and how long after its own send it came */
interface Timed {
  type: Sent["type"];
  id: number;
  delay: number;
}

/** The messages that got through, each way */
interface RunResult {
  sent: Timed[];
  received: Timed[];
}

/**
 * One message each way every 5 ms, every 20th reliable, then time for the
 * last ones to arrive. Times are from each message's own send.
 */
function run(seed: number): RunResult {
  const result: RunResult = { sent: [], received: [] };
  withConnection((sock) => {
    setFake(100, 30, 25, seed);
    const start = now;
    const sentAt: number[] = [];
    for (let i = 0; i < STEPS + 40; i++) {
      now = start + i * STEP;
      netPoll();
      if (i < STEPS) {
        sentAt[i] = now;
        const reliable = i % 20 === 0;
        const data = message(i);
        if (reliable) netSendMessage(sock, data);
        else netSendUnreliableMessage(sock, data);
        inbox.push({ type: reliable ? 1 : 2, data: data.data });
      }
      for (const m of drain(sock)) {
        result.received.push({ ...m, delay: m.time - sentAt[m.id] });
      }
    }
    result.sent = outbox.map((m) => ({ ...m, delay: m.time - sentAt[m.id] }));
  });
  return result;
}

const ids = (messages: { id: number }[]) => messages.map((m) => m.id);

Deno.test("a seeded profile delays and drops messages in both directions", () => {
  const result = run(7);
  for (const name of ["sent", "received"] as const) {
    const messages = result[name];
    const delays = messages.map((m) => m.delay);
    // due between lag and lag + jitter, and seen at the next 5 ms step
    assert(Math.min(...delays) >= 0.1 - 1e-9, name + ": at least the lag");
    assert(Math.max(...delays) <= 0.13 + STEP, name + ": lag plus jitter");
    assert(Math.max(...delays) - Math.min(...delays) > 0.02, name + ": jitter");
    assertJson(ids(messages), ids(messages).toSorted((a, b) => a - b), name);

    const reliable = messages.filter((m) => m.type === 1);
    assertEqual(reliable.length, STEPS / 20, name + ": reliables all arrive");
    const lost = 1 - (messages.length - reliable.length) /
        (STEPS - STEPS / 20);
    assert(lost > 0.18 && lost < 0.32, name + ": lost " + lost);
  }
  assert(
    ids(result.sent).join() !== ids(result.received).join(),
    "the directions lose different messages",
  );
});

Deno.test("the seed fixes which messages are lost and how late they are", () => {
  const summary = (result: RunResult) =>
    JSON.stringify(
      [result.sent, result.received].map((list) =>
        list.map((m) => [m.id, Math.round(m.delay * 1000)])
      ),
    );
  const first = summary(run(7));
  assertEqual(summary(run(7)), first, "same seed");
  assert(summary(run(8)) !== first, "another seed");
});

Deno.test("closing sends the delayed messages before the transport closes", () => {
  withConnection((sock) => {
    setFake(500, 0, 0);
    netSendMessage(sock, message(1));
    netSendUnreliableMessage(sock, message(2));
    assertEqual(outbox.length, 0, "still queued");
    netClose(sock);
    assertJson(outbox.map((m) => m.type), [1, 2, "close"], "order");
  });
});

Deno.test("a closed connection is reported after its delayed messages", () => {
  withConnection((sock) => {
    setFake(50, 0, 0);
    inbox.push({ type: 1, data: message(3).data });
    remoteClosed = true;
    assertEqual(netGetMessage(sock), 0, "not yet due");
    now += 0.06;
    assertEqual(netGetMessage(sock), 1, "the message");
    assertEqual(netGetMessage(sock), -1, "then the close");
    assertEqual(sock.lost, true, "lost");
  });
});

Deno.test("turning the cvars off delivers what is queued, in order", () => {
  withConnection((sock) => {
    setFake(50, 0, 0);
    netSendUnreliableMessage(sock, message(1));
    setFake(0, 0, 0);
    netSendUnreliableMessage(sock, message(2));
    assertEqual(outbox.length, 0, "the second waits for the first");
    now += 0.06;
    netPoll();
    netSendUnreliableMessage(sock, message(3));
    assertJson(ids(outbox), [1, 2, 3], "order");
  });
});

Deno.test("a full delay queue keeps every reliable, in order", () => {
  withConnection((sock) => {
    setFake(1000, 0, 0);
    for (let i = 0; i < 40; i++) {
      netSendMessage(sock, message(i, net_framing.NET_MAXMESSAGE));
    }
    now += 1.1;
    netPoll();
    assertJson(ids(outbox), [...Array(40).keys()], "all, in order");
    assert(outbox.every((m) => m.size === net_framing.NET_MAXMESSAGE), "whole");
  });
});

Deno.test("delayed messages of any size arrive whole as the queue wraps", () => {
  withConnection((sock) => {
    setFake(50, 0, 0);
    const sizes: number[] = [];
    // about 10 MB through the 1 MB queue, never more than 5 messages waiting
    for (let i = 0; i < 500; i++) {
      sizes[i] = 4 + (i * 7919) % 40000; // past the two id bytes
      const data = message(i, sizes[i]);
      data.data[sizes[i] - 1] ^= 0x5a;
      inbox.push({ type: 2, data: data.data });
      for (const m of drain(sock)) {
        const size = net_framing.netMessage.cursize;
        assertEqual(size, sizes[m.id], "size of " + m.id);
        const expected = message(m.id, size).data;
        expected[size - 1] ^= 0x5a;
        assertEqual(
          net_framing.netMessage.data[size - 1],
          expected[size - 1],
          "end",
        );
      }
      now += 0.01;
    }
  });
});

Deno.test("a connection that completes later is faked too", async () => {
  const driverConnect = driver.connect;
  driver.connect = () => Promise.resolve(net_qsocket.netNewQSocket(1));
  setFake(50, 0, 0);
  outbox.length = 0;
  let sock: NetSocket | null = null;
  try {
    sock = await netConnect("ws://example.test");
    assertExists(sock);
    netSendUnreliableMessage(sock, message(1));
    assertEqual(outbox.length, 0, "delayed");
  } finally {
    driver.connect = driverConnect;
    quietly(() => netClose(sock));
    setFake(0, 0, 0, 1);
  }
});

Deno.test("loopback is untouched", () => {
  setFake(500, 0, 100);
  const client = connect("local");
  const server = netCheckNewConnections();
  assertExists(server);
  try {
    const stats = { ...net.netCounts };
    assertEqual(netSendUnreliableMessage(client, message(5)), 1, "up");
    assertEqual(netGetMessage(server), 2, "at once");
    netSendMessage(server, message(6));
    assertEqual(netGetMessage(client), 1, "down, at once");
    assertJson(net.netCounts, stats, "loopback isn't counted");
  } finally {
    netClose(client);
    netClose(server);
    setFake(0, 0, 0, 1);
  }
});

Deno.test("a server's sockets are untouched", () => {
  // the player hosts a room: the guest's socket comes from the server side
  const listening = netState.listening;
  netState.listening = true;
  incoming = net_qsocket.netNewQSocket(1);
  setFake(500, 0, 100);
  outbox.length = 0;
  let guest: NetSocket | null = null;
  try {
    guest = netCheckNewConnections();
    assertExists(guest);
    netSendUnreliableMessage(guest, message(9));
    assertJson(ids(outbox), [9], "sent at once");
    inbox.push({ type: 2, data: message(10).data });
    assertEqual(netGetMessage(guest), 2, "received at once");
  } finally {
    netClose(guest);
    netState.listening = listening;
    setFake(0, 0, 0, 1);
  }
});

Deno.test("net_stats counts a remote connection's messages and fake drops", () => {
  const before = { ...net.netCounts };
  withConnection((sock) => {
    netSendMessage(sock, message(1));
    netSendUnreliableMessage(sock, message(2));
    inbox.push({ type: 1, data: message(3).data });
    inbox.push({ type: 2, data: message(4).data });
    assertEqual(drain(sock).length, 2, "received");

    setFake(0, 0, 100);
    netSendUnreliableMessage(sock, message(5));
    inbox.push({ type: 2, data: message(6).data });
    assertEqual(drain(sock).length, 0, "lost");
  });
  const counters = Object.keys(before) as (keyof typeof before)[];
  const added = Object.fromEntries(
    counters.map((k) => [k, net.netCounts[k] - before[k]]),
  );
  assertJson(added, {
    messagesSent: 1,
    messagesReceived: 1,
    unreliableMessagesSent: 2,
    unreliableMessagesReceived: 1,
    fakeDroppedSent: 1,
    fakeDroppedReceived: 1,
  }, "counts");

  const text = quietly(() =>
    cmd.cmdExecuteString("net_stats", cmd_state.srcCommand)
  );
  const c = net.netCounts;
  for (
    const [label, value] of [
      ["unreliable messages sent   = ", c.unreliableMessagesSent],
      ["unreliable messages recv   = ", c.unreliableMessagesReceived],
      ["reliable messages sent     = ", c.messagesSent],
      ["reliable messages received = ", c.messagesReceived],
    ] as const
  ) {
    assert(value > 0 && text.includes(label + value), label + value);
  }
});

Deno.test("no link or remote server can set the fake network cvars", () => {
  for (const name of FAKE_CVARS) {
    const v = cvar.cvarFindVar(name);
    assertExists(v, name);
    const value = v.string;
    assertEqual(v.flags & (URL_SAFE | SERVER_OK), 0, name + ": flags");
    assertEqual(v.archive, false, name + ": not saved");
    assertEqual(cmd.cmdServerMayRun(name), false, name + ": stuffcmd");
    assertJson(urlCfgParse("?cfg." + name + "=50").cvars, [], name + ": URL");

    quietly(() => {
      cvar.cvarSetTransient(name, "50");
      cvar.cvarSetFromServer(name, "50");
      cmd.cbufAddServerText(
        `${name} 50\nset ${name} 50\ninc ${name} 50\ntoggle ${name}\n`,
      );
      cmd.cbufExecute();
    });
    assertEqual(v.string, value, name + ": unchanged");
  }
});
