// netMultiplayerAvailable (src/net/rooms.ts) after a real netInit: the menus
// ask it before the room list and Start Game, so a browser whose only remote
// transport is WebRTC (rooms hosted in browsers) must count. Its own file
// because netInit registers the drivers once per process, and
// tests/platform/browser/net/webrtc_test.ts relies on it not having run.
// @ts-nocheck: converted from JavaScript, not typed yet

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const { netInit } = await import("../../src/net/driver.ts");
const { netMultiplayerAvailable } = await import("../../src/net/rooms.ts");
const { FakeRTCPeerConnection } = await import("../support/fake_webrtc.ts");
const { netRegisterBrowserTransports } = await import(
  "../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

// netMultiplayerAvailable (src/net/rooms.ts) after a real netInit:
// the menus
// ask it before the room list and Start Game, so a browser whose only remote
// transport is WebRTC (rooms hosted in browsers) must count. Its own file
// because netInit registers the drivers once per process, and
// tests/platform/browser/net/webrtc_test.ts relies on it not having run.
// netInit and the drivers print through conPrintf; keep the output quiet.
async function quietly(fn) {
  const original = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = original;
  }
}

// Deno has WebSocket, and may have WebTransport; take them away so netInit
// sees only the transports a test gives it. Restored afterwards.
const TRANSPORTS = ["WebTransport", "WebSocket", "RTCPeerConnection"];

async function withTransports(given, fn) {
  const saved = {};
  for (const name of TRANSPORTS) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    delete globalThis[name];
  }
  // The WebRTC driver registers its page-hide handler on window.
  const hadWindow = "window" in globalThis;
  if (hadWindow === false) {
    globalThis.window = { addEventListener() {} };
  }
  Object.assign(globalThis, given);
  try {
    return await fn();
  } finally {
    for (const name of TRANSPORTS) {
      delete globalThis[name];
      if (saved[name] !== undefined) {
        Object.defineProperty(globalThis, name, saved[name]);
      }
    }
    if (hadWindow === false) delete globalThis.window;
  }
}

// One test, in order: netInit keeps a driver level once it has set it, so
// the case with no transports has to run first.
Deno.test("NET_MultiplayerAvailable counts the WebRTC driver", async () => {
  await withTransports({}, async () => {
    await quietly(() => netInit());
    if (netMultiplayerAvailable() !== false) {
      throw new Error("no remote transport: expected false");
    }
  });

  await withTransports(
    { RTCPeerConnection: FakeRTCPeerConnection },
    async () => {
      await quietly(() => netInit());
      if (netMultiplayerAvailable() !== true) {
        throw new Error("WebRTC only: expected true");
      }
    },
  );
});
