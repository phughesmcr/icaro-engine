// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../../support/assert.ts";
import { freeSocketCount } from "../../../support/net_sockets.ts";
import { keyState } from "../../../../src/console/keys/key_state.ts"; // Lifecycle tests for the browser driver (src/platform/browser/net/webtransport.ts), connected
// to the real server driver through in-memory WebTransport pairs.

const { server, FrameReader, openSession, setupServer, drainMessages } =
  await import("../../../support/webtransport_test_env.ts");
const {
  net,
  netState,
  netFraming,
  netMain,
  netMessage,
  svCheckForNewClients,
  message,
  svs,
  captureOutput,
} = await import("../../../support/net_driver.ts");
const client = await import(
  "../../../../src/platform/browser/net/webtransport.ts"
);
const { NetSocket } = net;
const { svc_disconnect, clc_disconnect, clc_nop } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const inputPort = await import("../../../../src/platform/ports/input_port.ts");
const { watchConnectFailure } = await import("../../../support/net_failure.ts");
const {
  createFakeWebTransportPair,
  writtenBytes,
  splitFrames,
  sequencedPacket,
  delay,
  waitFor,
} = await import("../../../support/fake_webtransport.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
const { clrGiveUp } = await import(
  "../../../../src/client/net/reconnect.ts"
);
const { mClearReturnOnError, mConnectionError, mOpenMainMenu } = await import(
  "../../../../src/ui/menu/join.ts"
);
wireServerPorts({
  ...noClientPorts,
  clearReturnOnError: mClearReturnOnError,
  connectionError: mConnectionError,
  openMainMenu: mOpenMainMenu,
  giveUpReconnect: clrGiveUp,
});

// The driver registers its page-hide handler on window; capture it.
const pageHandlers = {};
globalThis.window = {
  addEventListener(type, handler) {
    pageHandlers[type] = handler;
  },
};

// new WebTransport( url ) returns whatever the current test's factory makes.
let transportFactory = null;
globalThis.WebTransport = function (url) {
  return transportFactory(url);
};

assertEqual(client.wtInit(1), true, "WT_Init");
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

client.wtSetTimeouts({
  connectMs: 2000,
  handshakeMs: 1000,
  closeFlushMs: 300,
});

// Each new transport is a fake pair whose server end goes to the server driver.
function useServerDriver(options = {}) {
  const pairs = [];
  transportFactory = () => {
    const session = openSession(null, options);
    pairs.push(session.pair);
    return session.pair.client;
  };
  return pairs;
}

async function connectClient(options = {}) {
  const pairs = useServerDriver(options);
  const sock = await client.wtConnect("localhost:4433");
  assert(sock != null, "client connected");
  const [serverSock] = svCheckForNewClients();
  assert(serverSock != null, "server accepted the client");
  return { sock, serverSock, pair: pairs[0] };
}

function withClientMessageBuffer(fn) {
  return async () => {
    const data = netMessage.data;
    const maxsize = netMessage.maxsize;
    try {
      await fn();
    } finally {
      netMessage.data = data;
      netMessage.maxsize = maxsize;
    }
  };
}

Deno.test("a connect keeps its driver when another driver loop runs meanwhile", async () => {
  const teardown = setupServer();
  const saved = net.netDrivers[2];
  try {
    useServerDriver();
    net.netDrivers[2] = { initialized: false };
    netState.netNumDrivers = 3;

    const connecting = client.wtConnect("localhost:4433");
    netMain.netCheckNewConnections(); // as slist, listen and SV_Frame loop
    const sock = await connecting;

    assertEqual(sock.driver, 1, "the index WT_Init was given");
    svCheckForNewClients();
    client.wtClose(sock);
  } finally {
    net.netDrivers[2] = saved;
    await teardown();
  }
});

Deno.test("client and server complete the handshake and exchange messages", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock } = await connectClient();
    assertEqual(client.wtQGetMessage(sock), 0, "client idle");

    server.WT_QSendMessage(serverSock, message([svc_disconnect - 1]));
    await waitFor(
      () => sock.driverdata.pendingMessages.length > 0,
      1000,
      "server message",
    );
    assertEqual(client.wtQGetMessage(sock), 1, "reliable message");
    assertEqual(netMessage.data[0], svc_disconnect - 1, "payload");

    client.wtQSendMessage(sock, message([clc_nop]));
    await waitFor(
      () => serverSock.driverdata.pendingMessages.length > 0,
      1000,
      "client message",
    );
    assertEqual(server.WT_QGetMessage(serverSock), 1, "server receives");
    assertEqual(netMessage.data[0], clc_nop, "client payload");

    client.wtClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("an accepted connection clears the Join menu error return", async () => {
  // Set mReturnOnerror the way the player does: Join on a room list.
  const cmd = await import("../../../../src/console/cmd.ts");
  const menu = await import("../../../../src/games/quake/menu.ts");
  const menu_dispatch = await import(
    "../../../../src/ui/menu/dispatch.ts"
  );
  const menu_join = await import(
    "../../../../src/ui/menu/join.ts"
  );
  const sys = await import("../../../../src/platform/sys.ts");
  const { TC_BindClient } = await import("../../../support/client_bind.ts");
  const saved = {};
  for (const name of ["location", "history"]) saved[name] = globalThis[name];
  globalThis.location = {
    origin: "https://example.test",
    pathname: "/",
    search: "",
  };
  globalThis.history = { replaceState: () => {} };

  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    cmd.cbufInit();
    cmd.cmdInit();
    menu.mInit();
    TC_BindClient({
      // The lobby helpers net_main.ts injects, as they behave over WebTransport
      netQueryRooms: () =>
        Promise.resolve([{
          id: "AB12",
          map: "e1m1",
          playerCount: 0,
          maxPlayers: 4,
        }]),
      netMultiplayerAvailable: () => true,
      netLobbyServer: () => sys.sysLobbyURL(),
      netLobbyJoinURL: (lobby, roomId) =>
        sys.sysConnectURL(lobby, roomId, null),
    });
    cmd.cmdExecuteString("menu_lanconfig");
    await delay(0);
    menu_dispatch.mKeydown(inputPort.K_ENTER);
    assert(
      menu_join.mShouldReturnOnError() === true,
      "Join sets the error return",
    );

    const { sock } = await connectClient();
    assert(
      menu_join.mShouldReturnOnError() === false,
      "cleared once the server accepts",
    );
    client.wtClose(sock);
  } finally {
    cmd.cbufInit();
    keyState.keyDest = inputPort.key_game;
    for (const name of Object.keys(saved)) {
      if (saved[name] === undefined) delete globalThis[name];
      else globalThis[name] = saved[name];
    }
    await teardown();
  }
});

