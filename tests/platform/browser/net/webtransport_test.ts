// webtransport.ts and apps/room-server/webtransport_server.ts: receive
// sequences on both sides, and a load test of client moves over datagrams.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const clientTransport = await import(
  "../../../../src/platform/browser/net/webtransport.ts"
);
const { NetSocket } = await import("../../../../src/net/socket.ts");
const { netMessage } = await import(
  "../../../../src/net/framing.ts"
);
const { server, openSession, setupServer, drainMessages } = await import(
  "../../../support/webtransport_test_env.ts"
);
const { svCheckForNewClients, message } = await import(
  "../../../support/net_driver.ts"
);
const { clc_nop, clc_move } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const { delay, waitFor } = await import(
  "../../../support/fake_webtransport.ts"
);
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);
globalThis.window = { addEventListener() {} };

function sequencedPacket(sequence, acknowledged, payload) {
  const packet = new Uint8Array(9 + payload.length);
  const view = new DataView(packet.buffer);
  packet[0] = 0x71;
  view.setUint32(1, sequence >>> 0, true);
  view.setUint32(5, acknowledged >>> 0, true);
  packet.set(payload, 9);
  return packet;
}

function makeSocket(messages) {
  const socket = new NetSocket();
  socket.receiveSequence = -1;
  socket.unreliableReceiveSequence = -1;
  socket.ackSequence = -1;
  socket.driverdata = {
    connected: true,
    pendingMessages: messages,
  };
  return socket;
}

/**
 * Runs one side's WT_QGetMessage through both lanes, a stale datagram, a
 * headerless packet and the int32 wrap.
 */
function exerciseReceiveLanes(getMessage, label) {
  const socket = makeSocket([
    { reliable: false, data: sequencedPacket(1, 4, new Uint8Array([0x22])) },
    { reliable: true, data: sequencedPacket(0, 3, new Uint8Array([0x11])) },
  ]);

  assertEqual(getMessage(socket), 2, `${label} datagram result`);
  assertEqual(netMessage.cursize, 1, `${label} datagram size`);
  assertEqual(netMessage.data[0], 0x22, `${label} datagram payload`);
  assertEqual(getMessage(socket), 1, `${label} reliable result`);
  assertEqual(netMessage.cursize, 1, `${label} reliable size`);
  assertEqual(netMessage.data[0], 0x11, `${label} reliable payload`);
  assertEqual(
    socket.unreliableReceiveSequence,
    1,
    `${label} datagram receive sequence`,
  );
  assertEqual(socket.receiveSequence, 0, `${label} reliable receive sequence`);
  assertEqual(socket.ackSequence, 4, `${label} shared acknowledgment`);

  const firstDatagram = makeSocket([
    { reliable: false, data: sequencedPacket(0, 0, new Uint8Array([0x33])) },
  ]);
  assertEqual(
    getMessage(firstDatagram),
    2,
    `${label} first sequence-zero datagram`,
  );
  assertEqual(
    firstDatagram.unreliableReceiveSequence,
    0,
    `${label} first datagram sequence`,
  );

  firstDatagram.driverdata.pendingMessages.push(
    { reliable: false, data: sequencedPacket(0, 0, new Uint8Array([0x44])) },
  );
  assertEqual(
    getMessage(firstDatagram),
    0,
    `${label} stale same-lane datagram`,
  );

  const headerless = makeSocket([
    { reliable: true, data: new Uint8Array([0x55]) },
  ]);
  assertEqual(getMessage(headerless), 0, `${label} headerless dropped`);

  const wrapped = makeSocket([
    {
      reliable: false,
      data: sequencedPacket(0x7fffffff, 0x7fffffff, new Uint8Array([0x66])),
    },
  ]);
  wrapped.unreliableReceiveSequence = 0x7ffffffe;
  wrapped.ackSequence = 0x7ffffffe;
  assertEqual(getMessage(wrapped), 2, `${label} pre-wrap datagram`);
  wrapped.driverdata.pendingMessages.push({
    reliable: false,
    data: sequencedPacket(0x80000000, 0x80000000, new Uint8Array([0x77])),
  });
  assertEqual(getMessage(wrapped), 2, `${label} wrapped datagram`);
  assertEqual(
    wrapped.unreliableReceiveSequence,
    -2147483648,
    `${label} wrapped receive sequence`,
  );
  assertEqual(
    wrapped.ackSequence,
    -2147483648,
    `${label} wrapped acknowledgment`,
  );

  const fresh = makeSocket([]);
  assertEqual(getMessage(fresh), 0, `${label} nothing to read`);
}

Deno.test("client and server WebTransport keep reliable and datagram receive sequences separate", () => {
  const oldData = netMessage.data;
  const oldMaxsize = netMessage.maxsize;
  const oldCursize = netMessage.cursize;
  try {
    netMessage.data = new Uint8Array(256);
    netMessage.maxsize = 256;
    netMessage.cursize = 0;
    exerciseReceiveLanes(clientTransport.wtQGetMessage, "client");
    exerciseReceiveLanes(server.WT_QGetMessage, "server");
  } finally {
    netMessage.data = oldData;
    netMessage.maxsize = oldMaxsize;
    netMessage.cursize = oldCursize;
  }
});

// Load test for client moves over datagrams (USE_CLIENT_OUTBOUND_DATAGRAMS):
// many simulated clients, each driven through the real client driver, send
// clc_move at tick rate to the real server driver over in-memory WebTransport
// pairs. Checks that no client is starved, moves arrive in order, and the
// transport acks the client sees (the PRED-2 reconciliation baseline) track
// its newest delivered move.
let transportFactory = null;

