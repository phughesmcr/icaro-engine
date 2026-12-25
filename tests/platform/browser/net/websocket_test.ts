import "../../../support/page_hooks.ts";
import {
  assert,
  assertEqual,
  assertEquals,
  assertExists,
  assertInstanceOf,
} from "../../../support/assert.ts";
import type { FakeWebSocket } from "../../../support/fake_websocket.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { stubWindow } from "../../../support/stub_window.ts";
import type { NetReceived, QSocket } from "../../../../src/net/framing.ts";
import { Edict } from "../../../../src/vm/edict_mem.ts";
import { freeSocketCount } from "../../../support/net_sockets.ts";
import { SV_MOVE_FLOOD_BURST, svs } from "../../../../src/server/state.ts";
import { keyState } from "../../../../src/console/keys/key_state.ts"; // WebSocket transport tests: the browser driver (src/platform/browser/net/websocket.ts) and
// the server driver (apps/room-server/websocket_server.ts), connected through
// in-memory WebSocket pairs (tests/support/fake_websocket.ts).

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../../src/render/world_surfaces.ts");

const server = await import("../../../../apps/room-server/websocket_server.ts");
const client = await import(
  "../../../../src/platform/browser/net/websocket.ts"
);
const netMain = await import("../../../../src/net/driver.ts");
const {
  netLobbyJoinURL,
  netLobbyServer,
  netUnconfirmedLobby,
  netRtcLobbyURL,
  netAcceptLobby,
} = await import("../../../../src/net/rooms.ts");
const net_qsocket = await import("../../../../src/net/socket_pool.ts");
const { watchConnectFailure } = await import("../../../support/net_failure.ts");
const { netRegisterBrowserTransports } = await import(
  "../../../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const net = await import("../../../../src/net/socket.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const { netResumeRoom, netResumeSecret } = await import(
  "../../../../src/net/resume_secret.ts"
);
const { svReadClientMessage } = await import(
  "../../../../src/server/client_messages.ts"
);
const keyCodes = await import("../../../../src/platform/key_codes.ts");
// keys.ts registers the input port, which sets the key destination
await import("../../../../src/console/keys/keys.ts");
const { ICARO_REVISION } = await import(
  "../../../../src/net/protocol/protocol_defs.ts"
);
const { svc_disconnect, clc_disconnect, clc_move, clc_nop } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const {
  createFakeWebSocketPair,
  gameMessage,
  messageSequence,
  messageAck,
  OPEN,
  CLOSED,
} = await import("../../../support/fake_websocket.ts");

const {
  captureJoinLog,
  captureOutput,
  delay,
  message,
  netMessage,
  netState,
  setupNetServer,
  svCheckForNewClients,
  waitFor,
} = await import("../../../support/net_driver.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

// The client driver registers its page-hide handler on window; capture it.
const pageHandlers: Record<string, (() => void) | undefined> = {};
const restoreWindow = stubWindow({
  addEventListener(type: string, handler: () => void) {
    pageHandlers[type] = handler;
  },
});

// new WebSocket( url ) returns whatever the current test's factory makes.
let socketFactory = (_url: string): FakeWebSocket => {
  throw new Error("the test set no socketFactory");
};
stubGlobal("WebSocket", function (url: string) {
  return socketFactory(url);
});

assertEqual(client.wsInit(1), true, "WS_Init");
restoreWindow();
assert(
  typeof pageHandlers.pagehide === "function",
  "pagehide handler registered",
);
// beforeunload would keep the page out of the back/forward cache
assert(
  pageHandlers.beforeunload === undefined,
  "no beforeunload handler",
);

client.wsSetTimeouts({
  connectMs: 2000,
  handshakeMs: 1000,
  closeFlushMs: 300,
});

// The shared net server, with the WebSocket server driver in slot 1.
const DEFAULT_CONFIG = {
  maxSessionsPerIp: 8,
  maxHandshakingSessions: 16,
  handshakeTimeoutMs: 10000,
  pendingAcceptTimeoutMs: 30000,
  closeFlushMs: 1000,
};

type FakePair = ReturnType<typeof createFakeWebSocketPair>;

/**
 * The server's session counts, with the open sockets, which
 * WS_GetSessionStatsForTest's type leaves out
 */
function sessionStats() {
  const stats = server.WS_GetSessionStatsForTest();
  if (!("sockets" in stats)) throw new Error("no count of the open sockets");
  return stats;
}

function setupServer({ maxclients = 2, sockets = 8, config = {} }: {
  maxclients?: number;
  sockets?: number;
  config?: Parameters<typeof server.WS_SetConfig>[0];
} = {}) {
  const restore = setupNetServer({
    checkNewConnections: server.WS_CheckNewConnections,
    maxclients,
    sockets,
  });
  server.WS_SetSocketAllocator((pending, secret) =>
    net_qsocket.netNewQSocket(1, pending, secret)
  );
  server.WS_SetSocketFreer(net_qsocket.netFreeQSocket);
  server.WS_SetConfig({
    ...DEFAULT_CONFIG,
    handshakeTimeoutMs: 300,
    closeFlushMs: 300,
    ...config,
  });

  return async function teardown() {
    server.WS_Shutdown();
    while (server.WS_CheckNewConnections() !== null) { /* drain */ }
    await waitFor(
      () => {
        const stats = sessionStats();
        return stats.handshaking === 0 && stats.live === 0 &&
          stats.pending === 0 && stats.sessionsByIp === 0 &&
          stats.sockets === 0;
      },
      3000,
      "server sessions to close",
    );
    await delay(10);

    server.WS_SetConfig(DEFAULT_CONFIG);
    server.WS_SetSocketAllocator(null);
    server.WS_SetSocketFreer(null);
    restore();
  };
}

let nextAddress = 1;

// What Deno.serve says of a request from this address
function serveInfo(hostname: string): Deno.ServeHandlerInfo<Deno.NetAddr> {
  return {
    remoteAddr: { hostname, port: 5000, transport: "tcp" },
    completed: Promise.resolve(),
  };
}

// Finishes the handshake of a fake pair's session.
function sendHello(pair: FakePair) {
  pair.client.readyState = OPEN;
  pair.client.send(
    net_framing.netBuildHello(crypto.getRandomValues(new Uint8Array(16))),
  );
}

// A fake pair whose server end goes straight to the server driver.
function openServerSession(url = "ws://127.0.0.1:4433/") {
  const pair = createFakeWebSocketPair(url);
  const n = nextAddress++;
  const ip = "10.1.0." + n;
  const accepted = server.WS_AcceptSocketForTest(
    pair.server,
    ip + ":" + (40000 + n),
    ip,
  );
  return { pair, accepted };
}

// Each new WebSocket the client opens is served by the server driver.
function useServerDriver() {
  const pairs: FakePair[] = [];
  socketFactory = (url) => {
    const { pair } = openServerSession(url);
    pairs.push(pair);
    pair.client.open();
    return pair.client;
  };
  return pairs;
}

async function connectClient(host = "ws://127.0.0.1:4433") {
  const pairs = useServerDriver();
  const sock = await client.wsConnect(host);
  assertExists(sock, "client connected");
  const [serverSock] = svCheckForNewClients();
  assertExists(serverSock, "server accepted the client");
  return { sock, serverSock, pair: pairs[0] };
}

/** What the tests read of either driver's connection */
interface Connection {
  pendingMessages: readonly unknown[];
  connected: boolean;
  /** the server driver's: the connection is over */
  dead?: boolean;
}

/** `sock`'s connection, which it must still have */
function connection(sock: QSocket): Connection {
  assertExists(sock.driverdata, "the socket has a connection");
  // C's void *driverdata: only its driver knows the class
  return sock.driverdata as Connection;
}

/** A result of a driver's QGetMessage, and the message when there is one */
interface Received {
  ret: NetReceived;
  payload: Uint8Array;
}

/** The messages waiting on `sock`, then the result that ended them */
function drainServer(sock: QSocket): Received[] {
  const results: Received[] = [];
  while (true) {
    const ret = server.WS_QGetMessage(sock);
    if (ret <= 0) {
      results.push({ ret, payload: new Uint8Array(0) });
      return results;
    }

    results.push({
      ret,
      payload: netMessage.data.slice(0, netMessage.cursize),
    });
  }
}

function drainClient(sock: QSocket): Received[] {
  const results: Received[] = [];
  while (true) {
    const ret = client.wsQGetMessage(sock);
    if (ret <= 0) {
      results.push({ ret, payload: new Uint8Array(0) });
      return results;
    }

    results.push({
      ret,
      payload: netMessage.data.slice(0, netMessage.cursize),
    });
  }
}

// Messages the server wrote after the handshake reply
function serverGameMessages(pair: FakePair) {
  return pair.server.sent.slice(1).map((data) => {
    assertInstanceOf(data, Uint8Array);
    return data;
  });
}

/** The message `socket` sent at `index`, which must be a binary one */
function sentBytes(socket: FakeWebSocket, index: number): Uint8Array {
  const data = socket.sent[index];
  assertInstanceOf(data, Uint8Array);
  return data;
}

/** The server's reply to a hello, which must be its first message */
function handshakeReply(pair: FakePair) {
  const reply = net_framing.netParseHandshakeReply(sentBytes(pair.server, 0));
  assertExists(reply, "a handshake reply");
  return reply;
}

// Tests

Deno.test("WS: client and server handshake and exchange reliable and unreliable messages with acks", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock, pair } = await connectClient();
    assertEqual(pair.client.binaryType, "arraybuffer", "client binaryType");
    assertEqual(pair.server.binaryType, "arraybuffer", "server binaryType");
    assertEqual(
      serverSock.maxdatagram,
      net_framing.NET_MAXMESSAGE,
      "server maxdatagram",
    );
    assertEqual(client.wsQGetMessage(sock), 0, "client idle");

    // Wire format: the hello has no length
    assertEqual(
      sentBytes(pair.client, 0).length,
      net_framing.netBuildHello(crypto.getRandomValues(new Uint8Array(16)))
        .length,
      "hello size",
    );
    assertEqual(
      net_framing.netParseHello(sentBytes(pair.client, 0)),
      ICARO_REVISION,
      "hello revision",
    );

    // Server -> client, reliable then unreliable
    server.WS_QSendMessage(serverSock, message([svc_disconnect - 1, 7]));
    server.WS_SendUnreliableMessage(serverSock, message([42]));
    await waitFor(
      () => connection(sock).pendingMessages.length === 2,
      1000,
      "server messages",
    );
    let results = drainClient(sock);
    assertEqual(results[0].ret, 1, "reliable first");
    assertEqual(results[0].payload[1], 7, "reliable payload");
    assertEqual(results[1].ret, 2, "then unreliable");
    assertEqual(results[1].payload[0], 42, "unreliable payload");
    assertEqual(results[2].ret, 0, "then idle");

    const sent = serverGameMessages(pair);
    assertEqual(
      sent[0][0],
      net_framing.WS_CHANNEL_RELIABLE,
      "reliable channel byte",
    );
    assertEqual(
      sent[1][0],
      net_framing.WS_CHANNEL_UNRELIABLE,
      "unreliable channel byte",
    );
    assertEqual(sent[0][1], net_framing.NET_PACKET_MAGIC, "magic");
    assertEqual(messageSequence(sent[0]), 0, "first sequence");
    assertEqual(messageSequence(sent[1]), 1, "second sequence");

    // Client -> server: acknowledges the newest sequence on either channel
    client.wsQSendMessage(sock, message([clc_nop]));
    client.wsSendUnreliableMessage(sock, message([9, 9]));
    await waitFor(
      () => connection(serverSock).pendingMessages.length === 2,
      1000,
      "client messages",
    );
    assertEqual(
      messageAck(sentBytes(pair.client, 1)),
      1,
      "client acks sequence 1",
    );
    results = drainServer(serverSock);
    assertEqual(results[0].ret, 1, "server gets reliable");
    assertEqual(results[0].payload[0], clc_nop, "reliable payload");
    assertEqual(results[1].ret, 2, "server gets unreliable");
    assertEqual(results[1].payload.length, 2, "unreliable payload");
    assertEqual(serverSock.ackSequence, 1, "server sees the ack");
    assertEqual(serverSock.receiveSequence, 0, "reliable sequence");
    assertEqual(serverSock.unreliableReceiveSequence, 1, "unreliable sequence");

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: a client reads every unreliable message in order and drops stale ones", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock, pair } = await connectClient();

    server.WS_SendUnreliableMessage(serverSock, message([1]));
    server.WS_SendUnreliableMessage(serverSock, message([2]));
    server.WS_QSendMessage(serverSock, message([3]));
    server.WS_SendUnreliableMessage(serverSock, message([4]));
    server.WS_SendUnreliableMessage(serverSock, message([5]));
    await waitFor(
      () => connection(sock).pendingMessages.length === 5,
      1000,
      "messages queued",
    );
    const results = drainClient(sock);
    assertEqual(results.length, 6, "five deliveries then idle");
    assertEqual(
      results.slice(0, 5).map((r) => r.payload[0]).join(),
      "1,2,3,4,5",
      "every message, in order",
    );
    assertEqual(results[2].ret, 1, "the reliable one");
    assertEqual(results[3].ret, 2, "an unreliable one");

    // A replayed (stale) unreliable message from the peer is ignored
    pair.server.send(
      gameMessage(
        net_framing.WS_CHANNEL_UNRELIABLE,
        1,
        -1,
        new Uint8Array([99]),
      ),
    );
    await waitFor(
      () => connection(sock).pendingMessages.length === 1,
      1000,
      "stale message queued",
    );
    assertEqual(client.wsQGetMessage(sock), 0, "stale unreliable dropped");

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

// One clc_move as clSendMove writes it (revision 19): the ping time and one
// move of no length, look angles, movement, view time, turns of the view or
// crossings
function move(sequence: number, buttons: number, impulse: number) {
  return message([
    clc_move,
    0,
    0,
    0,
    0, // ping time
    1, // one move
    sequence & 0xff,
    sequence >> 8,
    ...new Array(16).fill(0), // length, angles, movement
    buttons,
    impulse,
    ...new Uint8Array(new Float32Array([-1]).buffer), // no view time
    0, // no turns of the view seen
    0, // no portal crossings predicted
  ]);
}

Deno.test("WS: a server reads every queued move, so an impulse survives", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock } = await connectClient();
    const player = svs.clients.find((c) => c.netconnection === serverSock);
    assertExists(player, "the player's client");
    const edict = player.edict = new Edict(1, 106);
    player.move.tokens = SV_MOVE_FLOOD_BURST;
    // netGetMessage reads through the socket's driver
    net.netDrivers[serverSock.driver].qGetMessage = server.WS_QGetMessage;

    client.wsSendUnreliableMessage(sock, move(1, 2, 7));
    client.wsSendUnreliableMessage(sock, move(2, 0, 0));
    await waitFor(
      () => connection(serverSock).pendingMessages.length === 2,
      1000,
      "both moves queued",
    );
    assert(svReadClientMessage(player), "client kept");

    assertEqual(edict.v.impulse, 7, "impulse");
    assertEqual(player.move.sequence, 2, "newest move");
    assertEqual(connection(serverSock).pendingMessages.length, 0, "all read");

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: a full server rejects with a reason and the client frees everything", async () => {
  const teardown = setupServer({ maxclients: 1, sockets: 10 });
  try {
    const first = await connectClient();
    const free = freeSocketCount();
    keyState.keyDest = keyCodes.key_game;

    const pairs = useServerDriver();
    const { result, output } = await captureOutput(() =>
      client.wsConnect("ws://127.0.0.1:4433")
    );
    assertEqual(result, null, "connect result");
    assert(output.includes("Server is full"), "reason shown: " + output);
    assertEqual(freeSocketCount(), free, "no socket leaked");
    assertEqual(keyState.keyDest, keyCodes.key_menu, "back in the menu");
    await waitFor(
      () => pairs[0].client.readyState === CLOSED,
      2000,
      "rejected socket closed",
    );

    client.wsClose(first.sock);
  } finally {
    await teardown();
  }
});

