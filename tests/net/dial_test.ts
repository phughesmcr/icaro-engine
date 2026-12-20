// net/dial.ts: which driver each kind of address reaches (loopback, WebRTC
// room, WebSocket server, or every driver for no host). Its own file because
// netInit needs the fake transports registered before it runs.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertJson } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net = await import("../../src/net/socket.ts");
const { netConnect } = await import("../../src/net/dial.ts");
const { netInit } = await import("../../src/net/driver.ts");
const transports = await import("../../src/net/transports.ts");
const net_qsocket = await import("../../src/net/socket_pool.ts");
const { netState } = await import("../../src/net/globals.ts");
const cmd = await import("../../src/console/cmd.ts");
const { serverState } = await import("../support/server_state.ts");

/** What each driver was asked to connect to, in order: [driver, host] */
const calls = [];

/** What each fake driver's connect returns; null refuses */
const answer = { loop: null, ws: null, rtc: null };

function fakeDriver(name, key) {
  return {
    name,
    initialized: false,
    init: () => true,
    listen: () => {},
    searchForHosts: () => {},
    connect: (host) => {
      calls.push([name, host]);
      return answer[key];
    },
    checkNewConnections: () => null,
    qGetMessage: () => 0,
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
    canSendMessage: () => true,
    canSendUnreliableMessage: () => true,
    close: () => {},
    shutdown: () => {},
  };
}

// no client slots until hostInit: netNewQSocket would refuse every connection
if (serverState.svs !== null) {
  serverState.svs.maxclients = 4;
  serverState.svs.maxclientslimit = 4;
}
const quiet = console.log;
console.log = () => {};
transports.netSetBrowserTransports({
  ws: {
    driver: fakeDriver("Ws", "ws"),
    available: () => true,
    isWebSocketURL: () => true,
    toWebSocketURL: (url) => `wss://${url}`,
  },
  rtc: {
    driver: fakeDriver("Rtc", "rtc"),
    available: () => true,
    isRoomAddress: (host) => host !== null && /^rtc:/i.test(host),
    initLobby: () => {},
  },
});
cmd.cbufInit();
cmd.cmdInit();
netInit();
console.log = quiet;

// loopback is the real driver; only its connect is replaced
const loopback = net.netDrivers[0];
loopback.connect = (host) => {
  calls.push(["Loopback", host]);
  return answer.loop;
};

const wsSock = net_qsocket.netNewQSocket(1);
const rtcSock = net_qsocket.netNewQSocket(2);
const loopSock = net_qsocket.netNewQSocket(0);

/** netConnect(host) with the drivers answering as given; returns the calls */
function connect(host, replies = {}) {
  calls.length = 0;
  answer.loop = replies.loop ?? null;
  answer.ws = replies.ws ?? null;
  answer.rtc = replies.rtc ?? null;
  const result = netConnect(host);
  return { result, calls: calls.slice() };
}

Deno.test("netConnect: local reaches only the loopback driver", () => {
  for (const host of ["local", "LOCAL", "Local"]) {
    const r = connect(host, { loop: loopSock, ws: wsSock, rtc: rtcSock });
    assertEqual(r.result, loopSock, host);
    assertJson(r.calls, [["Loopback", host]], host);
  }
  // a refused local connect never falls back to a remote driver
  const refused = connect("local", { ws: wsSock, rtc: rtcSock });
  assertEqual(refused.result, null);
  assertJson(refused.calls, [["Loopback", "local"]]);
});

Deno.test("netConnect: rtc: reaches the WebRTC driver", () => {
  const r = connect("rtc:ABCD", { loop: loopSock, ws: wsSock, rtc: rtcSock });
  assertEqual(r.result, rtcSock);
  assertJson(r.calls, [["Rtc", "rtc:ABCD"]]);
});

Deno.test("netConnect: any other host reaches the WebSocket driver by URL", () => {
  const r = connect("example.test:26000", {
    loop: loopSock,
    ws: wsSock,
    rtc: rtcSock,
  });
  assertEqual(r.result, wsSock);
  assertJson(r.calls, [["Ws", "wss://example.test:26000"]]);

  // a driver that can't start the connect gives null, not loopback
  const refused = connect("example.test", { loop: loopSock, rtc: rtcSock });
  assertEqual(refused.result, null);
  assertJson(refused.calls, [["Ws", "wss://example.test"]]);
});

Deno.test("netConnect: a hostcache name is replaced by its address", () => {
  net.hostcache[0].name = "Lobby";
  net.hostcache[0].cname = "rtc:WXYZ";
  net.hostcache[1].name = "Plain";
  net.hostcache[1].cname = "example.test";
  netState.hostCacheCount = 2;
  try {
    const rtc = connect("lobby", { ws: wsSock, rtc: rtcSock });
    assertEqual(rtc.result, rtcSock);
    assertJson(rtc.calls, [["Rtc", "rtc:WXYZ"]]);

    const ws = connect("PLAIN", { ws: wsSock, rtc: rtcSock });
    assertEqual(ws.result, wsSock);
    assertJson(ws.calls, [["Ws", "wss://example.test"]]);
  } finally {
    netState.hostCacheCount = 0;
  }
});

Deno.test("netConnect: no host asks every initialized driver in turn", () => {
  for (const host of [null, ""]) {
    const first = connect(host, { loop: loopSock, ws: wsSock, rtc: rtcSock });
    assertEqual(first.result, loopSock);
    assertJson(first.calls, [["Loopback", host]]);

    const second = connect(host, { ws: wsSock, rtc: rtcSock });
    assertEqual(second.result, wsSock);
    assertJson(second.calls, [["Loopback", host], ["Ws", host]]);

    const last = connect(host, { rtc: rtcSock });
    assertEqual(last.result, rtcSock);
    assertJson(last.calls, [["Loopback", host], ["Ws", host], ["Rtc", host]]);

    const none = connect(host);
    assertEqual(none.result, null);
    assertEqual(none.calls.length, 3);
  }
});

Deno.test("netConnect: a driver that isn't ready gives null", () => {
  const rtcDriver = net.netDrivers[transports.netRtcDriverLevel];
  rtcDriver.initialized = false;
  try {
    const rtc = connect("rtc:ABCD", { rtc: rtcSock });
    assertEqual(rtc.result, null);
    assertEqual(rtc.calls.length, 0);
  } finally {
    rtcDriver.initialized = true;
  }

  loopback.initialized = false;
  try {
    const local = connect("local", { loop: loopSock });
    assertEqual(local.result, null);
    assertEqual(local.calls.length, 0);
  } finally {
    loopback.initialized = true;
  }
});
