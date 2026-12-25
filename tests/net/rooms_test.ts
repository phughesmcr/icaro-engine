// netMultiplayerAvailable (src/net/rooms.ts) after a real netInit: the menus
// ask it before the room list and Start Game, so a browser whose only remote
// transport is WebRTC (rooms hosted in browsers) must count. Its own file
// because netInit registers the drivers once per process, and
// tests/platform/browser/net/webrtc_test.ts relies on it not having run.

import { stubGlobal } from "../support/stub_global.ts";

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

// netInit and the drivers print through conPrintf; keep the output quiet.
async function quietly(fn: () => void): Promise<void> {
  const original = console.log;
  console.log = () => {};
  try {
    await fn();
  } finally {
    console.log = original;
  }
}

/**
 * Runs `fn` with `rtc` as the only transport the page has: Deno's own
 * WebSocket is hidden.
 */
async function withTransport(
  rtc: unknown,
  fn: () => Promise<void>,
): Promise<void> {
  using _ws = stubGlobal("WebSocket", undefined);
  using _rtc = stubGlobal("RTCPeerConnection", rtc);
  // The WebRTC driver registers its page-hide handler on window.
  using _window = stubGlobal("window", { addEventListener() {} });
  await fn();
}

// One test, in order: netInit keeps a driver level once it has set it, so
// the case with no transports has to run first.
Deno.test("NET_MultiplayerAvailable counts the WebRTC driver", async () => {
  await withTransport(undefined, async () => {
    await quietly(() => netInit());
    if (netMultiplayerAvailable() !== false) {
      throw new Error("no remote transport: expected false");
    }
  });

  await withTransport(
    FakeRTCPeerConnection,
    async () => {
      await quietly(() => netInit());
      if (netMultiplayerAvailable() !== true) {
        throw new Error("WebRTC only: expected true");
      }
    },
  );
});