// What `kick` does to a held player (netRefuseSecret): it has no connection,
// so its secret stays out, and its next hello gets the same reply as WebRTC's
Deno.test("WS: a refused secret is told it was removed, and its client stops retrying", async () => {
  const teardown = setupServer({ maxclients: 1, sockets: 10 });
  const giveUp = net_framing.netPort.giveUpReconnect;
  const gaveUp: string[] = [];
  net_framing.netPort.giveUpReconnect = (reason) => gaveUp.push(reason) > 0;
  try {
    const first = await connectClient();
    const free = freeSocketCount();
    const secret = netResumeSecret(netResumeRoom("ws://127.0.0.1:4433"));
    netMain.netRefuseSecret(secret);

    // the room is full too: "removed" comes before "Server is full", which a
    // joiner would retry
    const session = openServerSession();
    session.pair.client.readyState = OPEN;
    session.pair.client.send(net_framing.netBuildHello(secret));
    await waitFor(() => session.pair.server.sent.length === 1, 1000, "reply");
    const reply = handshakeReply(session.pair);
    assertEqual(reply.status, net_framing.HANDSHAKE_REJECT, "refused");
    assertEqual(reply.reason, net_framing.NET_REMOVED_REASON, "removed");
    assertEqual(freeSocketCount(), free, "no socket taken");

    // the client side: a quiet retry ends, a typed connect has none to end
    for (const quiet of [false, true]) {
      socketFactory = (url) => {
        const { pair } = openServerSession(url);
        pair.client.open();
        return pair.client;
      };
      const watch = watchConnectFailure(quiet);
      const { output } = await captureOutput(async () => {
        try {
          return await client.wsConnect("ws://127.0.0.1:4433");
        } finally {
          watch.restore();
        }
      });
      assert(output.includes(net_framing.NET_REMOVED_REASON), output);
      assertEqual(gaveUp.length, quiet ? 1 : 0, "quiet " + quiet);
    }

    netMain.netForgetRefused();
    client.wsClose(first.sock);
  } finally {
    net_framing.netPort.giveUpReconnect = giveUp;
    netMain.netForgetRefused();
    await teardown();
  }
});

