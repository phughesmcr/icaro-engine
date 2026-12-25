// diagnostics.ts: the counters behind showpackets, showdrop, r_netgraph and the
// loss figure, alone and through netGetMessage with a fake remote transport
// (registered before netInit).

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
const net_framing = await import("../../src/net/framing.ts");
const net_channel = await import("../../src/net/channel.ts");
const { netConnect } = await import("../../src/net/dial.ts");
const {
  netInit,
  netClose,
  netGetMessage,
  netSendUnreliableMessage,
  netSendMessage,
} = await import("../../src/net/driver.ts");
const { netSetBrowserTransports } = await import("../../src/net/transports.ts");
const net_qsocket = await import("../../src/net/socket_pool.ts");
const net = await import("../../src/net/socket.ts");
const diag = await import("../../src/net/diagnostics.ts");
const sizebuf = await import("../../src/net/sizebuf.ts");
const print = await import("../../src/console/print.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");

/** What the fake transport has waiting */
const inbox: { reliable: boolean; sequence: number }[] = [];

const driver = fakeNetDriver({
  initialized: false,
  init: () => true,
  connect: () => net_qsocket.netNewQSocket(1),
  // numbers the socket as NetChannelSequencer.parseIncoming does
  qGetMessage: (sock) => {
    const message = inbox.shift();
    if (message === undefined) return 0;
    if (message.reliable) sock.receiveSequence = message.sequence;
    else sock.unreliableReceiveSequence = message.sequence;
    sizebuf.szClear(net_framing.netMessage);
    sizebuf.szWrite(net_framing.netMessage, new Uint8Array(8), 8);
    return message.reliable ? 1 : 2;
  },
  qSendMessage: (sock) => number(sock),
  sendUnreliableMessage: (sock) => number(sock),
  canSendMessage: () => true,
  canSendUnreliableMessage: () => true,
  close: () => {},
});

function number(sock: QSocket): NetSent {
  sock.sendSequence = (sock.sendSequence + 1) | 0;
  return 1;
}

const printed: string[] = [];
print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

/** Runs fn and returns what it printed */
function capture(fn: () => void): string {
  printed.length = 0;
  fn();
  return printed.join("");
}

netSetBrowserTransports({
  ws: fakeWsTransport({ driver }),
});
capture(() => {
  cmd.cbufInit();
  cmd.cmdInit();
  netInit();
});

/** A bare remote socket, as a transport leaves a new one */
function socket(over: Partial<NetSocket> = {}): NetSocket {
  return Object.assign(new net.NetSocket(), {
    driver: 1,
    address: "peer",
    receiveSequence: -1,
    unreliableReceiveSequence: -1,
    sendSequence: 0,
    ackSequence: -1,
    unreliableSkipped: 0,
    ...over,
  });
}

/** The counters of a socket that has some */
function diagOf(sock: NetSocket) {
  const counters = diag.netDiagGet(sock);
  assertExists(counters);
  return counters;
}

/** Hands the counters one packet */
function arrive(sock: NetSocket, sequence: number, reliable = false): void {
  if (reliable) sock.receiveSequence = sequence;
  else sock.unreliableReceiveSequence = sequence;
  diag.netDiagIncoming(sock, reliable ? 1 : 2, 8);
}

Deno.test("a gap in the peer's sequence counts as loss", () => {
  const sock = socket();
  assertEqual(diag.netDiagLoss(sock), -1, "nothing yet");
  for (let i = 0; i < 20; i++) {
    if (i !== 7) arrive(sock, i);
  }
  const d = diagOf(sock);
  assertEqual(d.dropped, 1);
  assertEqual(d.lost, 1);
  assertEqual(d.filled, 20);
  assertEqual(d.state[7], diag.NET_COLUMN_DROPPED);
  assertEqual(diag.netDiagLoss(sock), 5);
});

Deno.test("both lanes share one sequence, so a reliable leaves no gap", () => {
  const sock = socket();
  for (let i = 0; i < 20; i++) arrive(sock, i, i % 3 === 0);
  assertEqual(diagOf(sock).dropped, 0);
  assertEqual(diag.netDiagLoss(sock), 0);
});