Deno.test("a full server rejects with a reason and the client frees everything", async () => {
  const teardown = setupServer({ maxclients: 1, sockets: 10 });
  try {
    const first = await connectClient();
    const free = freeSocketCount();
    keyState.keyDest = inputPort.key_game;

    const pairs = useServerDriver();
    const { result, output } = await captureOutput(() =>
      client.wtConnect("localhost:4433")
    );
    assertEqual(result, null, "connect result");
    assert(output.includes("Server is full"), "reason shown: " + output);
    assertEqual(freeSocketCount(), free, "no client socket leaked");
    assertEqual(keyState.keyDest, inputPort.key_menu, "back in the menu");
    await waitFor(
      () => pairs[0].session.isClosed,
      2000,
      "rejected transport closed",
    );

    client.wtClose(first.sock);
  } finally {
    await teardown();
  }
});

Deno.test("a server that never answers the hello times out and is cleaned up", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    client.wtSetTimeouts({ handshakeMs: 100 });
    let pair = null;
    transportFactory = () => {
      pair = createFakeWebTransportPair();
      return pair.client; // nobody serves the other end
    };

    const free = freeSocketCount();
    const start = performance.now();
    const sock = await client.wtConnect("localhost:4433");
    assertEqual(sock, null, "connect result");
    assert(performance.now() - start < 1000, "handshake timeout honoured");
    assertEqual(freeSocketCount(), free, "no socket allocated");
    await waitFor(() => pair.session.isClosed, 1000, "transport closed");
  } finally {
    client.wtSetTimeouts({ handshakeMs: 1000 });
    await teardown();
  }
});

Deno.test("the connect deadline closes a transport that never becomes ready", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    client.wtSetTimeouts({ connectMs: 150 });
    let pair = null;
    transportFactory = () => {
      pair = createFakeWebTransportPair({ ready: new Promise(() => {}) });
      return pair.client;
    };

    const free = freeSocketCount();
    const watch = watchConnectFailure();
    let result, output;
    try {
      ({ result, output } = await captureOutput(() =>
        client.wtConnect("localhost:4433")
      ));
    } finally {
      watch.restore();
    }
    assertEqual(result, null, "connect result");
    assert(output.includes("timed out"), "timeout reported: " + output);
    assertEqual(freeSocketCount(), free, "no socket allocated");
    assert(pair.session.isClosed, "transport closed by the deadline");
    assertEqual(
      watch.calls.join(),
      "url,key_menu,error: Connection timed out - server may be offline",
      "back to the Join menu",
    );
  } finally {
    client.wtSetTimeouts({ connectMs: 2000 });
    await teardown();
  }
});

