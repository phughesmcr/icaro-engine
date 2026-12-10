// A room (maxplayers above 1) whose server runs in a real module Worker
// (src/app/server_worker.ts), with the headless host as its page: the Worker
// keeps its own clock, and a joiner's WebRTC channels, which the page holds,
// reach it through the relay (net_rtcrelay.ts). Its own file: the page's
// WebRTC driver runs on the fake peer connections, set up before the host.

import { assert, assertEqual } from "../support/assert.js";
import { FakeRTCPeerConnection } from "../support/fake_webrtc.js";
import { captureOutput, delay, waitFor } from "../support/net_driver.js";

globalThis.RTCPeerConnection = FakeRTCPeerConnection;

const {
  HEADLESS_FRAMETIME,
  headless_frame,
  headless_init,
  headless_map,
  headless_server_worker,
} = await import("../../src/app/headless_host.ts");
const { contentGame } = await import("../../src/app/client_games.ts");
const { cl, cls } = await import("../../src/core/client/client.ts");
const { SIGNONS } = await import("../../src/core/host/client_host.ts");
const { cbufAddText } = await import("../../src/core/console/cmd.ts");
const { client_host_state } = await import(
  "../../src/core/host/client_host.ts"
);
const { localServer } = await import("../../src/core/host/local_server.ts");
const { net_state } = await import("../../src/core/net/net_state.ts");
const rtc = await import("../../src/platform/browser/net/net_webrtc.ts");
const { WT_BuildHelloFrame, WT_HANDSHAKE_REJECT, WT_ParseHandshakeReply } =
  await import("../../src/platform/net/net_framing.ts");
const { GD_BASE_MAPS } = await import("../../gamedata/game_data.ts");
const { TD_WithBasePak } = await import("../support/test_data.js");

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const ROOM = "ROOM1";

/** Runs frames, with the event loop between them, until until() or max. */
async function framesUntil(until, max, what) {
  for (let i = 0; i < max; i++) {
    if (until()) return i;
    headless_frame();
    await nextTask();
  }
  if (until() === false) throw new Error(what + " after " + max + " frames");
  return max;
}

/** A lobby between the page (the room) and joiners in this same module. */
function lobby(joinerId) {
  return {
    send(to, kind, data) {
      const from = to === ROOM ? joinerId : ROOM;
      setTimeout(() => rtc.RTC_HandleSignal(from, kind, data), 1);
    },
    iceServers: () => Promise.resolve([]),
  };
}

async function join(joinerId) {
  rtc.RTC_SetSignaller(lobby(joinerId));
  return await captureOutput(() => rtc.RTC_Connect("rtc:" + ROOM));
}

/**
 * A joiner played by hand: its own peer connection offers to the page, its
 * reliable channel says hello; resolves to the server's reply.
 */
async function rawHello(joinerId) {
  const answers = [];
  rtc.RTC_SetSignaller({
    send(to, kind, data) {
      if (to === joinerId && kind === "answer") answers.push(data);
    },
    iceServers: () => Promise.resolve([]),
  });
  const pc = new FakeRTCPeerConnection();
  const reliable = pc.createDataChannel("reliable", { ordered: true });
  pc.createDataChannel("unreliable", { ordered: false, maxRetransmits: 0 });
  reliable.binaryType = "arraybuffer";
  const received = [];
  reliable.onmessage = (event) => received.push(new Uint8Array(event.data));
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  rtc.RTC_HandleSignal(joinerId, "offer", offer);
  await waitFor(() => answers.length > 0, 1000, "answer to " + joinerId);
  await pc.setRemoteDescription(answers[0]);
  await waitFor(() => reliable.readyState === "open", 1000, "channel open");
  reliable.send(WT_BuildHelloFrame().subarray(2).slice());
  await waitFor(() => received.length > 0, 2000, "reply to " + joinerId);
  return received[0];
}