Deno.test("a packet the other lane overtook is not lost", () => {
  const sock = socket();
  arrive(sock, 0);
  arrive(sock, 2);
  assertEqual(diag.netDiagLoss(sock), 33);
  arrive(sock, 1, true);
  const d = diagOf(sock);
  assertEqual(d.lost, 0);
  assertEqual(d.dropped, 0);
  assertEqual(d.outOfOrder, 1);
});

Deno.test("loss is over the last NET_TIMINGS packets", () => {
  const sock = socket();
  arrive(sock, 0);
  arrive(sock, 11); // ten lost
  for (let i = 12; i < diag.NET_TIMINGS; i++) arrive(sock, i);
  assertEqual(diagOf(sock).lost, 10);
  // slide them out of the window
  for (let i = 0; i < 11; i++) arrive(sock, diag.NET_TIMINGS + i);
  const d = diagOf(sock);
  assertEqual(d.lost, 0);
  assertEqual(d.filled, diag.NET_TIMINGS);
  assertEqual(d.dropped, 10, "the total stays");
  // a gap longer than the window fills it
  arrive(sock, 5000);
  assertEqual(d.lost, diag.NET_TIMINGS - 1);
});

Deno.test("sequences wrap", () => {
  const sock = socket();
  arrive(sock, 0x7ffffffe);
  arrive(sock, -0x80000000); // 0x7fffffff was lost
  const d = diagOf(sock);
  assertEqual(d.dropped, 1);
  assertEqual(d.filled, 3);
});

Deno.test("loopback and unnumbered messages aren't counted", () => {
  const loop = socket({ driver: 0 });
  arrive(loop, 0);
  arrive(loop, 5);
  assertEqual(diag.netDiagGet(loop), null);

  const legacy = socket();
  diag.netDiagIncoming(legacy, 2, 8);
  assertEqual(diag.netDiagGet(legacy), null);
});

Deno.test("columns carry the latest round trip, or are marked invalid", () => {
  const sock = socket();
  arrive(sock, 0);
  diag.netDiagSetLatency(sock, 0.25);
  arrive(sock, 1);
  arrive(sock, 2);
  diag.netDiagSetInvalid(sock);
  const d = diagOf(sock);
  assertJson(Array.from(d.latencies.slice(0, 3)), [0.25, 0.25, 0.25]);
  assertEqual(d.state[2], diag.NET_COLUMN_INVALID);
  diag.netDiagClearWindow(sock);
  assertEqual(diag.netDiagLoss(sock), -1);
});

/** Runs fn with a fresh connection through net_main */
function withConnection(fn: (sock: NetSocket) => void): void {
  inbox.length = 0;
  const sock = netConnect("ws://example.test");
  assertInstanceOf(sock, net.NetSocket);
  try {
    fn(sock);
  } finally {
    cvar.cvarSetValue("net_fakeloss", 0);
    cvar.cvarSetValue("showpackets", 0);
    cvar.cvarSetValue("showdrop", 0);
    capture(() => netClose(sock));
  }
}

function drain(sock: NetSocket): number {
  let got = 0;
  while (netGetMessage(sock) > 0) got++;
  return got;
}

function deliver(sock: NetSocket, count: number): number {
  let got = 0;
  for (let i = 0; i < count; i++) {
    inbox.push({ reliable: false, sequence: i });
    got += drain(sock);
  }
  return got;
}

Deno.test("NET_GetMessage counts what arrives", () => {
  withConnection((sock) => {
    assertEqual(deliver(sock, 200), 200);
    assertEqual(diagOf(sock).filled, 200);
    assertEqual(diag.netDiagLoss(sock), 0);
  });
});

Deno.test("what net_fakeloss takes counts as loss", () => {
  withConnection((sock) => {
    cvar.cvarSetValue("net_fakeloss", 20);
    const got = deliver(sock, 250);
    const d = diagOf(sock);
    assert(got < 230, "nothing was dropped");
    // the window ends at the last arrival and starts at the first
    assertEqual(d.filled - d.lost, got);
    assert(diag.netDiagLoss(sock) >= 10, "loss not counted");
  });
});

