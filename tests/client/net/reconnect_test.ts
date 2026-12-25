// reconnect.ts: reconnecting, rejoining and disconnects.

import { assert } from "@std/assert";
import { assertEqual } from "../../support/assert.ts";
import { fakeLocalServerLink } from "../../support/host_fakes.ts";
import { required } from "../../support/required.ts";
import type { QSocket } from "../../../src/net/framing.ts";
import type { NetSocket } from "../../../src/net/socket.ts";
import { saveEncode } from "../../../src/platform/save_store.ts";
import { useSockets } from "../../support/net_sockets.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const r = await import("../../../src/client/net/reconnect.ts");
const printModule = await import("../../../src/console/print.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const zone = await import("../../../src/console/flush_command.ts");
const { hostInitCommands } = await import(
  "../../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const net = await import("../../../src/net/socket.ts");
const netMain = await import("../../../src/net/driver.ts");
const net_qsocket = await import("../../../src/net/socket_pool.ts");
const { netRegisterBrowserTransports } = await import(
  "../../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const { wsConnect } = await import(
  "../../../src/platform/browser/net/websocket.ts"
);
const { svs } = await import("../../../src/server/state.ts");
const { cls } = await import("../../../src/client/session.ts");
const { ca_connected, ca_disconnected } = await import(
  "../../../src/host/client_port.ts"
);
const {
  clCancelReconnect,
  clDisconnect,
  clDisconnectF,
  clEstablishConnection,
  clReconnect,
} = await import("../../../src/client/connection.ts");
const { setLocalServerLink } = await import(
  "../../../src/host/local_server.ts"
);
const { comAddVirtualFile } = await import("../../../src/fs/game_files.ts");
const { saveKey, SAVEGAME_VERSION } = await import(
  "../../../src/platform/save_names.ts"
);
const { TC_BindClientHost } = await import("../../support/client_host_bind.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../src/wire/server.ts"
);
const { clrGiveUp } = await import(
  "../../../src/client/net/reconnect.ts"
);
wireServerPorts({ ...noClientPorts, giveUpReconnect: clrGiveUp });
// hostConnectF and hostReconnectF reach the client through the ClientHost
// hostInit installs
TC_BindClientHost({
  clCancelReconnect,
  clDisconnect,
  clEstablishConnection,
  clReconnect,
});
// clDisconnect takes the plaque down when a connection was lost
const { clientScreen } = await import("../../../src/client/screen_calls.ts");
clientScreen.scrEndLoadingPlaque = () => {};

// Tests for the reconnect controller (src/client/net/reconnect.ts):
// backoff, address
// filtering, retry bounds, and the cases that must not reconnect.
type ClrDeps = Parameters<typeof r.clrInit>[0];
type TimerId = ReturnType<ClrDeps["setTimer"]>;

/** A timer handle, which only the fake clocks below read */
function timerId(): TimerId {
  const id = setTimeout(() => {}, 0);
  clearTimeout(id);
  return id;
}

/** Fake dependencies with a manual clock and timer list */
class RetryEnv {
  time = 0;
  timers: { id: TimerId; fn: () => void; ms: number }[] = [];
  readonly log: string[] = [];
  readonly notes: string[] = [];
  readonly giveUps: string[] = [];
  readonly connects: string[] = [];
  /** What each connect answers; once they run out, it fails */
  readonly results: (boolean | Error)[];
  allowed = true;
  hidden = false;
  /** When set, what every connect waits for instead */
  pending: Promise<boolean> | null = null;
  /** Seconds since the server's last message (makeStallEnv) */
  age = 0;

  readonly deps: ClrDeps = {
    connect: (host) => {
      this.connects.push(host);
      if (this.pending !== null) return this.pending;
      const res = this.results.shift() ?? false;
      if (res instanceof Error) return Promise.reject(res);
      return Promise.resolve(res);
    },
    canReconnect: () => this.allowed,
    isHidden: () => this.hidden,
    print: (s) => this.log.push(s),
    notify: (s) => this.notes.push(s),
    giveUp: (s) => this.giveUps.push(s),
    now: () => this.time,
    setTimer: (fn, ms) => {
      const id = timerId();
      this.timers.push({ id, fn, ms });
      return id;
    },
    clearTimer: (id) => {
      this.timers = this.timers.filter((t) => t.id !== id);
    },
  };

  constructor(results: (boolean | Error)[]) {
    this.results = results;
  }

  /** Fires the next timer and lets its async work settle */
  async fire(): Promise<number> {
    const t = this.timers.shift();
    if (t === undefined) throw new Error("no timer pending");
    await t.fn();
    await Promise.resolve();
    return t.ms;
  }
}

function makeEnv(
  { results = [] }: { results?: (boolean | Error)[] } = {},
): RetryEnv {
  const env = new RetryEnv(results);
  r.clrInit(env.deps);
  return env;
}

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

Deno.test("a browser-hosted room is tried for longer: its host may be reloading", async () => {
  const env = makeEnv();
  r.clrConnected("rtc:ABCD");
  r.clrConnectionLost();
  while (env.timers.length > 0) env.time += await env.fire();
  assert(env.connects.length > r.CLR_MAX_ATTEMPTS, "attempts");
  assert(env.time >= r.CLR_ROOM_MS, "gave up early, after " + env.time);
  assert(env.time < r.CLR_ROOM_MS + 2 * r.CLR_BACKOFF_MAX_MS, "never stops");
  assertEqual(env.giveUps.length, 1, "gave up once");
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

Deno.test("CLR_GiveUp ends a retry in flight with its reason, once", async () => {
  const env = makeEnv();
  const connect = Promise.withResolvers<boolean>();
  env.pending = connect.promise;
  r.clrConnected("rtc:ABCDEFGH");
  r.clrConnectionLost();
  const fired = env.fire();
  assertEqual(r.clrPhase(), "connecting", "connecting");

  // The driver learns the room is gone, then its connect fails
  assertEqual(r.clrGiveUp("The host has left the room"), true, "gave up");
  connect.resolve(false);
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
// the player's `reconnect` (clrReconnect); connection.ts's half is below
Deno.test("CLR_Reconnect joins the last server again, with all its attempts", async () => {
  const env = makeEnv({ results: [false, true] });
  r.clrReconnect();
  assertEqual(r.clrLastHost(), null, "no server yet");
  assertEqual(env.connects.length, 0, "nothing to join");

  // the lost connection's retries have used some
  r.clrRemember("rtc:ABCDEF");
  r.clrConnected("rtc:ABCDEF");
  r.clrConnectionLost();
  await env.fire();
  assertEqual(r.clrAttempts(), 1, "one used");
  assertEqual(r.clrPhase(), "waiting", "waiting for the next");

  r.clrReconnect();
  assertEqual(env.connects.join(), "rtc:ABCDEF,rtc:ABCDEF", "now, not later");
  assertEqual(env.timers.length, 0, "the waiting retry is dropped");
  assertEqual(r.clrAttempts(), 1, "counted from the start");
  await Promise.resolve();
  await Promise.resolve();
  assertEqual(r.clrPhase(), "idle", "connected");
  assertEqual(r.clrHasSession(), true, "and restored when lost");

  // a disconnect ends the session, not the memory of it; a local game does
  r.clrCancel();
  assertEqual(r.clrLastHost(), "rtc:ABCDEF", "after a disconnect");
  r.clrRemember("local");
  assertEqual(r.clrLastHost(), null, "after a local game");
});

function makeStallEnv(host: string): RetryEnv {
  const env = makeEnv();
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

// A disconnect while a reconnect's connect is in flight (reconnect.ts): the
// socket that arrives afterwards is closed, not adopted. Runs the real
// clEstablishConnection (connection.ts) over a WebSocket driver whose Connect
// settles when the test says.
const printed: string[] = [];

printModule.conSetPrintFunctions((str) => printed.push(str), () => {});

zone.memoryInit();

cmd.cbufInit();

cmd.cmdInit();

hostInitCommands(quakeGame);

netMain.netInit();

svs.maxclients = 4;

// room for the sockets the tests hand out
useSockets(10);

cls.state = ca_disconnected;

sizebuf.szAlloc(cls.message, 1024);

// clInit

const HOST = "ws://game.test/";

const level = net.netDrivers.findIndex((d) => d.connect === wsConnect);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A connect in flight, settled by the test */
interface PendingConnect extends PromiseWithResolvers<QSocket | null> {
  host: string | null;
}

/** What withPendingDriver gives a test */
interface PendingEnv {
  connects: PendingConnect[];
  closed: QSocket[];
  timers: Map<TimerId, () => void>;
  /** A new socket of the driver, for a connect to resolve to */
  socket(): NetSocket;
  /** Fires the first retry timer and lets its async work settle */
  fire(): Promise<void>;
}

/** Runs body with every remote connect left pending and retry timers held. */
async function withPendingDriver(
  body: (env: PendingEnv) => Promise<void>,
): Promise<void> {
  const driver = net.netDrivers[level];
  const saved = { connect: driver.connect, close: driver.close };
  const env: PendingEnv = {
    connects: [],
    closed: [],
    timers: new Map(),
    socket: () => required(net_qsocket.netNewQSocket(level), "a free socket"),
    fire: async () => {
      const [[id, fn]] = env.timers;
      env.timers.delete(id);
      fn();
      await settle();
    },
  };
  driver.connect = (host) => {
    const pending = Promise.withResolvers<QSocket | null>();
    env.connects.push({ ...pending, host });
    return pending.promise;
  };
  driver.close = (sock) => env.closed.push(sock);

  r.clrInit({
    connect: (host) => clEstablishConnection(host, true),
    canReconnect: () => true,
    isHidden: () => false,
    print: () => {},
    notify: () => {},
    giveUp: () => {},
    now: () => Date.now(),
    setTimer: (fn) => {
      const id = timerId();
      env.timers.set(id, fn);
      return id;
    },
    clearTimer: (id) => env.timers.delete(id),
  });

  try {
    await body(env);
  } finally {
    clDisconnect();
    r.clrCancel();
    Object.assign(driver, saved);
  }
}

/** Starts a reconnect and leaves its connect in flight. */
async function startRetry(env: PendingEnv) {
  r.clrConnected(HOST);
  r.clrConnectionLost();
  await env.fire();
  assertEqual(env.connects.length, 1, "retry connecting");
  assertEqual(r.clrPhase(), "connecting", "phase");
}

/** The stale socket arrives: nothing may adopt it or retry again. */
async function assertCancelled(env: PendingEnv, sock: NetSocket) {
  env.connects[0].resolve(sock);
  await settle();
  assertEqual(cls.state, ca_disconnected, "stays disconnected");
  assertEqual(cls.netcon, null, "no connection");
  assertEqual(env.closed.length, 1, "stale socket closed");
  assertEqual(env.closed[0], sock, "the stale one");
  assertEqual(r.clrHasSession(), false, "no session");
  assertEqual(env.timers.size, 0, "no retry scheduled");
}

Deno.test("reconnect: the disconnect command cancels the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    clDisconnectF();
    await assertCancelled(env, sock);
  });
});

// playdemo, map, load, demos and stopdemo disconnect without connecting
Deno.test("reconnect: any other disconnect cancels the connect in flight", async () => {
  await withPendingDriver(async (env) => {
    await startRetry(env);
    const sock = env.socket();
    clDisconnect();
    await assertCancelled(env, sock);
  });
});

Deno.test("reconnect: a failure after the disconnect shows nothing", async () => {
  await withPendingDriver(async (env) => {
    const connected = clEstablishConnection(HOST); // the player's own
    clDisconnectF();
    printed.length = 0;
    env.connects[0].reject(new Error("too late"));
    assertEqual(await connected, false, "not connected");
    assertEqual(printed.join(""), "", "silent");
  });
});

Deno.test("reconnect: a connect elsewhere replaces the connect in flight", async () => {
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

// clEstablishConnection (connection.ts): a server writes only PROTOCOL_ICARO,
// so its stream starts on Icaro's reader whatever a demo left
Deno.test("a connection after a protocol 15 demo reads the server as PROTOCOL_ICARO", async () => {
  const { clSetProtocol } = await import(
    "../../../src/client/net/parse/message.ts"
  );
  const { cl } = await import("../../../src/client/session.ts");
  const { PROTOCOL_ICARO, PROTOCOL_VERSION } = await import(
    "../../../src/net/protocol/protocol_defs.ts"
  );
  await withPendingDriver(async (env) => {
    clSetProtocol(PROTOCOL_VERSION, 0); // as a protocol 15 demo leaves it
    const connected = clEstablishConnection(HOST);
    env.connects[0].resolve(env.socket());
    assertEqual(await connected, true, "connected");
    assertEqual(cl.protocol, PROTOCOL_ICARO, "Icaro's reader");
  });
});

Deno.test("reconnect: a retry that is not interrupted still connects", async () => {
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

// host/commands/connect_commands.ts hostConnectF: hostReconnectF (cls.signon = 0) only follows a
// connect that connected. A given-up connect can settle while a new game runs.
Deno.test("connect: a connect given up leaves the next game's signon", async () => {
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString("connect " + HOST, cmd_state.srcCommand);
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
    cmd.cmdExecuteString("connect " + HOST, cmd_state.srcCommand);
    cls.signon = 4; // stands in for any state hostReconnectF would reset
    env.connects[0].reject(new Error("refused"));
    await settle();
    assertEqual(cls.signon, 4, "signon kept");
  });
});

Deno.test("connect: a connect that connects resets signon", async () => {
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString("connect " + HOST, cmd_state.srcCommand);
    const sock = env.socket();
    env.connects[0].resolve(sock);
    cls.signon = 4;
    await settle();
    assertEqual(cls.netcon, sock, "connected");
    assertEqual(cls.signon, 0, "Host_Reconnect_f ran");
  });
});

// A map started in the frame after the attract demo's signon: C clears the
// demo's replies only in the next CL_SendCmd, and the new server took them
Deno.test("a new connection sends nothing a demo's signon left", async () => {
  await withPendingDriver(async (env) => {
    sizebuf.szClear(cls.message);
    sizebuf.szPrint(cls.message, "prespawn");
    assertEqual(cls.message.cursize > 0, true, "left by the demo");

    const connected = clEstablishConnection(HOST);
    env.connects[0].resolve(env.socket());
    assertEqual(await connected, true, "connected");
    assertEqual(cls.message.cursize, 0, "nothing to send");
  });
});

// The player's `reconnect` (hostReconnectF, clReconnect)
const ROOM = "ws://game.test/?room=ABCDEF&server=x";

const typeReconnect = () =>
  cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);

/** Joins ROOM by the connect command. */
async function joinRoom(env: PendingEnv) {
  cmd.cmdExecuteString('connect "' + ROOM + '"', cmd_state.srcCommand);
  const sock = env.socket();
  env.connects[0].resolve(sock);
  await settle();
  assertEqual(cls.netcon, sock, "joined");
  return sock;
}

/** The connect in flight, the second, joins ROOM. */
async function assertRejoins(env: PendingEnv) {
  assertEqual(env.connects.length, 2, "one connect");
  assertEqual(env.connects[1].host, ROOM, "to the same room");
  const sock = env.socket();
  env.connects[1].resolve(sock);
  await settle();
  assertEqual(cls.state, ca_connected, "connected");
  assertEqual(cls.netcon, sock, "on the new socket");
  assertEqual(cls.signon, 0, "its signon to come");
  assertEqual(env.timers.size, 0, "no retry left");
}

Deno.test("reconnect: typed, it leaves the server and joins the same room again", async () => {
  for (const signon of [4, 0, 2]) { // playing, at a level change, signing on
    await withPendingDriver(async (env) => {
      const sock = await joinRoom(env);
      cls.signon = signon;
      typeReconnect();
      assertEqual(cls.state, ca_disconnected, "left");
      assertEqual(env.closed[0], sock, "its socket closed");
      await assertRejoins(env);
    });
  }
});

Deno.test("reconnect: typed again while connecting, the connect goes on", async () => {
  await withPendingDriver(async (env) => {
    await joinRoom(env);
    typeReconnect();
    typeReconnect();
    await settle();
    typeReconnect();
    await assertRejoins(env);
  });
  // the player's own connect is one too
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString('connect "' + ROOM + '"', cmd_state.srcCommand);
    typeReconnect();
    assertEqual(env.connects.length, 1, "one connect");
    const sock = env.socket();
    env.connects[0].resolve(sock);
    await settle();
    assertEqual(cls.netcon, sock, "joined");
  });
});

Deno.test("reconnect: typed after a disconnect, a kick or a failed connect", async () => {
  // a kick is the server's svc_disconnect, which ends in clDisconnect
  for (const leave of [clDisconnectF, clDisconnect]) {
    await withPendingDriver(async (env) => {
      await joinRoom(env);
      leave();
      assertEqual(env.timers.size, 0, "nothing by itself");
      typeReconnect();
      await assertRejoins(env);
    });
  }
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString('connect "' + ROOM + '"', cmd_state.srcCommand);
    env.connects[0].reject(new Error("refused"));
    await settle();
    typeReconnect();
    await assertRejoins(env);
  });
});