Deno.test("WS: clients that connect at once get no more sockets than there are free slots", async () => {
  const teardown = setupServer({ maxclients: 2, sockets: 10 });
  try {
    await captureOutput(async () => {
      // All three are in before the server's next frame takes any of them
      const sessions = [0, 1, 2].map(() => openServerSession());
      for (const { pair } of sessions) {
        pair.client.readyState = OPEN;
        pair.client.send(
          net_framing.netBuildHello(crypto.getRandomValues(new Uint8Array(16))),
        );
      }
      await waitFor(
        () => sessions.every(({ pair }) => pair.server.sent.length === 1),
        1000,
        "a reply each",
      );
      const replies = sessions.map(({ pair }) => handshakeReply(pair));
      assertEqual(
        replies.filter((r) => r.status === net_framing.HANDSHAKE_ACCEPT).length,
        2,
        "accepted",
      );
      assertEqual(
        replies.find((r) => r.status === net_framing.HANDSHAKE_REJECT)?.reason,
        "Server is full",
        "the third's reason",
      );
      assertEqual(svCheckForNewClients().length, 2, "players in the server");
    });
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: a closing connection leaves a socket that now belongs to another", async () => {
  const teardown = setupServer();
  try {
    const { serverSock, pair } = await connectClient();
    const own = serverSock.driverdata;
    const other = { connected: true, pendingMessages: [] };
    serverSock.driverdata = other;
    pair.client.close();
    await waitFor(
      () => server.WS_GetSessionStatsForTest().live === 0,
      1000,
      "the old connection closed",
    );
    assert(serverSock.driverdata === other, "still the other's");
    assertEqual(serverSock.disconnected, false, "still open");
    serverSock.driverdata = own; // for the teardown
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: the server rejects a bad hello and an old protocol version", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    await captureOutput(async () => {
      // Not a hello at all
      const bad = openServerSession();
      assert(bad.accepted, "session reserved");
      bad.pair.client.readyState = OPEN;
      bad.pair.client.send(new Uint8Array([1, 2, 3]));
      await waitFor(
        () => bad.pair.server.sent.length === 1,
        1000,
        "reject reply",
      );
      let reply = handshakeReply(bad.pair);
      assertEqual(reply.status, net_framing.HANDSHAKE_REJECT, "rejected");
      assert(
        reply.reason.includes("Protocol mismatch"),
        "reason: " + reply.reason,
      );
      await waitFor(
        () => bad.pair.client.readyState === CLOSED,
        1000,
        "closed after reject",
      );

      // A hello from a build before revision 16, whose version byte was 3,
      // and one from a newer build
      for (
        const { byte, side } of [
          { byte: 3, side: "older" },
          { byte: ICARO_REVISION + 1, side: "newer" },
        ]
      ) {
        const old = openServerSession();
        old.pair.client.readyState = OPEN;
        const hello = net_framing.netBuildHello(
          crypto.getRandomValues(new Uint8Array(16)),
        );
        hello[5] = byte;
        old.pair.client.send(hello);
        await waitFor(
          () => old.pair.server.sent.length === 1,
          1000,
          "revision reply",
        );
        reply = handshakeReply(old.pair);
        assertEqual(reply.status, net_framing.HANDSHAKE_REJECT, "rejected");
        assertEqual(
          reply.version,
          ICARO_REVISION,
          "with the server's revision",
        );
        assert(
          reply.reason.includes(side + " than this server"),
          "reason: " + reply.reason,
        );
        await waitFor(
          () => old.pair.client.readyState === CLOSED,
          1000,
          "closed after the refusal",
        );
      }

      // Silence until the handshake timeout
      const silent = openServerSession();
      silent.pair.client.readyState = OPEN;
      await waitFor(
        () => silent.pair.client.readyState === CLOSED,
        2000,
        "handshake timeout",
      );
      assertEqual(silent.pair.server.sent.length, 0, "nothing sent");
    });

    assertEqual(
      server.WS_GetSessionStatsForTest().pending,
      0,
      "nothing pending",
    );
  } finally {
    await teardown();
  }
});

