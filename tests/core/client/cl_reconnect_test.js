// cl_reconnect.ts: reconnecting, rejoining and disconnects.
import { assertEqual } from "../../support/assert.js";
import { useSockets } from "../../support/net_sockets.js";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const r = await import("../../../src/core/client/cl_reconnect.ts");
const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const zone = await import("../../../src/core/common/zone.ts");
const host_cmd = await import("../../../src/core/host/host_cmd.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const net = await import("../../../src/core/net/net.ts");
const netMain = await import("../../../src/core/net/net_main.ts");
const { NET_RegisterBrowserTransports } = await import(
  "../../../src/app/net_browser.ts"
);
NET_RegisterBrowserTransports();
const { WS_Connect } = await import(
  "../../../src/platform/browser/net/net_websocket.ts"
);
const { svs } = await import("../../../src/core/server/server.ts");
const { cls, ca_connected, ca_disconnected } = await import(
  "../../../src/core/client/client.ts"
);
const { clDisconnect, clDisconnectF, clEstablishConnection } = await import(
  "../../../src/core/client/cl_main.ts"
);
const { TC_BindClientHost } = await import("../../support/client_host_bind.js");
// Host_Connect_f reaches the client through the ClientHost Host_Init installs
TC_BindClientHost({ clDisconnect, clEstablishConnection });

// Tests for the reconnect controller (src/core/client/cl_reconnect.ts):
// backoff, address
// filtering, retry bounds, and the cases that must not reconnect.
// Fake dependencies with a manual clock and timer list
function makeEnv(opts = {}) {
  const env = {
    time: 0,
    timers: [],
    nextId: 1,
    log: [],
    notes: [],
    giveUps: [],
    connects: [],
    results: opts.results ?? [],
    allowed: true,
    hidden: false,
    pending: null,
  };
  env.deps = {
    connect: (host) => {
      env.connects.push(host);
      if (env.pending !== null) return env.pending;
      const res = env.results.length > 0 ? env.results.shift() : false;
      if (res instanceof Error) return Promise.reject(res);
      return Promise.resolve(res);
    },
    canReconnect: () => env.allowed,
    isHidden: () => env.hidden,
    print: (s) => env.log.push(s),
    notify: (s) => env.notes.push(s),
    giveUp: (s) => env.giveUps.push(s),
    now: () => env.time,
    setTimer: (fn, ms) => {
      const id = env.nextId++;
      env.timers.push({ id, fn, ms });
      return id;
    },
    clearTimer: (id) => {
      env.timers = env.timers.filter((t) => t.id !== id);
    },
  };
  // Fire the next timer and let its async work settle
  env.fire = async () => {
    const t = env.timers.shift();
    if (t === undefined) throw new Error("no timer pending");
    await t.fn();
    await Promise.resolve();
    return t.ms;
  };
  r.clrInit(env.deps);
  return env;
}

Deno.test("CLR_BackoffMs doubles and caps", () => {
  assertEqual(r.clrBackoffMs(0), 1000, "n=0");
  assertEqual(r.clrBackoffMs(1), 2000, "n=1");
  assertEqual(r.clrBackoffMs(2), 4000, "n=2");
  assertEqual(r.clrBackoffMs(3), 8000, "n=3");
  assertEqual(r.clrBackoffMs(9), 8000, "capped");
  assertEqual(r.clrBackoffMs(-1), 1000, "negative");
});

Deno.test("CLR_IsReconnectable accepts remote addresses and rtc rooms", () => {
  assertEqual(
    r.clrIsReconnectable("https://host:4433?room=abc"),
    true,
    "wt room",
  );
  assertEqual(r.clrIsReconnectable("wss://host/mp/room/x"), true, "wss");
  assertEqual(r.clrIsReconnectable("local"), false, "local");
  assertEqual(r.clrIsReconnectable("LOCAL"), false, "LOCAL");
  assertEqual(r.clrIsReconnectable("rtc:ABCD"), true, "rtc room");
  assertEqual(r.clrIsReconnectable(""), false, "empty");
  assertEqual(r.clrIsReconnectable(null), false, "null");
});

Deno.test("a lost connection reconnects to the same address", async () => {
  const env = makeEnv({ results: [true] });
  r.clrConnected("https://host:4433?room=abc");
  assertEqual(r.clrConnectionLost(), true, "handled");
  assertEqual(r.clrPhase(), "waiting", "phase");
  assertEqual(env.timers[0].ms, 1000, "first delay");
  assertEqual(env.notes[0], "Reconnecting...", "notified");

  await env.fire();
  assertEqual(env.connects.length, 1, "one connect");
  assertEqual(env.connects[0], "https://host:4433?room=abc", "same address");
  assertEqual(r.clrPhase(), "idle", "idle after success");
  assertEqual(r.clrHasSession(), true, "session kept");
  assertEqual(env.giveUps.length, 0, "no give up");
});

Deno.test("failed attempts back off, then give up after the maximum", async () => {
  const env = makeEnv();
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();

  const delays = [];
  for (let i = 0; i < r.CLR_MAX_ATTEMPTS; i++) {
    delays.push(await env.fire());
  }

  assertEqual(delays.join(","), "1000,2000,4000,8000,8000,8000", "delays");
  assertEqual(env.connects.length, r.CLR_MAX_ATTEMPTS, "attempts");
  assertEqual(env.giveUps.length, 1, "gave up once");
  assertEqual(env.timers.length, 0, "no timer left");
  assertEqual(r.clrHasSession(), false, "session forgotten");
  assertEqual(r.clrConnectionLost(), false, "no more reconnecting");
});

Deno.test("a rejected connect counts as a failed attempt", async () => {
  const env = makeEnv({ results: [new Error("boom"), true] });
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  await env.fire();
  assertEqual(r.clrPhase(), "waiting", "retry scheduled");
  await env.fire();
  assertEqual(r.clrPhase(), "idle", "connected");
  assertEqual(env.giveUps.length, 0, "no give up");
});

Deno.test("cancel (disconnect command) stops a pending retry", () => {
  const env = makeEnv();
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  r.clrCancel();
  assertEqual(env.timers.length, 0, "timer cleared");
  assertEqual(r.clrHasSession(), false, "session gone");
  assertEqual(r.clrConnectionLost(), false, "nothing to restore");
  assertEqual(env.connects.length, 0, "never connected");
});

Deno.test("cancel during a connect discards its result", async () => {
  const env = makeEnv();
  let resolve;
  env.pending = new Promise((res) => {
    resolve = res;
  });
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  const fired = env.fire();
  assertEqual(r.clrPhase(), "connecting", "connecting");
  r.clrCancel();
  resolve(false);
  await fired;
  assertEqual(env.timers.length, 0, "no retry scheduled");
  assertEqual(env.giveUps.length, 0, "no give up");
});

Deno.test("local games and demos never reconnect", () => {
  const env = makeEnv();
  r.clrConnected("local");
  assertEqual(r.clrHasSession(), false, "local not remembered");

  r.clrConnected("wss://host/mp");
  env.allowed = false; // sv.active or a demo
  assertEqual(r.clrConnectionLost(), false, "refused");
  assertEqual(r.clrHasSession(), false, "session dropped");
  assertEqual(env.timers.length, 0, "no timer");
});

Deno.test("a retry that fires after a local game started is dropped", async () => {
  const env = makeEnv();
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  env.allowed = false;
  await env.fire();
  assertEqual(env.connects.length, 0, "no connect");
  assertEqual(r.clrHasSession(), false, "session dropped");
});

Deno.test("a hidden page waits for the wake-up instead of retrying", async () => {
  const env = makeEnv({ results: [true] });
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  env.hidden = true;
  await env.fire();
  assertEqual(env.connects.length, 0, "no connect while hidden");
  assertEqual(r.clrPhase(), "waiting", "still waiting");

  env.hidden = false;
  r.clrOnWake();
  await Promise.resolve();
  await Promise.resolve();
  assertEqual(env.connects.length, 1, "connects on wake");
  assertEqual(r.clrPhase(), "idle", "reconnected");
});

Deno.test("wake skips the backoff delay", async () => {
  const env = makeEnv({ results: [true] });
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  r.clrOnWake();
  await Promise.resolve();
  await Promise.resolve();
  assertEqual(env.connects.length, 1, "connected at once");
  assertEqual(env.timers.length, 0, "timer cleared");
});

Deno.test("wake does nothing when no retry is waiting", () => {
  const env = makeEnv();
  r.clrConnected("wss://host/mp");
  r.clrOnWake();
  assertEqual(env.connects.length, 0, "no connect");
});

Deno.test("a connection that drops again at once keeps its attempt count", async () => {
  const env = makeEnv({ results: [false, true] });
  r.clrConnected("wss://host/mp");
  r.clrConnectionLost();
  await env.fire();
  await env.fire(); // success after 2 attempts
  assertEqual(r.clrAttempts(), 2, "attempts kept");

  env.time += 1000; // dropped again after 1 s: not stable
  r.clrConnectionLost();
  assertEqual(r.clrAttempts(), 2, "still counting");
  assertEqual(env.timers[0].ms, 4000, "longer delay");

  r.clrCancel();
  r.clrConnected("wss://host/mp");
  env.time += r.CLR_STABLE_MS;
  r.clrConnectionLost();
  assertEqual(
    env.timers[env.timers.length - 1].ms,
    1000,
    "fresh start after a stable connection",
  );
});

Deno.test("a server that accepts and drops us repeatedly ends in a give up", async () => {
  const env = makeEnv({
    results: [true, true, true, true, true, true, true, true],
  });
  r.clrConnected("wss://host/mp");
  let handled = true;
  for (let i = 0; i < 10 && handled === true; i++) {
    handled = r.clrConnectionLost();
    if (handled === true) {
      await env.fire();
      env.time += 500;
    }
  }
  assertEqual(handled, false, "loop ended");
  assertEqual(env.giveUps.length, 1, "gave up once");
  assertEqual(r.clrHasSession(), false, "session forgotten");
});

Deno.test("a lost rtc room reconnects to the same code", async () => {
  const env = makeEnv({ results: [false, true] });
  r.clrConnected("rtc:ABCDEFGH");
  assertEqual(r.clrHasSession(), true, "rtc remembered");
  assertEqual(r.clrConnectionLost(), true, "handled");
  await env.fire();
  assertEqual(r.clrPhase(), "waiting", "retry after a failed attempt");
  await env.fire();
  assertEqual(env.connects.join(), "rtc:ABCDEFGH,rtc:ABCDEFGH", "same code");
  assertEqual(r.clrPhase(), "idle", "reconnected");
  assertEqual(env.giveUps.length, 0, "no give up");
});

Deno.test("CLR_GiveUp ends a retry in flight with its reason, once", async () => {
  const env = makeEnv();
  let resolve;
  env.pending = new Promise((res) => {
    resolve = res;
  });
  r.clrConnected("rtc:ABCDEFGH");
  r.clrConnectionLost();
  const fired = env.fire();
  assertEqual(r.clrPhase(), "connecting", "connecting");

  // The driver learns the room is gone, then its connect fails
  assertEqual(r.clrGiveUp("The host has left the room"), true, "gave up");
  resolve(false);
  await fired;

  assertEqual(env.giveUps.join("|"), "The host has left the room", "reason");
  assertEqual(env.connects.length, 1, "no further attempts");
  assertEqual(env.timers.length, 0, "no retry scheduled");
  assertEqual(r.clrHasSession(), false, "session forgotten");
  assertEqual(r.clrPhase(), "idle", "idle");
});

Deno.test("CLR_GiveUp does nothing outside a retry's connect", () => {
  const env = makeEnv();
  assertEqual(r.clrGiveUp("gone"), false, "no session");

  r.clrConnected("rtc:ABCDEFGH");
  assertEqual(r.clrGiveUp("gone"), false, "connected, no retry");
  r.clrConnectionLost();
  assertEqual(r.clrGiveUp("gone"), false, "a retry waiting, not connecting");
  assertEqual(env.timers.length, 1, "the retry is still scheduled");
  assertEqual(env.giveUps.length, 0, "no give up");
});

// A connected client with a messageAge dependency (seconds, or -1)
function makeStallEnv(host) {
  const env = makeEnv();
  env.age = 0;
  env.deps.messageAge = () => env.age;
  r.clrInit(env.deps);
  r.clrConnected(host);
  return env;
}

Deno.test("CLR stall: polls only with messageAge, and stops on cancel", () => {
  const plain = makeEnv();
  r.clrConnected("rtc:ABCDEFGH");
  assertEqual(plain.timers.length, 0, "no messageAge: no poll");

  const env = makeStallEnv("rtc:ABCDEFGH");
  assertEqual(env.timers.length, 1, "one poll scheduled");
  assertEqual(env.timers[0].ms, r.CLR_STALL_POLL_MS, "poll interval");
  r.clrCancel();
  assertEqual(env.timers.length, 0, "cancel stops the poll");
});

Deno.test("CLR stall: a quiet host is shown, with the wait, then cleared", async () => {
  const env = makeStallEnv("rtc:ABCDEFGH");
  env.age = 1;
  await env.fire(); // first visible check starts the visibility clock
  env.time += 3000;
  env.age = 2.5;
  await env.fire();
  assertEqual(env.notes.length, 0, "under CLR_STALL_MS: nothing shown");

  env.time += 1000;
  env.age = 4.2;
  await env.fire();
  assertEqual(env.notes.at(-1), "Waiting for the host... (4 s)", "notice");
  assertEqual(env.log.length, 1, "one console line");
  if (!env.log[0].includes("background")) {
    throw new Error("the line names the background: " + env.log[0]);
  }

  env.time += 1000;
  env.age = 5.3;
  await env.fire();
  assertEqual(env.notes.at(-1), "Waiting for the host... (5 s)", "updated");
  assertEqual(env.log.length, 1, "printed once");

  env.time += 1000;
  env.age = 0.05;
  await env.fire();
  assertEqual(env.notes.at(-1), "", "cleared");
  assertEqual(env.log.at(-1), "The host is back\n", "back line");
  assertEqual(env.timers.length, 1, "still polling");
  r.clrCancel();
});

Deno.test("CLR stall: a server is named as one; not in a game is no stall", async () => {
  const env = makeStallEnv("wss://host/mp/room/x");
  await env.fire();
  env.time += 4000;
  env.age = 4;
  await env.fire();
  assertEqual(env.notes.at(-1), "Waiting for the server... (4 s)", "server");

  // a map change (signon not done): clear without a "back" line
  env.time += 1000;
  env.age = -1;
  await env.fire();
  assertEqual(env.notes.at(-1), "", "cleared");
  assertEqual(env.log.length, 1, "no back line");
  r.clrCancel();
});

Deno.test("CLR stall: not while this page is hidden, nor just after", async () => {
  const env = makeStallEnv("rtc:ABCDEFGH");
  env.hidden = true;
  env.age = 60;
  await env.fire();
  env.time += 5000;
  await env.fire();
  assertEqual(env.notes.length, 0, "hidden: nothing");

  // shown again: its own messages haven't been read yet
  env.hidden = false;
  await env.fire();
  env.time += 1000;
  await env.fire();
  assertEqual(env.notes.length, 0, "just shown: nothing");

  env.time += 2000;
  await env.fire();
  assertEqual(env.notes.at(-1), "Waiting for the host... (60 s)", "then shown");
  r.clrCancel();
  assertEqual(env.notes.at(-1), "", "cancel clears the notice");
});

Deno.test("CLR stall: a lost connection clears the notice for the retry", async () => {
  const env = makeStallEnv("rtc:ABCDEFGH");
  await env.fire();
  env.time += 4000;
  env.age = 4;
  await env.fire();
  r.clrConnectionLost();
  assertEqual(env.notes.at(-2), "", "notice cleared");
  assertEqual(env.notes.at(-1), "Reconnecting...", "then the retry's");
  assertEqual(env.timers.length, 1, "only the retry timer");
  r.clrCancel();
});

Deno.test("a rejoin after a map download connects at once and retries", async () => {
  const env = makeEnv({ results: [false, true] });
  const rejoin = r.clrPrepareRejoin("rtc:ABCD");
  assertEqual(env.timers.length, 0, "nothing until the map is here");
  rejoin();

  assertEqual(await env.fire(), 0, "no delay before the first attempt");
  assertEqual(r.clrPhase(), "waiting", "retry scheduled");
  assertEqual(await env.fire(), 2000, "backoff");
  assertEqual(env.connects.join(), "rtc:ABCD,rtc:ABCD", "same room");
  assertEqual(r.clrPhase(), "idle", "connected");
  assertEqual(env.giveUps.length, 0, "no give up");
});

Deno.test("a rejoin gives up after the maximum, saying it was a rejoin", async () => {
  const env = makeEnv();
  r.clrPrepareRejoin("rtc:ABCD")();
  for (let i = 0; i < r.CLR_MAX_ATTEMPTS; i++) await env.fire();

  assertEqual(env.connects.length, r.CLR_MAX_ATTEMPTS, "attempts");
  assertEqual(
    env.giveUps.join(),
    "Downloaded the map, but could not rejoin the server",
    "reason",
  );
  assertEqual(env.timers.length, 0, "no timer left");

  // A later lost connection has its own reason
  r.clrConnected("rtc:ABCD");
  r.clrConnectionLost();
  for (let i = 0; i < r.CLR_MAX_ATTEMPTS; i++) await env.fire();
  assertEqual(
    env.giveUps[1],
    "Lost connection to the server and could not reconnect",
    "lost reason",
  );
});

Deno.test("a rejoin starts with a full set of attempts", async () => {
  const env = makeEnv({ results: [true] });
  r.clrConnected("rtc:ABCD");
  r.clrConnectionLost();
  await env.fire();
  assertEqual(r.clrAttempts(), 1, "one used");

  r.clrCancel(); // the disconnect for the download
  r.clrPrepareRejoin("rtc:ABCD")();
  assertEqual(r.clrAttempts(), 0, "fresh");
});

Deno.test("a disconnect or new connect during the download drops the rejoin", () => {
  const env = makeEnv();
  const cancelled = r.clrPrepareRejoin("rtc:ABCD");
  r.clrCancel();
  cancelled();
  assertEqual(env.timers.length, 0, "after disconnect");
  assertEqual(r.clrHasSession(), false, "no session");

  // A connect elsewhere that succeeded, then was cancelled or not
  const replaced = r.clrPrepareRejoin("rtc:ABCD");
  r.clrCancel(); // CL_EstablishConnection
  r.clrConnected("wss://host/mp");
  replaced();
  assertEqual(env.timers.length, 0, "the new connection is left alone");
});

Deno.test("no rejoin into a local game or demo, or to a local address", () => {
  const env = makeEnv();
  const rejoin = r.clrPrepareRejoin("rtc:ABCD");
  env.allowed = false;
  rejoin();
  assertEqual(env.timers.length, 0, "nothing scheduled");
  assertEqual(r.clrPrepareRejoin("local"), null, "local");
});

Deno.test("a rejoin in a hidden page waits until it is shown", async () => {
  const env = makeEnv({ results: [true] });
  env.hidden = true;
  r.clrPrepareRejoin("rtc:ABCD")();
  await env.fire();
  assertEqual(env.connects.length, 0, "waits");

  env.hidden = false;
  r.clrOnWake();
  await Promise.resolve();
  assertEqual(env.connects.length, 1, "connects when shown");
});

// A disconnect while a reconnect's connect is in flight (cl_reconnect.ts): the
// socket that arrives afterwards is closed, not adopted. Runs the real
// CL_EstablishConnection (cl_main.ts) over a WebSocket driver whose Connect
// settles when the test says.
const printed = [];

common.conSetPrintFunctions((str) => printed.push(str), () => {});

zone.memoryInit();

cmd.cbufInit();

cmd.cmdInit();

host_cmd.Host_InitCommands(quakeGame);

netMain.NET_Init();

svs.maxclients = 4;

// room for the sockets the tests hand out
useSockets(10);

cls.state = ca_disconnected;

common.szAlloc(cls.message, 1024);

// CL_Init

const HOST = "ws://game.test/";

const level = net.net_drivers.findIndex((d) => d.Connect === WS_Connect);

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

  env.socket = () => netMain.NET_NewQSocket(level);
  env.fire = async () => {
    const [timer] = env.timers;
    env.timers.delete(timer);
    timer.fn();
    await settle();
  };

  r.clrInit({
    connect: (host) => clEstablishConnection(host, true),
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
    clDisconnect();
    r.clrCancel();
    Object.assign(driver, saved);
  }
}

/** Starts a rejoin and leaves its connect in flight. */
async function startRetry(env) {
  r.clrPrepareRejoin(HOST)();
  await env.fire();
  assertEqual(env.connects.length, 1, "retry connecting");
  assertEqual(r.clrPhase(), "connecting", "phase");
}

/** The stale socket arrives: nothing may adopt it or retry again. */
async function assertCancelled(env, sock) {
  env.connects[0].resolve(sock);
  await settle();
  assertEqual(cls.state, ca_disconnected, "stays disconnected");
  assertEqual(cls.netcon, null, "no connection");
  assertEqual(env.closed.length, 1, "stale socket closed");
  assertEqual(env.closed[0], sock, "the stale one");
  assertEqual(r.clrHasSession(), false, "no session");
  assertEqual(env.timers.size, 0, "no retry scheduled");
}

Deno.test("rejoin: the disconnect command cancels the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    clDisconnectF();
    await assertCancelled(env, sock);
  });
});