Deno.test("page hide sends one framed clc_disconnect and closes after the server reacts", async () => {
  const teardown = setupServer({
    maxclients: 4,
    sockets: 10,
    config: { closeFlushMs: 1000 },
  });
  try {
    const { sock, serverSock, pair } = await connectClient();

    pageHandlers.pagehide();

    await waitFor(
      () => serverSock.driverdata.pendingMessages.length > 0,
      1000,
      "clc_disconnect",
    );
    const results = drainMessages(serverSock);
    assertEqual(results[0].ret, 1, "reliable message");
    assertEqual(results[0].payload.length, 1, "payload length");
    assertEqual(results[0].payload[0], clc_disconnect, "payload");

    // Wire format: hello, then one sequenced packet holding clc_disconnect.
    const frames = splitFrames(writtenBytes(pair.streams[0].c2s));
    assertEqual(frames.length, 2, "frames written");
    assertEqual(frames[1][0], 0x71, "sequenced packet magic");
    assertEqual(frames[1].length, 10, "header + clc_disconnect");

    // The server notices the client finished, drops it, and the transport closes.
    await waitFor(
      () => server.WT_QGetMessage(serverSock) === -1,
      1000,
      "server sees disconnect",
    );
    server.WT_Close(serverSock);
    await waitFor(() => pair.session.isClosed, 500, "transport closed");
    assertEqual(client.wtQGetMessage(sock), -1, "client socket is dead");
  } finally {
    await teardown();
  }
});

Deno.test("the client receives the server's final message before the close", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock } = await connectClient();

    server.WT_QSendMessage(serverSock, message([svc_disconnect]));
    server.WT_Close(serverSock);

    await waitFor(
      () =>
        sock.driverdata.pendingMessages.length > 0 ||
        sock.driverdata.connected === false,
      1000,
      "final message",
    );
    assertEqual(client.wtQGetMessage(sock), 1, "final message delivered");
    assertEqual(netMessage.data[0], svc_disconnect, "svc_disconnect");
    await waitFor(
      () => client.wtQGetMessage(sock) === -1,
      1000,
      "then the connection ends",
    );
    client.wtClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("the client reads every datagram the server sent, in order", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, serverSock } = await connectClient();

    // One at a time: the server keeps only its newest while a write is out
    for (let i = 1; i <= 4; i++) {
      server.WT_SendUnreliableMessage(serverSock, message([i]));
      await waitFor(
        () => sock.driverdata.pendingMessages.length === i,
        1000,
        "datagram " + i + " queued",
      );
    }
    const got = [];
    while (client.wtQGetMessage(sock) === 2) got.push(netMessage.data[0]);
    assertEqual(got.join(), "1,2,3,4", "every datagram, oldest first");
    client.wtClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("datagram moves from the client are acknowledged", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  client.wtSetClientOutboundDatagrams(true);
  try {
    const { sock, serverSock, pair } = await connectClient();

    // The server's first sequenced message tells the client it speaks the header.
    server.WT_QSendMessage(serverSock, message([clc_nop]));
    await waitFor(
      () => sock.driverdata.pendingMessages.length > 0,
      1000,
      "server message",
    );
    client.wtQGetMessage(sock);

    // clc_move as a datagram, with the sequence clStoreCommand records.
    const moveSequence = sock.sendSequence;
    assertEqual(
      client.wtSendUnreliableMessage(sock, message([0x03, 1, 2, 3])),
      1,
      "move sent",
    );
    await waitFor(
      () => pair.datagramsToServer.written.length === 1,
      1000,
      "datagram on the wire",
    );
    await waitFor(
      () => serverSock.driverdata.pendingMessages.length > 0,
      1000,
      "server got the move",
    );
    drainMessages(serverSock);

    server.WT_QSendMessage(serverSock, message([clc_nop]));
    await waitFor(
      () => sock.driverdata.pendingMessages.length > 0,
      1000,
      "server reply",
    );
    client.wtQGetMessage(sock);
    assertEqual(
      sock.ackSequence,
      moveSequence,
      "client sees its move acknowledged",
    );

    client.wtClose(sock);
  } finally {
    client.wtSetClientOutboundDatagrams(true); // the default
    await teardown();
  }
});