Deno.test("showdrop and showpackets print QW's lines", () => {
  withConnection((sock) => {
    cvar.cvarSetValue("showdrop", 1);
    cvar.cvarSetValue("showpackets", 1);
    const lines = capture(() => {
      inbox.push({ reliable: false, sequence: 0 });
      drain(sock);
      inbox.push({ reliable: false, sequence: 4 });
      drain(sock);
      inbox.push({ reliable: true, sequence: 2 });
      drain(sock);
      const data: SizeBufLike = {
        allowoverflow: false,
        overflowed: false,
        data: new Uint8Array(8),
        maxsize: 8,
        cursize: 8,
      };
      netSendUnreliableMessage(sock, data);
      netSendMessage(sock, data);
    });
    assert(lines.includes("<-- s=4(0)"), lines);
    assert(lines.includes(":Dropped 3 packets at 4"), lines);
    assert(lines.includes(":Out of order packet 2 at 4"), lines);
    assert(lines.includes("--> s=0(0) a=4 8"), lines);
    assert(lines.includes("--> s=1(1) a=4 8"), lines);
  });
});

Deno.test("held back snapshots are counted apart from loss and graphed", () => {
  const sock = socket();
  assertEqual(diag.netDiagChoke(sock), -1, "nothing yet");
  diag.netDiagChoked(sock, 3); // no window yet: ignored
  arrive(sock, 0);
  arrive(sock, 2); // one lost
  cvar.cvarSet("showdrop", "1");
  let said: string;
  try {
    said = capture(() => diag.netDiagChoked(sock, 2));
  } finally {
    cvar.cvarSet("showdrop", "0");
  }
  assertEqual(said, "peer:Choked 2 packets at 2\n");
  const d = diagOf(sock);
  assertEqual(d.choked, 2, "total");
  assertEqual(d.dropped, 1, "loss unchanged");
  assertEqual(diag.netDiagLoss(sock), 33, "loss over packets");
  assertEqual(diag.netDiagChoke(sock), 40, "2 of 5 snapshots");

  const states = new Uint8Array(8);
  diag.netDiagGraph(d, states, new Float32Array(8));
  const ok = diag.NET_COLUMN_OK;
  const held = diag.NET_COLUMN_CHOKED;
  assertJson(
    Array.from(states),
    [0, 0, 0, ok, diag.NET_COLUMN_DROPPED, held, held, ok],
    "the held ones left of the packet that said so",
  );

  // they leave the window with their packet
  for (let i = 3; i < 3 + diag.NET_TIMINGS; i++) arrive(sock, i);
  assertEqual(diag.netDiagChoke(sock), 0);
  assertEqual(d.choked, 2, "the total stays");
});

Deno.test("what our own queue dropped unread isn't loss", () => {
  const sock = socket();
  arrive(sock, 0);
  sock.unreliableSkipped = 5;
  cvar.cvarSet("showdrop", "1");
  let said: string;
  try {
    said = capture(() => arrive(sock, 6));
  } finally {
    cvar.cvarSet("showdrop", "0");
  }
  assertEqual(said, "peer:Skipped 5 packets at 6\n");
  const d = diagOf(sock);
  assertEqual(d.dropped, 0);
  assertEqual(diag.netDiagLoss(sock), 0);
  const states = new Uint8Array(4);
  diag.netDiagGraph(d, states, new Float32Array(4));
  const ok = diag.NET_COLUMN_OK;
  assertJson(Array.from(states), [0, 0, ok, ok], "no columns for them");

  // a gap wider than what was skipped: the rest never arrived
  sock.unreliableSkipped = 7;
  arrive(sock, 12);
  assertEqual(d.dropped, 3);
  assertEqual(diag.netDiagLoss(sock), 50, "3 of the 6 judged");
  assertEqual(diag.netDiagChoke(sock), 0);

  // and they leave the window like any column
  for (let i = 13; i < 13 + diag.NET_TIMINGS; i++) arrive(sock, i);
  assertEqual(d.windowSkipped, 0);
  assertEqual(diag.netDiagLoss(sock), 0);
});