Deno.test("WS: per-IP session limit", async () => {
  const teardown = setupServer({
    maxclients: 4,
    sockets: 10,
    config: { maxSessionsPerIp: 2 },
  });
  try {
    await captureOutput(async () => {
      for (let i = 1; i <= 2; i++) {
        const pair = createFakeWebSocketPair();
        assertEqual(
          server.WS_AcceptSocketForTest(
            pair.server,
            "10.9.9.9:" + i,
            "10.9.9.9",
          ),
          true,
          "session " + i,
        );
        sendHello(pair);
        await waitFor(
          () => server.WS_GetSessionStatsForTest().handshaking === 0,
          2000,
          "handshake " + i,
        );
      }
      const c = createFakeWebSocketPair();
      assertEqual(
        server.WS_AcceptSocketForTest(c.server, "10.9.9.9:3", "10.9.9.9"),
        false,
        "third refused",
      );
    });
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: WS_HandleRequest counts a local proxy's players by the forwarded address", async () => {
  const teardown = setupServer({
    maxclients: 4,
    sockets: 10,
    config: { maxSessionsPerIp: 1 },
  });
  const request = () =>
    new Request("http://10.0.0.5:4500/?ip=203.0.113.9", {
      headers: { upgrade: "websocket", "cf-connecting-ip": "198.51.100.7" },
    });
  try {
    await captureOutput(async () => {
      // 198.51.100.7 already has its one session
      const a = createFakeWebSocketPair();
      assertEqual(
        server.WS_AcceptSocketForTest(
          a.server,
          "198.51.100.7:1",
          "198.51.100.7",
        ),
        true,
        "first session",
      );
      sendHello(a);
      await waitFor(
        () => server.WS_GetSessionStatsForTest().handshaking === 0,
        2000,
        "handshake",
      );

      // A non-loopback peer is the address, whatever it forwards, so the
      // limit passes and the (unserved) request fails to upgrade
      assertEqual(
        server.WS_HandleRequest(request(), serveInfo("10.0.0.2")).status,
        400,
        "a remote peer's own address",
      );

      assertEqual(
        server.WS_HandleRequest(request(), serveInfo("127.0.0.1")).status,
        503,
        "forwarded address hits its per-IP limit",
      );
    });
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: the server drops unreliable sends while the client is far behind on acks", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock, pair } = await connectClient();

    // Before the client has sent anything the gate is open
    assertEqual(
      server.WS_CanSendUnreliableMessage(serverSock),
      true,
      "open before the client is sequenced",
    );

    client.wsQSendMessage(sock, message([clc_nop]));
    await waitFor(
      () => connection(serverSock).pendingMessages.length === 1,
      1000,
      "client message",
    );
    drainServer(serverSock);
    assertEqual(serverSock.ackSequence, -1, "client has acknowledged nothing");

    const most = server.WS_MAX_UNACKED_PACKETS;
    for (let i = 0; i < most; i++) {
      server.WS_QSendMessage(serverSock, message([i]));
    }
    assertEqual(
      server.WS_CanSendUnreliableMessage(serverSock),
      true,
      "open with " + most + " unacked packets",
    );
    server.WS_QSendMessage(serverSock, message([most]));
    assertEqual(
      server.WS_CanSendUnreliableMessage(serverSock),
      false,
      "gate closed after " + (most + 1) + " unacked packets",
    );
    const before = serverSock.sendSequence;
    const written = pair.server.sent.length;
    assertEqual(
      server.WS_SendUnreliableMessage(serverSock, message([77])),
      1,
      "dropped quietly",
    );
    assertEqual(
      serverSock.sendSequence,
      before,
      "a dropped server send uses no sequence",
    );
    assertEqual(pair.server.sent.length, written, "nothing written");
    assertEqual(
      server.WS_CanSendMessage(serverSock),
      true,
      "reliable still allowed",
    );

    // The client catches up and acknowledges
    await waitFor(
      () => connection(sock).pendingMessages.length === most + 1,
      1000,
      "server messages",
    );
    drainClient(sock);
    client.wsSendUnreliableMessage(sock, message([1]));
    await waitFor(
      () => connection(serverSock).pendingMessages.length === 1,
      1000,
      "ack",
    );
    drainServer(serverSock);
    assertEqual(serverSock.ackSequence, most, "server sees the ack");
    assertEqual(
      server.WS_CanSendUnreliableMessage(serverSock),
      true,
      "gate open again",
    );

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: send buffer thresholds on both sides", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock, pair } = await connectClient();
    const serverSocket = pair.server;
    const clientSocket = pair.client;

    // Server: drop unreliable at 64 KB, refuse reliable at 1 MB, drop the client at 4 MB
    serverSocket.bufferedAmount = 64 * 1024;
    assertEqual(
      server.WS_CanSendUnreliableMessage(serverSock),
      false,
      "server unreliable gated",
    );
    const before = serverSock.sendSequence;
    server.WS_SendUnreliableMessage(serverSock, message([1]));
    assertEqual(
      serverSock.sendSequence,
      before,
      "server drop uses no sequence",
    );
    assertEqual(
      server.WS_CanSendMessage(serverSock),
      true,
      "server reliable allowed",
    );
    serverSocket.bufferedAmount = 1024 * 1024;
    assertEqual(
      server.WS_CanSendMessage(serverSock),
      false,
      "server reliable gated",
    );
    serverSocket.bufferedAmount = 4 * 1024 * 1024;
    const { result } = await captureOutput(() =>
      server.WS_QSendMessage(serverSock, message([1]))
    );
    assertEqual(result, -1, "stalled server socket fails");
    assertEqual(server.WS_QGetMessage(serverSock), -1, "and reads as dead");
    serverSocket.bufferedAmount = 0;

    // Client: drop unreliable at 16 KB (the sequence is still used up),
    // refuse reliable at 256 KB, give up at 1 MB
    clientSocket.bufferedAmount = 16 * 1024;
    const seq = sock.sendSequence;
    const sentBefore = clientSocket.sent.length;
    assertEqual(
      client.wsSendUnreliableMessage(sock, message([1])),
      1,
      "client drop",
    );
    assertEqual(sock.sendSequence, seq + 1, "client drop uses a sequence");
    assertEqual(clientSocket.sent.length, sentBefore, "nothing written");
    assertEqual(
      client.wsCanSendMessage(sock),
      true,
      "client reliable allowed",
    );
    clientSocket.bufferedAmount = 256 * 1024;
    assertEqual(client.wsCanSendMessage(sock), false, "client reliable gated");
    clientSocket.bufferedAmount = 1024 * 1024;
    const stalled = await captureOutput(() =>
      client.wsQSendMessage(sock, message([1]))
    );
    assertEqual(stalled.result, -1, "stalled client socket fails");
    assertEqual(client.wsQGetMessage(sock), -1, "client reads as dead");
    clientSocket.bufferedAmount = 0;

    client.wsClose(sock);
    server.WS_Close(serverSock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: a server close delivers the queued disconnect before the socket closes", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock, pair } = await connectClient();

    server.WS_QSendMessage(serverSock, message([svc_disconnect]));
    await captureOutput(() => server.WS_Close(serverSock));
    await waitFor(
      () => pair.client.readyState === CLOSED,
      1000,
      "client socket closed",
    );

    const results = drainClient(sock);
    assertEqual(results[0].ret, 1, "disconnect delivered");
    assertEqual(results[0].payload[0], svc_disconnect, "payload");
    assertEqual(results[1].ret, -1, "then the connection reads as closed");
    assert(pair.server.closeCalls.includes(1000), "server closed normally");

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: a client close lets the server see the disconnect, and a reconnect waits for it", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock, pair } = await connectClient();

    client.wsQSendMessage(sock, message([clc_disconnect]));
    client.wsClose(sock);
    assertEqual(sock.driverdata, null, "client socket detached at once");

    // The server reads the clc_disconnect, then drops the client
    await waitFor(
      () => connection(serverSock).pendingMessages.length === 1,
      1000,
      "clc_disconnect",
    );
    const results = drainServer(serverSock);
    assertEqual(results[0].payload[0], clc_disconnect, "payload");

    // A reconnect started now waits until the old socket has closed
    const pairs = useServerDriver();
    const pending = client.wsConnect("ws://127.0.0.1:4433");
    await delay(20);
    assertEqual(pairs.length, 0, "reconnect waits for the close");

    await captureOutput(() => server.WS_Close(serverSock));
    await waitFor(
      () => pair.client.readyState === CLOSED,
      1000,
      "old socket closed",
    );
    const reconnected = await pending;
    assertExists(reconnected, "reconnected");
    assertEqual(pairs.length, 1, "one new socket");

    svCheckForNewClients();
    client.wsClose(reconnected);
  } finally {
    await teardown();
  }
});

Deno.test("WS: a connect keeps its driver when another driver loop runs meanwhile", async () => {
  const teardown = setupServer();
  const saved = net.netDrivers[2];
  try {
    useServerDriver();
    net.netDrivers[2] = { ...net.netDrivers[1], initialized: false };
    netState.netNumDrivers = 3;

    const connecting = client.wsConnect("ws://127.0.0.1:4433");
    netMain.netCheckNewConnections(); // as slist, listen and SV_Frame loop
    const sock = await connecting;

    assertExists(sock, "connected");
    assertEqual(sock.driver, 1, "the index WS_Init was given");
    svCheckForNewClients();
    client.wsClose(sock);
  } finally {
    net.netDrivers[2] = saved;
    await teardown();
  }
});

Deno.test("WS: page hide closes without a clc_disconnect, so the server holds the place", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { serverSock, pair } = await connectClient();

    pageHandlers.pagehide?.();

    await waitFor(
      () => connection(serverSock).dead === true,
      1000,
      "the server sees the close",
    );
    // a reload is a lost transport, not a player who left on purpose
    const results = drainServer(serverSock);
    assertEqual(results[0].ret, -1, "closed, with no clc_disconnect");
    assertEqual(pair.client.readyState, CLOSED, "client socket closed");
  } finally {
    await teardown();
  }
});

