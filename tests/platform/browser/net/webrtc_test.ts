import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../../support/assert.ts";
import { freeSocketCount } from "../../../support/net_sockets.ts";
import type { FakeRTCPeerConnection as FakePeer } from "../../../support/fake_webrtc.ts";
import {
  answerTo,
  rtcConnection,
  type Signal,
} from "../../../support/rtc_connection.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { stubWindow } from "../../../support/stub_window.ts";
import type { NetReceived, QSocket } from "../../../../src/net/framing.ts";
import type { RTCSignaller } from "../../../../src/platform/browser/net/webrtc.ts";
// WebRTC driver tests (src/platform/browser/net/webrtc.ts): a joiner and a
// host, both roles of
// the one driver in this process, connected through in-memory peer
// connections (tests/support/fake_webrtc.ts) and a fake lobby that relays signals.
// Nothing here runs a real RTCPeerConnection.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../../src/render/world_surfaces.ts");

const { watchConnectFailure } = await import("../../../support/net_failure.ts");
const rtc = await import("../../../../src/platform/browser/net/webrtc.ts");
const { rtcForgetRoomCertificatesForTest } = await import(
  "../../../../src/platform/browser/net/room_certificate.ts"
);
const netMain = await import("../../../../src/net/dial.ts");
const net_qsocket = await import("../../../../src/net/socket_pool.ts");
const { netRegisterBrowserTransports } = await import(
  "../../../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const net_framing = await import("../../../../src/net/framing.ts");
const netDriver = await import("../../../../src/net/driver.ts");
const { ICARO_REVISION } = await import(
  "../../../../src/net/protocol/protocol_defs.ts"
);
const { netState } = await import("../../../../src/net/globals.ts");
const { svs } = await import("../../../../src/server/state.ts");
const { svc_disconnect, clc_disconnect } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const {
  FakeRTCPeerConnection,
  gamePacket,
  packetSequence,
  packetAck,
} = await import("../../../support/fake_webrtc.ts");

const {
  captureOutput,
  delay,
  message,
  netMessage,
  setupNetServer,
  svCheckForNewClients,
  waitFor,
} = await import("../../../support/net_driver.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

// The driver registers its page-hide handler on window; capture it.
const pageHandlers: Record<string, (() => void) | undefined> = {};
const restoreWindow = stubWindow({
  addEventListener(type: string, handler: () => void) {
    pageHandlers[type] = handler;
  },
});
stubGlobal("RTCPeerConnection", FakeRTCPeerConnection);

const RTC_LEVEL = 1;
assertEqual(rtc.rtcInit(RTC_LEVEL), true, "RTC_Init");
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

// The handshake and pending-accept timers run from the offer and the hello, so
// a slow CI runner can stall past a short one and drop a joiner a test is
// still talking to. They stay long here; the two tests that wait for them
// set short ones (teardown restores these, so keep every key).
const TIMEOUTS = {
  connectMs: 1500,
  handshakeMs: 5000,
  hostHelloMs: 5000,
  openHelloMs: 5000,
  pendingAcceptMs: 5000,
  closeFlushMs: 300,
  iceDisconnectMs: 100,
  iceRestartMs: 5000,
  iceRestartMinMs: 1,
  iceRetryMs: 50,
};
const SHORT_HANDSHAKE_MS = 300;
const SHORT_PENDING_ACCEPT_MS = 400;
rtc.rtcSetTimeouts(TIMEOUTS);

const ROOM = "ROOM1";

interface FakeLobby extends RTCSignaller {
  log: Signal[];
  relay: boolean;
  afterOffer: (() => void) | null;
  send(to: string, kind: Signal["kind"], data: Signal["data"]): void;
}

// Fake lobby
//
// Relays signals between the joiner (this tab's client role, id joinerId) and
// the host (this tab's host role, addressed by the room code), as the lobby
// will. With relay off it only records them, for tests that play the joiner
// by hand. The host's signals to other ids (joiners played by hand) are only
// recorded too. afterOffer, if set, runs once the joiner's offer is delivered.
function makeLobby({ joinerId = "joiner1", relay = true } = {}) {
  const lobby: FakeLobby = {
    log: [],
    relay,
    afterOffer: null,
    send(to, kind, data) {
      lobby.log.push({ to, kind, data });
      if (lobby.relay !== true) return;
      if (to !== ROOM && to !== joinerId) return;
      const from = to === ROOM ? joinerId : ROOM;
      setTimeout(() => {
        rtc.rtcHandleSignal(from, kind, data);
        if (kind === "offer" && lobby.afterOffer !== null) lobby.afterOffer();
      }, 1);
    },
    iceServers() {
      return Promise.resolve([{ urls: "stun:stun.example.test" }]);
    },
  };
  return lobby;
}

// The shared net server, with the WebRTC driver in slot 1
function setup({ maxclients = 2, sockets = 8 } = {}) {
  const restore = setupNetServer({
    checkNewConnections: rtc.rtcCheckNewConnections,
    maxclients,
    sockets,
  });
  rtc.rtcListen(true);
  FakeRTCPeerConnection.instances.length = 0;

  return async function teardown() {
    rtc.rtcShutdown();
    assertEqual(rtc.rtcInit(RTC_LEVEL), true, "RTC_Init again");
    rtc.rtcSetSignaller(null);
    rtc.rtcSetTimeouts(TIMEOUTS);
    // Let the fakes' delivery and close timers run out
    await delay(30);

    restore();
  };
}

/** A result of rtcQGetMessage, and the message's bytes when there is one */
interface Received {
  ret: NetReceived;
  payload: number[];
}

/** The messages waiting on `sock`, then the result that ended them */
function drain(sock: QSocket): Received[] {
  const results: Received[] = [];
  while (true) {
    const ret = rtc.rtcQGetMessage(sock);
    if (ret <= 0) {
      results.push({ ret, payload: [] });
      return results;
    }

    results.push({
      ret,
      payload: Array.from(netMessage.data.slice(0, netMessage.cursize)),
    });
  }
}

async function connect(lobby = makeLobby()) {
  rtc.rtcSetSignaller(lobby);
  const sock = await rtc.rtcConnect("rtc:" + ROOM);
  assertExists(sock, "client connected");
  const [serverSock] = svCheckForNewClients();
  assertExists(serverSock, "host accepted the joiner");
  return { sock, serverSock, lobby };
}

// A joiner played by hand: its own peer connection, offering through
// rtcHandleSignal as the lobby would. The lobby must not relay.
async function rawJoiner(id: string, lobby: FakeLobby) {
  const pc = new FakeRTCPeerConnection();
  const reliable = pc.createDataChannel("reliable", { ordered: true });
  const unreliable = pc.createDataChannel("unreliable", {
    ordered: false,
    maxRetransmits: 0,
  });
  const received: Uint8Array[] = [];
  reliable.onmessage = (event) => {
    assertInstanceOf(event.data, ArrayBuffer);
    received.push(new Uint8Array(event.data));
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const from = lobby.log.length; // only an answer to this offer
  rtc.rtcHandleSignal(id, "offer", { ...offer });

  await waitFor(
    () => answerTo(lobby.log, id, from) !== null,
    1000,
    "answer to " + id,
  );
  const answer = answerTo(lobby.log, id, from);
  assertExists(answer, "answer to " + id);
  await pc.setRemoteDescription(answer);
  await waitFor(
    () => reliable.readyState === "open",
    1000,
    "reliable channel open",
  );

  return { pc, reliable, unreliable, received };
}

function helloBytes(
  version = ICARO_REVISION,
  secret = crypto.getRandomValues(new Uint8Array(16)),
) {
  const hello = net_framing.netBuildHello(secret);
  hello[5] = version;
  return hello;
}

/** The host's reply to a hello, which `bytes` must be */
function parseReply(bytes: Uint8Array) {
  const reply = net_framing.netParseHandshakeReply(bytes);
  assertExists(reply, "a handshake reply");
  return reply;
}

// Tests

Deno.test("RTC: joiner and host handshake, signal, and exchange reliable and unreliable messages with acks", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock, lobby } = await connect();

    assertEqual(sock.driver, RTC_LEVEL, "client socket driver level");
    assertEqual(serverSock.driver, RTC_LEVEL, "host socket driver level");
    assertEqual(sock.address, "rtc:" + ROOM, "client socket address");
    assert(
      /^rtc:peer\d+$/.test(serverSock.address),
      "host socket address is a peer id: " + serverSock.address,
    );
    assertEqual(serverSock.maxdatagram, 1200 - 9, "host maxdatagram");

    // Signalling: offer to the room, answer to the joiner, candidates both ways
    const kinds = lobby.log.map((m) => m.to + ":" + m.kind);
    assert(kinds.includes(ROOM + ":offer"), "offer sent to the room");
    assert(kinds.includes("joiner1:answer"), "answer sent to the joiner");
    assert(
      kinds.includes(ROOM + ":candidate") &&
        kinds.includes("joiner1:candidate"),
      "candidates both ways",
    );

    const [clientPc, hostPc] = FakeRTCPeerConnection.instances;
    assertEqual(
      clientPc.config.iceServers?.[0].urls,
      "stun:stun.example.test",
      "client ICE servers from the lobby",
    );
    assertEqual(
      hostPc.config.iceServers?.[0].urls,
      "stun:stun.example.test",
      "host ICE servers from the lobby",
    );
    await waitFor(
      () =>
        clientPc.candidatesAdded.length > 0 &&
        hostPc.candidatesAdded.length > 0,
      1000,
      "candidates added",
    );

    const [reliable, unreliable] = clientPc.channels;
    assertEqual(reliable.label, "reliable", "first channel");
    assertEqual(reliable.ordered, true, "reliable channel ordered");
    assertEqual(unreliable.label, "unreliable", "second channel");
    assertEqual(unreliable.ordered, false, "unreliable channel unordered");
    assertEqual(
      unreliable.maxRetransmits,
      0,
      "unreliable channel never retransmits",
    );

    // Host to joiner
    assertEqual(
      rtc.rtcCanSendMessage(serverSock),
      true,
      "host can send reliable",
    );
    assertEqual(
      rtc.rtcCanSendUnreliableMessage(serverSock),
      true,
      "host can send unreliable",
    );
    assertEqual(
      rtc.rtcQSendMessage(serverSock, message([1, 2, 3])),
      1,
      "host reliable send",
    );
    assertEqual(
      rtc.rtcSendUnreliableMessage(serverSock, message([4, 5])),
      1,
      "host unreliable send",
    );
    await delay(10);

    const fromHost = drain(sock);
    assertEqual(fromHost.length, 3, "joiner got two messages");
    assertEqual(fromHost[0].ret, 1, "reliable first");
    assertEqual(fromHost[0].payload.join(), "1,2,3", "reliable payload");
    assertEqual(fromHost[1].ret, 2, "then unreliable");
    assertEqual(fromHost[1].payload.join(), "4,5", "unreliable payload");
    assertEqual(fromHost[2].ret, 0, "then nothing");
    assertEqual(sock.receiveSequence, 0, "joiner saw reliable sequence 0");
    assertEqual(
      sock.unreliableReceiveSequence,
      1,
      "joiner saw unreliable sequence 1",
    );

    // Joiner to host, acknowledging the highest sequence received
    rtc.rtcSendUnreliableMessage(sock, message([6]));
    rtc.rtcQSendMessage(sock, message([7]));
    const sent = unreliable.sent[0];
    assertInstanceOf(sent, Uint8Array);
    assertEqual(packetSequence(sent), 0, "joiner first packet sequence");
    assertEqual(packetAck(sent), 1, "joiner acks the host's highest sequence");
    await delay(10);

    const fromJoiner = drain(serverSock);
    assertEqual(
      fromJoiner.map((m) => m.ret > 0 ? m.ret + ":" + m.payload.join() : m.ret)
        .join(" "),
      "2:6 1:7 0",
      "host got both",
    );
    assertEqual(serverSock.ackSequence, 1, "host saw the ack");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a full host rejects with a reason and the joiner frees everything", async () => {
  const teardown = setup({ maxclients: 1 });
  try {
    await connect(makeLobby({ joinerId: "joiner1" }));
    const freeBefore = freeSocketCount();

    rtc.rtcSetSignaller(makeLobby({ joinerId: "joiner2" }));
    const { result, output } = await captureOutput(() =>
      rtc.rtcConnect("rtc:" + ROOM)
    );

    assertEqual(result, null, "second joiner refused");
    assert(output.includes("Server is full"), "reason shown: " + output);
    assertEqual(freeSocketCount(), freeBefore, "no socket leaked");
    await waitFor(
      () => rtc.rtcGetStatsForTest().peers === 1,
      1000,
      "rejected peer closed",
    );
    assertEqual(
      rtc.rtcGetStatsForTest().client,
      false,
      "no client connection left",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: the host rejects a bad hello and an old protocol version", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);

    const bad = await rawJoiner("bad", lobby);
    bad.reliable.send(new Uint8Array([1, 2, 3]));
    await waitFor(() => bad.received.length === 1, 1000, "reject reply");
    let reply = parseReply(bad.received[0]);
    assertEqual(
      reply.status,
      net_framing.HANDSHAKE_REJECT,
      "bad hello rejected",
    );
    assert(
      reply.reason.includes("Protocol mismatch"),
      "reason: " + reply.reason,
    );

    const old = await rawJoiner("old", lobby);
    // a build from before revision 16: its version byte was 3
    old.reliable.send(helloBytes(3));
    await waitFor(() => old.received.length === 1, 1000, "reject reply");
    reply = parseReply(old.received[0]);
    assertEqual(
      reply.status,
      net_framing.HANDSHAKE_REJECT,
      "old version rejected",
    );
    assert(
      reply.reason.includes("older than this host") ||
        reply.reason.includes("older than this server"),
      "reason: " + reply.reason,
    );

    await waitFor(
      () => rtc.rtcGetStatsForTest().peers === 0,
      1000,
      "rejected peers closed",
    );
    assertEqual(
      bad.reliable.readyState,
      "closed",
      "bad joiner's channel closed",
    );
    assertEqual(svCheckForNewClients().length, 0, "nothing for the server");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: the host ignores offers while not listening and malformed ones, replaces repeated ones, and past the handshaking cap drops the oldest", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);
    const offer = { type: "offer", sdp: "v=0 fake-offer-x" };

    rtc.rtcListen(false);
    rtc.rtcHandleSignal("a", "offer", offer);
    assertEqual(
      rtc.rtcGetStatsForTest().peers,
      0,
      "no peer while not listening",
    );
    rtc.rtcListen(true);

    rtc.rtcHandleSignal("a", "offer", { type: "answer", sdp: "v=0" });
    rtc.rtcHandleSignal("a", "offer", { type: "offer", sdp: 42 });
    rtc.rtcHandleSignal("a", "offer", null);
    rtc.rtcHandleSignal("a", "offer", {
      type: "offer",
      sdp: "v=0 " + "x".repeat(70000),
    });
    rtc.rtcHandleSignal(42, "offer", offer);
    assertEqual(rtc.rtcGetStatsForTest().peers, 0, "malformed offers ignored");

    for (let i = 0; i < 16; i++) rtc.rtcHandleSignal("p" + i, "offer", offer);
    rtc.rtcHandleSignal("p0", "offer", offer);
    rtc.rtcHandleSignal("p16", "offer", offer);
    assertEqual(
      rtc.rtcGetStatsForTest().peers,
      16,
      "a room of handshaking peers at most, one per id",
    );

    // p0's repeat moved it to the back, so p16 pushed out p1, the oldest
    const answered = (id: string) =>
      lobby.log.some((m) => m.to === id && m.kind === "answer");
    await waitFor(() => answered("p16"), 1000, "answer to p16");
    await waitFor(() => answered("p15"), 1000, "answer to p15");
    for (const id of ["p0", "p2", "p3", "p4", "p5", "p6"]) {
      assert(answered(id), "answer to " + id);
    }
    assert(answered("p1") === false, "p1 was dropped before its answer");

    // Stopping drops the handshaking peers
    rtc.rtcListen(false);
    assertEqual(
      rtc.rtcGetStatsForTest().peers,
      0,
      "handshaking peers dropped",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: candidates before the remote description are queued, malformed ones dropped", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);

    const pc = new FakeRTCPeerConnection();
    pc.createDataChannel("reliable");
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    rtc.rtcHandleSignal("j", "offer", { ...offer });
    rtc.rtcHandleSignal("j", "candidate", {
      candidate: "candidate:early",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    rtc.rtcHandleSignal("j", "candidate", { candidate: 7, sdpMid: "0" });
    rtc.rtcHandleSignal("j", "candidate", { candidate: "candidate:nomid" });
    rtc.rtcHandleSignal("j", "candidate", {
      candidate: "x".repeat(2000),
      sdpMid: "0",
    });
    rtc.rtcHandleSignal("nobody", "candidate", {
      candidate: "candidate:stray",
      sdpMid: "0",
    });

    await waitFor(
      () => lobby.log.some((m) => m.kind === "answer"),
      1000,
      "answer",
    );
    rtc.rtcHandleSignal("j", "candidate", {
      candidate: "candidate:late",
      sdpMid: "0",
      sdpMLineIndex: 0,
      extra: "dropped",
    });
    await delay(5);

    const hostPc = FakeRTCPeerConnection.instances.find((p) => p !== pc);
    assertExists(hostPc, "the host's peer connection");
    const added = hostPc.candidatesAdded.map((c) => c.candidate).join(" ");
    assertEqual(
      added,
      "candidate:early candidate:late",
      "early candidate flushed after the offer, malformed ones dropped",
    );
    assertEqual(
      Object.keys(hostPc.candidatesAdded[1]).sort().join(),
      "candidate,sdpMLineIndex,sdpMid",
      "only the init fields passed on",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a joiner that never says hello is dropped at the handshake timeout", async () => {
  const teardown = setup();
  try {
    rtc.rtcSetTimeouts({ hostHelloMs: SHORT_HANDSHAKE_MS });

    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);

    const { output } = await captureOutput(async () => {
      const silent = await rawJoiner("silent", lobby);
      await waitFor(
        () => rtc.rtcGetStatsForTest().peers === 0,
        1000,
        "silent peer dropped",
      );
      await waitFor(
        () => silent.reliable.readyState === "closed",
        1000,
        "silent joiner's channel closed",
      );
    });
    assert(output.includes("handshake timed out"), "timeout logged: " + output);
  } finally {
    await teardown();
  }
});

/** Bare offers from ids that will never take the answer, as a flood sends. */
function floodOffers(tag: string, count = 16) {
  for (let i = 0; i < count; i++) {
    rtc.rtcHandleSignal(tag + i, "offer", {
      type: "offer",
      sdp: "v=0 stalled-" + tag + i,
    });
  }
}

Deno.test("RTC: offers that never finish ICE can't lock a real joiner out, nor push out an accepted one", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ joinerId: "real" });
    rtc.rtcSetSignaller(lobby);

    floodOffers("stall");
    assertEqual(
      rtc.rtcGetStatsForTest().handshaking,
      16,
      "the flood holds every handshaking slot",
    );

    const { sock, serverSock } = await connect(lobby);
    assertEqual(
      rtc.rtcGetStatsForTest().handshaking,
      15,
      "the oldest stalled offer made room for the real joiner",
    );

    floodOffers("more");
    await delay(50);
    const stats = rtc.rtcGetStatsForTest();
    assertEqual(stats.handshaking, 16, "the new flood holds every slot");
    assertEqual(
      stats.connections,
      2,
      "the accepted joiner stays (its socket and the host's)",
    );

    rtc.rtcQSendMessage(sock, message([7, 8]));
    let got: Received[] = [];
    await waitFor(
      () => {
        got = got.concat(drain(serverSock).filter((m) => m.ret !== 0));
        return got.length > 0;
      },
      1000,
      "the accepted joiner still reaches the host",
    );
    assertEqual(got[0].ret, 1, "a reliable message");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: joiners whose channels open but never say hello can't lock a real joiner out, and go soon", async () => {
  const teardown = setup();
  try {
    // The hello deadline outlasts the real joiner's whole connect (1.5 s), so
    // the silent joiners are still there when it offers; the offer deadline
    // is far past both
    rtc.rtcSetTimeouts({ openHelloMs: 2000, hostHelloMs: 20000 });
    const lobby = makeLobby({ joinerId: "real" });
    rtc.rtcSetSignaller(lobby);

    const silent: Awaited<ReturnType<typeof rawJoiner>>[] = [];
    for (let i = 0; i < 16; i++) {
      silent.push(await rawJoiner("silent" + i, lobby));
    }
    assertEqual(
      rtc.rtcGetStatsForTest().handshaking,
      16,
      "the silent joiners hold every handshaking slot",
    );

    // One more offer while the real joiner is mid-ICE pushes out the oldest
    // silent joiner, not the real one
    lobby.afterOffer = () => {
      lobby.afterOffer = null;
      floodOffers("late", 1);
    };

    const { output } = await captureOutput(async () => {
      const start = performance.now();
      await connect(lobby);
      assertEqual(lobby.afterOffer, null, "the late offer came");
      const open = () =>
        silent.filter((j) => j.reliable.readyState === "open").length;
      await waitFor(() => open() <= 14, 500, "silent joiners pushed out");
      assertEqual(
        open(),
        14,
        "two silent joiners pushed out, one each for the real and late offers",
      );
      assert(
        silent[0].reliable.readyState !== "open" &&
          silent[1].reliable.readyState !== "open",
        "the oldest two went",
      );

      // Well inside the 20 s from their offers
      await waitFor(
        () => silent.every((j) => j.reliable.readyState === "closed"),
        5000,
        "the rest dropped at the hello deadline",
      );
      assert(performance.now() - start < 8000, "before the offer deadline");
    });
    assert(output.includes("handshake timed out"), "timeout logged: " + output);
  } finally {
    await teardown();
  }
});

// The joiner is still within its connect deadline long after the wait it
// allows for the handshake reply, so the host's wait for the hello is its own
Deno.test("RTC: the host keeps a slow joiner past the reply timeout", async () => {
  const teardown = setup();
  try {
    rtc.rtcSetTimeouts({ handshakeMs: SHORT_HANDSHAKE_MS });

    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);

    const slow = await rawJoiner("slow", lobby);
    await delay(SHORT_HANDSHAKE_MS * 2);
    slow.reliable.send(helloBytes());
    await waitFor(() => slow.received.length === 1, 1000, "reply");
    const reply = parseReply(slow.received[0]);
    assertEqual(reply.status, net_framing.HANDSHAKE_ACCEPT, "accepted");
    assertEqual(svCheckForNewClients().length, 1, "host took the joiner");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: two hellos with one secret in a frame, the second is refused", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);
    const secret = crypto.getRandomValues(new Uint8Array(16));

    const first = await rawJoiner("first", lobby);
    const second = await rawJoiner("second", lobby);
    first.reliable.send(helloBytes(ICARO_REVISION, secret));
    await waitFor(() => first.received.length === 1, 1000, "first reply");
    second.reliable.send(helloBytes(ICARO_REVISION, secret));
    await waitFor(() => second.received.length === 1, 1000, "second reply");
    assertEqual(
      parseReply(first.received[0]).status,
      net_framing.HANDSHAKE_ACCEPT,
      "the first is accepted",
    );
    assert(
      parseReply(second.received[0]).status !==
        net_framing.HANDSHAKE_ACCEPT,
      "the second, with the secret already waiting, is not",
    );
    assertEqual(svCheckForNewClients().length, 1, "one joiner for the server");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a refused secret is turned away until the room ends, another is not", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);
    const secret = crypto.getRandomValues(new Uint8Array(16));
    netDriver.netRefuseSecret(secret);

    const kicked = await rawJoiner("kicked", lobby);
    kicked.reliable.send(helloBytes(ICARO_REVISION, secret));
    await waitFor(() => kicked.received.length === 1, 1000, "reply");
    const reply = parseReply(kicked.received[0]);
    assertEqual(reply.status, net_framing.HANDSHAKE_REJECT, "refused");
    assertEqual(reply.reason, "The host removed you");

    const other = await rawJoiner("other", lobby);
    other.reliable.send(helloBytes());
    await waitFor(() => other.received.length === 1, 1000, "reply");
    assertEqual(
      parseReply(other.received[0]).status,
      net_framing.HANDSHAKE_ACCEPT,
    );

    netDriver.netForgetRefused();
    const again = await rawJoiner("again", lobby);
    again.reliable.send(helloBytes(ICARO_REVISION, secret));
    await waitFor(() => again.received.length === 1, 1000, "reply");
    assertEqual(
      parseReply(again.received[0]).status,
      net_framing.HANDSHAKE_ACCEPT,
      "the next room starts with nobody refused",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a hello the server never accepts is freed after the pending timeout", async () => {
  const teardown = setup();
  try {
    rtc.rtcSetTimeouts({ pendingAcceptMs: SHORT_PENDING_ACCEPT_MS });

    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);
    const freeBefore = freeSocketCount();

    const joiner = await rawJoiner("late", lobby);
    joiner.reliable.send(helloBytes());
    await waitFor(
      () => rtc.rtcGetStatsForTest().pending === 1,
      1000,
      "pending socket",
    );
    assertEqual(freeSocketCount(), freeBefore - 1, "socket allocated");

    await waitFor(
      () => rtc.rtcGetStatsForTest().pending === 0,
      1500,
      "pending timeout",
    );
    assertEqual(freeSocketCount(), freeBefore, "socket freed");
    await waitFor(
      () => rtc.rtcGetStatsForTest().peers === 0,
      1000,
      "peer closed",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: oversized unreliable messages go reliable; backed-up ones are dropped by role", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock } = await connect();
    const hostConn = rtcConnection(serverSock);
    const clientConn = rtcConnection(sock);

    // Too big for one unfragmented packet: sent on the reliable channel
    const big = new Uint8Array(1200).fill(9);
    const { output } = await captureOutput(() =>
      rtc.rtcSendUnreliableMessage(serverSock, message(big))
    );
    assert(
      output.includes("using the reliable channel"),
      "logged once: " + output,
    );
    await delay(10);
    const got = drain(sock);
    assertEqual(got[0].ret, 1, "arrived as reliable");
    assertEqual(got[0].payload.length, 1200, "whole payload");

    // Host: a backed-up unreliable channel stops datagrams, using no sequence
    hostConn.unreliable.bufferedAmount = 64 * 1024;
    assertEqual(
      rtc.rtcCanSendUnreliableMessage(serverSock),
      false,
      "host gates datagrams",
    );
    const hostSeq = serverSock.sendSequence;
    const hostSent = hostConn.unreliable.sent.length;
    assertEqual(
      rtc.rtcSendUnreliableMessage(serverSock, message([1])),
      1,
      "host drop reports success",
    );
    assertEqual(serverSock.sendSequence, hostSeq, "host drop uses no sequence");
    assertEqual(hostConn.unreliable.sent.length, hostSent, "nothing sent");
    hostConn.unreliable.bufferedAmount = 0;

    // Joiner: a dropped move still uses its sequence
    clientConn.unreliable.bufferedAmount = 64 * 1024;
    assertEqual(
      rtc.rtcCanSendUnreliableMessage(sock),
      true,
      "joiner always may send",
    );
    const clientSeq = sock.sendSequence;
    rtc.rtcSendUnreliableMessage(sock, message([2]));
    assertEqual(
      sock.sendSequence,
      clientSeq + 1,
      "joiner drop uses a sequence",
    );
    assertEqual(clientConn.unreliable.sent.length, 0, "nothing sent");
    clientConn.unreliable.bufferedAmount = 0;

    // Reliable backpressure
    hostConn.reliable.bufferedAmount = 256 * 1024;
    assertEqual(
      rtc.rtcCanSendMessage(serverSock),
      false,
      "reliable backpressure",
    );
    hostConn.reliable.bufferedAmount = 1024 * 1024;
    const stalled = await captureOutput(() =>
      rtc.rtcQSendMessage(serverSock, message([3]))
    );
    assertEqual(stalled.result, -1, "stalled channel fails the send");
    assertEqual(rtc.rtcQGetMessage(serverSock), -1, "and the connection");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a guest reads every unreliable update in order, the newest past its cap", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock } = await connect();
    const { MAX_QUEUED_UNRELIABLE_CLIENT } = await import(
      "../../../../src/net/channel.ts"
    );

    for (let i = 1; i <= 3; i++) {
      rtc.rtcSendUnreliableMessage(serverSock, message([i]));
    }
    await delay(10);
    const got = drain(sock);
    assertEqual(
      got.slice(0, -1).map((r) => r.payload.join()).join(),
      "1,2,3",
      "every update, in order",
    );

    // A guest that stops reading (a hidden tab) keeps only the newest
    const sent = MAX_QUEUED_UNRELIABLE_CLIENT + 5;
    for (let i = 1; i <= sent; i++) {
      rtc.rtcSendUnreliableMessage(serverSock, message([i]));
    }
    await delay(10);
    const later = drain(sock).slice(0, -1).map((r) => r.payload[0]);
    assertEqual(later.length, MAX_QUEUED_UNRELIABLE_CLIENT, "capped");
    assertEqual(later[0], 6, "the oldest five dropped");
    assertEqual(later[later.length - 1], sent, "the newest kept");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: lost and reordered unreliable packets", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock } = await connect();
    const channel = rtcConnection(serverSock).unreliable;

    channel.dropNext = 1;
    rtc.rtcSendUnreliableMessage(serverSock, message([1])); // lost
    channel.extraDelayMs = 30;
    rtc.rtcSendUnreliableMessage(serverSock, message([2])); // late
    channel.extraDelayMs = 0;
    rtc.rtcSendUnreliableMessage(serverSock, message([3]));

    await delay(10);
    const first = drain(sock);
    assertEqual(first[0].payload.join(), "3", "newest arrives first");

    await delay(40);
    assertEqual(
      drain(sock).map((m) => m.ret).join(),
      "0",
      "the late, older packet is dropped as stale",
    );
    assertEqual(
      sock.unreliableReceiveSequence,
      2,
      "sequence stays at the newest",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: malformed and oversized messages from an accepted joiner", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);

    const joiner = await rawJoiner("j1", lobby);
    joiner.reliable.send(helloBytes());
    await waitFor(() => joiner.received.length === 1, 1000, "accept");
    assertEqual(
      parseReply(joiner.received[0]).status,
      net_framing.HANDSHAKE_ACCEPT,
      "accepted",
    );
    await waitFor(
      () => joiner.unreliable.readyState === "open",
      1000,
      "unreliable open",
    );
    const [serverSock] = svCheckForNewClients();

    // An oversized unreliable message is dropped; the connection lives
    joiner.unreliable.send(
      new Uint8Array(net_framing.NET_MAX_PACKET_BYTES + 1),
    );
    // A full-size reliable message is fine
    joiner.reliable.send(
      gamePacket(0, 0, new Uint8Array(net_framing.NET_MAXMESSAGE)),
    );
    await delay(10);
    const { result } = await captureOutput(() => drain(serverSock));
    assertEqual(result.length, 2, "one message then nothing");
    assertEqual(
      result[0].payload.length,
      net_framing.NET_MAXMESSAGE,
      "full-size reliable message delivered",
    );

    // Text is a protocol error
    const { output } = await captureOutput(async () => {
      joiner.reliable.send("hello");
      // Nothing after the error is delivered
      joiner.reliable.send(gamePacket(1, 0, new Uint8Array([5])));
      await delay(10);
      assertEqual(
        rtc.rtcQGetMessage(serverSock),
        -1,
        "text kills the connection",
      );
    });
    assert(output.includes("bad signal"), "logged: " + output);
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a new offer from a known lobby id replaces the old connection", async () => {
  const teardown = setup();
  try {
    const { serverSock, lobby } = await connect();
    lobby.relay = false;

    const { output } = await captureOutput(async () => {
      const again = await rawJoiner("joiner1", lobby);
      again.reliable.send(helloBytes());
      await waitFor(() => again.received.length === 1, 1000, "accept");
      assertEqual(
        parseReply(again.received[0]).status,
        net_framing.HANDSHAKE_ACCEPT,
        "new connection accepted",
      );
    });
    assert(
      output.includes("replaced by a new connection"),
      "logged: " + output,
    );
    assertEqual(
      rtc.rtcQGetMessage(serverSock),
      -1,
      "the old socket reports the loss",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: remote candidates are capped per peer connection", async () => {
  const teardown = setup();
  try {
    const { serverSock } = await connect();
    const hostPc = rtcConnection(serverSock).pc;
    for (let i = 0; i < 200; i++) {
      rtc.rtcHandleSignal("joiner1", "candidate", {
        candidate: "candidate:flood" + i,
        sdpMid: "0",
      });
    }
    await delay(5);
    assertEqual(
      hostPc.candidatesAdded.length,
      64,
      "no more than the cap added",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: an answer that fails to apply ends the connect at once", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby();
    const relay = lobby.send;
    lobby.send = (to, kind, data) =>
      relay(
        to,
        kind,
        kind === "answer" ? { type: "answer", sdp: "not sdp" } : data,
      );
    rtc.rtcSetSignaller(lobby);

    const start = performance.now();
    const watch = watchConnectFailure();
    let result, output;
    try {
      ({ result, output } = await captureOutput(() =>
        rtc.rtcConnect("rtc:" + ROOM)
      ));
    } finally {
      watch.restore();
    }
    assertEqual(result, null, "connect failed");
    assertEqual(
      watch.calls.at(-1),
      "error: Could not connect to the room [direct]",
      "the step that failed",
    );
    assert(output.includes("bad answer"), "logged: " + output);
    assert(output.includes("timed out") === false, "not a timeout: " + output);
    assert(
      performance.now() - start < TIMEOUTS.connectMs,
      "before the connect deadline",
    );
    assertEqual(
      rtc.rtcGetStatsForTest().client,
      false,
      "no client connection left",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a second connect supersedes the first without an error for it", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);

    const first = captureOutput(() => rtc.rtcConnect("rtc:" + ROOM));
    await waitFor(
      () => lobby.log.some((m) => m.kind === "offer"),
      1000,
      "first offer",
    );
    lobby.relay = true;

    const sock = await rtc.rtcConnect("rtc:" + ROOM);
    const { result, output } = await first;
    assertEqual(result, null, "first connect gave up");
    assert(
      output.includes("connect failed") === false &&
        output.includes("timed out") === false,
      "no error for the first: " + output,
    );
    assert(sock !== null, "second connect succeeded");
    assertEqual(svCheckForNewClients().length, 1, "host accepted the second");
    assertEqual(
      FakeRTCPeerConnection.instances[0].closed,
      true,
      "first peer connection closed",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: stopping listening drops handshaking peers but keeps connected ones", async () => {
  const teardown = setup();
  try {
    const { serverSock, lobby } = await connect();
    lobby.relay = false;
    await rawJoiner("other", lobby);
    assertEqual(
      rtc.rtcGetStatsForTest().peers,
      2,
      "one connected, one handshaking",
    );

    rtc.rtcListen(false);
    await waitFor(
      () => rtc.rtcGetStatsForTest().peers === 1,
      1000,
      "handshaking peer dropped",
    );
    assertEqual(rtc.rtcQGetMessage(serverSock), 0, "connected peer kept");
    assertEqual(rtc.rtcCanSendMessage(serverSock), true, "and usable");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a host close delivers the queued disconnect before the channels close", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock } = await connect();

    rtc.rtcQSendMessage(serverSock, message([svc_disconnect]));
    rtc.rtcClose(serverSock);
    net_qsocket.netFreeQSocket(serverSock);

    await waitFor(
      () => rtcConnection(sock).dead === true,
      1000,
      "joiner sees the close",
    );
    const got = drain(sock);
    assertEqual(
      got[0].payload.join(),
      String(svc_disconnect),
      "disconnect delivered first",
    );
    assertEqual(got[1].ret, -1, "then the connection ends");
    await waitFor(
      () => rtc.rtcGetStatsForTest().peers === 0,
      1000,
      "host peer closed",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a joiner close lets the host see the disconnect, and a reconnect waits for it", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock, lobby } = await connect();

    rtc.rtcQSendMessage(sock, message([clc_disconnect]));
    rtc.rtcClose(sock);
    net_qsocket.netFreeQSocket(sock);
    assertEqual(rtc.rtcGetStatsForTest().closing, 1, "close in progress");

    // A new connect starts only after the old close finishes
    const reconnect = rtc.rtcConnect("rtc:" + ROOM);
    await waitFor(
      () => rtcConnection(serverSock).dead === true,
      1000,
      "host sees the close",
    );
    const got = drain(serverSock);
    assertEqual(
      got[0].payload.join(),
      String(clc_disconnect),
      "disconnect delivered",
    );
    assertEqual(got[1].ret, -1, "then the connection ends");
    assertEqual(rtc.rtcGetStatsForTest().closing, 0, "close finished");

    // Let the server drop the old client, as svDropClient would
    rtc.rtcClose(serverSock);
    net_qsocket.netFreeQSocket(serverSock);
    svs.clients[0].active = false;
    netState.netActiveConnections = 0;

    lobby.log.length = 0;
    const sock2 = await reconnect;
    assertExists(sock2, "reconnected");
    assertEqual(
      svCheckForNewClients().length,
      1,
      "host accepted the reconnect",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: page hide closes without a clc_disconnect, so the host holds the place", async () => {
  const teardown = setup();
  try {
    const { serverSock } = await connect();
    pageHandlers.pagehide?.();
    await waitFor(
      () => rtcConnection(serverSock).dead === true,
      1000,
      "host sees the close",
    );
    // a reload is a lost transport, not a player who left on purpose
    const got = drain(serverSock);
    assertEqual(got[0].ret, -1, "the connection ends, with no clc_disconnect");
  } finally {
    await teardown();
  }
});

// connect(), with each end's peer connection
async function connectPair(lobby = makeLobby()) {
  const link = await connect(lobby);
  return {
    ...link,
    guestPc: rtcConnection(link.sock).pc,
    hostPc: rtcConnection(link.serverSock).pc,
  };
}

// The first byte of each reliable message queued on sock, in order, once
// there are n of them
async function reliableBytes(sock: QSocket, n: number) {
  await waitFor(
    () => rtcConnection(sock).pendingMessages.length >= n,
    2000,
    n + " messages",
  );
  return drain(sock).slice(0, -1).map((m) => m.ret + ":" + m.payload[0]).join();
}

// Both ends see the path fail; returns once the joiner's restart reconnects
async function failAndRecover(
  guestPc: FakePeer,
  hostPc: FakePeer,
  during = () => {},
) {
  const restarts = guestPc.restarts;
  hostPc.fail();
  guestPc.fail();
  during();
  await waitFor(
    () =>
      guestPc.restarts === restarts + 1 &&
      guestPc.connectionState === "connected" &&
      hostPc.connectionState === "connected",
    2000,
    "ICE restart",
  );
}

Deno.test("RTC: an ICE restart keeps the session: same socket, no reconnect, no lost reliable messages", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock, guestPc, hostPc, lobby } = await connectPair();
    await delay(10); // the first candidates
    const signalled = lobby.log.length;
    const send = (n: number) => {
      assertEqual(rtc.rtcQSendMessage(sock, message([n])), 1, "guest send");
      assertEqual(
        rtc.rtcQSendMessage(serverSock, message([n + 10])),
        1,
        "host send",
      );
    };

    send(1);
    await failAndRecover(guestPc, hostPc, () => send(2));
    send(3);

    assertEqual(await reliableBytes(serverSock, 3), "1:1,1:2,1:3", "to host");
    assertEqual(await reliableBytes(sock, 3), "1:11,1:12,1:13", "to guest");
    assertEqual(rtcConnection(sock).pc, guestPc, "same guest peer connection");
    assertEqual(
      rtcConnection(serverSock).pc,
      hostPc,
      "same host peer connection",
    );
    assertEqual(FakeRTCPeerConnection.instances.length, 2, "no new ones");
    assertEqual(svCheckForNewClients().length, 0, "no new client");
    assertEqual(lobby.log.length, signalled, "nothing through the lobby");
    assert(
      hostPc.candidatesAdded.length >= 2 && guestPc.candidatesAdded.length >= 2,
      "restart candidates crossed the data channel",
    );

    // The failure no longer counts down once the connection is back
    assertEqual(rtcConnection(sock).failTimer, null, "guest still connected");
    assertEqual(
      rtcConnection(serverSock).failTimer,
      null,
      "host still connected",
    );

    await failAndRecover(guestPc, hostPc);
    send(4);
    assertEqual(await reliableBytes(serverSock, 1), "1:4", "after a second");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a joiner disconnected for a while restarts ICE; one that recovers first does not", async () => {
  const teardown = setup();
  try {
    const { guestPc, hostPc } = await connectPair();

    guestPc.disconnect();
    guestPc._setState("connected");
    await delay(150);
    assertEqual(guestPc.restarts, 0, "recovered by itself");

    // The host never offers: only the joiner does
    hostPc.disconnect();
    await delay(150);
    assertEqual(hostPc.restarts, 0, "host waits for the joiner");

    guestPc.disconnect();
    await waitFor(
      () => guestPc.connectionState === "connected" && guestPc.restarts === 1,
      2000,
      "restart",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: on a dead path the ICE restart is given up and the connection ends", async () => {
  const teardown = setup();
  try {
    rtc.rtcSetTimeouts({ iceRestartMs: 100 });
    const { sock, serverSock, guestPc, hostPc } = await connectPair();
    for (const end of [sock, serverSock]) {
      rtcConnection(end).reliable.pathDown = true;
      rtcConnection(end).unreliable.pathDown = true;
    }

    await captureOutput(async () => {
      hostPc.fail();
      guestPc.fail();
      assertEqual(rtc.rtcQGetMessage(serverSock), 0, "waits for a restart");
      await delay(150);
    });
    assertEqual(guestPc.restarts, 1, "the joiner tried");
    assertEqual(rtc.rtcQGetMessage(sock), -1, "guest ends");
    assertEqual(rtc.rtcQGetMessage(serverSock), -1, "host ends");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a host ignores ICE restarts that come too close together", async () => {
  const teardown = setup();
  try {
    rtc.rtcSetTimeouts({ iceRestartMinMs: 60000 });
    const { guestPc, hostPc } = await connectPair();
    await failAndRecover(guestPc, hostPc);
    const taken = hostPc.remoteDescription;
    assertExists(taken, "the restart's offer");

    guestPc.disconnect();
    await waitFor(() => guestPc.restarts === 2, 2000, "second offer");
    await delay(30);
    assertEqual(hostPc.remoteDescription?.sdp, taken.sdp, "not applied");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a flood of in-band signals drops the peer", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock } = await connectPair();
    const signal = JSON.stringify({ kind: "candidate", id: 0, data: null });
    const { output } = await captureOutput(async () => {
      for (let i = 0; i <= 128; i++) rtcConnection(sock).reliable.send(signal);
      await delay(30);
    });
    assert(output.includes("bad signal"), "logged: " + output);
    assertEqual(rtc.rtcQGetMessage(serverSock), -1, "dropped");
  } finally {
    await teardown();
  }
});

const turnServers = (name: string) => [{
  urls: "turn:turn.example.test",
  username: name,
  credential: "c",
}];

// A fake lobby with TURN: credentials last lifetimeMs, and renewals are
// numbered. fail makes that many renewals reject first.
function makeTurnLobby(lifetimeMs: number, fail = 0) {
  const renewals: { code: string; at: number }[] = [];
  const lobby = Object.assign(makeLobby(), { renewals });
  lobby.iceServers = () => turnServers("u" + lobby.renewals.length);
  lobby.iceLifetimeMs = () => lifetimeMs;
  lobby.renewIce = (code) => {
    lobby.renewals.push({ code, at: performance.now() });
    if (fail-- > 0) return Promise.reject(new Error("lobby unreachable"));
    return Promise.resolve(turnServers("u" + lobby.renewals.length));
  };
  return lobby;
}

Deno.test("RTC: a joiner renews TURN credentials before they expire and restarts ICE onto them", async () => {
  const teardown = setup();
  try {
    const lifetimeMs = 800;
    const lobby = makeTurnLobby(lifetimeMs);
    const started = performance.now();
    const { sock, serverSock, guestPc, hostPc } = await connectPair(lobby);
    assertEqual(guestPc.config.iceServers?.[0].username, "u0", "first ones");

    await waitFor(() => guestPc.restarts === 1, 2000, "renewal");
    assert(
      lobby.renewals[0].at - started < lifetimeMs,
      "before the credentials expired",
    );
    assertEqual(lobby.renewals[0].code, ROOM, "for this room");
    assertEqual(
      guestPc.configurations[0].iceServers?.[0].username,
      "u1",
      "joiner moved to the fresh ones",
    );
    await waitFor(
      () => hostPc.configurations.length === 1,
      1000,
      "host config",
    );
    assertEqual(
      hostPc.configurations[0].iceServers?.[0].username,
      "u1",
      "host answers with its newest",
    );

    assertEqual(rtc.rtcQSendMessage(sock, message([7])), 1, "send");
    assertEqual(await reliableBytes(serverSock, 1), "1:7", "same session");
    await waitFor(() => guestPc.restarts === 2, 2000, "and again");
    assertEqual(FakeRTCPeerConnection.instances.length, 2, "no reconnect");

    rtc.rtcClose(sock);
    const renewals = lobby.renewals.length;
    await delay(lifetimeMs);
    assertEqual(lobby.renewals.length, renewals, "stops with the connection");
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a joiner given STUN only by a TURN lobby still renews", async () => {
  const teardown = setup();
  try {
    const lobby = makeTurnLobby(200);
    lobby.iceServers = () => [{ urls: "stun:stun.example.test" }];
    const { guestPc } = await connectPair(lobby);
    await waitFor(() => guestPc.restarts === 1, 2000, "renewal");
    assertEqual(
      guestPc.configurations[0].iceServers?.[0].username,
      "u1",
      "moved onto TURN",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: a failed credential renewal is retried and keeps the old servers meanwhile", async () => {
  const teardown = setup();
  try {
    const lobby = makeTurnLobby(600, 1);
    const { guestPc } = await connectPair(lobby);
    await waitFor(() => lobby.renewals.length === 1, 2000, "first try");
    await delay(5);
    assertEqual(guestPc.configurations.length, 0, "old servers kept");
    assertEqual(guestPc.restarts, 0, "no restart without fresh ones");
    await waitFor(() => guestPc.restarts === 1, 2000, "retry");
    assertEqual(
      guestPc.configurations[0].iceServers?.[0].username,
      "u2",
      "the retry's credentials",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: the connect deadline gives up when no answer comes", async () => {
  const teardown = setup();
  try {
    rtc.rtcSetTimeouts({ connectMs: 150 });
    const lobby = makeLobby({ relay: false });
    rtc.rtcSetSignaller(lobby);
    const freeBefore = freeSocketCount();

    const watch = watchConnectFailure();
    let result, output;
    try {
      ({ result, output } = await captureOutput(() =>
        rtc.rtcConnect("rtc:" + ROOM)
      ));
    } finally {
      watch.restore();
    }
    // A room address is not in the page URL: the failure leaves it alone
    assertEqual(
      watch.calls.join(),
      "key_menu,error: Connection timed out - the host may have left [host]",
      "menu only",
    );
    assertEqual(result, null, "connect failed");
    assert(output.includes("timed out"), "timeout logged: " + output);
    assertEqual(freeSocketCount(), freeBefore, "no socket allocated");
    assertEqual(
      FakeRTCPeerConnection.instances[0].closed,
      true,
      "peer connection closed",
    );
    assertEqual(
      rtc.rtcGetStatsForTest().client,
      false,
      "no client connection left",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: an aborted connect ends at once, with no error", async () => {
  const teardown = setup();
  try {
    const lobby = makeLobby({ relay: false }); // no answer ever comes
    rtc.rtcSetSignaller(lobby);
    const freeBefore = freeSocketCount();

    // Once while the attempt waits for an answer, once before it exists
    for (const offered of [true, false]) {
      lobby.log.length = 0;
      const { result, output } = await captureOutput(async () => {
        const settled: (QSocket | null)[] = [];
        const connecting = rtc.rtcConnect("rtc:" + ROOM).then((sock) => {
          settled.push(sock);
        });
        if (offered) {
          await waitFor(
            () => lobby.log.some((m) => m.kind === "offer"),
            1000,
            "offer",
          );
        }
        netMain.netAbortConnect();
        await waitFor(() => settled.length > 0, 500, "connect settles");
        await connecting;
        return settled[0];
      });
      assertEqual(result, null, "no socket");
      assert(output.includes("failed") === false, "no failure: " + output);
      assert(output.includes("timed out") === false, "no timeout: " + output);
      assertEqual(
        lobby.log.some((m) => m.kind === "offer"),
        offered,
        "offer sent",
      );
    }

    assertEqual(freeSocketCount(), freeBefore, "no socket allocated");
    assertEqual(
      rtc.rtcGetStatsForTest().client,
      false,
      "no client connection left",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC: bad addresses, no lobby, and NET_Connect routing", async () => {
  const teardown = setup();
  try {
    assertEqual(rtc.rtcIsRoomAddress("rtc:ABC"), true, "rtc: address");
    assertEqual(rtc.rtcIsRoomAddress("RTC:ABC"), true, "any case");
    assertEqual(rtc.rtcIsRoomAddress("rtc:"), false, "no code");
    assertEqual(
      rtc.rtcIsRoomAddress("wss://host/mp"),
      false,
      "websocket address",
    );

    rtc.rtcSetSignaller(makeLobby());
    let r = await captureOutput(() => rtc.rtcConnect("rtc:bad code!"));
    assertEqual(r.result, null, "bad code refused");
    assert(r.output.includes("bad room address"), "logged: " + r.output);

    rtc.rtcSetSignaller(null);
    r = await captureOutput(() => rtc.rtcConnect("rtc:" + ROOM));
    assertEqual(r.result, null, "no lobby refused");
    assert(r.output.includes("no lobby"), "logged: " + r.output);
    assertEqual(
      FakeRTCPeerConnection.instances.length,
      0,
      "no peer connection made",
    );

    // netInit did not register the driver here, so an rtc: address must
    // fail instead of falling through to WebSocket
    r = await captureOutput(() => netMain.netConnect("rtc:" + ROOM));
    assertEqual(r.result, null, "NET_Connect refused");
    assert(r.output.includes("WebRTC not available"), "logged: " + r.output);
  } finally {
    await teardown();
  }
});

Deno.test("RTC: RTC_Init fails without RTCPeerConnection", async () => {
  using _none = stubGlobal("RTCPeerConnection", undefined);
  const { result } = await captureOutput(() => rtc.rtcInit(RTC_LEVEL));
  assertEqual(result, false, "RTC_Init without RTCPeerConnection");
});

// A message of n bytes whose every byte depends on its offset
function patternMessage(n: number) {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 7 + (i >> 8)) & 0xff;
  return { data: bytes, cursize: n };
}

async function receivePattern(sock: QSocket, n: number, what: string) {
  await waitFor(
    () => rtcConnection(sock).pendingMessages.length > 0,
    1000,
    what,
  );
  assertEqual(rtc.rtcQGetMessage(sock), 1, what + " is reliable");
  assertEqual(netMessage.cursize, n, what + " size");
  const expected = patternMessage(n).data;
  for (let i = 0; i < n; i++) {
    if (netMessage.data[i] !== expected[i]) {
      throw new Error(what + ": byte " + i + " differs");
    }
  }
}

Deno.test("RTC: a NET_MAXMESSAGE (64000-byte) reliable message fits one data-channel message both ways", async () => {
  const teardown = setup();
  try {
    const { sock, serverSock } = await connect();
    const size = net_framing.NET_MAXMESSAGE;
    assertEqual(size, 64000, "NET_MAXMESSAGE");

    assertEqual(
      rtc.rtcQSendMessage(serverSock, patternMessage(size)),
      1,
      "host sends",
    );
    await receivePattern(sock, size, "host -> joiner");

    assertEqual(
      rtc.rtcQSendMessage(sock, patternMessage(size)),
      1,
      "joiner sends",
    );
    await receivePattern(serverSock, size, "joiner -> host");

    const { result } = await captureOutput(() =>
      rtc.rtcQSendMessage(serverSock, patternMessage(size + 1))
    );
    assertEqual(result, -1, "host refuses NET_MAXMESSAGE + 1");
  } finally {
    await teardown();
  }
});

// As svDropClient leaves a client of the helper above
function drop(sock: QSocket) {
  rtc.rtcClose(sock);
  net_qsocket.netFreeQSocket(sock);
  svs.clients[0].active = false;
  netState.netActiveConnections--;
}

// What `kick` does (svKickF, netRefuse)
Deno.test("RTC: a refused joiner stays out until the room ends; another browser gets in", async () => {
  const teardown = setup({ maxclients: 1 });
  const { netPort } = net_framing;
  const giveUp = netPort.giveUpReconnect;
  const gaveUp: string[] = [];
  netPort.giveUpReconnect = (reason) => gaveUp.push(reason) > 0;
  const rejoin = () => captureOutput(() => rtc.rtcConnect("rtc:" + ROOM));
  try {
    const { serverSock } = await connect();
    rtc.rtcRefuse(serverSock);

    // its slot is still taken: "removed" comes before "Server is full",
    // which a joiner would retry
    rtc.rtcSetSignaller(makeLobby());
    const typed = await rejoin();
    assertEqual(typed.result, null, "refused");
    assert(typed.output.includes("The host removed you"), typed.output);
    assertEqual(gaveUp.length, 0, "a typed code has no retry to end");
    drop(serverSock);

    const watch = watchConnectFailure(true);
    try {
      assertEqual((await rejoin()).result, null, "refused again");
    } finally {
      watch.restore();
    }
    assertEqual(
      gaveUp.join(),
      "The host removed you",
      "retries end",
    );

    // a reload keeps the certificate in IndexedDB; without it, as in a
    // private window, the joiner is someone new
    rtcForgetRoomCertificatesForTest();
    const other = await connect();
    assert(other.serverSock !== null, "another browser gets in");

    rtc.rtcRefuse(other.serverSock);
    drop(other.serverSock);
    rtc.rtcForgetRefused();
    await connect();
  } finally {
    netPort.giveUpReconnect = giveUp;
    await teardown();
  }
});