for (const createWritable of [true, false]) {
  const browser = createWritable ?
    "with datagrams.createWritable" :
    "with only datagrams.writable";

  Deno.test(`a browser ${browser} sends moves as datagrams with a maximum age`, async () => {
    const teardown = setupServer({ maxclients: 4, sockets: 10 });
    try {
      const { sock, serverSock, pair } = await connectClient({
        createWritable,
      });
      assertEqual(
        pair.client.datagrams.outgoingMaxAge,
        50,
        "outgoingMaxAge in milliseconds",
      );

      for (let i = 0; i < 3; i++) {
        client.wtSendUnreliableMessage(sock, message([0x03, i]));
        await waitFor(
          () => serverSock.driverdata.pendingMessages.length > 0,
          1000,
          "server got move " + i,
        );
        drainMessages(serverSock);
      }
      assertEqual(
        pair.datagramsToServer.written.length,
        3,
        "every move was a datagram",
      );

      client.wtClose(sock);
    } finally {
      await teardown();
    }
  });

  Deno.test(`a browser ${browser} holds few moves when datagrams stall, and reliable messages still arrive`, async () => {
    const teardown = setupServer({ maxclients: 4, sockets: 10 });
    try {
      const { sock, serverSock, pair } = await connectClient({
        createWritable,
      });
      pair.datagramsToServer.setStalled(true);

      const before = sock.sendSequence;
      for (let i = 0; i < 20; i++) {
        assertEqual(
          client.wtSendUnreliableMessage(sock, message([0x03, i])),
          1,
          "send result",
        );
      }
      assertEqual(
        sock.sendSequence,
        before + 20,
        "a dropped move uses up a sequence number",
      );

      client.wtQSendMessage(sock, message([clc_nop]));
      await waitFor(
        () => serverSock.driverdata.pendingMessages.length > 0,
        1000,
        "reliable message",
      );
      assertEqual(server.WT_QGetMessage(serverSock), 1, "reliable");
      assertEqual(netMessage.data[0], clc_nop, "reliable payload");

      pair.datagramsToServer.setStalled(false);
      await waitFor(
        () => sock.driverdata.datagramWriter.desiredSize === 1,
        1000,
        "stalled moves written",
      );
      assertEqual(pair.datagramsToServer.written.length, 4, "moves held");

      client.wtSendUnreliableMessage(sock, message([0x03, 20]));
      await waitFor(
        () => pair.datagramsToServer.written.length === 5,
        1000,
        "moves go out again after the stall",
      );

      client.wtClose(sock);
    } finally {
      await teardown();
    }
  });
}

Deno.test("a move is checked against the browser's current maxDatagramSize", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock, pair } = await connectClient({ maxDatagramSize: 1200 });
    const datagrams = pair.datagramsToServer.written;
    const stream = pair.streams[0].c2s.written;
    const move = message(new Array(100).fill(0x03));
    const send = async (pipe, what) => {
      const total = datagrams.length + stream.length;
      const count = pipe.length;
      client.wtSendUnreliableMessage(sock, move);
      await waitFor(
        () => datagrams.length + stream.length > total,
        1000,
        what,
      );
      assertEqual(pipe.length, count + 1, what);
    };

    await send(datagrams, "fits: a datagram");

    // 9-byte transport header + 100
    pair.client.datagrams.maxDatagramSize = 108;
    await send(stream, "the limit shrank: the reliable stream");

    pair.client.datagrams.maxDatagramSize = undefined;
    await send(stream, "unreadable: the last limit stands");

    pair.client.datagrams.maxDatagramSize = 109;
    await send(datagrams, "the limit grew: a datagram again");

    client.wtClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("client send queues are bounded when the stream stalls", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  // Moves go on the reliable stream, so the stall holds them back
  client.wtSetClientOutboundDatagrams(false);
  try {
    const { sock, pair } = await connectClient();
    pair.streams[0].c2s.setStalled(true);
    await delay(5);

    let sent = 0;
    while (client.wtCanSendUnreliableMessage(sock)) {
      client.wtSendUnreliableMessage(sock, message([0x03]));
      sent++;
      assert(sent < 100, "unreliable backpressure never reported");
    }

    assertEqual(sent, 16, "unreliable sends before backpressure");

    // Past the limit, moves are dropped but still use up a sequence number.
    const before = sock.sendSequence;
    assertEqual(
      client.wtSendUnreliableMessage(sock, message([0x03])),
      1,
      "dropped send result",
    );
    assertEqual(
      sock.sendSequence,
      before + 1,
      "sequence advanced for the dropped move",
    );
    assertEqual(
      sock.driverdata.pendingReliableWrites,
      16,
      "dropped move not queued",
    );

    while (client.wtCanSendMessage(sock)) {
      client.wtQSendMessage(sock, message([clc_nop]));
    }
    assertEqual(
      sock.driverdata.pendingReliableWrites,
      64,
      "reliable soft limit",
    );

    let ret = 1;
    for (let i = 0; i < 300 && ret === 1; i++) {
      ret = client.wtQSendMessage(sock, message([clc_nop]));
    }
    assertEqual(ret, -1, "stuck stream eventually treated as dead");
    assertEqual(sock.driverdata.pendingReliableWrites, 256, "hard limit");
    assertEqual(client.wtQGetMessage(sock), -1, "connection reported dead");

    pair.streams[0].c2s.setStalled(false);
    client.wtClose(sock);
  } finally {
    client.wtSetClientOutboundDatagrams(true); // the default
    await teardown();
  }
});