Deno.test("WS: a message that comes in with the handshake reply is kept", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const first = gameMessage(
      net_framing.WS_CHANNEL_RELIABLE,
      0,
      -1,
      new Uint8Array([11]),
    );
    socketFactory = (url) => {
      const { pair } = openServerSession(url);
      // as Deno's WebSocket can: both messages with no await run in between
      pair.server.send = (reply) => {
        assertInstanceOf(reply, Uint8Array);
        setTimeout(() => {
          for (const data of [reply, first]) {
            const copy = new Uint8Array(data).buffer;
            pair.client.onmessage?.({ data: copy });
          }
        }, 1);
      };
      pair.client.open();
      return pair.client;
    };

    const { result: sock } = await captureOutput(() =>
      client.wsConnect("ws://127.0.0.1:4433")
    );
    assertExists(sock, "connected");
    const results = drainClient(sock);
    assertEqual(results[0].ret, 1, "the server's first reliable message");
    assertEqual(results[0].payload[0], 11, "its payload");

    client.wsClose(sock);
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: protocol errors from the server disconnect the client", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, pair } = await connectClient();

    pair.server.send(new Uint8Array([5, 0x71, 0, 0, 0, 0, 0, 0, 0, 0]));
    await waitFor(
      () => connection(sock).connected === false,
      1000,
      "protocol error",
    );
    const { result } = await captureOutput(() => client.wsQGetMessage(sock));
    assertEqual(result, -1, "unknown channel is fatal");

    client.wsClose(sock);
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: room list over the lobby socket", async () => {
  const requests: { url: string; bytes: Uint8Array }[] = [];
  const room = {
    id: "R1",
    name: "x",
    map: "e1m1",
    playerCount: 1,
    maxPlayers: 4,
  };
  let answer: unknown = [room]; // an older lobby's bare array
  socketFactory = (url) => {
    const pair = createFakeWebSocketPair(url);
    pair.server.onmessage = (event) => {
      assertInstanceOf(event.data, ArrayBuffer);
      requests.push({ url, bytes: new Uint8Array(event.data) });
      const body = new TextEncoder().encode(JSON.stringify(answer));
      const reply = new Uint8Array(3 + body.length);
      reply[0] = 0x81;
      reply[1] = body.length & 0xff;
      reply[2] = body.length >> 8;
      reply.set(body, 3);
      pair.server.send(reply);
    };
    pair.client.open();
    return pair.client;
  };

  const query = () =>
    captureOutput(() => client.wsQueryRooms("wss://quake.example/mp"));
  const { result: old } = await query();
  const [request] = requests;
  assertEqual(request.url, "wss://quake.example/mp/lobby", "lobby URL");
  assertEqual(request.bytes[0], 0x01, "LOBBY_LIST");
  assertEqual(
    JSON.parse(new TextDecoder().decode(request.bytes.subarray(3))).info,
    true,
    "asks whether the lobby has a list",
  );
  assertExists(old, "the old lobby's answer");
  assertEqual(old.publicRooms, true, "an array is a list");
  assertEquals(old.rooms, [room], "its rooms");

  answer = { publicRooms: false, rooms: [] };
  const { result: none } = await query();
  assertExists(none, "the answer with no list");
  assertEqual(none.publicRooms, false, "no list");
  assertEqual(none.rooms.length, 0, "no rooms");
});

Deno.test("WS: a lobby's error text is printed as printable text on one line", async () => {
  socketFactory = (url) => {
    const pair = createFakeWebSocketPair(url);
    pair.server.onmessage = () => {
      const body = new TextEncoder().encode(
        "bad\n\x02SERVER: type quit now\nXXXX",
      );
      const reply = new Uint8Array(3 + body.length);
      reply[0] = 0x82; // LOBBY_ERROR
      reply[1] = body.length & 0xff;
      reply[2] = body.length >> 8;
      reply.set(body, 3);
      pair.server.send(reply);
    };
    pair.client.open();
    return pair.client;
  };
  const { result: error, output } = await captureOutput(() =>
    client.wsQueryRooms("wss://quake.example/mp")
      .then(() => null, (e: Error) => e)
  );
  assertEqual(error !== null, true, "the query still fails");
  assertEqual(
    output,
    "WS_QueryRooms error: bad??SERVER: type quit now?XXXX",
    "the printed error",
  );
});