Deno.test("reconnect: typed during the automatic one, it doesn't wait", async () => {
  await withPendingDriver(async (env) => {
    (await joinRoom(env)).lost = true;
    clDisconnect();
    assertEqual(env.timers.size, 1, "a retry is waiting");
    assertEqual(env.connects.length, 1, "not connecting");
    typeReconnect();
    assertEqual(r.clrPhase(), "connecting", "connecting now");
    typeReconnect();
    await assertRejoins(env);
  });
  // a connection that has died, before the client has read that it did
  await withPendingDriver(async (env) => {
    (await joinRoom(env)).lost = true;
    typeReconnect();
    assertEqual(env.timers.size, 0, "no second retry");
    await assertRejoins(env);
  });
});

Deno.test("reconnect: typed, a connect that fails is retried, then given up", async () => {
  await withPendingDriver(async (env) => {
    await joinRoom(env);
    typeReconnect();
    for (let i = 1; i <= r.CLR_MAX_ATTEMPTS; i++) {
      assertEqual(env.connects.length, i + 1, "attempt " + i);
      env.connects[i].reject(new Error("refused"));
      await settle();
      if (i < r.CLR_MAX_ATTEMPTS) await env.fire();
    }
    assertEqual(env.timers.size, 0, "given up");
    assertEqual(r.clrPhase(), "idle", "idle");
  });
});

