// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../../support/assert.ts";
import { freeSocketCount } from "../../../support/net_sockets.ts";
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
  netSetTurnstileTokenSource,
  netCreateRoom,
  netLobbyJoinURL,
  netRoomURL,
  netLobbyServer,
  netUnconfirmedLobby,
  netRtcLobbyURL,
  netAcceptLobby,
  netChooseHostInBrowser,
  netChooseWebSocket,
} = await import("../../../../src/net/rooms.ts");
const net_qsocket = await import("../../../../src/net/socket_pool.ts");
const { watchConnectFailure } = await import("../../../support/net_failure.ts");
const { netRegisterBrowserTransports } = await import(
  "../../../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const net = await import("../../../../src/net/socket.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const { svReadClientMessage } = await import(
  "../../../../src/server/player.ts"
);
const { hostState } = await import("../../../../src/host/host_state.ts");
const keyCodes = await import("../../../../src/platform/key_codes.ts");
// keys.ts registers the input port, which sets the key destination
await import("../../../../src/console/keys/keys.ts");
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
const pageHandlers = {};
globalThis.window = {
  addEventListener(type, handler) {
    pageHandlers[type] = handler;
  },
};

// new WebSocket( url ) returns whatever the current test's factory makes.
let socketFactory = null;
globalThis.WebSocket = function (url) {
  return socketFactory(url);
};

assertEqual(client.wsInit(1), true, "WS_Init");
delete globalThis.window;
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
  trustQueryIp: false,
  trustAnyPeer: false,
};

function setupServer({ maxclients = 2, sockets = 8, config = {} } = {}) {
  const restore = setupNetServer({
    checkNewConnections: server.WS_CheckNewConnections,
    maxclients,
    sockets,
  });
  server.WS_SetSocketAllocator((pending) =>
    net_qsocket.netNewQSocket(1, pending)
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
        const stats = server.WS_GetSessionStatsForTest();
        return stats.handshaking === 0 && stats.live === 0 &&
          stats.pending === 0 && stats.sessionsByIp === 0;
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
  const pairs = [];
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
  assert(sock != null, "client connected");
  const [serverSock] = svCheckForNewClients();
  assert(serverSock != null, "server accepted the client");
  return { sock, serverSock, pair: pairs[0] };
}

function drainServer(sock) {
  const results = [];
  while (true) {
    const ret = server.WS_QGetMessage(sock);
    if (ret <= 0) {
      results.push(ret);
      return results;
    }

    results.push({
      ret,
      payload: netMessage.data.slice(0, netMessage.cursize),
    });
  }
}

function drainClient(sock) {
  const results = [];
  while (true) {
    const ret = client.wsQGetMessage(sock);
    if (ret <= 0) {
      results.push(ret);
      return results;
    }

    results.push({
      ret,
      payload: netMessage.data.slice(0, netMessage.cursize),
    });
  }
}

// Messages the server wrote after the handshake reply
function serverGameMessages(pair) {
  return pair.server.sent.slice(1);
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

    // Wire format: the hello is the WebTransport hello without its length
    assertEqual(
      pair.client.sent[0].length,
      net_framing.wtBuildHelloFrame().length - 2,
      "hello size",
    );
    assertEqual(
      net_framing.wtParseHello(pair.client.sent[0]),
      net_framing.WT_PROTOCOL_VERSION,
      "hello version",
    );

    // Server -> client, reliable then unreliable
    server.WS_QSendMessage(serverSock, message([svc_disconnect - 1, 7]));
    server.WS_SendUnreliableMessage(serverSock, message([42]));
    await waitFor(
      () => sock.driverdata.pendingMessages.length === 2,
      1000,
      "server messages",
    );
    let results = drainClient(sock);
    assertEqual(results[0].ret, 1, "reliable first");
    assertEqual(results[0].payload[1], 7, "reliable payload");
    assertEqual(results[1].ret, 2, "then unreliable");
    assertEqual(results[1].payload[0], 42, "unreliable payload");
    assertEqual(results[2], 0, "then idle");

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
    assertEqual(sent[0][1], net_framing.WT_PACKET_MAGIC, "magic");
    assertEqual(messageSequence(sent[0]), 0, "first sequence");
    assertEqual(messageSequence(sent[1]), 1, "second sequence");

    // Client -> server: acknowledges the newest sequence on either channel
    client.wsQSendMessage(sock, message([clc_nop]));
    client.wsSendUnreliableMessage(sock, message([9, 9]));
    await waitFor(
      () => serverSock.driverdata.pendingMessages.length === 2,
      1000,
      "client messages",
    );
    assertEqual(messageAck(pair.client.sent[1]), 1, "client acks sequence 1");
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
      () => sock.driverdata.pendingMessages.length === 5,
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
      () => sock.driverdata.pendingMessages.length === 1,
      1000,
      "stale message queued",
    );
    assertEqual(client.wsQGetMessage(sock), 0, "stale unreliable dropped");

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

// One clc_move as clSendMove writes it (revision 9): the ping time and one
// move of no length, look angles, movement, view time or turns of the view
function move(sequence, buttons, impulse) {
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
  ]);
}