Deno.test("WS: a lobby that never answers a LIST fails as a timeout", async () => {
  client.wsSetTimeouts({ lobbyMs: 100 });
  try {
    socketFactory = (url) => {
      const pair = createFakeWebSocketPair(url);
      pair.client.open(); // opens, then never replies
      return pair.client;
    };
    const { result: error } = await captureOutput(() =>
      client.wsQueryRooms("wss://quake.example/mp")
        .then(() => null, (e: Error) => e)
    );
    assertEqual(error?.message, "Lobby request timed out", "the list's error");
  } finally {
    client.wsSetTimeouts({ lobbyMs: 10000 });
  }
});

Deno.test("WS: a connect past its deadline closes its socket and returns to the Join menu", async () => {
  client.wsSetTimeouts({ connectMs: 150 });
  try {
    for (const quiet of [false, true]) {
      const pairs: FakePair[] = [];
      socketFactory = (url) => {
        const pair = createFakeWebSocketPair(url);
        pairs.push(pair);
        return pair.client; // never opens
      };

      const watch = watchConnectFailure(quiet);
      try {
        const { result } = await captureOutput(() =>
          client.wsConnect("ws://127.0.0.1:4433")
        );
        assertEqual(result, null, "connect result");
      } finally {
        watch.restore();
      }

      assert(pairs[0].client.closeCalls.length > 0, "socket closed");
      assertEqual(
        watch.calls.join(),
        quiet ?
          "" :
          "url,key_menu,error: Connection timed out - server may be offline",
        "quiet " + quiet,
      );
    }
  } finally {
    client.wsSetTimeouts({ connectMs: 2000 });
  }
});

Deno.test("WS: a socket that fails returns to the main menu unless the connect is quiet", async () => {
  for (const quiet of [false, true]) {
    socketFactory = (url) => {
      const pair = createFakeWebSocketPair(url);
      queueMicrotask(() => pair.client.onerror?.({ type: "error" }));
      return pair.client;
    };

    const watch = watchConnectFailure(quiet);
    try {
      const { result } = await captureOutput(() =>
        client.wsConnect("ws://127.0.0.1:4433")
      );
      assertEqual(result, null, "connect result");
    } finally {
      watch.restore();
    }

    assertEqual(
      watch.calls.join(),
      quiet ? "" : "url,main menu,key_menu",
      "quiet " + quiet,
    );
  }
});

Deno.test("WS: a server from before revision 16 refuses the hello, and the client says the server is older", async () => {
  // its reply to our hello, as its code builds it: "ICARO", its version byte
  // (3), the refusal status and its own words
  const text = "Protocol version " + ICARO_REVISION +
    " not supported (server uses 3)";
  const old = new Uint8Array([
    0x49,
    0x43,
    0x41,
    0x52,
    0x4f,
    3,
    net_framing.HANDSHAKE_REJECT,
    ...new TextEncoder().encode(text),
  ]);
  const pairs: FakePair[] = [];
  socketFactory = (url) => {
    const pair = createFakeWebSocketPair(url);
    pairs.push(pair);
    pair.client.open();
    pair.server.send(old);
    return pair.client;
  };
  const watch = watchConnectFailure(false);
  try {
    const { result } = await captureOutput(() =>
      client.wsConnect("ws://127.0.0.1:4433")
    );
    assertEqual(result, null, "connect result");
  } finally {
    watch.restore();
  }
  assertEqual(
    net_framing.netParseHello(sentBytes(pairs[0].client, 0)),
    ICARO_REVISION,
    "it was sent our revision",
  );
  assert(
    watch.calls.some((call) => call.includes("The server is older")),
    "told which side is older: " + watch.calls.join(),
  );
});

Deno.test("WS: URL helpers", () => {
  assertEqual(
    client.wsToWebSocketURL("https://a.example/mp"),
    "wss://a.example/mp",
    "https",
  );
  assertEqual(
    client.wsToWebSocketURL("http://a.example:8080"),
    "ws://a.example:8080",
    "http",
  );
  assertEqual(
    client.wsToWebSocketURL("a.example:4433"),
    "wss://a.example:4433",
    "bare host",
  );
  assertEqual(
    client.wsToWebSocketURL("ws://127.0.0.1:4433"),
    "ws://127.0.0.1:4433",
    "ws kept",
  );
  assertEqual(
    client.wsLobbyURL("wss://a.example/mp"),
    "wss://a.example/mp/lobby",
    "lobby under a path",
  );

  // What reaches `connect "..."` is a room code and nothing else
  const lobby = "wss://a.example/mp";
  assertEqual(netLobbyJoinURL(lobby, "ABCD2345"), "rtc:ABCD2345", "room code");
  assertEqual(netLobbyJoinURL(null, "ABCD2345"), null, "no lobby");
  for (const bad of ["ABC123", '";bind w quit;"', 'ABCD2345";quit;"']) {
    assertEqual(netLobbyJoinURL(lobby, bad), null, bad);
  }

  const page = {
    hostname: "localhost",
    host: "localhost:8000",
    protocol: "http:",
    search: "",
  };
  using _location = stubGlobal("location", page);
  assertEqual(
    client.wsDefaultServer(),
    "ws://127.0.0.1:4433",
    "local page uses the local lobby",
  );
  Object.assign(page, {
    hostname: "quake.example",
    host: "quake.example",
    protocol: "https:",
    search: "",
  });
  assertEqual(
    client.wsDefaultServer(),
    "wss://quake.example/mp",
    "hosted page uses /mp on the same host",
  );
  assertEqual(
    netLobbyServer(),
    "wss://quake.example/mp",
    "lobby server default",
  );
  Object.assign(page, {
    hostname: "quake.example",
    host: "quake.example",
    protocol: "https:",
    search: "?server=wss://other.example/mp",
  });
  assertEqual(
    netUnconfirmedLobby(),
    "wss://other.example/mp",
    "another lobby is asked about",
  );
  assertEqual(netLobbyServer(), null, "and refused until a yes");
  assertEqual(netRtcLobbyURL(), null, "for browser rooms too");
  netAcceptLobby("wss://other.example/mp");
  assertEqual(netUnconfirmedLobby(), null, "asked once");
  assertEqual(
    netLobbyServer(),
    "wss://other.example/mp",
    "?server= wins",
  );
  page.search = "?server=wss://third.example/mp";
  assertEqual(
    netLobbyServer(),
    null,
    "a yes covers only the lobby that was asked about",
  );
  for (
    const server of ["wss://quake.example/mp", "wss://QUAKE.example:443/mp"]
  ) {
    page.search = "?server=" + server;
    assertEqual(netUnconfirmedLobby(), null, server);
    assertEqual(netLobbyServer(), "wss://quake.example/mp", server);
  }
  Object.assign(page, {
    hostname: "quake.example",
    host: "quake.example",
    protocol: "https:",
    search: "?server=wss://a.example/mp%22;bind%20w%20quit;%22",
  });
  assertEqual(
    netLobbyServer(),
    null,
    "crafted ?server= is refused, not replaced by the default",
  );
});