Deno.test("reconnect: typed with no server to join, it says so", async () => {
  await withPendingDriver(async (env) => {
    const none = () => {
      printed.length = 0;
      cls.signon = 3;
      typeReconnect();
      assertEqual(
        printed.join(),
        "reconnect: no server to join again\n",
        "said",
      );
      assertEqual(cls.signon, 3, "signon kept");
      assertEqual(env.timers.size, 0, "no retry");
    };
    none();
    assertEqual(env.connects.length, 0, "no connect");

    // a local game since: the server before it is forgotten
    await joinRoom(env);
    await clEstablishConnection("local");
    clDisconnect();
    none();
    assertEqual(env.connects.length, 1, "no connect");
  });
});

Deno.test("reconnect: typed after a disconnect while connecting, it connects", async () => {
  await withPendingDriver(async (env) => {
    cmd.cmdExecuteString('connect "' + ROOM + '"', cmd_state.srcCommand);
    clDisconnectF();
    typeReconnect(); // not "already connecting"
    await assertRejoins(env);
  });
});

// The server's own reconnect puts the plaque up for a level; if that never
// comes, the plaque would hide the retries, the menu and the last error
Deno.test("reconnect: typed, it takes the loading plaque down", async () => {
  const { scrEndLoadingPlaque } = clientScreen;
  try {
    await withPendingDriver(async (env) => {
      await joinRoom(env);
      let plaque = true;
      clientScreen.scrEndLoadingPlaque = () => {
        plaque = false;
      };
      typeReconnect();
      assertEqual(plaque, false, "down");
      await assertRejoins(env);
    });
  } finally {
    clientScreen.scrEndLoadingPlaque = scrEndLoadingPlaque;
  }
});

