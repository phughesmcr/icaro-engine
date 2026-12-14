// src/net/net_main.ts and src/net/socket.ts: the lost flag, multiplayer
// availability and the
// server list.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";
import { openSocket, openSockets, useSockets } from "../support/net_sockets.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
const { netGetMessage, netSendUnreliableMessage, netSendMessage } =
  await import("../../src/net/net_main.ts");
const netMain = await import("../../src/net/net_main.ts");
const { netMultiplayerAvailable } = await import("../../src/net/rooms.ts");
const { netSetLocalDriver, netIsLocalClientSocket, netIsLocalServerSocket } =
  await import("../../src/net/transports.ts");
const net_qsocket = await import("../../src/net/socket_pool.ts");
const { netRegisterBrowserTransports } = await import(
  "../../apps/web/src/net_browser.ts"
);
const { FakeRTCPeerConnection } = await import("../support/fake_webrtc.ts");
netRegisterBrowserTransports();
const common = await import("../../src/console/print.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const sys = await import("../../src/platform/sys.ts");
const { netState } = await import("../../src/net/globals.ts");
const { svs } = await import("../../src/server/state.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

Deno.test("a connection silent for over net_messagetimeout's 65 s is closed", () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  net.netDrivers[FAKE_DRIVER] = {
    initialized: true,
    qGetMessage: () => 0,
    close: () => {},
  };
  const restoreSockets = useSockets(2);
  const socket = (quiet) =>
    openSocket({
      driver: FAKE_DRIVER,
      lastMessageTime: netMain.setNetTime() - quiet,
    });
  try {
    assertEqual(netGetMessage(socket(60)), 0, "60 s");
    const dead = socket(70);
    assertEqual(netGetMessage(dead), -1, "70 s");
    assertEqual(dead.lost, true, "lost");
  } finally {
    restoreSockets();
    net.netDrivers[FAKE_DRIVER] = savedDriver;
  }
});

// netGetMessage and NET_Send* flag a socket whose connection died with
// sock.lost, which clDisconnect uses to tell a lost connection (reconnect)
// from a deliberate disconnect (src/client/net/reconnect.ts).
Deno.test("a dead connection flags the socket lost", () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  let alive = true;
  net.netDrivers[FAKE_DRIVER] = {
    initialized: true,
    qGetMessage: () => alive ? 0 : -1,
    qSendMessage: () => alive ? 1 : -1,
    sendUnreliableMessage: () => alive ? 1 : -1,
  };

  const sock = new net.NetSocket();
  sock.lost = false;
  try {
    sock.driver = FAKE_DRIVER;
    sock.lastMessageTime = Number.MAX_SAFE_INTEGER; // no timeout

    assertEqual(netGetMessage(sock), 0, "quiet");
    assertEqual(sock.lost, false, "alive");

    alive = false;
    assertEqual(netGetMessage(sock), -1, "read fails");
    assertEqual(sock.lost, true, "read marks lost");

    // A send that fails while the driver still holds the connection open
    // (a message too large) is not a lost connection
    const conn = { connected: true, error: null };
    sock.driverdata = conn;
    sock.lost = false;
    assertEqual(
      netSendMessage(sock, net_framing.netMessage),
      -1,
      "the failed send returns -1",
    );
    assertEqual(
      sock.lost,
      false,
      "a failed send on a live connection is not lost",
    );

    conn.connected = false;
    assertEqual(
      netSendUnreliableMessage(sock, net_framing.netMessage),
      -1,
      "unreliable send fails",
    );
    assertEqual(sock.lost, true, "unreliable send marks lost");

    sock.lost = false;
    conn.connected = true;
    conn.error = new Error("reset");
    assertEqual(
      netSendMessage(sock, net_framing.netMessage),
      -1,
      "send fails",
    );
    assertEqual(sock.lost, true, "send after a driver error marks lost");
  } finally {
    net.netDrivers[FAKE_DRIVER] = savedDriver;
  }
});