Deno.test("NET: a page's own lobby is its default, and isn't asked about", () => {
  // as the build writes it: without the /lobby the socket adds
  let lobby: string | null = "wss://swarm.example/mp";
  const host = "game.example";
  const page = { hostname: host, host, protocol: "https:", search: "" };
  using _location = stubGlobal("location", page);
  using _document = stubGlobal("document", {
    querySelector: (selector: string) =>
      selector === 'meta[name="icaro-lobby"]' && lobby !== null ?
        { getAttribute: () => lobby } :
        null,
  });

  assertEqual(client.wsDefaultServer(), "wss://swarm.example/mp");
  const own = netLobbyServer();
  assertExists(own, "a lobby server");
  assertEqual(own, "wss://swarm.example/mp");
  assertEqual(
    client.wsLobbyURL(own),
    "wss://swarm.example/mp/lobby",
  );
  assertEqual(netUnconfirmedLobby(), null, "the site chose it");
  // a link naming another is still asked about, this site's own /mp too
  page.search = "?server=wss://game.example/mp";
  assertEqual(netUnconfirmedLobby(), "wss://game.example/mp");
  assertEqual(netLobbyServer(), null, "not before a yes");
  page.search = "";
  // never ws:, which the build refuses
  for (const other of ["ws://swarm.example/mp", "https://swarm.example/mp"]) {
    lobby = other;
    assertEqual(client.wsDefaultServer(), "wss://game.example/mp", other);
  }
  lobby = null;
  assertEqual(client.wsDefaultServer(), "wss://game.example/mp");
});

Deno.test("NET: page locality and default lobbies", () => {
  const location = { hostname: "", host: "", protocol: "", search: "" };
  using _location = stubGlobal("location", location);
  const page = (hostname: string, search = "", protocol = "https:") => {
    Object.assign(location, { hostname, host: hostname, protocol, search });
  };

  for (
    const host of ["localhost", "LOCALHOST", "127.0.0.1", "::1", "[::1]", ""]
  ) {
    page(host);
    assertEqual(client.wsDefaultServer(), "ws://127.0.0.1:4433", host);
  }

  for (const host of ["quake.example", "192.168.1.5", "localhost.example"]) {
    page(host);
    assertEqual(client.wsDefaultServer(), "wss://" + host + "/mp", host);
  }

  // The public page's default lobby is /mp on its own host
  page("quake.example");
  assertEqual(
    netLobbyServer(),
    "wss://quake.example/mp",
    "public https page lobby",
  );
  page("quake.example", "", "http:");
  assertEqual(
    netLobbyServer(),
    "ws://quake.example/mp",
    "public http page lobby",
  );
  page("quake.example", "?server=");
  assertEqual(
    netLobbyServer(),
    "wss://quake.example/mp",
    "empty ?server= uses the default",
  );
  page("quake.example", "?server=https://mp.example:4433");
  assertEqual(netLobbyServer(), null, "a lobby is ws:// or wss://");
});

Deno.test("WS: WS_Init fails without WebSocket", async () => {
  const webSocket = stubGlobal("WebSocket", undefined);
  try {
    const original = console.log;
    console.log = () => {};
    try {
      assertEqual(client.wsInit(1), false, "no WebSocket");
    } finally {
      console.log = original;
    }
  } finally {
    webSocket[Symbol.dispose]();
    await captureOutput(() => client.wsInit(1));
  }
});

// A message of n bytes whose every byte depends on its offset
function patternMessage(n: number) {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 7 + (i >> 8)) & 0xff;
  return { data: bytes, cursize: n };
}

function assertPattern(result: Received, n: number, what: string) {
  assertEqual(result.ret, 1, what + " is reliable");
  assertEqual(result.payload.length, n, what + " size");
  const expected = patternMessage(n).data;
  for (let i = 0; i < n; i++) {
    if (result.payload[i] !== expected[i]) {
      throw new Error(what + ": byte " + i + " differs");
    }
  }
}