Deno.test("a room's server in a Worker keeps its own time and takes joiners the page relays", async () => {
  await TD_WithBasePak((pak) =>
    headless_init(contentGame, { pak, server_worker: true })
  );
  const worker = headless_server_worker();
  assert(worker !== null, "no server Worker");
  // The headless page registers no browser transports: its WebRTC driver
  // is started here, as NET_Init would
  assertEqual(rtc.RTC_Init(5), true, "the page's WebRTC driver");
  // The page ends a lobby room through onServerShutdown; count the calls
  const clhost = client_host_state.host;
  assert(clhost !== null, "no client host");
  const onServerShutdown = clhost.onServerShutdown;
  let roomEnds = 0;
  clhost.onServerShutdown = () => {
    roomEnds++;
    onServerShutdown();
  };
  try {
    cbufAddText("maxplayers 2\n");
    await framesUntil(
      () => localServer().maxClients === 2 && net_state.listening === true,
      200,
      "maxplayers didn't reach the Worker, or the page isn't listening",
    );
    rtc.RTC_Listen(true); // NET_Listen_f's, for the driver started here
    await headless_map(GD_BASE_MAPS.hub, 5000);
    assertEqual(cls.signon, SIGNONS, "the host's client signed on");
    assertEqual(localServer().activeClients, 1, "the host alone");

    // The room's clock runs without the page's frames: after a pause, a few
    // frames, far less time than the pause, catch the client up
    const start = cl.mtime[0];
    await delay(600);
    const frames = await framesUntil(
      () => cl.mtime[0] > start + 0.4,
      10,
      "the server's time stopped with the page's frames",
    );
    assert(
      frames * HEADLESS_FRAMETIME < 0.4,
      "the frames ran the time: " + frames,
    );

    // A joiner: the page answers its offer, the Worker's server its hello
    const first = await join("joiner1");
    const sock = first.result;
    assert(sock !== null, "joiner accepted: " + first.output);
    await waitFor(
      () => localServer().activeClients === 2,
      2000,
      "the Worker's server took the joiner",
    );
    await waitFor(
      () => sock.driverdata.pendingMessages.length > 0,
      2000,
      "the server's messages reach the joiner",
    );

    // The room is full: the Worker's server refuses a second joiner's hello
    // (played by hand: this module's driver has one client connection)
    const reply = WT_ParseHandshakeReply(await rawHello("joiner2"));
    assertEqual(reply.status, WT_HANDSHAKE_REJECT, "second joiner refused");
    assert(reply.reason.includes("Server is full"), reply.reason);
    assertEqual(localServer().activeClients, 2, "the first stays");

    // The joiner leaves: the Worker's server drops it
    rtc.RTC_Close(sock);
    await waitFor(
      () => localServer().activeClients === 1,
      5000,
      "the server dropped the joiner",
    );

    // A level change keeps the room: the page doesn't end it
    const spawns = localServer().spawnCount;
    const endsBefore = roomEnds;
    cbufAddText("changelevel " + GD_BASE_MAPS.hub + "\n");
    await framesUntil(
      () => localServer().spawnCount > spawns && cls.signon === SIGNONS,
      3000,
      "changelevel didn't finish",
    );
    assertEqual(roomEnds, endsBefore, "a changelevel ended the room");

    // Back to single player: the page's frames run the server again
    cbufAddText("disconnect\nmaxplayers 1\n");
    await framesUntil(
      () =>
        localServer().active === false && localServer().maxClients === 1 &&
        net_state.listening === false,
      400,
      "maxplayers 1 didn't stop the room",
    );
    assert(roomEnds > endsBefore, "disconnect didn't end the room");
    await headless_map(GD_BASE_MAPS.hub, 3000);
    const before = cl.mtime[0];
    await delay(300);
    for (let i = 0; i < 3; i++) {
      headless_frame();
      await nextTask();
    }
    assert(
      cl.mtime[0] - before < 0.2,
      "single player keeps the page's time: " + (cl.mtime[0] - before),
    );
  } finally {
    clhost.onServerShutdown = onServerShutdown;
    worker.stop();
    rtc.RTC_SetSignaller(null);
    rtc.RTC_Shutdown();
    await delay(30);
  }
});