// netMultiplayerAvailable (src/net/net_main.ts) after a real netInit:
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
    await quietly(() => netMain.netInit());
    if (netMultiplayerAvailable() !== false) {
      throw new Error("no remote transport: expected false");
    }
  });

  await withTransports(
    { RTCPeerConnection: FakeRTCPeerConnection },
    async () => {
      await quietly(() => netMain.netInit());
      if (netMultiplayerAvailable() !== true) {
        throw new Error("WebRTC only: expected true");
      }
    },
  );
});

// The listen, port and slist commands (WinQuake/net_main.c NET_Listen_f,
// netPortF, netSlistF, slistSend, slistPoll, printSlist) against
// netState (src/net/globals.ts), with stub drivers and a fake clock: no
// network. Its own file because netInit registers the commands once per
// process, and the transport tests rely on it not having run.
const printed = [];

common.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

let now = 1000;

sys.sysSetClockOverride(() => now);

const savedTransports = {};

for (const name of TRANSPORTS) {
  savedTransports[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  delete globalThis[name];
}

try {
  netMain.netInit();
} finally {
  for (const name of TRANSPORTS) {
    if (savedTransports[name] !== undefined) {
      Object.defineProperty(globalThis, name, savedTransports[name]);
    }
  }
}

/**
 * A driver that records the calls the listen and slist loops make.
 * found: the host searchForHosts(false) reports.
 */
function stubDriver(name, found) {
  const calls = [];
  return {
    calls,
    driver: {
      name,
      initialized: true,
      listen(state) {
        calls.push(["listen", state]);
      },
      searchForHosts(xmit) {
        calls.push(["searchForHosts", xmit]);
        if (xmit === false && found !== null) {
          // as the real drivers do, report each host once per search
          const n = netState.hostCacheCount;
          for (let i = 0; i < n; i++) {
            if (net.hostcache[i].name === found.name) return;
          }
          net.hostcache[n].name = found.name;
          net.hostcache[n].map = found.map;
          net.hostcache[n].users = found.users;
          net.hostcache[n].maxusers = found.maxusers;
          netState.hostCacheCount = n + 1;
        }
      },
    },
  };
}

/** Runs fn with stub drivers in slots 0 and 1, then restores the slots. */
function withStubDrivers(found0, found1, fn) {
  const saved = {
    d0: net.netDrivers[0],
    d1: net.netDrivers[1],
    numdrivers: netState.netNumDrivers,
    listening: netState.listening,
    hostport: netState.netHostPort,
    defaultport: netState.defaultNetHostPort,
  };
  const s0 = stubDriver("stub0", found0);
  const s1 = stubDriver("stub1", found1);
  net.netDrivers[0] = s0.driver;
  net.netDrivers[1] = s1.driver;
  netState.netNumDrivers = 2;
  cmd.cbufInit();
  printed.length = 0;
  try {
    fn(s0, s1);
  } finally {
    // Let a search a failed test left behind run out, so its poll procedures
    // leave the list before the next test schedules them again.
    for (let i = 0; i < 3; i++) {
      now += 5;
      netMain.netPoll();
    }
    net.netDrivers[0] = saved.d0;
    net.netDrivers[1] = saved.d1;
    netState.netNumDrivers = saved.numdrivers;
    netState.listening = saved.listening;
    netState.netHostPort = saved.hostport;
    netState.defaultNetHostPort = saved.defaultport;
    netState.hostCacheCount = 0;
    netState.slistInProgress = false;
    netState.slistSilent = false;
    netState.slistLocal = true;
    cmd.cbufInit();
  }
}

function run(line) {
  cmd.cmdExecuteString(line, cmd_state.srcCommand);
}

/** Steps the fake clock through netPoll until the slist has finished. */
function pollUntilDone() {
  for (let i = 0; i < 40 && netState.slistInProgress === true; i++) {
    now += 0.1;
    netMain.netPoll();
  }
  assertEqual(netState.slistInProgress, false, "slist finished");
}

Deno.test("listen sets net_state.listening and tells each initialised driver", () => {
  withStubDrivers(null, null, (s0, s1) => {
    run("listen 1");
    assertEqual(netState.listening, true, "listen 1");
    assertEqual(s0.calls.length, 1, "driver 0 told once");
    assertEqual(s0.calls[0].join(), "listen,true", "driver 0 call");
    assertEqual(s1.calls[0].join(), "listen,true", "driver 1 call");

    printed.length = 0;
    run("listen");
    assertEqual(printed.join(""), '"listen" is "1"\n', "query prints it");
    assertEqual(netState.listening, true, "query keeps it");

    s1.driver.initialized = false;
    run("listen 0");
    assertEqual(netState.listening, false, "listen 0");
    assertEqual(s0.calls[1].join(), "listen,false", "driver 0 told off");
    assertEqual(s1.calls.length, 1, "an uninitialised driver is skipped");
  });
});

Deno.test("port sets net_hostport and DEFAULTnet_hostport, and relistens", () => {
  withStubDrivers(null, null, () => {
    netState.listening = true;
    run("port 26010");
    assertEqual(netState.netHostPort, 26010, "net_hostport");
    assertEqual(netState.defaultNetHostPort, 26010, "DEFAULTnet_hostport");
    assertEqual(
      cmd.cbufIsEmpty(),
      false,
      "a listening host queues listen 0 / listen 1 for the new port",
    );

    printed.length = 0;
    run("port 0");
    assertEqual(netState.netHostPort, 26010, "a bad port is refused");
    run("port");
    assertEqual(
      printed.join("").includes('"port" is "26010"'),
      true,
      "query prints net_hostport",
    );
  });
});

Deno.test("slist drives slistInProgress and hostCacheCount, then resets the flags", () => {
  const local = { name: "local", map: "start", users: 1, maxusers: 4 };
  const remote = { name: "remote", map: "e1m1", users: 2, maxusers: 8 };
  withStubDrivers(local, remote, (s0, s1) => {
    netState.hostCacheCount = 5; // left over from an earlier search
    netState.slistLocal = false;
    netMain.netSlistF();
    assertEqual(netState.slistInProgress, true, "in progress");
    assertEqual(netState.hostCacheCount, 0, "cache cleared");
    assertEqual(
      printed[0],
      "Looking for Quake servers...\n",
      "announces the search",
    );

    // A second slist while one runs does nothing.
    netState.hostCacheCount = 3;
    printed.length = 0;
    netMain.netSlistF();
    assertEqual(netState.hostCacheCount, 3, "running slist not restarted");
    assertEqual(printed.length, 0, "running slist prints nothing");
    netState.hostCacheCount = 0;

    pollUntilDone();
    assertEqual(s0.calls.length, 0, "slistLocal false skips driver 0");
    assertEqual(
      s1.calls.some((c) => c.join() === "searchForHosts,true"),
      true,
      "driver 1 sent a query",
    );
    assertEqual(netState.hostCacheCount > 0, true, "driver 1 found a host");
    const out = printed.join("");
    assertEqual(
      out.includes("remote          e1m1             2/ 8\n"),
      true,
      "PrintSlist row",
    );
    assertEqual(out.includes("== end list =="), true, "trailer");
    assertEqual(netState.slistSilent, false, "slistSilent reset");
    assertEqual(netState.slistLocal, true, "slistLocal reset");
  });
});

Deno.test("a silent slist prints nothing and searches the local driver", () => {
  withStubDrivers(
    { name: "local", map: "start", users: 1, maxusers: 0 },
    null,
    (s0, s1) => {
      netState.slistSilent = true;
      netMain.netSlistF();
      assertEqual(netState.slistInProgress, true, "in progress");
      pollUntilDone();
      assertEqual(printed.length, 0, "silent");
      assertEqual(
        s0.calls.some((c) => c.join() === "searchForHosts,false"),
        true,
        "slistLocal true searches driver 0",
      );
      assertEqual(s1.calls.length > 0, true, "driver 1 searched too");
      assertEqual(net.hostcache[0].name, "local", "local host cached");
      assertEqual(netState.slistSilent, false, "slistSilent reset");
    },
  );
});

Deno.test("slist asks twice, 0.75 s apart, and reads replies every 0.1 s for 1.5 s", () => {
  withStubDrivers(null, null, (_s0, s1) => {
    const start = now;
    const asked = [];
    const read = [];
    s1.driver.searchForHosts = (xmit) => {
      (xmit ? asked : read).push(now - start);
    };
    netMain.netSlistF();
    const FRAME = 0.01;
    for (let i = 0; i < 300; i++) {
      netMain.netPoll();
      now += FRAME;
    }

    assertEqual(asked.length, 2, "queries");
    assertEqual(asked[0], 0, "first query");
    assertNear(asked[1], 0.75, FRAME * 1.5, "second query");
    for (let i = 0; i < read.length; i++) {
      const since = read[i] - (i > 0 ? read[i - 1] : 0);
      assertNear(since, 0.1, FRAME * 1.5, "time before read " + i);
    }
    assertNear(read[read.length - 1], 1.5, 0.12, "last read");
    assertEqual(netState.slistInProgress, false, "finished");
  });
});

Deno.test("a slist that a long frame delays still finishes, and can run again", () => {
  withStubDrivers(null, null, (_s0, s1) => {
    for (let i = 0; i < 2; i++) {
      s1.calls.length = 0;
      netMain.netSlistF();
      now += 5;
      netMain.netPoll();
      assertEqual(netState.slistInProgress, false, "finished");
      assertEqual(
        s1.calls.map((c) => c.join()).join(" "),
        "searchForHosts,true searchForHosts,false",
        "one query, then one read",
      );
    }
  });
});

Deno.test("a socket is refused once every one is open, until one is freed", () => {
  const restoreSockets = useSockets(2);
  const maxclients = svs.maxclients;
  svs.maxclients = 4;
  try {
    const first = net_qsocket.netNewQSocket(1);
    const second = net_qsocket.netNewQSocket(1);
    assertEqual(first !== null && second !== null, true, "two sockets");
    assertEqual(net_qsocket.netNewQSocket(1), null, "a third");
    net_qsocket.netFreeQSocket(first);
    assertEqual(first.disconnected, true, "freed");
    assertEqual(net_qsocket.netNewQSocket(1) !== null, true, "room again");
  } finally {
    svs.maxclients = maxclients;
    restoreSockets();
  }
});

Deno.test("NET_Shutdown closes the open sockets, newest first", () => {
  const restoreSockets = useSockets(3);
  try {
    withStubDrivers(null, null, (_s0, s1) => {
      const closed = [];
      s1.driver.close = (sock) => closed.push(sock.address);
      s1.driver.shutdown = () => closed.push("driver");
      net.netDrivers[0].initialized = false;
      for (const address of ["a", "b", "c"]) openSocket({ driver: 1, address });
      netMain.netShutdown();
      assertEqual(closed.join(), "c,b,a,driver", "closing order");
      assertEqual(openSockets().length, 0, "open sockets");
    });
  } finally {
    restoreSockets();
  }
});

Deno.test("NET_SetLocalDriver puts a driver in loopback's place for NET_Init and the local-socket checks", () => {
  const saved = net.netDrivers[0];
  const ours = { address: "page" };
  const local = {
    name: "MessagePort",
    initialized: false,
    side: "client",
    init: () => true,
    listen: () => {},
    searchForHosts: () => {},
    connect: () => null,
    checkNewConnections: () => null,
    qGetMessage: () => 0,
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
    canSendMessage: () => true,
    canSendUnreliableMessage: () => true,
    close: () => {},
    shutdown: () => {},
    isConnection: (sock) => sock === ours,
  };
  try {
    netSetLocalDriver(local);
    netMain.netInit();
    assertEqual(net.netDrivers[0] === local, true, "driver 0");
    assertEqual(local.initialized, true, "initialized");
    assertEqual(netIsLocalClientSocket(ours), true, "client end");
    assertEqual(netIsLocalServerSocket(ours), false, "not a server");
    assertEqual(netIsLocalClientSocket({}), false, "another socket");
    local.side = "server";
    assertEqual(netIsLocalServerSocket(ours), true, "server end");
    assertEqual(netIsLocalClientSocket(ours), false, "not a client");

    netSetLocalDriver(null);
    netMain.netInit();
    assertEqual(net.netDrivers[0].name, "Loopback", "loopback back");
    assertEqual(netIsLocalClientSocket(ours), false, "loopback's");
  } finally {
    netSetLocalDriver(null);
    net.netDrivers[0] = saved;
  }
});