Deno.test("WS: a NET_MAXMESSAGE (64000-byte) reliable message crosses both ways; a bigger one is refused", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock } = await connectClient();
    const size = net_framing.NET_MAXMESSAGE;
    assertEqual(size, 64000, "NET_MAXMESSAGE");

    assertEqual(
      server.WS_QSendMessage(serverSock, patternMessage(size)),
      1,
      "server sends",
    );
    await waitFor(
      () => connection(sock).pendingMessages.length > 0,
      1000,
      "server message",
    );
    assertPattern(drainClient(sock)[0], size, "server -> client");

    assertEqual(
      client.wsQSendMessage(sock, patternMessage(size)),
      1,
      "client sends",
    );
    await waitFor(
      () => connection(serverSock).pendingMessages.length > 0,
      1000,
      "client message",
    );
    assertPattern(drainServer(serverSock)[0], size, "client -> server");

    const { result } = await captureOutput(() =>
      server.WS_QSendMessage(serverSock, patternMessage(size + 1))
    );
    assertEqual(result, -1, "server refuses NET_MAXMESSAGE + 1");

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: the room server's log says why each join was refused or dropped", async () => {
  const teardown = setupServer({
    maxclients: 1,
    sockets: 10,
    config: {
      maxSessionsPerIp: 1,
      maxHandshakingSessions: 2,
      handshakeTimeoutMs: 10000,
    },
  });
  const hello = net_framing.netBuildHello(
    crypto.getRandomValues(new Uint8Array(16)),
  );
  // Opens a session from ip, sends it data (if any) and waits for it to close
  const refused = async (ip: string, data: Uint8Array | null = null) => {
    const pair = createFakeWebSocketPair();
    pair.client.readyState = OPEN;
    server.WS_AcceptSocketForTest(pair.server, ip + ":1", ip);
    if (data !== null) pair.client.send(data);
    await waitFor(() => pair.client.readyState === CLOSED, 2000, "close");
  };
  const open = (ip: string) => {
    const pair = createFakeWebSocketPair();
    pair.client.readyState = OPEN;
    server.WS_AcceptSocketForTest(pair.server, ip + ":1", ip);
    return pair;
  };
  const lines = async (fn: () => unknown, expected: string[]) =>
    assertEqual(
      (await captureJoinLog(fn)).join("|"),
      expected.join("|"),
      "log",
    );
  const request = (headers: Record<string, string>) =>
    server.WS_HandleRequest(
      new Request("http://10.2.0.1:4500/", { headers }),
      serveInfo("10.2.0.1"),
    );

  try {
    await lines(() => refused("10.2.0.2", new Uint8Array([1, 2, 3])), [
      "Join refused: 10.2.0.2:1: the first message isn't a handshake",
    ]);
    const old = hello.slice();
    old[5] = 1;
    await lines(() => refused("10.2.0.3", old), [
      "Join refused: 10.2.0.3:1: wrong revision (client 1, server " +
      ICARO_REVISION + ")",
    ]);
    // The timeouts are short only for the steps that wait for them
    server.WS_SetConfig({ handshakeTimeoutMs: 30 });
    await lines(() => refused("10.2.0.4"), [
      "Join refused: 10.2.0.4:1: no handshake before the timeout",
    ]);
    server.WS_SetConfig({ handshakeTimeoutMs: 10000 });
    await lines(async () => {
      open("10.2.0.5").client.close();
      await waitFor(
        () => server.WS_GetSessionStatsForTest().live === 0,
        2000,
        "session gone",
      );
    }, ["Join dropped: 10.2.0.5:1: closed before the handshake"]);

    // The limits: no address, which nothing else in the log would show
    await lines(async () => {
      const player = open("10.2.0.6");
      sendHello(player);
      await waitFor(
        () => server.WS_GetSessionStatsForTest().handshaking === 0,
        2000,
        "handshake",
      );
      open("10.2.0.6");
      player.client.close();
      await waitFor(
        () => server.WS_GetSessionStatsForTest().live === 0,
        2000,
        "session gone",
      );
      while (server.WS_CheckNewConnections() !== null) { /* drain */ }
    }, [
      "Join refused: too many connections from one address (1 open)",
      "Join dropped: 10.2.0.6:1: closed before the server took the connection",
    ]);
    await lines(async () => {
      open("10.2.0.7");
      const second = open("10.2.0.7"); // its address's one handshake
      const third = open("10.2.0.8");
      const fourth = open("10.2.0.11"); // all of the two
      for (const pair of [second, third, fourth]) pair.client.close();
      await waitFor(
        () => server.WS_GetSessionStatsForTest().live === 0,
        2000,
        "sessions gone",
      );
    }, [
      "Join dropped: 10.2.0.7:1: made room for a newer connection",
      "Join dropped: 10.2.0.7:1: made room for a newer connection",
      "Join dropped: 10.2.0.8:1: closed before the handshake",
      "Join dropped: 10.2.0.11:1: closed before the handshake",
    ]);

    // A handshake the server loop never takes, and one that leaves first
    server.WS_SetConfig({ pendingAcceptTimeoutMs: 30 });
    await lines(() => refused("10.2.0.9", hello), [
      "Join dropped: 10.2.0.9:1: the server never took the connection",
    ]);
    server.WS_SetConfig({ pendingAcceptTimeoutMs: 30000 });
    await lines(async () => {
      const pair = open("10.2.0.10");
      pair.client.send(hello);
      await waitFor(() => pair.server.sent.length === 1, 1000, "accepted");
      pair.client.close();
      await waitFor(
        () => server.WS_GetSessionStatsForTest().live === 0,
        2000,
        "session gone",
      );
    }, [
      "Join dropped: 10.2.0.10:1: closed before the server took the connection",
    ]);

    await lines(async () => {
      const pair = open("10.2.0.11");
      pair.client.send(hello);
      await waitFor(() => pair.server.sent.length === 1, 1000, "accepted");
      const [sock] = svCheckForNewClients();
      await refused("10.2.0.12", hello);

      // The engine's line for a player lost while signing on takes this
      pair.client.send("text");
      await waitFor(() => server.WS_QGetMessage(sock) === -1, 1000, "dead");
      assertEqual(sock.lostReason, "malformed message", "lost reason");
      server.WS_Close(sock);
    }, ["Join refused: 10.2.0.12:1: server is full"]);

    const http = await captureJoinLog(() => {
      assertEqual(request({}).status, 426, "not a WebSocket");
      assertEqual(request({ upgrade: "websocket" }).status, 400, "no upgrade");
    });
    assertEqual(http.length, 2, "a line each");
    assertEqual(http[0], "Join refused: not a WebSocket request", "plain");
    assert(
      http[1].startsWith("Join refused: WebSocket upgrade failed ("),
      "upgrade: " + http[1],
    );
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("isDead: each WebSocket driver says when its own connection is gone", () => {
  const sock = (driverdata: unknown) =>
    Object.assign(new net.NetSocket(), { driverdata });
  assertEqual(client.wsIsDead(sock(null)), true, "client: closed");
  assertEqual(client.wsIsDead(sock({ connected: true, error: null })), false);
  assertEqual(client.wsIsDead(sock({ connected: false, error: null })), true);
  assertEqual(
    client.wsIsDead(sock({ connected: true, error: new Error() })),
    true,
  );
  assertEqual(server.WS_IsDead(sock(null)), true, "server: closed");
  assertEqual(server.WS_IsDead(sock({ connected: true })), false);
  assertEqual(server.WS_IsDead(sock({ connected: false })), true);
  assertEqual(server.WS_IsDead(sock({ connected: true, dead: true })), true);
});

Deno.test("WS: silent connections are dropped for newer ones, players are not", async () => {
  const teardown = setupServer({
    maxclients: 4,
    sockets: 10,
    config: { handshakeTimeoutMs: 10000 },
  });
  try {
    await captureOutput(async () => {
      const { sock, serverSock } = await connectClient();
      const silent: FakePair[] = [];
      const open = (ip: string) => {
        const pair = createFakeWebSocketPair();
        silent.push(pair);
        return server.WS_AcceptSocketForTest(pair.server, ip + ":1", ip);
      };
      for (let i = 0; i < 16; i++) open("10.3.0." + i);
      // one that the upgrade hasn't finished opening when it is dropped
      silent[1].server.readyState = 0;
      assertEqual(open("198.51.100.7"), true, "newcomer");
      assertEqual(open("198.51.100.8"), true, "second newcomer");
      for (let i = 0; i < 100; i++) open("10.4.0." + i);
      const stats = server.WS_GetSessionStatsForTest();
      assertEqual(stats.handshaking, 16, "handshaking");
      assertEqual(stats.live, 17, "the player and 16 handshakes");
      assertEqual(stats.sessionsByIp, 17, "sessions");

      silent[1].server.open();
      await waitFor(
        () => silent[1].server.readyState === CLOSED,
        2000,
        "closed once open",
      );
      await waitFor(
        () => silent[0].server.readyState === CLOSED,
        2000,
        "the oldest closed",
      );
      assertEqual(server.WS_QGetMessage(serverSock), 0, "the player stays");
      client.wsClose(sock);
    });
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: a socket counts against its address until it has closed", async () => {
  const teardown = setupServer({ config: { maxSessionsPerIp: 1 } });
  const sockets = () => sessionStats().sockets;
  try {
    await captureOutput(async () => {
      // peers that never answer close()
      const pairs: { pair: FakePair; close: () => void }[] = [];
      const open = () => {
        const pair = createFakeWebSocketPair();
        const close = pair.server.close.bind(pair.server);
        pair.server.close = () => {
          pair.server.readyState = 2;
        };
        pairs.push({ pair, close });
        return server.WS_AcceptSocketForTest(
          pair.server,
          "203.0.113.5:" + pairs.length,
          "203.0.113.5",
        );
      };
      // each one drops the one before it
      for (let i = 0; i < 4; i++) assertEqual(open(), true, "open " + i);
      await waitFor(
        () => server.WS_GetSessionStatsForTest().live === 0,
        2000,
        "all dropped",
      );
      assertEqual(sockets(), 4, "still open");
      assertEqual(open(), false, "refused");

      // their TCP connections end
      for (const { pair, close } of pairs) {
        pair.server.readyState = OPEN;
        close();
      }
      await waitFor(() => sockets() === 0, 2000, "closed");
    });
  } finally {
    await captureOutput(() => teardown());
  }
});