Deno.test("a skip the gap hasn't shown yet is held for it", () => {
  const sock = socket();
  arrive(sock, 0);
  sock.unreliableSkipped = 2;
  arrive(sock, 1, true); // read before the gap
  arrive(sock, 4);
  assertEqual(diagOf(sock).dropped, 0);

  // a cleared window forgets it, so it can't hide a later loss
  sock.unreliableSkipped = 3;
  diag.netDiagClearWindow(sock);
  arrive(sock, 6);
  arrive(sock, 8);
  assertEqual(diagOf(sock).dropped, 1);
});

Deno.test("showdrop and showpackets print what the transport discards", () => {
  const sock = socket();
  const seq = net_channel.netClientSequencer({ maxPendingMessages: 8 });
  const packet = (sequence: number) => {
    const data = new Uint8Array(net_framing.NET_PACKET_HEADER_BYTES + 8);
    const view = new DataView(data.buffer);
    data[0] = net_framing.NET_PACKET_MAGIC;
    view.setUint32(1, sequence, true);
    return data;
  };
  assert(seq.parseIncoming(sock, packet(5), false) !== null);
  diag.netDiagIncoming(sock, 2, 8);
  cvar.cvarSet("showdrop", "1");
  cvar.cvarSet("showpackets", "1");
  let said: string;
  try {
    said = capture(() =>
      assertEqual(seq.parseIncoming(sock, packet(3), false), null)
    );
  } finally {
    cvar.cvarSet("showdrop", "0");
    cvar.cvarSet("showpackets", "0");
  }
  assertEqual(said, "<-- s=3(0) a=0 8\npeer:Out of order packet 3 at 5\n");
});

Deno.test("a client too slow for its queue reads no loss", () => {
  const sock = socket();
  const seq = net_channel.netClientSequencer({
    maxPendingMessages: 100,
    maxQueuedUnreliable: 3,
  });
  let next = 0;
  const push = (count: number, lose = -1) => {
    for (let i = 0; i < count; i++, next++) {
      if (next === lose) continue;
      const data = new Uint8Array(net_framing.NET_PACKET_HEADER_BYTES + 1);
      data[0] = net_framing.NET_PACKET_MAGIC;
      new DataView(data.buffer).setUint32(1, next, true);
      seq.push(false, data);
    }
  };
  const read = () => {
    while (seq.nextPacket(sock) !== null) diag.netDiagIncoming(sock, 2, 1);
  };
  push(1);
  read();
  for (let frame = 0; frame < 20; frame++) {
    push(10);
    read();
  }
  const d = diagOf(sock);
  assertEqual(seq.unreliableDropped, 140, "7 a frame");
  assertEqual(diag.netDiagLoss(sock), 0);
  assertEqual(d.dropped, 0);

  // one the network loses among them still counts
  push(10, next + 8);
  read();
  assertEqual(d.dropped, 1);
});

Deno.test("a skip taken from a late packet's column moves to a lost one", () => {
  // a reliable sent after 0 is read after the later unreliables
  const sock = socket();
  arrive(sock, 0);
  sock.unreliableSkipped = 2; // 2 and 3
  arrive(sock, 4);
  const d = diagOf(sock);
  assertEqual(d.dropped, 1, "1 is taken for the lost one");
  arrive(sock, 1, true);
  assertEqual(d.dropped, 0);
  assertEqual(diag.netDiagLoss(sock), 0);

  // with no lost column to take it, the next gap has it
  sock.unreliableSkipped = 4; // 6 and 7
  arrive(sock, 8);
  assertEqual(d.dropped, 1);
  arrive(sock, 5, true); // moves to 7
  arrive(sock, 6, true); // nowhere to move: held for a gap
  arrive(sock, 10); // 9 was the other one skipped
  assertEqual(d.dropped, 0);
  assertEqual(diag.netDiagLoss(sock), 0);
});
