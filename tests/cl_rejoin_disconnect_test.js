// A disconnect while a reconnect's connect is in flight (cl_reconnect.ts): the
// socket that arrives afterwards is closed, not adopted. Runs the real
// CL_EstablishConnection (cl_main.ts) over a WebSocket driver whose Connect
// settles when the test says.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.ts");

const common = await import("../src/core/common.ts");
const cmd = await import("../src/core/cmd.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
const net = await import("../src/core/net.ts");
const { net_state } = await import("../src/core/net_state.ts");
const netMain = await import("../src/core/net_main.ts");
const { NET_RegisterBrowserTransports } = await import(
  "../src/app/net_browser.ts"
);
NET_RegisterBrowserTransports();
const clr = await import("../src/core/client/cl_reconnect.ts");
const { WS_Connect } = await import("../src/platform/browser/net_websocket.ts");
const { svs } = await import("../src/core/server/server.ts");
const { cls, ca_connected, ca_disconnected } = await import(
  "../src/core/client/client.ts"
);
const { CL_Disconnect, CL_Disconnect_f, CL_EstablishConnection } = await import(
  "../src/core/client/cl_main.ts"
);
const { TC_BindClientHost } = await import("./client_host_bind.js");
// Host_Connect_f reaches the client through the ClientHost Host_Init installs
TC_BindClientHost({ CL_Disconnect, CL_EstablishConnection });

const printed = [];
common.Con_SetPrintFunctions((str) => printed.push(str), () => {});

zone.Memory_Init();
cmd.Cbuf_Init();
cmd.Cmd_Init();
host_cmd.Host_InitCommands(quakeGame);
netMain.NET_Init();
svs.maxclients = 4; // room for the sockets the tests hand out
for (let i = 0; i < 8; i++) {
  const sock = new net.qsocket_t();
  sock.next = net_state.net_freeSockets;
  sock.disconnected = true;
  net_state.net_freeSockets = sock;
}
cls.state = ca_disconnected;
common.SZ_Alloc(cls.message, 1024); // CL_Init

const HOST = "ws://game.test/";
const level = net.net_drivers.findIndex((d) => d.Connect === WS_Connect);

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs body with every remote connect left pending and retry timers held. */
async function withPendingDriver(body) {
  const driver = net.net_drivers[level];
  const saved = { Connect: driver.Connect, Close: driver.Close };
  const env = { connects: [], closed: [], timers: new Set() };
  driver.Connect = () => {
    const pending = Promise.withResolvers();
    env.connects.push(pending);
    return pending.promise;
  };
  driver.Close = (sock) => env.closed.push(sock);

  env.socket = () => {
    const sock = netMain.NET_NewQSocket();
    sock.driver = level;
    return sock;
  };
  env.fire = async () => {
    const [timer] = env.timers;
    env.timers.delete(timer);
    timer.fn();
    await settle();
  };

  clr.CLR_Init({
    connect: (host) => CL_EstablishConnection(host, true),
    canReconnect: () => true,
    isHidden: () => false,
    print: () => {},
    notify: () => {},
    giveUp: () => {},
    now: () => Date.now(),
    setTimer: (fn) => {
      const timer = { fn };
      env.timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => env.timers.delete(timer),
  });

  try {
    await body(env);
  } finally {
    CL_Disconnect();
    clr.CLR_Cancel();
    Object.assign(driver, saved);
  }
}

/** Starts a rejoin and leaves its connect in flight. */
async function startRetry(env) {
  clr.CLR_PrepareRejoin(HOST)();
  await env.fire();
  assertEqual(env.connects.length, 1, "retry connecting");
  assertEqual(clr.CLR_Phase(), "connecting", "phase");
}

/** The stale socket arrives: nothing may adopt it or retry again. */
async function assertCancelled(env, sock) {
  env.connects[0].resolve(sock);
  await settle();
  assertEqual(cls.state, ca_disconnected, "stays disconnected");
  assertEqual(cls.netcon, null, "no connection");
  assertEqual(env.closed.length, 1, "stale socket closed");
  assertEqual(env.closed[0], sock, "the stale one");
  assertEqual(clr.CLR_HasSession(), false, "no session");
  assertEqual(env.timers.size, 0, "no retry scheduled");
}

Deno.test("rejoin: the disconnect command cancels the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    CL_Disconnect_f();
    await assertCancelled(env, sock);
  });
});

// playdemo, map, load, demos and stopdemo disconnect without connecting
Deno.test("rejoin: any other disconnect cancels the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    CL_Disconnect();
    await assertCancelled(env, sock);
  });
});

Deno.test("rejoin: a failure after the disconnect shows nothing", async () => {
  await withPendingDriver(async (env) => {
    const connected = CL_EstablishConnection(HOST); // the player's own
    CL_Disconnect_f();
    printed.length = 0;
    env.connects[0].reject(new Error("too late"));
    assertEqual(await connected, false, "not connected");
    assertEqual(printed.join(""), "", "silent");
  });
});

Deno.test("rejoin: a connect elsewhere replaces the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const stale = env.socket();
    const next = env.socket();
    const connected = CL_EstablishConnection("ws://other.test/");
    env.connects[1].resolve(next);
    assertEqual(await connected, true, "new connect");
    env.connects[0].resolve(stale);
    await settle();
    assertEqual(cls.state, ca_connected, "connected");
    assertEqual(cls.netcon, next, "to the new server");
    assertEqual(env.closed.join() === "", false, "stale socket closed");
    assertEqual(env.closed[0], stale, "the stale one");
  });
});

Deno.test("rejoin: a retry that is not interrupted still connects", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    env.connects[0].resolve(sock);
    await settle();
    assertEqual(cls.state, ca_connected, "connected");
    assertEqual(cls.netcon, sock, "socket adopted");
    assertEqual(env.closed.length, 0, "kept");
    assertEqual(clr.CLR_HasSession(), true, "session");
  });
});

// host_cmd.ts Host_Connect_f: Host_Reconnect_f (cls.signon = 0) only follows a
// connect that connected. A given-up connect can settle while a new game runs.
Deno.test("connect: a connect given up leaves the next game's signon", async () => {
  await withPendingDriver(async (env) => {
    cmd.Cmd_ExecuteString("connect " + HOST, cmd.src_command);
    assertEqual(env.connects.length, 1, "connecting");
    CL_Disconnect(); // map, playdemo and the like
    cls.signon = 4; // the game started meanwhile
    env.connects[0].resolve(env.socket());
    await settle();
    assertEqual(cls.signon, 4, "signon kept");
  });
});

Deno.test("connect: a failed connect leaves signon alone", async () => {
  await withPendingDriver(async (env) => {
    cmd.Cmd_ExecuteString("connect " + HOST, cmd.src_command);
    cls.signon = 4; // stands in for any state Host_Reconnect_f would reset
    env.connects[0].reject(new Error("refused"));
    await settle();
    assertEqual(cls.signon, 4, "signon kept");
  });
});

Deno.test("connect: a connect that connects resets signon", async () => {
  await withPendingDriver(async (env) => {
    cmd.Cmd_ExecuteString("connect " + HOST, cmd.src_command);
    const sock = env.socket();
    env.connects[0].resolve(sock);
    cls.signon = 4;
    await settle();
    assertEqual(cls.netcon, sock, "connected");
    assertEqual(cls.signon, 0, "Host_Reconnect_f ran");
  });
});
