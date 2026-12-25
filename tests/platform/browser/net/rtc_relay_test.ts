// The WebRTC relay for a server in a Worker (rtc_relay.ts): the page keeps
// the joiner's peer connection and relays its channels over a MessageChannel,
// and the host's side runs on proxies of them (webrtc.ts rtcAdoptPeer).
// Here both halves share one module of the driver, as page and Worker would
// each have their own; the joiner is the same driver's client.

import type { RTCChannelLike } from "../../../../src/platform/browser/net/webrtc.ts";
import type { RTCRelayMessage } from "../../../../src/platform/browser/net/rtc_relay.ts";
import type { NetReceived, QSocket } from "../../../../src/net/framing.ts";
import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import {
  answerTo,
  rtcConnection,
  type Signal,
} from "../../../support/rtc_connection.ts";
import { stubGlobal } from "../../../support/stub_global.ts";

await import("../../../../src/render/world_surfaces.ts");

const rtc = await import("../../../../src/platform/browser/net/webrtc.ts");
const relayModule = await import(
  "../../../../src/platform/browser/net/rtc_relay.ts"
);
const { netRegisterBrowserTransports } = await import(
  "../../../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const { svc_disconnect } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const { FakeRTCPeerConnection } = await import(
  "../../../support/fake_webrtc.ts"
);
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

const { rtcRelayIsMessage, rtcRelayPage, rtcRelayWorker } = relayModule;

stubGlobal("RTCPeerConnection", FakeRTCPeerConnection);
const RTC_LEVEL = 1;
assertEqual(rtc.rtcInit(RTC_LEVEL), true, "RTC_Init");
rtc.rtcSetTimeouts({
  connectMs: 1500,
  handshakeMs: 5000,
  hostHelloMs: 5000,
  pendingAcceptMs: 5000,
  closeFlushMs: 300,
  iceDisconnectMs: 100,
  iceRestartMs: 5000,
  iceRestartMinMs: 1,
  iceRetryMs: 50,
});

const ROOM = "ROOM1";

// relay: false leaves the host's answers to a joiner played by hand
function makeLobby(joinerId = "joiner1") {
  const log: Signal[] = [];
  return {
    log,
    relay: true,
    send(to: string, kind: Signal["kind"], data: Signal["data"]) {
      log.push({ to, kind, data });
      if (this.relay === false) return;
      const from = to === ROOM ? joinerId : ROOM;
      setTimeout(() => rtc.rtcHandleSignal(from, kind, data), 1);
    },
    iceServers: () => Promise.resolve([{ urls: "stun:stun.example.test" }]),
  };
}

/** The page's relay and the Worker's, joined by a MessageChannel. */
function setup({ maxclients = 2 } = {}) {
  const restore = setupNetServer({
    checkNewConnections: rtc.rtcCheckNewConnections,
    maxclients,
    sockets: 8,
  });
  rtc.rtcListen(true);
  FakeRTCPeerConnection.instances.length = 0;
  const channel = new MessageChannel();
  const page = rtcRelayPage((m, t) => channel.port1.postMessage(m, t));
  const worker = rtcRelayWorker((m, t) => channel.port2.postMessage(m, t));
  channel.port1.onmessage = (e) => {
    assert(rtcRelayIsMessage(e.data), "a relay message");
    page.handle(e.data);
  };
  // workerDelayMs holds back what reaches the Worker, as a busy one would
  const t = {
    page,
    worker,
    workerDelayMs: 0,
    async teardown() {
      rtc.rtcSetHostRelay(null);
      rtc.rtcShutdown();
      assertEqual(rtc.rtcInit(RTC_LEVEL), true, "RTC_Init again");
      rtc.rtcSetSignaller(null);
      await delay(30);
      channel.port1.close();
      channel.port2.close();
      restore();
    },
  };
  channel.port2.onmessage = (e) => {
    if (t.workerDelayMs > 0) {
      setTimeout(() => worker.handle(e.data), t.workerDelayMs);
    } else worker.handle(e.data);
  };
  rtc.rtcSetHostRelay(page.relay);
  return t;
}

