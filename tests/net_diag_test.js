// net_diag.ts: the counters behind showpackets, showdrop, r_netgraph and the
// loss figure, alone and through NET_GetMessage with a fake remote transport
// (registered before NET_Init).
import { assert, assertEqual, assertJson } from "./support/assert.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const net = await import("../src/core/net/net.ts");
const netMain = await import("../src/core/net/net_main.ts");
const diag = await import("../src/core/net/net_diag.ts");
const common = await import("../src/core/common/common.ts");
const consolejs = await import("../src/core/console/console.ts");
const cmd = await import("../src/core/console/cmd.ts");
const cvar = await import("../src/core/console/cvar.ts");

/** What the fake transport has waiting: { reliable, sequence, ack } */
const inbox = [];

const driver = {
  name: "Fake",
  initialized: false,
  Init: () => true,
  Listen: () => {},
  SearchForHosts: () => {},
  Connect: () => netMain.NET_NewQSocket(1),
  CheckNewConnections: () => null,
  // numbers the socket as NetChannel_Sequencer.parseIncoming does
  QGetMessage: (sock) => {
    const message = inbox.shift();
    if (message === undefined) return 0;
    if (message.reliable) sock.receiveSequence = message.sequence;
    else sock.unreliableReceiveSequence = message.sequence;
    common.SZ_Clear(net.net_message);
    common.SZ_Write(net.net_message, new Uint8Array(8), 8);
    return message.reliable ? 1 : 2;
  },
  QSendMessage: (sock) => number(sock),
  SendUnreliableMessage: (sock) => number(sock),
  CanSendMessage: () => true,
  CanSendUnreliableMessage: () => true,
  Close: () => {},
  Shutdown: () => {},
};

function number(sock) {
  sock.sendSequence = (sock.sendSequence + 1) | 0;
  return 1;
}

const printed = [];
common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
    ),
  () => {},
);

/** Runs fn and returns what it printed */
function capture(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

netMain.NET_SetBrowserTransports({
  ws: {
    driver,
    available: () => true,
    isWebSocketURL: () => true,
    toWebSocketURL: (url) => url,
  },
});
capture(() => {
  cmd.Cbuf_Init();
  cmd.Cmd_Init();
  netMain.NET_Init();
});

let connections = 0;

/** A bare remote socket, as a transport leaves a new one */
function socket(over = {}) {
  return {
    driver: 1,
    connecttime: ++connections,
    address: "peer",
    receiveSequence: -1,
    unreliableReceiveSequence: -1,
    sendSequence: 0,
    ackSequence: -1,
    ...over,
  };
}

/** Hands the counters one packet */
function arrive(sock, sequence, reliable = false) {
  if (reliable) sock.receiveSequence = sequence;
  else sock.unreliableReceiveSequence = sequence;
  diag.NET_DiagIncoming(sock, reliable ? 1 : 2, 8);
}

Deno.test("a gap in the peer's sequence counts as loss", () => {
  const sock = socket();
  assertEqual(diag.NET_DiagLoss(sock), -1, "nothing yet");
  for (let i = 0; i < 20; i++) {
    if (i !== 7) arrive(sock, i);
  }
  const d = diag.NET_DiagGet(sock);
  assertEqual(d.dropped, 1);
  assertEqual(d.lost, 1);
  assertEqual(d.filled, 20);
  assertEqual(d.state[7], diag.NET_COLUMN_DROPPED);
  assertEqual(diag.NET_DiagLoss(sock), 5);
});

Deno.test("both lanes share one sequence, so a reliable leaves no gap", () => {
  const sock = socket();
  for (let i = 0; i < 20; i++) arrive(sock, i, i % 3 === 0);
  assertEqual(diag.NET_DiagGet(sock).dropped, 0);
  assertEqual(diag.NET_DiagLoss(sock), 0);
});

Deno.test("a packet the other lane overtook is not lost", () => {
  const sock = socket();
  arrive(sock, 0);
  arrive(sock, 2);
  assertEqual(diag.NET_DiagLoss(sock), 33);
  arrive(sock, 1, true);
  const d = diag.NET_DiagGet(sock);
  assertEqual(d.lost, 0);
  assertEqual(d.dropped, 0);
  assertEqual(d.outOfOrder, 1);
});

Deno.test("loss is over the last NET_TIMINGS packets", () => {
  const sock = socket();
  arrive(sock, 0);
  arrive(sock, 11); // ten lost
  for (let i = 12; i < diag.NET_TIMINGS; i++) arrive(sock, i);
  assertEqual(diag.NET_DiagGet(sock).lost, 10);
  // slide them out of the window
  for (let i = 0; i < 11; i++) arrive(sock, diag.NET_TIMINGS + i);
  const d = diag.NET_DiagGet(sock);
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
  const d = diag.NET_DiagGet(sock);
  assertEqual(d.dropped, 1);
  assertEqual(d.filled, 3);
});

Deno.test("a reused socket starts again", () => {
  const sock = socket();
  arrive(sock, 0);
  arrive(sock, 9);
  sock.connecttime = ++connections;
  assertEqual(diag.NET_DiagLoss(sock), -1);
  arrive(sock, 100);
  const d = diag.NET_DiagGet(sock);
  assertEqual(d.dropped, 0);
  assertEqual(d.filled, 1);
});

Deno.test("loopback and unnumbered messages aren't counted", () => {
  const loop = socket({ driver: 0 });
  arrive(loop, 0);
  arrive(loop, 5);
  assertEqual(diag.NET_DiagGet(loop), null);

  const legacy = socket();
  diag.NET_DiagIncoming(legacy, 2, 8);
  assertEqual(diag.NET_DiagGet(legacy), null);
});

Deno.test("columns carry the latest round trip, or are marked invalid", () => {
  const sock = socket();
  arrive(sock, 0);
  diag.NET_DiagSetLatency(sock, 0.25);
  arrive(sock, 1);
  arrive(sock, 2);
  diag.NET_DiagSetInvalid(sock);
  const d = diag.NET_DiagGet(sock);
  assertJson(Array.from(d.latencies.slice(0, 3)), [0.25, 0.25, 0.25]);
  assertEqual(d.state[2], diag.NET_COLUMN_INVALID);
  diag.NET_DiagClearWindow(sock);
  assertEqual(diag.NET_DiagLoss(sock), -1);
});

/** Runs fn with a fresh connection through net_main */
function withConnection(fn) {
  inbox.length = 0;
  const sock = netMain.NET_Connect("ws://example.test");
  try {
    fn(sock);
  } finally {
    cvar.Cvar_SetValue("net_fakeloss", 0);
    cvar.Cvar_SetValue("showpackets", 0);
    cvar.Cvar_SetValue("showdrop", 0);
    capture(() => netMain.NET_Close(sock));
  }
}

function drain(sock) {
  let got = 0;
  while (netMain.NET_GetMessage(sock) > 0) got++;
  return got;
}

function deliver(sock, count) {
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
    assertEqual(diag.NET_DiagGet(sock).filled, 200);
    assertEqual(diag.NET_DiagLoss(sock), 0);
  });
});