Deno.test("WS: a server reads every queued move, so an impulse survives", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  const savedClient = hostState.hostClient;
  try {
    const { sock, serverSock } = await connectClient();
    const edict = { v: { v_angle: new Float32Array(3) } };
    hostState.hostClient = {
      active: true,
      netconnection: serverSock,
      edict,
      cmd: { forwardmove: 0, sidemove: 0, upmove: 0 },
      pingTimes: new Float32Array(16),
      numPings: 0,
      spawned: false, // read, not run
      moveSequence: -1,
      lastcmd: null,
    };
    // netGetMessage reads through the socket's driver
    net.netDrivers[serverSock.driver].qGetMessage = server.WS_QGetMessage;

    client.wsSendUnreliableMessage(sock, move(1, 2, 7));
    client.wsSendUnreliableMessage(sock, move(2, 0, 0));
    await waitFor(
      () => serverSock.driverdata.pendingMessages.length === 2,
      1000,
      "both moves queued",
    );
    assert(svReadClientMessage(hostState.hostClient), "client kept");

    assertEqual(edict.v.impulse, 7, "impulse");
    assertEqual(hostState.hostClient.moveSequence, 2, "newest move");
    assertEqual(serverSock.driverdata.pendingMessages.length, 0, "all read");

    client.wsClose(sock);
  } finally {
    hostState.hostClient = savedClient;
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
      let reply = net_framing.wtParseHandshakeReply(bad.pair.server.sent[0]);
      assertEqual(reply.status, net_framing.WT_HANDSHAKE_REJECT, "rejected");
      assert(
        reply.reason.includes("Protocol mismatch"),
        "reason: " + reply.reason,
      );
      await waitFor(
        () => bad.pair.client.readyState === CLOSED,
        1000,
        "closed after reject",
      );

      // A hello with another version
      const old = openServerSession();
      old.pair.client.readyState = OPEN;
      const hello = net_framing.wtBuildHelloFrame().slice(2);
      hello[hello.length - 1] = net_framing.WT_PROTOCOL_VERSION + 1;
      old.pair.client.send(hello);
      await waitFor(
        () => old.pair.server.sent.length === 1,
        1000,
        "version reply",
      );
      reply = net_framing.wtParseHandshakeReply(old.pair.server.sent[0]);
      assertEqual(reply.status, net_framing.WT_HANDSHAKE_REJECT, "rejected");
      assert(reply.reason.includes("not supported"), "reason: " + reply.reason);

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
    await captureOutput(() => {
      const a = createFakeWebSocketPair();
      const b = createFakeWebSocketPair();
      const c = createFakeWebSocketPair();
      assertEqual(
        server.WS_AcceptSocketForTest(a.server, "10.9.9.9:1", "10.9.9.9"),
        true,
        "first",
      );
      assertEqual(
        server.WS_AcceptSocketForTest(b.server, "10.9.9.9:2", "10.9.9.9"),
        true,
        "second",
      );
      assertEqual(
        server.WS_AcceptSocketForTest(c.server, "10.9.9.9:3", "10.9.9.9"),
        false,
        "third refused",
      );
      assertEqual(
        server.WS_GetSessionStatsForTest().handshaking,
        2,
        "two handshaking",
      );
    });
  } finally {
    await captureOutput(() => teardown());
  }
});