async function connect(joinerId = "joiner1") {
  rtc.rtcSetSignaller(makeLobby(joinerId));
  const sock = await rtc.rtcConnect("rtc:" + ROOM);
  assertExists(sock, "joiner connected");
  let accepted: QSocket[] = [];
  await waitFor(
    () => {
      accepted = svCheckForNewClients();
      return accepted.length > 0;
    },
    1000,
    "the server took the joiner",
  );
  const [serverSock] = accepted;
  return { sock, serverSock };
}

/** A result of rtcQGetMessage, and the message's bytes when there is one */
interface Received {
  ret: NetReceived;
  payload: number[];
}

/** The messages waiting on `sock`, then the result that ended them */
function drain(sock: QSocket): Received[] {
  const out: Received[] = [];
  for (;;) {
    const ret = rtc.rtcQGetMessage(sock);
    if (ret <= 0) {
      out.push({ ret, payload: [] });
      return out;
    }
    out.push({
      ret,
      payload: Array.from(netMessage.data.slice(0, netMessage.cursize)),
    });
  }
}

Deno.test("relay: a joiner's hello is accepted by the server behind the relay, and packets go both ways", async () => {
  const t = setup();
  try {
    const { sock, serverSock } = await connect();
    assert(/^rtc:peer\d+$/.test(serverSock.address), serverSock.address);
    assertEqual(t.page.joiners, 1, "the page relays one joiner");
    assertEqual(t.worker.joiners, 1, "the Worker holds one");

    assertEqual(
      FakeRTCPeerConnection.instances.length,
      2,
      "peer connections: the joiner's and the page's, none in the Worker",
    );

    rtc.rtcQSendMessage(serverSock, message([1, 2, 3]));
    rtc.rtcSendUnreliableMessage(serverSock, message([4, 5]));
    await waitFor(
      () => rtcConnection(sock).pendingMessages.length >= 2,
      1000,
      "the joiner got both",
    );
    const got = drain(sock);
    assertEqual(got[0].payload.join(), "1,2,3", "reliable");
    assertEqual(got[1].payload.join(), "4,5", "unreliable");

    rtc.rtcQSendMessage(sock, message([7, 8]));
    rtc.rtcSendUnreliableMessage(sock, message([9]));
    let back: Received[] = [];
    await waitFor(
      () => {
        back = back.concat(drain(serverSock).filter((m) => m.ret !== 0));
        return back.length >= 2;
      },
      1000,
      "the server got both",
    );
    assertEqual(back[0].payload.join(), "7,8", "reliable from the joiner");
    assertEqual(back[1].payload.join(), "9", "unreliable from the joiner");

    await waitFor(
      () => t.worker.spareBuffers > 0,
      1000,
      "the page sent the send buffers back",
    );
  } finally {
    await t.teardown();
  }
});

// The page's short wait for a hello whose channel is open times the joiner,
// not the Worker: once the hello is relayed, the offer's deadline applies
Deno.test("relay: a Worker slower to answer than the hello deadline still takes the joiner", async () => {
  const t = setup();
  try {
    rtc.rtcSetTimeouts({ openHelloMs: 300 });
    t.workerDelayMs = 800;
    const { serverSock } = await connect();
    assert(serverSock !== null, "the server took the joiner");
    assertEqual(t.page.joiners, 1, "the page still relays it");
  } finally {
    rtc.rtcSetTimeouts({ openHelloMs: 5000 });
    await t.teardown();
  }
});