Deno.test("what net_fakeloss takes counts as loss", () => {
  withConnection((sock) => {
    cvar.Cvar_SetValue("net_fakeloss", 20);
    const got = deliver(sock, 250);
    const d = diag.NET_DiagGet(sock);
    assert(got < 230, "nothing was dropped");
    // the window ends at the last arrival and starts at the first
    assertEqual(d.filled - d.lost, got);
    assert(diag.NET_DiagLoss(sock) >= 10, "loss not counted");
  });
});

Deno.test("showdrop and showpackets print QW's lines", () => {
  withConnection((sock) => {
    cvar.Cvar_SetValue("showdrop", 1);
    cvar.Cvar_SetValue("showpackets", 1);
    const lines = capture(() => {
      inbox.push({ reliable: false, sequence: 0 });
      drain(sock);
      inbox.push({ reliable: false, sequence: 4 });
      drain(sock);
      inbox.push({ reliable: true, sequence: 2 });
      drain(sock);
      const data = { data: new Uint8Array(8), cursize: 8 };
      netMain.NET_SendUnreliableMessage(sock, data);
      netMain.NET_SendMessage(sock, data);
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
  assertEqual(diag.NET_DiagChoke(sock), -1, "nothing yet");
  diag.NET_DiagChoked(sock, 3); // no window yet: ignored
  arrive(sock, 0);
  arrive(sock, 2); // one lost
  cvar.Cvar_Set("showdrop", "1");
  let said;
  try {
    said = capture(() => diag.NET_DiagChoked(sock, 2));
  } finally {
    cvar.Cvar_Set("showdrop", "0");
  }
  assertEqual(said, "peer:Choked 2 packets at 2\n");
  const d = diag.NET_DiagGet(sock);
  assertEqual(d.choked, 2, "total");
  assertEqual(d.dropped, 1, "loss unchanged");
  assertEqual(diag.NET_DiagLoss(sock), 33, "loss over packets");
  assertEqual(diag.NET_DiagChoke(sock), 40, "2 of 5 snapshots");

  const states = new Uint8Array(8);
  diag.NET_DiagGraph(d, states, new Float32Array(8));
  const ok = diag.NET_COLUMN_OK;
  const held = diag.NET_COLUMN_CHOKED;
  assertJson(
    Array.from(states),
    [0, 0, 0, ok, diag.NET_COLUMN_DROPPED, held, held, ok],
    "the held ones left of the packet that said so",
  );

  // they leave the window with their packet
  for (let i = 3; i < 3 + diag.NET_TIMINGS; i++) arrive(sock, i);
  assertEqual(diag.NET_DiagChoke(sock), 0);
  assertEqual(d.choked, 2, "the total stays");
});
