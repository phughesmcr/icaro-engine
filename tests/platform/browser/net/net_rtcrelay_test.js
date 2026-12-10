// The WebRTC relay for a server in a Worker (net_rtcrelay.ts): the page keeps
// the joiner's peer connection and relays its channels over a MessageChannel,
// and the host's side runs on proxies of them (net_webrtc.ts RTC_AdoptPeer).
// Here both halves share one module of the driver, as page and Worker would
// each have their own; the joiner is the same driver's client.

import { assert, assertEqual } from "../../../support/assert.js";

await import("../../../../src/render/gl_rsurf.ts");

const rtc = await import("../../../../src/platform/browser/net/net_webrtc.ts");
const relayModule = await import(
  "../../../../src/platform/browser/net/net_rtcrelay.ts"
);
const { NET_RegisterBrowserTransports } = await import(
  "../../../../src/app/net_browser.ts"
);
NET_RegisterBrowserTransports();
const { svc_disconnect } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const { FakeRTCPeerConnection } = await import(
  "../../../support/fake_webrtc.js"
);
const {
  captureOutput,
  delay,
  message,
  net_message,
  setupNetServer,
  svCheckForNewClients,
  waitFor,
} = await import("../../../support/net_driver.js");

const { RTCRelay_IsMessage, RTCRelay_Page, RTCRelay_Worker } = relayModule;

