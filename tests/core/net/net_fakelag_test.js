// net_main.ts's fake network cvars (net_fakelag, net_fakejitter, net_fakeloss,
// net_fakeseed) and the message counters net_stats prints. Its own file because
// NET_Init needs a fake remote transport registered before it runs.
import { assert, assertEqual, assertJson } from "../../support/assert.js";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const net = await import("../../../src/core/net/net.ts");
const netMain = await import("../../../src/core/net/net_main.ts");
const { net_state } = await import("../../../src/core/net/net_state.ts");
const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
const sys = await import("../../../src/platform/sys.ts");
const { SERVER_OK, URL_SAFE } = await import("../../../src/platform/trust.ts");
const { URLCfg_Parse } = await import(
  "../../../src/platform/browser/url_config.ts"
);
const { cl, cls } = await import("../../../src/core/client/client.ts");
const { CL_SendMove } = await import("../../../src/core/client/cl_input.ts");
const pred = await import("../../../src/core/client/cl_pred.ts");
const { host_timing } = await import("../../../src/core/host/host_state.ts");
const { clc_move } = await import("../../../src/core/common/protocol_defs.ts");
const { server_context } = await import(
  "../../../src/core/host/server_context.ts"
);

const FAKE_CVARS = [
  "net_fakelag",
  "net_fakejitter",
  "net_fakeloss",
  "net_fakeseed",
];

let now = 100;
/** What the fake transport has waiting for the client */
const inbox = [];
/** What the engine has handed the fake transport */
const outbox = [];
let remoteClosed = false;
/** The socket the fake transport's server side hands out next */
let incoming = null;

const driver = {
  name: "Fake",
  initialized: false,
  Init: () => true,
  Listen: () => {},
  SearchForHosts: () => {},
  Connect: () => netMain.NET_NewQSocket(1),
  CheckNewConnections: () => {
    const sock = incoming;
    incoming = null;
    return sock;
  },
  QGetMessage: (sock) => {
    const message = inbox.shift();
    if (message === undefined) return remoteClosed ? -1 : 0;
    common.SZ_Clear(net.net_message);
    common.SZ_Write(net.net_message, message.data, message.data.length);
    if (message.ack !== undefined) {
      // as a sequenced transport reads the peer's ack off each packet
      sock.ackSequence = message.ack;
      sock.hasAck = true;
    }
    return message.type;
  },
  QSendMessage: (sock, data) => record(sock, 1, data),
  SendUnreliableMessage: (sock, data) => record(sock, 2, data),
  CanSendMessage: () => true,
  CanSendUnreliableMessage: () => true,
  Close: () => outbox.push({ type: "close" }),
  Shutdown: () => {},
};

function record(sock, type, data) {
  const sequence = sock.sendSequence;
  sock.sendSequence = (sequence + 1) | 0;
  outbox.push({
    type,
    id: id(data.data),
    size: data.cursize,
    time: now,
    sequence,
    bytes: data.data.slice(0, data.cursize),
  });
  return 1;
}

const id = (bytes) => bytes[0] | (bytes[1] << 8);

function message(n, size = 8) {
  const data = new Uint8Array(size);
  data[0] = n & 0xff;
  data[1] = n >> 8;
  return { data, cursize: size };
}

function quietly(fn) {
  const original = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(" "));
  try {
    fn();
  } finally {
    console.log = original;
  }
  return lines.join("\n");
}

// cl_input.ts loads the server state, with no client slots until Host_Init:
// NET_NewQSocket would refuse every connection
if (server_context.svs !== null) {
  server_context.svs.maxclients = 4;
  server_context.svs.maxclientslimit = 4;
}
sys.Sys_SetClockOverride(() => now);
netMain.NET_SetBrowserTransports({
  ws: {
    driver,
    available: () => true,
    isWebSocketURL: () => true,
    toWebSocketURL: (url) => url,
  },
});
quietly(() => {
  cmd.Cbuf_Init();
  cmd.Cmd_Init();
  netMain.NET_Init();
});