// A local server in a Worker isn't active until it has loaded the map. A retry
// in that time joined the old server, and the game that was starting was lost.
Deno.test("starting a local game ends the automatic reconnect", async () => {
  comAddVirtualFile("maps/rc_here.bsp", new Uint8Array(4));
  for (const map of ["rc_here", "rc_fetched"]) {
    localStorage.setItem(
      saveKey(map),
      saveEncode(
        [SAVEGAME_VERSION, "", ...Array(16).fill(0), 1, map, 1, ""].join("\n"),
      ),
    );
    for (const start of ["map ", "load "]) {
      for (const inFlight of [false, true]) {
        const label = start + map + (inFlight ? ", connecting" : ", waiting");
        const spawned: string[] = [];
        setLocalServerLink(
          null,
          fakeLocalServerLink({ spawn: (text) => spawned.push(text) }),
        );
        try {
          await withPendingDriver(async (env) => {
            if (inFlight) {
              await startRetry(env);
            } else {
              r.clrConnected(HOST);
              r.clrConnectionLost();
              assertEqual(env.timers.size, 1, label + ": a retry waits");
            }

            cmd.cmdExecuteString(start + map, cmd_state.srcCommand);
            assertEqual(r.clrPhase(), "idle", label + ": ended");
            assertEqual(env.timers.size, 0, label + ": no retry");
            assertEqual(
              spawned.length,
              map === "rc_here" ? 1 : 0,
              label + ": the local game loads",
            );
            if (inFlight) await assertCancelled(env, env.socket());
          });
        } finally {
          setLocalServerLink(null, null);
        }
      }
    }
  }
});

Deno.test("a map still to be fetched leaves a connection that is up", async () => {
  setLocalServerLink(null, fakeLocalServerLink({ spawn: () => {} }));
  try {
    await withPendingDriver(async (env) => {
      const sock = await joinRoom(env);
      cmd.cmdExecuteString("map rc_missing", cmd_state.srcCommand);
      assertEqual(cls.netcon, sock, "still playing");
      assertEqual(r.clrHasSession(), true, "and reconnected if it is lost");
    });
  } finally {
    setLocalServerLink(null, null);
  }
});