Deno.test("relay: the server behind the relay rejects a joiner when full", async () => {
  const t = setup({ maxclients: 1 });
  try {
    await connect("joiner1");
    rtc.rtcSetSignaller(makeLobby("joiner2"));
    const { result, output } = await captureOutput(() =>
      rtc.rtcConnect("rtc:" + ROOM)
    );
    assertEqual(result, null, "the second joiner is refused");
    assert(output.includes("Server is full"), output);
    await waitFor(
      () => t.page.joiners === 1 && t.worker.joiners === 1,
      1000,
      "the refused joiner's relay closed",
    );
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: the server's close drains through the page, and a joiner's close reaches the server", async () => {
  const t = setup();
  try {
    const first = await connect("joiner1");
    // The page's channel never drains: only the page waits for it
    const [, hostPc] = FakeRTCPeerConnection.instances;
    const hostReliable = hostPc.channels.find((c) => c.label === "reliable");
    assertExists(hostReliable, "the page's reliable channel");
    hostReliable.bufferedAmount = 4096;
    const proxy = rtcConnection(first.serverSock).reliable;
    rtc.rtcQSendMessage(first.serverSock, message([svc_disconnect]));
    rtc.rtcClose(first.serverSock);
    assertEqual(proxy.readyState, "closing", "the Worker closes at once");
    await waitFor(
      () => rtcConnection(first.sock).dead === true,
      1000,
      "the joiner sees the close",
    );
    const got = drain(first.sock);
    assertEqual(
      got[0].payload.join(),
      String(svc_disconnect),
      "disconnect first",
    );
    assertEqual(got[1].ret, -1, "then the end");
    await waitFor(
      () => t.page.joiners === 0 && t.worker.joiners === 0,
      1000,
      "both halves let it go",
    );

    const second = await connect("joiner2");
    rtc.rtcClose(second.sock);
    let last: NetReceived = 0;
    await waitFor(
      () => {
        last = rtc.rtcQGetMessage(second.serverSock);
        return last === -1;
      },
      1000,
      "the server sees the joiner go",
    );
    await waitFor(
      () => t.page.joiners === 0 && t.worker.joiners === 0,
      1000,
      "and both halves let it go",
    );
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: a proxy's buffer counts what the page hasn't acked, and stops at the page's limit", () => {
  const posts: RTCRelayMessage[] = [];
  const attached: RTCChannelLike[] = [];
  const worker = rtcRelayWorker(
    (m) => {
      posts.push({ ...m });
    },
    () => ({
      attach: (channel) => {
        attached.push(channel);
      },
    }),
  );
  worker.handle({
    t: "rtc",
    k: "join",
    id: 1,
    address: "rtc:peer9",
    peerKey: null,
  });
  const [reliable, unreliable] = attached;
  assertEqual(reliable.label, "reliable");
  assertEqual(unreliable.label, "unreliable");

  let threw = false;
  try {
    reliable.send(new Uint8Array([1]));
  } catch {
    threw = true;
  }
  assert(threw, "no send before the channel opens");

  let opened = 0;
  reliable.onopen = () => opened++;
  worker.handle({ t: "rtc", k: "open", id: 1, r: true });
  assertEqual(opened, 1, "onopen");
  assertEqual(reliable.readyState, "open");

  reliable.send(new Uint8Array(300));
  reliable.send(new Uint8Array(100));
  assertEqual(reliable.bufferedAmount, 400, "both still on their way");
  assertEqual(posts.length, 2, "posted");
  const [sent] = posts;
  if (sent.k !== "send" || typeof sent.data === "string") {
    throw new Error("the first post is not a buffer to send");
  }
  assertEqual(sent.data.byteLength, 512, "a power-of-two buffer");

  worker.handle({
    t: "rtc",
    k: "ack",
    id: 1,
    r: true,
    n: 300,
    amount: 5000,
    b: sent.data,
  });
  assertEqual(reliable.bufferedAmount, 5100, "the page's buffer and the rest");
  assertEqual(worker.spareBuffers, 1, "the buffer came back");
  worker.handle({ t: "rtc", k: "drain", id: 1, r: true, amount: 0 });
  assertEqual(reliable.bufferedAmount, 100, "drained");

  let messages = 0;
  let closes = 0;
  reliable.onmessage = (event) => {
    if (event.data === "hi") messages++;
  };
  reliable.onclose = () => closes++;
  worker.handle({ t: "rtc", k: "msg", id: 1, r: true, data: "hi" });
  assertEqual(messages, 1, "onmessage");

  reliable.close();
  unreliable.close();
  assertEqual(
    posts.filter((m) => m.k === "close").length,
    1,
    "one close for the joiner",
  );
  worker.handle({ t: "rtc", k: "closed", id: 1 });
  assertEqual(closes, 1, "onclose");
  assertEqual(reliable.readyState, "closed");
  assertEqual(worker.joiners, 0);
});

Deno.test("relay: an ICE restart is answered on the page and the server keeps the joiner", async () => {
  const t = setup();
  try {
    const { sock, serverSock } = await connect();
    const [guestPc, hostPc] = FakeRTCPeerConnection.instances;
    await delay(10); // the first candidates
    const restarts = guestPc.restarts;
    hostPc.fail();
    guestPc.fail();
    await waitFor(
      () =>
        guestPc.restarts === restarts + 1 &&
        guestPc.connectionState === "connected" &&
        hostPc.connectionState === "connected",
      2000,
      "ICE restart",
    );
    assertEqual(t.worker.joiners, 1, "the signals never reached the Worker");

    rtc.rtcQSendMessage(sock, message([6]));
    let back: Received[] = [];
    await waitFor(
      () => {
        back = back.concat(drain(serverSock).filter((m) => m.ret !== 0));
        return back.length >= 1;
      },
      1000,
      "the server still hears the joiner",
    );
    assertEqual(back[0].payload.join(), "6");
    assert(back.every((m) => m.ret !== -1), "not dropped");
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: when the page stops listening, a joiner still saying hello goes and an accepted one stays", async () => {
  const t = setup();
  try {
    const { serverSock } = await connect("joiner1");
    const lobby = makeLobby("other");
    lobby.relay = false;
    rtc.rtcSetSignaller(lobby);

    // a joiner that opens its channels and never says hello
    const pc = new FakeRTCPeerConnection();
    const reliable = pc.createDataChannel("reliable", { ordered: true });
    pc.createDataChannel("unreliable", { ordered: false, maxRetransmits: 0 });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    rtc.rtcHandleSignal("other", "offer", { ...offer });
    await waitFor(
      () => answerTo(lobby.log, "other") !== null,
      1000,
      "answer",
    );
    const answer = answerTo(lobby.log, "other");
    assertExists(answer, "the answer");
    await pc.setRemoteDescription(answer);
    await waitFor(
      () => reliable.readyState === "open" && t.worker.joiners === 2,
      1000,
      "the second joiner relayed",
    );

    rtc.rtcListen(false);
    await waitFor(
      () => t.page.joiners === 1 && t.worker.joiners === 1,
      1000,
      "the joiner still saying hello dropped",
    );
    assertEqual(rtc.rtcQGetMessage(serverSock), 0, "the accepted one kept");
    assertEqual(rtc.rtcCanSendMessage(serverSock), true, "and usable");
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: a joiner adopted while the server isn't listening is closed once", async () => {
  const t = setup();
  try {
    rtc.rtcListen(false);
    const posts: RTCRelayMessage[] = [];
    const worker = rtcRelayWorker((m) => {
      posts.push({ ...m });
    });
    worker.handle({
      t: "rtc",
      k: "join",
      id: 1,
      address: "rtc:peer99",
      peerKey: null,
    });
    assertEqual(
      posts.filter((m) => m.k === "close").length,
      1,
      "one close posted",
    );
    worker.handle({ t: "rtc", k: "closed", id: 1 });
    assertEqual(worker.joiners, 0, "let go");
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: the server behind the relay keeps a refused joiner out", async () => {
  const t = setup();
  try {
    const { serverSock } = await connect("joiner1");
    rtc.rtcRefuse(serverSock);
    rtc.rtcSetSignaller(makeLobby("joiner2")); // the same browser, rejoining
    const { result, output } = await captureOutput(() =>
      rtc.rtcConnect("rtc:" + ROOM)
    );
    assertEqual(result, null, "refused");
    assert(output.includes("The host removed you"), output);
  } finally {
    await t.teardown();
  }
});