function setFake(lag, jitter, loss, seed = 7) {
  cvar.Cvar_SetValue("net_fakelag", lag);
  cvar.Cvar_SetValue("net_fakejitter", jitter);
  cvar.Cvar_SetValue("net_fakeloss", loss);
  cvar.Cvar_SetValue("net_fakeseed", seed);
}

/** Runs fn with a fresh remote connection, then closes it and resets */
function withConnection(fn) {
  inbox.length = 0;
  outbox.length = 0;
  remoteClosed = false;
  const sock = netMain.NET_Connect("ws://example.test");
  try {
    fn(sock);
  } finally {
    quietly(() => netMain.NET_Close(sock));
    setFake(0, 0, 0, 1);
  }
}

/** Reads everything due now */
function drain(sock) {
  const got = [];
  for (;;) {
    const type = netMain.NET_GetMessage(sock);
    if (type !== 1 && type !== 2) return got;
    got.push({ type, id: id(net.net_message.data), time: now });
  }
}

const STEPS = 400;
const STEP = 0.005;

/**
 * One message each way every 5 ms, every 20th reliable, then time for the
 * last ones to arrive. Times are from each message's own send.
 */
function run(seed) {
  const result = { sent: [], received: [] };
  withConnection((sock) => {
    setFake(100, 30, 25, seed);
    const start = now;
    const sentAt = [];
    for (let i = 0; i < STEPS + 40; i++) {
      now = start + i * STEP;
      netMain.NET_Poll();
      if (i < STEPS) {
        sentAt[i] = now;
        const reliable = i % 20 === 0;
        const data = message(i);
        if (reliable) netMain.NET_SendMessage(sock, data);
        else netMain.NET_SendUnreliableMessage(sock, data);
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

const ids = (messages) => messages.map((m) => m.id);

Deno.test("a seeded profile delays and drops messages in both directions", () => {
  const result = run(7);
  for (const [name, messages] of Object.entries(result)) {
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
  const summary = (result) =>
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
    netMain.NET_SendMessage(sock, message(1));
    netMain.NET_SendUnreliableMessage(sock, message(2));
    assertEqual(outbox.length, 0, "still queued");
    netMain.NET_Close(sock);
    assertJson(outbox.map((m) => m.type), [1, 2, "close"], "order");
  });
});

Deno.test("a closed connection is reported after its delayed messages", () => {
  withConnection((sock) => {
    setFake(50, 0, 0);
    inbox.push({ type: 1, data: message(3).data });
    remoteClosed = true;
    assertEqual(netMain.NET_GetMessage(sock), 0, "not yet due");
    now += 0.06;
    assertEqual(netMain.NET_GetMessage(sock), 1, "the message");
    assertEqual(netMain.NET_GetMessage(sock), -1, "then the close");
    assertEqual(sock.lost, true, "lost");
  });
});

Deno.test("turning the cvars off delivers what is queued, in order", () => {
  withConnection((sock) => {
    setFake(50, 0, 0);
    netMain.NET_SendUnreliableMessage(sock, message(1));
    setFake(0, 0, 0);
    netMain.NET_SendUnreliableMessage(sock, message(2));
    assertEqual(outbox.length, 0, "the second waits for the first");
    now += 0.06;
    netMain.NET_Poll();
    netMain.NET_SendUnreliableMessage(sock, message(3));
    assertJson(ids(outbox), [1, 2, 3], "order");
  });
});

Deno.test("a full delay queue keeps every reliable, in order", () => {
  withConnection((sock) => {
    setFake(1000, 0, 0);
    for (let i = 0; i < 40; i++) {
      netMain.NET_SendMessage(sock, message(i, net.NET_MAXMESSAGE));
    }
    now += 1.1;
    netMain.NET_Poll();
    assertJson(ids(outbox), [...Array(40).keys()], "all, in order");
    assert(outbox.every((m) => m.size === net.NET_MAXMESSAGE), "whole");
  });
});

Deno.test("delayed messages of any size arrive whole as the queue wraps", () => {
  withConnection((sock) => {
    setFake(50, 0, 0);
    const sizes = [];
    // about 10 MB through the 1 MB queue, never more than 5 messages waiting
    for (let i = 0; i < 500; i++) {
      sizes[i] = 4 + (i * 7919) % 40000; // past the two id bytes
      const data = message(i, sizes[i]);
      data.data[sizes[i] - 1] ^= 0x5a;
      inbox.push({ type: 2, data: data.data });
      for (const m of drain(sock)) {
        const size = net.net_message.cursize;
        assertEqual(size, sizes[m.id], "size of " + m.id);
        const expected = message(m.id, size).data;
        expected[size - 1] ^= 0x5a;
        assertEqual(net.net_message.data[size - 1], expected[size - 1], "end");
      }
      now += 0.01;
    }
  });
});

Deno.test("a connection that completes later is faked too", async () => {
  const connect = driver.Connect;
  driver.Connect = () => Promise.resolve(netMain.NET_NewQSocket(1));
  setFake(50, 0, 0);
  outbox.length = 0;
  let sock = null;
  try {
    sock = await netMain.NET_Connect("ws://example.test");
    netMain.NET_SendUnreliableMessage(sock, message(1));
    assertEqual(outbox.length, 0, "delayed");
  } finally {
    driver.Connect = connect;
    quietly(() => netMain.NET_Close(sock));
    setFake(0, 0, 0, 1);
  }
});

/**
 * CL_SendMove every 20 ms for a second, to a server with no delay of its own
 * that answers each move with a snapshot acknowledging its transport sequence.
 * cl.mtime[0], which clc_move echoes, carries the command's sequence. Calls
 * onSnapshot with the command the delivered snapshot answers.
 */
function playMoves(sock, onSnapshot) {
  const old = {
    netcon: cls.netcon,
    movemessages: cl.movemessages,
    mtime: cl.mtime[0],
    cmd: cl.cmd,
    realtime: host_timing.realtime,
  };
  const cmd = {
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
  };
  try {
    pred.CL_ResetPrediction();
    cls.netcon = sock;
    cl.movemessages = 2; // the first two are never sent
    let answered = 0;
    for (let i = 0; i < 50; i++) {
      now += 0.02;
      host_timing.realtime = now;
      netMain.NET_Poll();
      // a reliable takes a transport sequence too
      if (i % 7 === 0) netMain.NET_SendMessage(sock, message(0x100));
      cl.mtime[0] = pred.CL_GetOutgoingSequence();
      CL_SendMove(cmd);
      for (; answered < outbox.length; answered++) {
        const sent = outbox[answered];
        if (sent.bytes[0] !== clc_move) continue;
        const move = new DataView(sent.bytes.buffer).getFloat32(1, true);
        inbox.push({ type: 2, data: message(move).data, ack: sent.sequence });
      }
      while (netMain.NET_GetMessage(sock) === 2) {
        onSnapshot(id(net.net_message.data));
      }
    }
  } finally {
    cls.netcon = old.netcon;
    cl.movemessages = old.movemessages;
    cl.mtime[0] = old.mtime;
    cl.cmd = old.cmd;
    host_timing.realtime = old.realtime;
    pred.CL_ResetPrediction();
  }
}

/** The stored commands' transport sequences against the ones the driver used */
function checkMoveSequences() {
  let checked = 0;
  for (const sent of outbox) {
    if (sent.bytes[0] !== clc_move) continue;
    const move = new DataView(sent.bytes.buffer).getFloat32(1, true);
    assertEqual(
      pred.CL_GetFrame(move).netsequence,
      sent.sequence,
      "move " + move,
    );
    checked++;
  }
  assert(checked > 30, "moves sent: " + checked);
}

Deno.test("a delayed move is acknowledged by the snapshot that answers it", () => {
  withConnection((sock) => {
    setFake(100, 0, 0);
    let snapshots = 0;
    playMoves(sock, (move) => {
      // as CL_RelinkEntities does on parsing a snapshot
      pred.CL_AcknowledgeTransportSequence(
        sock.ackSequence,
        host_timing.realtime,
      );
      assertEqual(pred.CL_GetIncomingSequence(), move, "acknowledged move");
      snapshots++;
      if (snapshots === 30) {
        checkMoveSequences();
        const ping = pred.CL_CalcPing();
        assert(ping >= 200 && ping <= 240, "round trip: " + ping);
      }
    });
    assert(snapshots >= 30, "snapshots: " + snapshots);
  });
});

Deno.test("with the fake cvars off a move records the sequence it goes with", () => {
  withConnection((sock) => {
    let snapshots = 0;
    playMoves(sock, () => {
      assertEqual(sock.hasAck, true, "ack at once");
      snapshots++;
      if (snapshots === 40) checkMoveSequences();
    });
    assert(snapshots >= 40, "snapshots: " + snapshots);
  });
});

Deno.test("loopback is untouched", () => {
  setFake(500, 0, 100);
  const client = netMain.NET_Connect("local");
  const server = netMain.NET_CheckNewConnections();
  try {
    const stats = { ...net.net_counts };
    assertEqual(netMain.NET_SendUnreliableMessage(client, message(5)), 1, "up");
    assertEqual(netMain.NET_GetMessage(server), 2, "at once");
    netMain.NET_SendMessage(server, message(6));
    assertEqual(netMain.NET_GetMessage(client), 1, "down, at once");
    assertJson(net.net_counts, stats, "loopback isn't counted");
  } finally {
    netMain.NET_Close(client);
    netMain.NET_Close(server);
    setFake(0, 0, 0, 1);
  }
});

Deno.test("a server's sockets are untouched", () => {
  // the player hosts a room: the guest's socket comes from the server side
  const listening = net_state.listening;
  net_state.listening = true;
  incoming = netMain.NET_NewQSocket(1);
  setFake(500, 0, 100);
  outbox.length = 0;
  let guest = null;
  try {
    guest = netMain.NET_CheckNewConnections();
    netMain.NET_SendUnreliableMessage(guest, message(9));
    assertJson(ids(outbox), [9], "sent at once");
    inbox.push({ type: 2, data: message(10).data });
    assertEqual(netMain.NET_GetMessage(guest), 2, "received at once");
  } finally {
    netMain.NET_Close(guest);
    net_state.listening = listening;
    setFake(0, 0, 0, 1);
  }
});

Deno.test("net_stats counts a remote connection's messages and fake drops", () => {
  const before = { ...net.net_counts };
  withConnection((sock) => {
    netMain.NET_SendMessage(sock, message(1));
    netMain.NET_SendUnreliableMessage(sock, message(2));
    inbox.push({ type: 1, data: message(3).data });
    inbox.push({ type: 2, data: message(4).data });
    assertEqual(drain(sock).length, 2, "received");

    setFake(0, 0, 100);
    netMain.NET_SendUnreliableMessage(sock, message(5));
    inbox.push({ type: 2, data: message(6).data });
    assertEqual(drain(sock).length, 0, "lost");
  });
  const added = Object.fromEntries(
    Object.entries(net.net_counts).map(([k, v]) => [k, v - before[k]]),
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
    cmd.Cmd_ExecuteString("net_stats", cmd.src_command)
  );
  const c = net.net_counts;
  for (
    const [label, value] of [
      ["unreliable messages sent   = ", c.unreliableMessagesSent],
      ["unreliable messages recv   = ", c.unreliableMessagesReceived],
      ["reliable messages sent     = ", c.messagesSent],
      ["reliable messages received = ", c.messagesReceived],
    ]
  ) {
    assert(value > 0 && text.includes(label + value), label + value);
  }
});

Deno.test("no link or remote server can set the fake network cvars", () => {
  for (const name of FAKE_CVARS) {
    const v = cvar.Cvar_FindVar(name);
    const value = v.string;
    assertEqual(v.flags & (URL_SAFE | SERVER_OK), 0, name + ": flags");
    assertEqual(v.archive, false, name + ": not saved");
    assertEqual(cmd.Cmd_ServerMayRun(name), false, name + ": stuffcmd");
    assertJson(URLCfg_Parse("?cfg." + name + "=50").cvars, [], name + ": URL");

    quietly(() => {
      cvar.Cvar_SetTransient(name, "50");
      cvar.Cvar_SetFromServer(name, "50");
      cmd.Cbuf_AddServerText(
        `${name} 50\nset ${name} 50\ninc ${name} 50\ntoggle ${name}\n`,
      );
      cmd.Cbuf_Execute();
    });
    assertEqual(v.string, value, name + ": unchanged");
  }
});