Deno.test(
  "oversized frames and payloads never reach SZ_Write",
  withClientMessageBuffer(async () => {
    // Reliable frame longer than the protocol allows: the connection is dropped.
    let pair = null;
    transportFactory = () => {
      pair = createFakeWebTransportPair();
      (async () => {
        const reader = pair.server.incomingBidirectionalStreams.getReader();
        const { value: stream } = await reader.read();
        const frames = new FrameReader(stream.readable.getReader());
        await frames.read(); // hello
        const writer = stream.writable.getWriter();
        await writer.write(
          netFraming.wtBuildHandshakeReplyFrame(
            netFraming.WT_HANDSHAKE_ACCEPT,
          ),
        );
        await writer.write(new Uint8Array([0xff, 0xff, 1, 2, 3]));
      })();
      return pair.client;
    };

    const teardown = setupServer({ maxclients: 4, sockets: 10 });
    try {
      const sock = await client.wtConnect("localhost:4433");
      assert(sock != null, "connected to the raw server");
      await waitFor(
        () => client.wtQGetMessage(sock) === -1,
        1000,
        "oversized frame drops the connection",
      );
      client.wtClose(sock);
      await waitFor(() => pair.session.isClosed, 1000, "transport closed");
    } finally {
      await teardown();
    }

    // Payloads larger than netMessage: unreliable dropped, reliable disconnects.
    netMessage.data = new Uint8Array(16);
    netMessage.maxsize = 16;
    const socket = new NetSocket();
    socket.receiveSequence = -1;
    socket.unreliableReceiveSequence = -1;
    socket.ackSequence = -1;
    socket.driverdata = {
      connected: true,
      pendingMessages: [
        { reliable: false, data: sequencedPacket(0, 0, new Uint8Array(32)) },
        { reliable: true, data: sequencedPacket(1, 0, new Uint8Array([7])) },
        { reliable: true, data: sequencedPacket(2, 0, new Uint8Array(32)) },
      ],
    };
    assertEqual(client.wtQGetMessage(socket), 1, "oversized datagram skipped");
    assertEqual(netMessage.data[0], 7, "next message delivered");
    assertEqual(
      client.wtQGetMessage(socket),
      -1,
      "oversized reliable message disconnects",
    );
    assertEqual(socket.driverdata.connected, false, "connection marked dead");
  }),
);

// One room-server tick in WinQuake order (host.c Host_ServerFrame): accept new
// connections first (svCheckForNewClients), then read every client and drop
// the ones whose connection is gone (svRunClients -> svDropClient). Returns
// the slot each new connection got.
function roomServerTick() {
  const slots = [];
  for (const sock of svCheckForNewClients()) {
    slots.push(svs.clients.findIndex((c) => c.netconnection === sock));
  }

  for (const c of svs.clients) {
    if (c.active !== true) continue;
    if (drainMessages(c.netconnection).at(-1) !== -1) continue;
    server.WT_Close(c.netconnection);
    c.active = false;
    c.netconnection = null;
  }

  return slots;
}