globalThis.WebTransport = function (url) {
  return transportFactory(url);
};

clientTransport.wtInit(1);

delete globalThis.window;

clientTransport.wtSetTimeouts({
  connectMs: 3000,
  handshakeMs: 2000,
  closeFlushMs: 100,
});

transportFactory = () => openSession(null).pair.client;

// clc_move stand-in: [clc_move, client number, tick lo, tick hi]
function movePayload(n, tick) {
  return message([clc_move, n, tick & 0xff, (tick >> 8) & 0xff]);
}

async function runLoad({ clients: count, ticks, datagrams }) {
  const teardown = setupServer({
    maxclients: count,
    sockets: count * 2 + 2,
    config: { maxSessionsPerIp: count + 1, maxHandshakingSessions: count + 1 },
  });
  clientTransport.wtSetClientOutboundDatagrams(datagrams);

  try {
    // connect everyone
    const peers = [];
    for (let i = 0; i < count; i++) {
      const sock = await clientTransport.wtConnect("localhost:4433");
      assert(sock != null, "client " + i + " connected");
      peers.push({
        n: i,
        sock,
        serverSock: null,
        sentSeq: [],
        lastTick: -1,
        ackSeen: [],
        got: 0,
      });
    }

    const accepted = svCheckForNewClients();
    assertEqual(accepted.length, count, "server accepted every client");
    // the server accepts in connection order
    for (let i = 0; i < count; i++) peers[i].serverSock = accepted[i];

    // the server's first sequenced message tells each client it speaks the header
    for (const p of peers) {
      server.WT_QSendMessage(p.serverSock, message([clc_nop]));
    }
    await waitFor(
      () => peers.every((p) => p.sock.driverdata.pendingMessages.length > 0),
      5000,
      "hello replies",
    );
    for (const p of peers) clientTransport.wtQGetMessage(p.sock);

    const start = performance.now();
    let lost = 0;

    for (let tick = 0; tick < ticks; tick++) {
      // every client sends one move per tick
      for (const p of peers) {
        p.sentSeq[tick] = p.sock.sendSequence | 0;
        assertEqual(
          clientTransport.wtSendUnreliableMessage(
            p.sock,
            movePayload(p.n, tick),
          ),
          1,
          "move sent",
        );
      }

      // the server frame: read every move, then send each client its
      // per-frame message (which carries the ack)
      await waitFor(
        () =>
          peers.every((p) =>
            p.serverSock.driverdata.pendingMessages.length > 0
          ),
        5000,
        `tick ${tick}: moves delivered`,
      );

      for (const p of peers) {
        const got = drainMessages(p.serverSock).filter((r) =>
          typeof r === "object"
        );
        // a move may be coalesced with an older one that was never read
        for (const r of got) {
          assertEqual(r.payload[0], clc_move, "move payload");
          assertEqual(
            r.payload[1],
            p.n,
            "move arrived on the right client",
          );
          const t = r.payload[2] | (r.payload[3] << 8);
          assert(
            t > p.lastTick,
            `client ${p.n}: move ${t} after ${p.lastTick}`,
          );
          lost += t - p.lastTick - 1;
          p.lastTick = t;
          p.got++;
        }

        assert(got.length >= 1, `client ${p.n} starved at tick ${tick}`);
        server.WT_QSendMessage(p.serverSock, message([clc_nop]));
      }

      await waitFor(
        () => peers.every((p) => p.sock.driverdata.pendingMessages.length > 0),
        5000,
        `tick ${tick}: replies delivered`,
      );

      for (const p of peers) {
        while (clientTransport.wtQGetMessage(p.sock) > 0) { /* drain */ }
        // the ack is the transport sequence of the newest move the server read
        assertEqual(
          p.sock.ackSequence,
          p.sentSeq[p.lastTick],
          `client ${p.n}: ack after tick ${tick}`,
        );
        p.ackSeen.push(p.sock.ackSequence);
      }
    }

    const elapsed = performance.now() - start;
    let moves = 0;
    for (const p of peers) {
      assertEqual(
        p.lastTick,
        ticks - 1,
        `client ${p.n} saw the last move`,
      );
      moves += p.got;

      for (let i = 1; i < p.ackSeen.length; i++) {
        assert(
          ((p.ackSeen[i] - p.ackSeen[i - 1]) | 0) > 0,
          `client ${p.n}: ack went backwards`,
        );
      }
    }

    for (const p of peers) clientTransport.wtClose(p.sock);
    return { moves, lost, elapsed };
  } finally {
    clientTransport.wtSetClientOutboundDatagrams(true); // the default
    await teardown();
  }
}

Deno.test("client moves, 32 clients x 100 ticks over datagrams and the reliable stream: in order, acked, none starved", async () => {
  const dg = await runLoad({ clients: 32, ticks: 100, datagrams: true });
  assertEqual(dg.moves, 32 * 100, "every move delivered");
  assertEqual(dg.lost, 0, "no move lost");

  const rel = await runLoad({ clients: 32, ticks: 100, datagrams: false });
  assertEqual(
    rel.moves,
    32 * 100,
    "every move delivered on the reliable stream",
  );

  // the numbers recorded in the PR
  console.log(
    `move load, 32 clients x 100 ticks: datagrams ${dg.moves} moves in ${
      dg.elapsed.toFixed(0)
    } ms, ` +
      `reliable ${rel.moves} moves in ${rel.elapsed.toFixed(0)} ms`,
  );
  await delay(20);
});