Deno.test("WS: WS_HandleRequest counts a -trustproxy room's players by the forwarded address", async () => {
  const teardown = setupServer({
    maxclients: 4,
    sockets: 10,
    config: { maxSessionsPerIp: 1 },
  });
  const request = () =>
    new Request("http://10.0.0.5:4500/?ip=203.0.113.9", {
      headers: { upgrade: "websocket", "cf-connecting-ip": "198.51.100.7" },
    });
  const info = {
    remoteAddr: { hostname: "10.0.0.2", port: 5000, transport: "tcp" },
  };
  try {
    await captureOutput(() => {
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

      // Default: the non-loopback peer is the address, so the limit
      // passes and the (unserved) request fails to upgrade
      assertEqual(
        server.WS_HandleRequest(request(), info).status,
        400,
        "peer address by default",
      );

      server.WS_SetConfig({ trustQueryIp: true, trustAnyPeer: true });
      assertEqual(
        server.WS_HandleRequest(request(), info).status,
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
      () => serverSock.driverdata.pendingMessages.length === 1,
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
      () => sock.driverdata.pendingMessages.length === most + 1,
      1000,
      "server messages",
    );
    drainClient(sock);
    client.wsSendUnreliableMessage(sock, message([1]));
    await waitFor(
      () => serverSock.driverdata.pendingMessages.length === 1,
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
    assertEqual(results[1], -1, "then the connection reads as closed");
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
      () => serverSock.driverdata.pendingMessages.length === 1,
      1000,
      "clc_disconnect",
    );
    const results = drainServer(serverSock);
    assertEqual(results[0].payload[0], clc_disconnect, "payload");

    // A reconnect started now waits until the old socket has closed
    let reconnected = null;
    const pairs = useServerDriver();
    const pending = client.wsConnect("ws://127.0.0.1:4433").then((s) => {
      reconnected = s;
    });
    await delay(20);
    assertEqual(pairs.length, 0, "reconnect waits for the close");

    await captureOutput(() => server.WS_Close(serverSock));
    await waitFor(
      () => pair.client.readyState === CLOSED,
      1000,
      "old socket closed",
    );
    await pending;
    assert(reconnected !== null, "reconnected");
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
    net.netDrivers[2] = { initialized: false };
    netState.netNumDrivers = 3;

    const connecting = client.wsConnect("ws://127.0.0.1:4433");
    netMain.netCheckNewConnections(); // as slist, listen and SV_Frame loop
    const sock = await connecting;

    assertEqual(sock.driver, 1, "the index WS_Init was given");
    svCheckForNewClients();
    client.wsClose(sock);
  } finally {
    net.netDrivers[2] = saved;
    await teardown();
  }
});

Deno.test("WS: page hide sends clc_disconnect and closes", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { serverSock, pair } = await connectClient();

    pageHandlers.pagehide();

    await waitFor(
      () => serverSock.driverdata.pendingMessages.length === 1,
      1000,
      "clc_disconnect",
    );
    const results = drainServer(serverSock);
    assertEqual(results[0].ret, 1, "reliable");
    assertEqual(results[0].payload[0], clc_disconnect, "payload");
    assertEqual(results[1], -1, "then closed");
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
      pair.server.send = (reply) =>
        setTimeout(() => {
          for (const data of [reply, first]) {
            const copy = new Uint8Array(data).buffer;
            if (pair.client.onmessage !== null) {
              pair.client.onmessage({ data: copy });
            }
          }
        }, 1);
      pair.client.open();
      return pair.client;
    };

    const { result: sock } = await captureOutput(() =>
      client.wsConnect("ws://127.0.0.1:4433")
    );
    assert(sock !== null, "connected");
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
      () => sock.driverdata.connected === false,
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

Deno.test("WS: a room address joins through the lobby, then connects to /room/<id>", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const urls = [];
    let joinRequest = null;
    const pairs = [];
    socketFactory = (url) => {
      urls.push(url);
      if (url.endsWith("/lobby")) {
        // A lobby that answers one JOIN
        const pair = createFakeWebSocketPair(url);
        pair.server.onmessage = (event) => {
          joinRequest = new Uint8Array(event.data);
          const body = new TextEncoder().encode(
            JSON.stringify({ id: "ABC123", port: 4500 }),
          );
          const reply = new Uint8Array(3 + body.length);
          reply[0] = 0x81;
          reply[1] = body.length & 0xff;
          reply[2] = body.length >> 8;
          reply.set(body, 3);
          pair.server.send(reply);
        };
        pair.client.open();
        return pair.client;
      }

      const { pair } = openServerSession(url);
      pairs.push(pair);
      pair.client.open();
      return pair.client;
    };

    const sock = await client.wsConnect("wss://quake.example/mp?room=ABC123");
    assert(sock !== null, "connected");
    assertEqual(urls[0], "wss://quake.example/mp/lobby", "lobby URL");
    assertEqual(urls[1], "wss://quake.example/mp/room/ABC123", "room URL");
    assertEqual(joinRequest[0], 0x02, "LOBBY_JOIN");
    assertEqual(
      new TextDecoder().decode(joinRequest.subarray(3)),
      "ABC123",
      "room id",
    );
    assertEqual(
      sock.address,
      "wss://quake.example/mp?room=ABC123",
      "address kept",
    );
    svCheckForNewClients();

    client.wsClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("WS: a lobby error is shown to the player", async () => {
  keyState.keyDest = keyCodes.key_game;
  socketFactory = (url) => {
    const pair = createFakeWebSocketPair(url);
    pair.server.onmessage = () => {
      const body = new TextEncoder().encode("Room not found");
      const reply = new Uint8Array(3 + body.length);
      reply[0] = 0x82;
      reply[1] = body.length;
      reply.set(body, 3);
      pair.server.send(reply);
    };
    pair.client.open();
    return pair.client;
  };

  const { result, output } = await captureOutput(() =>
    client.wsConnect("ws://127.0.0.1:4433?room=NOPE")
  );
  assertEqual(result, null, "no connection");
  assert(
    output.includes("Join failed: Room not found"),
    "reason shown: " + output,
  );
  assertEqual(keyState.keyDest, keyCodes.key_menu, "back in the menu");
});

Deno.test("WS: room list over the lobby socket", async () => {
  let request = null;
  socketFactory = (url) => {
    const pair = createFakeWebSocketPair(url);
    pair.server.onmessage = (event) => {
      request = { url, bytes: new Uint8Array(event.data) };
      const body = new TextEncoder().encode(
        JSON.stringify([{
          id: "R1",
          name: "x",
          map: "e1m1",
          playerCount: 1,
          maxPlayers: 4,
        }]),
      );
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

  const { result: rooms } = await captureOutput(() =>
    client.wsQueryRooms("https://quake.example/mp/")
  );
  assertEqual(request.url, "wss://quake.example/mp/lobby", "lobby URL");
  assertEqual(request.bytes[0], 0x01, "LOBBY_LIST");
  assertEqual(request.bytes.length, 3, "empty body");
  assertEqual(rooms.length, 1, "one room");
  assertEqual(rooms[0].id, "R1", "room id");
});

// A lobby that answers each request on its own socket with the next of
// `replies` ([ type, body ]), recording the requests
function scriptedLobby(replies) {
  const requests = [];
  socketFactory = (url) => {
    const pair = createFakeWebSocketPair(url);
    pair.server.onmessage = (event) => {
      const bytes = new Uint8Array(event.data);
      requests.push({
        type: bytes[0],
        body: JSON.parse(new TextDecoder().decode(bytes.subarray(3))),
      });
      const [type, value] = replies[requests.length - 1];
      const data = new TextEncoder().encode(JSON.stringify(value));
      const reply = new Uint8Array(3 + data.length);
      reply[0] = type;
      reply[1] = data.length & 0xff;
      reply[2] = data.length >> 8;
      reply.set(data, 3);
      pair.server.send(reply);
    };
    pair.client.open();
    return pair.client;
  };
  return requests;
}

Deno.test("NET_CreateRoom: LOBBY_VERIFY gets a Turnstile token, then the create is sent again with it", async () => {
  const challenge = { sitekey: "sitekey", action: "create_room" };
  const requests = scriptedLobby([[0x86, challenge], [0x81, {
    id: "ROOM01",
    map: "e1m1",
  }]]);
  const asked = [];
  netSetTurnstileTokenSource((sitekey, action) => {
    asked.push(sitekey + "/" + action);
    return Promise.resolve("token-1");
  });

  try {
    const { result: room } = await captureOutput(() =>
      netCreateRoom("wss://quake.example/mp", {
        map: "e1m1",
        maxPlayers: 4,
      })
    );
    assertEqual(room.id, "ROOM01", "room created");
    assertEqual(
      asked.join(","),
      "sitekey/create_room",
      "widget shown once for the challenge",
    );
    assertEqual(requests.length, 2, "two requests");
    assertEqual(requests[0].type, 0x03, "LOBBY_CREATE");
    assertEqual(requests[0].body.turnstile, undefined, "first without a token");
    assertEqual(requests[1].body.turnstile, "token-1", "second with the token");
    assertEqual(requests[1].body.maxPlayers, 4, "same settings");
  } finally {
    netSetTurnstileTokenSource(null);
  }
});

Deno.test("NET_CreateRoom: a lobby that asks again, or a cancelled widget, fails the create", async () => {
  const challenge = { sitekey: "sitekey", action: "create_room" };
  try {
    scriptedLobby([[0x86, challenge], [0x86, challenge]]);
    netSetTurnstileTokenSource(() => Promise.resolve("token-1"));
    let error = null;
    await captureOutput(() =>
      netCreateRoom("wss://quake.example/mp", {}).catch((e) => {
        error = e;
      })
    );
    assertEqual(
      error?.message,
      "Verification failed. Try again.",
      "second challenge",
    );

    const requests = scriptedLobby([[0x86, challenge]]);
    netSetTurnstileTokenSource(() =>
      Promise.reject(new Error("Verification cancelled"))
    );
    error = null;
    await captureOutput(() =>
      netCreateRoom("wss://quake.example/mp", {}).catch((e) => {
        error = e;
      })
    );
    assertEqual(error?.message, "Verification cancelled", "cancelled");
    assertEqual(requests.length, 1, "no second request");

    // A malformed challenge is an error, not a widget
    scriptedLobby([[0x86, { sitekey: "" }]]);
    error = null;
    await captureOutput(() =>
      netCreateRoom("wss://quake.example/mp", {}).catch((e) => {
        error = e;
      })
    );
    assertEqual(
      error?.message,
      "Invalid verification request from server",
      "malformed",
    );
  } finally {
    netSetTurnstileTokenSource(null);
  }
});

Deno.test("WS: the connect deadline closes a socket that never opens", async () => {
  client.wsSetTimeouts({ connectMs: 150 });
  try {
    let pair = null;
    socketFactory = (url) => {
      pair = createFakeWebSocketPair(url);
      return pair.client; // never opens
    };

    const { result, output } = await captureOutput(() =>
      client.wsConnect("ws://127.0.0.1:4433")
    );
    assertEqual(result, null, "connect result");
    assert(output.includes("timed out"), "timeout reported: " + output);
    assert(pair.client.closeCalls.length > 0, "socket closed by the deadline");
  } finally {
    client.wsSetTimeouts({ connectMs: 2000 });
  }
});

Deno.test("WS: a lobby that never answers a JOIN fails the connect as a timeout", async () => {
  client.wsSetTimeouts({ lobbyMs: 100 });
  try {
    socketFactory = (url) => {
      const pair = createFakeWebSocketPair(url);
      pair.client.open(); // opens, then never replies
      return pair.client;
    };

    const { result, output } = await captureOutput(() =>
      client.wsConnect("wss://quake.example/mp?room=ABC123")
    );
    assertEqual(result, null, "connect result");
    assert(
      output.includes("WebSocket connect timed out"),
      "reported as a timeout: " + output,
    );
  } finally {
    client.wsSetTimeouts({ lobbyMs: 10000 });
  }
});

Deno.test("WS: a connect past its deadline closes its lobby socket and returns to the Join menu", async () => {
  client.wsSetTimeouts({ connectMs: 150 });
  try {
    for (const quiet of [false, true]) {
      let pair = null;
      socketFactory = (url) => {
        pair = createFakeWebSocketPair(url);
        return pair.client; // never opens
      };

      const watch = watchConnectFailure(quiet);
      try {
        const { result } = await captureOutput(() =>
          client.wsConnect("ws://127.0.0.1:4433?room=ABC")
        );
        assertEqual(result, null, "connect result");
      } finally {
        watch.restore();
      }

      assert(pair.client.closeCalls.length > 0, "lobby socket closed");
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
      queueMicrotask(() => pair.client.onerror?.({}));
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
    client.wsToWebSocketURL("wts://a.example:4433?room=X"),
    "wss://a.example:4433?room=X",
    "wts",
  );
  assertEqual(
    client.wsToWebSocketURL("wt://a.example"),
    "wss://a.example",
    "wt",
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
  assertEqual(client.wsIsWebSocketURL("WSS://x"), true, "case-insensitive");
  assertEqual(client.wsIsWebSocketURL("https://x"), false, "https is not ws");

  assertEqual(
    client.wsServerBase("wss://a.example/mp/?room=X#y"),
    "wss://a.example/mp",
    "base strips query and slash",
  );
  assertEqual(
    client.wsLobbyURL("wss://a.example"),
    "wss://a.example/lobby",
    "lobby at root",
  );
  assertEqual(
    client.wsLobbyURL("wss://a.example/mp"),
    "wss://a.example/mp/lobby",
    "lobby under a path",
  );
  assertEqual(
    client.wsRoomURL("wss://a.example/mp", "A B"),
    "wss://a.example/mp/room/A%20B",
    "room id encoded",
  );

  // NET_* with no remote driver initialized falls back to WebSocket
  assertEqual(
    netLobbyJoinURL("wss://a.example/mp/", "R1"),
    "wss://a.example/mp?room=R1",
    "join URL",
  );
  assertEqual(
    netRoomURL("wss://a.example/mp", { id: "R1", port: 4500 }),
    "wss://a.example/mp/room/R1",
    "room URL ignores the port",
  );

  // What reaches `connect "..."` can't end the quoted argument
  assertEqual(netLobbyJoinURL(null, "R1"), null, "no lobby");
  assertEqual(netRoomURL(null, { id: "R1" }), null, "no lobby (room)");
  assertEqual(
    netLobbyJoinURL('wss://a.example/mp";quit;"', "R1"),
    null,
    "crafted lobby",
  );
  assertEqual(
    netLobbyJoinURL("wss://a.example/mp", '";bind w quit;"'),
    "wss://a.example/mp?room=%22%3Bbind+w+quit%3B%22",
    "room id encoded",
  );
  assertEqual(
    netLobbyJoinURL("wss://a.example/mp", "it's"),
    "wss://a.example/mp?room=it%27s",
    "quote encoded",
  );
  assertEqual(
    netRoomURL("wss://a.example/mp", { id: "it's" }),
    null,
    "room path with a quote refused",
  );
  assertEqual(
    netRoomURL("wss://a.example/mp", { id: '";quit' }),
    "wss://a.example/mp/room/%22%3Bquit",
    "room path encoded",
  );

  const savedLocation = globalThis.location;
  try {
    globalThis.location = {
      hostname: "localhost",
      host: "localhost:8000",
      protocol: "http:",
      search: "",
    };
    assertEqual(
      client.wsDefaultServer(),
      "ws://127.0.0.1:4433",
      "local page uses the local lobby",
    );
    globalThis.location = {
      hostname: "quake.example",
      host: "quake.example",
      protocol: "https:",
      search: "",
    };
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
    globalThis.location = {
      hostname: "quake.example",
      host: "quake.example",
      protocol: "https:",
      search: "?server=wss://other.example/mp",
    };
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
    globalThis.location.search = "?server=wss://third.example/mp";
    assertEqual(
      netLobbyServer(),
      null,
      "a yes covers only the lobby that was asked about",
    );
    for (
      const server of ["wss://quake.example/mp", "wss://QUAKE.example:443/mp"]
    ) {
      globalThis.location.search = "?server=" + server;
      assertEqual(netUnconfirmedLobby(), null, server);
      assertEqual(netLobbyServer(), "wss://quake.example/mp", server);
    }
    globalThis.location = {
      hostname: "quake.example",
      host: "quake.example",
      protocol: "https:",
      search: "?server=wss://a.example/mp%22;bind%20w%20quit;%22",
    };
    assertEqual(
      netLobbyServer(),
      null,
      "crafted ?server= is refused, not replaced by the default",
    );
  } finally {
    globalThis.location = savedLocation;
  }
});

Deno.test("NET: Start Game hosts in the browser by default on a public page", () => {
  const choose = netChooseHostInBrowser;
  const PUBLIC = false, LOCAL = true;

  assertEqual(
    choose(true, null, PUBLIC),
    true,
    "public page with no ?server=: the Cloudflare lobby",
  );
  assertEqual(
    choose(true, "", PUBLIC),
    true,
    "empty ?server= is absent",
  );
  assertEqual(
    choose(true, null, LOCAL),
    false,
    "local page: the Deno lobby starts rooms",
  );
  assertEqual(
    choose(true, "wss://mp.example/mp", PUBLIC),
    false,
    "?server= names a lobby that may start rooms",
  );
  assertEqual(
    choose(false, null, PUBLIC),
    false,
    "can't host here",
  );
});

Deno.test("NET: transport choice by page", () => {
  const choose = netChooseWebSocket;
  const PUBLIC = false, LOCAL = true;

  // Both drivers ready, no parameters: the page's host decides
  assertEqual(
    choose(true, true, null, null, LOCAL),
    false,
    "local page keeps WebTransport",
  );
  assertEqual(
    choose(true, true, null, null, PUBLIC),
    true,
    "public page defaults to WebSocket",
  );
  assertEqual(
    choose(true, true, null, "", PUBLIC),
    true,
    "empty ?server= is absent (public)",
  );
  assertEqual(
    choose(true, true, null, "", LOCAL),
    false,
    "empty ?server= is absent (local)",
  );

  // ?transport= wins everywhere
  assertEqual(
    choose(true, true, "wt", null, PUBLIC),
    false,
    "?transport=wt on a public page",
  );
  assertEqual(
    choose(true, true, "ws", null, LOCAL),
    true,
    "?transport=ws on a local page",
  );
  assertEqual(
    choose(true, true, "wt", "wss://a.example/mp", PUBLIC),
    false,
    "?transport=wt beats a wss:// ?server=",
  );
  assertEqual(
    choose(true, true, "ws", "https://a.example:4433", LOCAL),
    true,
    "?transport=ws beats an https:// ?server=",
  );

  // Otherwise ?server='s scheme decides, on any host
  assertEqual(
    choose(true, true, null, "https://mp.example:4433", PUBLIC),
    false,
    "https:// lobby on a public page",
  );
  assertEqual(
    choose(true, true, null, "wts://mp.example:4433", PUBLIC),
    false,
    "wts:// lobby on a public page",
  );
  assertEqual(
    choose(true, true, null, "wss://mp.example/mp", PUBLIC),
    true,
    "wss:// lobby on a public page",
  );
  assertEqual(
    choose(true, true, null, "ws://127.0.0.1:4433", LOCAL),
    true,
    "ws:// lobby on a local page",
  );
  assertEqual(
    choose(true, true, null, "mp.example:4433", PUBLIC),
    false,
    "bare host lobby is WebTransport",
  );

  // A missing driver overrides everything
  assertEqual(
    choose(false, true, "wt", "https://a.example:4433", LOCAL),
    true,
    "no WebTransport: WebSocket",
  );
  assertEqual(
    choose(true, false, "ws", "wss://a.example/mp", PUBLIC),
    false,
    "no WebSocket: WebTransport",
  );
  assertEqual(
    choose(true, false, null, null, PUBLIC),
    false,
    "no WebSocket on a public page",
  );
});

Deno.test("NET: page locality and default lobbies", () => {
  const savedLocation = globalThis.location;
  try {
    const page = (hostname, search = "", protocol = "https:") => {
      globalThis.location = { hostname, host: hostname, protocol, search };
    };

    delete globalThis.location;
    assertEqual(client.wsPageIsLocal(), true, "no page is local");
    for (
      const host of ["localhost", "LOCALHOST", "127.0.0.1", "::1", "[::1]", ""]
    ) {
      page(host);
      assertEqual(client.wsPageIsLocal(), true, "local: " + host);
    }

    for (const host of ["quake.example", "192.168.1.5", "localhost.example"]) {
      page(host);
      assertEqual(client.wsPageIsLocal(), false, "public: " + host);
    }

    // The public page's default WebSocket lobby is /mp on its own host ("WS:
    // URL helpers" checks the lobby and room paths under it)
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
    netAcceptLobby("https://mp.example:4433");
    assertEqual(
      netLobbyServer(),
      "https://mp.example:4433",
      "self-hosted lobby kept",
    );
  } finally {
    globalThis.location = savedLocation;
  }
});

Deno.test("WS: WS_Init fails without WebSocket", async () => {
  const saved = globalThis.WebSocket;
  try {
    delete globalThis.WebSocket;
    const original = console.log;
    console.log = () => {};
    try {
      assertEqual(client.wsInit(1), false, "no WebSocket");
    } finally {
      console.log = original;
    }
  } finally {
    globalThis.WebSocket = saved;
    await captureOutput(() => client.wsInit(1));
  }
});

// A message of n bytes whose every byte depends on its offset
function patternMessage(n) {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 7 + (i >> 8)) & 0xff;
  return { data: bytes, cursize: n };
}

function assertPattern(result, n, what) {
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
      () => sock.driverdata.pendingMessages.length > 0,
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
      () => serverSock.driverdata.pendingMessages.length > 0,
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
  const hello = net_framing.wtBuildHelloFrame().slice(2);
  // Opens a session from ip, sends it data (if any) and waits for it to close
  const refused = async (ip, data = null) => {
    const pair = createFakeWebSocketPair();
    pair.client.readyState = OPEN;
    server.WS_AcceptSocketForTest(pair.server, ip + ":1", ip);
    if (data !== null) pair.client.send(data);
    await waitFor(() => pair.client.readyState === CLOSED, 2000, "close");
  };
  const open = (ip) => {
    const pair = createFakeWebSocketPair();
    pair.client.readyState = OPEN;
    server.WS_AcceptSocketForTest(pair.server, ip + ":1", ip);
    return pair;
  };
  const lines = async (fn, expected) =>
    assertEqual(
      (await captureJoinLog(fn)).join("|"),
      expected.join("|"),
      "log",
    );
  const request = (headers) =>
    server.WS_HandleRequest(new Request("http://10.2.0.1:4500/", { headers }), {
      remoteAddr: { hostname: "10.2.0.1", port: 5000, transport: "tcp" },
    });

  try {
    await lines(() => refused("10.2.0.2", new Uint8Array([1, 2, 3])), [
      "Join refused: 10.2.0.2:1: the first message isn't a handshake",
    ]);
    const old = hello.slice();
    old[old.length - 1] = 1;
    await lines(() => refused("10.2.0.3", old), [
      "Join refused: 10.2.0.3:1: wrong protocol version (client 1, server " +
      net_framing.WT_PROTOCOL_VERSION + ")",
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
      const first = open("10.2.0.6");
      open("10.2.0.6");
      const second = open("10.2.0.7");
      open("10.2.0.8");
      first.client.close();
      second.client.close();
      await waitFor(
        () => server.WS_GetSessionStatsForTest().live === 0,
        2000,
        "sessions gone",
      );
    }, [
      "Join refused: too many connections from one address (1 open)",
      "Join refused: too many connections still handshaking (2 open)",
      "Join dropped: 10.2.0.6:1: closed before the handshake",
      "Join dropped: 10.2.0.7:1: closed before the handshake",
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
