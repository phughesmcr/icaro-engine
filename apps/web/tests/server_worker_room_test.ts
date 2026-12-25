// A room (maxplayers above 1) whose server runs in a real module Worker
// (apps/web/src/server_worker.ts), with the headless host as its page: the Worker
// keeps its own clock, and a joiner's WebRTC channels, which the page holds,
// reach it through the relay (rtc_relay.ts). Its own file: the page's
// WebRTC driver runs on the fake peer connections, set up before the host.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { FakeRTCPeerConnection } from "../../../tests/support/fake_webrtc.ts";
import {
  captureOutput,
  delay,
  waitFor,
} from "../../../tests/support/net_driver.ts";

globalThis.RTCPeerConnection = FakeRTCPeerConnection;

const {
  HEADLESS_FRAMETIME,
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} = await import("../../headless/host.ts");
const { contentGame } = await import("../../../src/games/client_registry.ts");
const { joinMenuPorts } = await import("../../../src/ui/menu/join.ts");
const { cl, cls } = await import("../../../src/client/session.ts");
const { SIGNONS } = await import("../../../src/host/client_port.ts");
const { cbufAddText } = await import("../../../src/console/cmd.ts");
const { conSetAgentHook } = await import("../../../src/console/console.ts");
const { clientHostState } = await import(
  "../../../src/host/client_port.ts"
);
const { localServer } = await import("../../../src/host/local_server.ts");
const { netState } = await import("../../../src/net/globals.ts");
const rtc = await import("../../../src/platform/browser/net/webrtc.ts");
const { netMessage } = await import("../../../src/net/framing.ts");
const { netBuildHello, HANDSHAKE_REJECT, netParseHandshakeReply } =
  await import("../../../src/net/framing.ts");
const { GD_BASE_MAPS } = await import(
  "../../../src/platform/deno/game_data.ts"
);
const { TD_WithBasePak } = await import("../../../tests/support/test_data.ts");

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const ROOM = "ROOM1";

/** Runs frames, with the event loop between them, until until() or max. */
async function framesUntil(until, max, what) {
  for (let i = 0; i < max; i++) {
    if (until()) return i;
    headlessFrame();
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
      setTimeout(() => rtc.rtcHandleSignal(from, kind, data), 1);
    },
    iceServers: () => Promise.resolve([]),
  };
}

async function join(joinerId) {
  rtc.rtcSetSignaller(lobby(joinerId));
  return await captureOutput(() => rtc.rtcConnect("rtc:" + ROOM));
}

/**
 * A joiner played by hand: its own peer connection offers to the page, its
 * reliable channel says hello; resolves to the server's reply.
 */