globalThis.RTCPeerConnection = FakeRTCPeerConnection;
const RTC_LEVEL = 1;
assertEqual(rtc.RTC_Init(RTC_LEVEL), true, "RTC_Init");
rtc.RTC_SetTimeouts({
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
  return {
    log: [],
    relay: true,
    send(to, kind, data) {
      this.log.push({ to, kind, data });
      if (this.relay === false) return;
      const from = to === ROOM ? joinerId : ROOM;
      setTimeout(() => rtc.RTC_HandleSignal(from, kind, data), 1);
    },
    iceServers: () => Promise.resolve([{ urls: "stun:stun.example.test" }]),
  };
}

/** The page's relay and the Worker's, joined by a MessageChannel. */
function setup({ maxclients = 2 } = {}) {
  const restore = setupNetServer({
    checkNewConnections: rtc.RTC_CheckNewConnections,
    maxclients,
    sockets: 8,
  });
  rtc.RTC_Listen(true);
  FakeRTCPeerConnection.instances.length = 0;
  const channel = new MessageChannel();
  const page = RTCRelay_Page((m, t) => channel.port1.postMessage(m, t));
  const worker = RTCRelay_Worker((m, t) => channel.port2.postMessage(m, t));
  channel.port1.onmessage = (e) => {
    assert(RTCRelay_IsMessage(e.data), "a relay message");
    page.handle(e.data);
  };
  channel.port2.onmessage = (e) => worker.handle(e.data);
  rtc.RTC_SetHostRelay(page.relay);
  return {
    page,
    worker,
    async teardown() {
      rtc.RTC_SetHostRelay(null);
      rtc.RTC_Shutdown();
      assertEqual(rtc.RTC_Init(RTC_LEVEL), true, "RTC_Init again");
      rtc.RTC_SetSignaller(null);
      await delay(30);
      channel.port1.close();
      channel.port2.close();
      restore();
    },
  };
}

async function connect(joinerId = "joiner1") {
  rtc.RTC_SetSignaller(makeLobby(joinerId));
  const sock = await rtc.RTC_Connect("rtc:" + ROOM);
  assert(sock != null, "joiner connected");
  let serverSock = null;
  await waitFor(
    () => {
      [serverSock] = svCheckForNewClients();
      return serverSock != null;
    },
    1000,
    "the server took the joiner",
  );
  return { sock, serverSock };
}

function drain(sock) {
  const out = [];
  for (;;) {
    const ret = rtc.RTC_QGetMessage(sock);
    if (ret <= 0) {
      out.push(ret);
      return out;
    }
    out.push(Array.from(net_message.data.slice(0, net_message.cursize)));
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

    rtc.RTC_QSendMessage(serverSock, message([1, 2, 3]));
    rtc.RTC_SendUnreliableMessage(serverSock, message([4, 5]));
    await waitFor(
      () => sock.driverdata.pendingMessages.length >= 2,
      1000,
      "the joiner got both",
    );
    const got = drain(sock);
    assertEqual(got[0].join(), "1,2,3", "reliable");
    assertEqual(got[1].join(), "4,5", "unreliable");

    rtc.RTC_QSendMessage(sock, message([7, 8]));
    rtc.RTC_SendUnreliableMessage(sock, message([9]));
    let back = [];
    await waitFor(
      () => {
        back = back.concat(drain(serverSock).filter((m) => m !== 0));
        return back.length >= 2;
      },
      1000,
      "the server got both",
    );
    assertEqual(back[0].join(), "7,8", "reliable from the joiner");
    assertEqual(back[1].join(), "9", "unreliable from the joiner");

    await waitFor(
      () => t.worker.spareBuffers > 0,
      1000,
      "the page sent the send buffers back",
    );
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: the server behind the relay rejects a joiner when full", async () => {
  const t = setup({ maxclients: 1 });
  try {
    await connect("joiner1");
    rtc.RTC_SetSignaller(makeLobby("joiner2"));
    const { result, output } = await captureOutput(() =>
      rtc.RTC_Connect("rtc:" + ROOM)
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
    hostPc.channels.find((c) => c.label === "reliable").bufferedAmount = 4096;
    const proxy = first.serverSock.driverdata.reliable;
    rtc.RTC_QSendMessage(first.serverSock, message([svc_disconnect]));
    rtc.RTC_Close(first.serverSock);
    assertEqual(proxy.readyState, "closing", "the Worker closes at once");
    await waitFor(
      () => first.sock.driverdata.dead === true,
      1000,
      "the joiner sees the close",
    );
    const got = drain(first.sock);
    assertEqual(got[0].join(), String(svc_disconnect), "disconnect first");
    assertEqual(got[1], -1, "then the end");
    await waitFor(
      () => t.page.joiners === 0 && t.worker.joiners === 0,
      1000,
      "both halves let it go",
    );

    const second = await connect("joiner2");
    rtc.RTC_Close(second.sock);
    let last = 0;
    await waitFor(
      () => {
        last = rtc.RTC_QGetMessage(second.serverSock);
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
  const posts = [];
  const attached = [];
  const worker = RTCRelay_Worker(
    (m) => posts.push({ ...m }),
    () => ({ attach: (channel) => attached.push(channel) }),
  );
  worker.handle({ t: "rtc", k: "join", id: 1, address: "rtc:peer9" });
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
  assertEqual(posts[0].data.byteLength, 512, "a power-of-two buffer");

  worker.handle({
    t: "rtc",
    k: "ack",
    id: 1,
    r: true,
    n: 300,
    amount: 5000,
    b: posts[0].data,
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

    rtc.RTC_QSendMessage(sock, message([6]));
    let back = [];
    await waitFor(
      () => {
        back = back.concat(drain(serverSock).filter((m) => m !== 0));
        return back.length >= 1;
      },
      1000,
      "the server still hears the joiner",
    );
    assertEqual(back[0].join(), "6");
    assert(back.includes(-1) === false, "not dropped");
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
    rtc.RTC_SetSignaller(lobby);

    // a joiner that opens its channels and never says hello
    const pc = new FakeRTCPeerConnection();
    const reliable = pc.createDataChannel("reliable", { ordered: true });
    pc.createDataChannel("unreliable", { ordered: false, maxRetransmits: 0 });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    rtc.RTC_HandleSignal("other", "offer", offer);
    await waitFor(
      () => lobby.log.some((m) => m.to === "other" && m.kind === "answer"),
      1000,
      "answer",
    );
    await pc.setRemoteDescription(
      lobby.log.find((m) => m.to === "other" && m.kind === "answer").data,
    );
    await waitFor(
      () => reliable.readyState === "open" && t.worker.joiners === 2,
      1000,
      "the second joiner relayed",
    );

    rtc.RTC_Listen(false);
    await waitFor(
      () => t.page.joiners === 1 && t.worker.joiners === 1,
      1000,
      "the joiner still saying hello dropped",
    );
    assertEqual(rtc.RTC_QGetMessage(serverSock), 0, "the accepted one kept");
    assertEqual(rtc.RTC_CanSendMessage(serverSock), true, "and usable");
  } finally {
    await t.teardown();
  }
});

Deno.test("relay: a joiner adopted while the server isn't listening is closed once", async () => {
  const t = setup();
  try {
    rtc.RTC_Listen(false);
    const posts = [];
    const worker = RTCRelay_Worker((m) => posts.push({ ...m }));
    worker.handle({ t: "rtc", k: "join", id: 1, address: "rtc:peer99" });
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