// playdemo, map, load, demos and stopdemo disconnect without connecting
Deno.test("rejoin: any other disconnect cancels the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    clDisconnect();
    await assertCancelled(env, sock);
  });
});

Deno.test("rejoin: a failure after the disconnect shows nothing", async () => {
  await withPendingDriver(async (env) => {
    const connected = clEstablishConnection(HOST); // the player's own
    clDisconnectF();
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
    const connected = clEstablishConnection("ws://other.test/");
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
    assertEqual(r.clrHasSession(), true, "session");
  });
});

// host_cmd.ts Host_Connect_f: Host_Reconnect_f (cls.signon = 0) only follows a
// connect that connected. A given-up connect can settle while a new game runs.
Deno.test("connect: a connect given up leaves the next game's signon", async () => {
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString("connect " + HOST, cmd.srcCommand);
    assertEqual(env.connects.length, 1, "connecting");
    clDisconnect(); // map, playdemo and the like
    cls.signon = 4; // the game started meanwhile
    env.connects[0].resolve(env.socket());
    await settle();
    assertEqual(cls.signon, 4, "signon kept");
  });
});

Deno.test("connect: a failed connect leaves signon alone", async () => {
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString("connect " + HOST, cmd.srcCommand);
    cls.signon = 4; // stands in for any state Host_Reconnect_f would reset
    env.connects[0].reject(new Error("refused"));
    await settle();
    assertEqual(cls.signon, 4, "signon kept");
  });
});

Deno.test("connect: a connect that connects resets signon", async () => {
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString("connect " + HOST, cmd.srcCommand);
    const sock = env.socket();
    env.connects[0].resolve(sock);
    cls.signon = 4;
    await settle();
    assertEqual(cls.netcon, sock, "connected");
    assertEqual(cls.signon, 0, "Host_Reconnect_f ran");
  });
});