Deno.test("a reconnect gets the slot the server freed for the previous connection", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    const { sock } = await connectClient();
    assertEqual(
      svs.clients.findIndex((c) => c.active),
      0,
      "first connection in slot 0",
    );

    // clEstablishConnection: clDisconnect closes the old socket, then the
    // new connection starts straight away (cl_parse.ts lazy map fetch).
    client.wtClose(sock);
    let newSock = null;
    const connecting = client.wtConnect("localhost:4433").then((s) => {
      newSock = s;
    });

    // The room server ticks at sys_ticrate (60 Hz by default).
    const slots = [];
    const deadline = performance.now() + 2000;
    while (
      (newSock === null || slots.length === 0) && performance.now() < deadline
    ) {
      await delay(50);
      slots.push(...roomServerTick());
    }

    await connecting;
    assert(newSock != null, "client reconnected");
    assertEqual(slots.length, 1, "server accepted one new connection");
    assertEqual(slots[0], 0, "reconnect slot");
    assertEqual(
      svs.clients.filter((c) => c.active).length,
      1,
      "active clients",
    );

    client.wtClose(newSock);
  } finally {
    await teardown();
  }
});

// A message of n bytes whose every byte depends on its offset
function patternMessage(n) {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 7 + (i >> 8)) & 0xff;
  return { data: bytes, cursize: n };
}

function assertPattern(n, what) {
  assertEqual(netMessage.cursize, n, what + " size");
  const expected = patternMessage(n).data;
  for (let i = 0; i < n; i++) {
    if (netMessage.data[i] !== expected[i]) {
      throw new Error(what + ": byte " + i + " differs");
    }
  }
}

Deno.test("a NET_MAXMESSAGE (64000-byte) reliable message crosses both ways; a bigger one is refused", async () => {
  const teardown = setupServer({ maxclients: 4, sockets: 10 });
  try {
    assertEqual(netFraming.NET_MAXMESSAGE, 64000, "NET_MAXMESSAGE");
    assert(
      netFraming.WT_MAX_FRAME_PAYLOAD <= 0xffff,
      "frame fits its u16 length",
    );
    const { sock, serverSock } = await connectClient();
    const size = netFraming.NET_MAXMESSAGE;

    assertEqual(
      server.WT_QSendMessage(serverSock, patternMessage(size)),
      1,
      "server sends",
    );
    await waitFor(
      () => sock.driverdata.pendingMessages.length > 0,
      1000,
      "server message",
    );
    assertEqual(client.wtQGetMessage(sock), 1, "client gets it reliable");
    assertPattern(size, "server -> client");

    assertEqual(
      client.wtQSendMessage(sock, patternMessage(size)),
      1,
      "client sends",
    );
    await waitFor(
      () => serverSock.driverdata.pendingMessages.length > 0,
      1000,
      "client message",
    );
    assertEqual(server.WT_QGetMessage(serverSock), 1, "server gets it");
    assertPattern(size, "client -> server");

    // One byte more would wrap the frame's length: both sides refuse it
    const { result: serverRet } = await captureOutput(() =>
      server.WT_QSendMessage(serverSock, patternMessage(size + 1))
    );
    assertEqual(serverRet, -1, "server refuses NET_MAXMESSAGE + 1");
    const { result: clientRet } = await captureOutput(() =>
      client.wtQSendMessage(sock, patternMessage(size + 1))
    );
    assertEqual(clientRet, -1, "client refuses NET_MAXMESSAGE + 1");

    client.wtClose(sock);
  } finally {
    await teardown();
  }
});

// A lobby that answers any request with a LOBBY_ROOMS frame of text
function lobbyReplying(text) {
  const data = new TextEncoder().encode(text);
  const frame = new Uint8Array([0x81, data.length, 0, ...data]);
  return () => ({
    ready: Promise.resolve(),
    createBidirectionalStream: () =>
      Promise.resolve({
        readable: new ReadableStream({
          start(controller) {
            controller.enqueue(frame);
            controller.close();
          },
        }),
        writable: new WritableStream(),
      }),
    close() {},
  });
}

Deno.test("an unparsable lobby reply keeps the parse error as the cause", async () => {
  transportFactory = lobbyReplying("{not json");
  for (
    const request of [
      () => client.wtQueryRooms("https://127.0.0.1:4433"),
      () => client.wtCreateRoom("https://127.0.0.1:4433", {}),
    ]
  ) {
    const error = await request().then(() => null, (e) => e);
    assert(error?.cause instanceof SyntaxError, "cause is the parse error");
  }
});