async function rawHello(joinerId) {
  const answers = [];
  rtc.rtcSetSignaller({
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
  rtc.rtcHandleSignal(joinerId, "offer", offer);
  await waitFor(() => answers.length > 0, 1000, "answer to " + joinerId);
  await pc.setRemoteDescription(answers[0]);
  await waitFor(() => reliable.readyState === "open", 1000, "channel open");
  reliable.send(netBuildHello(crypto.getRandomValues(new Uint8Array(16))));
  await waitFor(() => received.length > 0, 2000, "reply to " + joinerId);
  return received[0];
}

Deno.test("a room's server in a Worker keeps its own time and takes joiners the page relays", async () => {
  await TD_WithBasePak((pak) =>
    headlessInit(contentGame, {
      pak,
      serverWorker: true,
      menuPorts: joinMenuPorts,
    })
  );
  const worker = headlessServerWorker();
  assert(worker !== null, "no server Worker");
  // The headless page registers no browser transports: its WebRTC driver
  // is started here, as netInit would
  assertEqual(rtc.rtcInit(5), true, "the page's WebRTC driver");
  // The page ends a lobby room through onServerShutdown; count the calls
  const clhost = clientHostState.host;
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
      () => localServer().maxClients === 2 && netState.listening === true,
      200,
      "maxplayers didn't reach the Worker, or the page isn't listening",
    );
    rtc.rtcListen(true); // netListenF's, for the driver started here
    await headlessMap(GD_BASE_MAPS.hub, 5000);
    assertEqual(cls.signon, SIGNONS, "the host's client signed on");
    assertEqual(localServer().activeClients, 1, "the host alone");

    // The room's clock runs without the page's frames: after a pause, frames
    // that add up to far less time than the pause catch the client up. The
    // Worker's messages come in their own time, so each frame waits a little
    const start = cl.mtime[0];
    await delay(600);
    const most = Math.floor(0.4 / HEADLESS_FRAMETIME);
    for (let i = 0; i < most && cl.mtime[0] <= start + 0.4; i++) {
      headlessFrame();
      await delay(10);
    }
    assert(
      cl.mtime[0] > start + 0.4,
      "the server's time stopped with the page's frames",
    );

    // The tick is sys_ticrate, whatever host_maxfps says: with 0.05 the
    // server's time only ever moves in whole 50 ms steps
    cbufAddText("host_maxfps 72\nsys_ticrate 0.05\n");
    await delay(100);
    for (let i = 0; i < 5; i++) {
      headlessFrame();
      await delay(10);
    }
    let seen = cl.mtime[0];
    let steps = 0;
    for (let i = 0; i < 100 && steps < 4; i++) {
      headlessFrame();
      await delay(10);
      if (cl.mtime[0] === seen) continue;
      const ticks = (cl.mtime[0] - seen) / 0.05;
      assert(
        Math.abs(ticks - Math.round(ticks)) < 0.02,
        "the server's time moved " + (cl.mtime[0] - seen) + " s, not by 0.05",
      );
      seen = cl.mtime[0];
      steps++;
    }
    assert(steps >= 4, "the server's time didn't move: " + steps);
    cbufAddText("sys_ticrate 0.016666666666666666\n");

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
    const reply = netParseHandshakeReply(await rawHello("joiner2"));
    assertEqual(reply.status, HANDSHAKE_REJECT, "second joiner refused");
    assert(reply.reason.includes("Server is full"), reply.reason);
    assertEqual(localServer().activeClients, 2, "the first stays");

    // The joiner leaves: the Worker's server drops it
    rtc.rtcClose(sock);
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

    // The console's status and kick reach the Worker's server, in deathmatch
    // (maxplayers set it), where a client's kick is ignored: the page's own
    // server has no map and no players
    const third = await join("joiner3");
    assert(third.result !== null, "joiner accepted: " + third.output);
    await waitFor(
      () => localServer().activeClients === 2,
      2000,
      "the Worker's server took the joiner",
    );
    let output = "";
    conSetAgentHook((text) => output += text);
    try {
      cbufAddText("status\n");
      await waitFor(
        () => (headlessFrame(), output.includes("#2 ")),
        5000,
        "status didn't come back from the Worker's server",
      );
      assert(output.includes("map:     " + GD_BASE_MAPS.hub), output);
      assert(output.includes("2 active"), output);
      // the host's own row
      assert(/#1 +player[^\n]*\n +LOCAL/.test(output), output);
      // the host's own slot is refused, as on a server in this thread
      cbufAddText("kick # 1\n");
      await waitFor(
        () => (headlessFrame(), output.includes("Can't kick yourself")),
        5000,
        "the Worker's server didn't refuse the host's own kick",
      );
      assertEqual(localServer().activeClients, 2, "the host stays");
      cbufAddText("name Ranger\n");
      // the name reaches the Worker's server as a client command: wait for
      // its status to show it
      let polls = 0;
      await waitFor(
        () => {
          if (polls++ % 10 === 0) cbufAddText("status\n");
          headlessFrame();
          return /#1 +Ranger/.test(output);
        },
        5000,
        "the Worker's server didn't take the new name",
      );
      // the joiner reads why, under the host player's name
      cbufAddText("kick # 2 bye  now\n");
      let heard = "";
      await waitFor(
        () => {
          headlessFrame();
          while (rtc.rtcQGetMessage(third.result) > 0) {
            heard += String.fromCharCode(
              ...netMessage.data.subarray(0, netMessage.cursize),
            );
          }
          return heard.includes("Kicked by Ranger: bye  now\n");
        },
        5000,
        "the joiner heard no kick",
      );
      await waitFor(
        () => (headlessFrame(), localServer().activeClients === 1),
        5000,
        "kick didn't reach the Worker's server",
      );
    } finally {
      conSetAgentHook(null);
    }
    rtc.rtcClose(third.result);

    // Back to single player: the page's frames run the server again
    cbufAddText("disconnect\nmaxplayers 1\n");
    await framesUntil(
      () =>
        localServer().active === false && localServer().maxClients === 1 &&
        netState.listening === false,
      400,
      "maxplayers 1 didn't stop the room",
    );
    assert(roomEnds > endsBefore, "disconnect didn't end the room");
    await headlessMap(GD_BASE_MAPS.hub, 3000);
    const before = cl.mtime[0];
    await delay(300);
    for (let i = 0; i < 3; i++) {
      headlessFrame();
      await nextTask();
    }
    assert(
      cl.mtime[0] - before < 0.2,
      "single player keeps the page's time: " + (cl.mtime[0] - before),
    );
  } finally {
    clhost.onServerShutdown = onServerShutdown;
    worker.stop();
    rtc.rtcSetSignaller(null);
    rtc.rtcShutdown();
    await delay(30);
  }
});
