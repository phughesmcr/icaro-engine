// Web-only developer tool, no Quake equivalent: the netplay harness's browser
// check (Phase 9 step 9.6, tools/netplay/README.md). A host page and a guest
// page, each in a Chromium of its own, play a browser-hosted room over WebRTC
// through a local lobby. The guest has injected latency and loss; the report is
// run.ts's, and a second window repeats it with the host page hidden (audit
// finding S2). Runs under Node, as Playwright needs it, and runs itself again
// under Deno as the lobby.
//
//   deno task netplay-browser [--seconds=<s>] [--hidden=<s>]

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Browser, ConnectOverCDPTransport, Page } from "playwright";

import type { netplay_client_result_t } from "./client_child.ts";

const HOST = "127.0.0.1";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MAP = "lqdm1";
const PROFILE = { lag: 100, jitter: 0, loss: 5 };
const SEED = 3;
const SETTLE = 1;
const OPEN_TIMEOUT = 120_000;
const LOBBY_READY = "@lobby ready";
/** The fields of run.ts's client result that this measures */
type browser_client_result_t = Pick<
  netplay_client_result_t,
  | "name"
  | "profile"
  | "seed"
  | "seconds"
  | "predictionError"
  | "remoteSteps"
  | "travelled"
  | "health"
  | "bytes"
  | "loss"
>;
// Neither Chromium may reach outside: no name resolves but this machine's, and
// the .local names ICE candidates carry
const NO_OUTSIDE = "--host-resolver-rules=MAP * ~NOTFOUND, " +
  "EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE *.local";
// A hidden host is "playing" while the guest keeps the game: it stays signed
// on, its server time keeps pace with the wall clock, and no gap between
// snapshots is longer than this
const MAX_GAP_MS = 2000;
const MIN_SERVER_TIME_SHARE = 0.9;

// THE LOBBY (Deno)

/**
 * The lobby's WebSocket request handler (apps/lobby/lobby_websocket.ts) on
 * 127.0.0.1 only: lobby_server.ts's main also listens for WebTransport on
 * every address. Exits when stdin closes.
 */
async function serveLobby(port: number) {
  const { rtcLobby } = await import("../../apps/lobby/lobby_requests.ts");
  const { handleLobbyHttpRequest } = await import(
    "../../apps/lobby/lobby_websocket.ts"
  );
  // Nothing may leave this machine: not the default public STUN server
  rtcLobby.iceServers = () => [{ urls: ["stun:127.0.0.1:9"] }];
  Deno.serve({
    hostname: HOST,
    port,
    onListen: () => console.log(LOBBY_READY),
  }, handleLobbyHttpRequest);
  for await (const _ of Deno.stdin.readable) {
    // nothing is sent: the pipe only tells that the parent is alive
  }
  Deno.exit(0);
}

// IN THE PAGE
// These run in the browser (page.evaluate): they use nothing from this module.

interface page_state_t {
  __icaroDevSrc: string;
  __netplay: {
    up: number;
    down: number;
    raf: number;
    peers: RTCPeerConnection[];
  };
  icaro: { cmd(text: string): Promise<string> };
}

/**
 * Counts the guest's data channel bytes, and animation frames in each page,
 * and keeps the two peers on this machine's loopback
 */
function probe() {
  const page = globalThis as unknown as page_state_t;
  const state = { up: 0, down: 0, raf: 0, peers: [] as RTCPeerConnection[] };
  page.__netplay = state;
  const size = (data: unknown) =>
    typeof data === "string" ? data.length : (data as ArrayBuffer).byteLength;

  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (this: RTCDataChannel, data) {
    state.up += size(data);
    send.call(this, data as ArrayBufferView<ArrayBuffer>);
  };
  // the joiner creates both channels (webrtc.ts)
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (
    this: RTCPeerConnection,
    ...args
  ) {
    const channel = create.apply(this, args);
    channel.addEventListener("message", (event) => {
      state.down += size(event.data);
    });
    state.peers.push(this);
    return channel;
  };

  // Each peer reaches the other at 127.0.0.1, not at the candidate's LAN
  // address or mDNS name: macOS can drop inbound UDP there for an unsigned
  // app, as Playwright's Chromium is, and no pair then ever connects
  const add = RTCPeerConnection.prototype.addIceCandidate as (
    this: RTCPeerConnection,
    candidate?: RTCIceCandidateInit | null,
  ) => Promise<void>;
  RTCPeerConnection.prototype.addIceCandidate = function (
    this: RTCPeerConnection,
    given?: RTCIceCandidateInit | null,
  ) {
    const candidate = given?.candidate?.replace(
      // foundation component protocol priority, then the address
      /^((?:\S+ ){4})\S+/,
      "$1127.0.0.1",
    );
    return add.call(
      this,
      candidate === undefined ? given : {
        candidate,
        sdpMid: given!.sdpMid,
        sdpMLineIndex: given!.sdpMLineIndex,
        usernameFragment: given!.usernameFragment,
      },
    );
  } as typeof RTCPeerConnection.prototype.addIceCandidate;

  const frame = () => {
    state.raf++;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** The ?server= lobby the page still waits for a yes to, or null */
async function unconfirmedLobby() {
  const src = (globalThis as unknown as page_state_t).__icaroDevSrc;
  const net = await import(src + "net/net_main.ts");
  return net.netUnconfirmedLobby() as string | null;
}

/** As mHostInBrowser (gameoptions.ts) does for Start Game, and walks off the spawn */
async function hostRoom(map: string) {
  const page = globalThis as unknown as page_state_t;
  const src = page.__icaroDevSrc;
  const { svs } = await import(src + "server/state.ts");
  const net = await import(src + "net/net_main.ts");
  if (net.netCanHostInBrowser() !== true) {
    throw new Error("this page can't host a room");
  }
  const spawnCount = svs.spawncount;
  await page.icaro.cmd(
    "disconnect; maxplayers 4; listen 1; deathmatch 1; map " + map,
  );
  const room = await net.netHostRoom(
    { map, hostName: "netplay-host", public: false },
    spawnCount,
    true,
  );
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  for (const [button, ms] of [["forward", 1500], ["moveleft", 800]] as const) {
    await page.icaro.cmd("+" + button);
    await wait(ms);
    await page.icaro.cmd("-" + button);
  }
  return (room as { id: string }).id;
}

/** The lag goes on before connecting: signon is delayed too */
async function joinRoom(
  { code, profile, seed }: {
    code: string;
    profile: typeof PROFILE;
    seed: number;
  },
) {
  const page = globalThis as unknown as page_state_t;
  for (
    const line of [
      "name netplay0",
      "net_fakeseed " + seed,
      "net_fakelag " + profile.lag,
      "net_fakejitter " + profile.jitter,
      "net_fakeloss " + profile.loss,
      'connect "rtc:' + code + '"',
    ]
  ) {
    await page.icaro.cmd(line);
  }
}

/** The net_fake* cvars as the guest's engine holds them */
async function fakeCvars() {
  const src = (globalThis as unknown as page_state_t).__icaroDevSrc;
  const { get } = await import(src + "../apps/headless/dev/cvars.ts");
  return {
    lag: get("net_fakelag").number as number,
    jitter: get("net_fakejitter").number as number,
    loss: get("net_fakeloss").number as number,
  };
}

/**
 * In the host's game. cls.state, because the attract demo's signon stays
 * until the connection is up, and a demo can hold more than one player.
 */
async function signedOn() {
  const src = (globalThis as unknown as page_state_t).__icaroDevSrc;
  const { cl, cls } = await import(src + "client/session.ts");
  const { ca_connected, SIGNONS } = await import(
    src + "host/client_port.ts"
  );
  return cls.state === ca_connected && cls.demoplayback === false &&
    cls.signon === SIGNONS && cl.worldmodel !== null;
}

/**
 * client_child.ts measure() in the page: the same fields over the same
 * sources, with the data channels' payload bytes for the WebSocket's. The
 * moves go round a small square, so that the player stays where it started.
 */
async function measure(
  { seconds, profile, seed }: {
    seconds: number;
    profile: typeof PROFILE;
    seed: number;
  },
) {
  const page = globalThis as unknown as page_state_t;
  const src = page.__icaroDevSrc;
  const { read } = await import(src + "../apps/headless/dev/netplay.ts");
  const { cl, cls } = await import(src + "client/session.ts");
  const { netCounts } = await import(src + "net/socket.ts");
  const { ca_connected, SIGNONS } = await import(
    src + "host/client_port.ts"
  );
  const { STAT_HEALTH } = await import(src + "sim/engine_defs.ts");

  const errors: number[] = [];
  const steps: number[] = [];
  const dropped = { errors: 0, moves: 0 };
  let max_gap = 0;
  let travelled = 0;
  let last_origin: number[] | null = null;
  let cursor = read().next;
  const collect = () => {
    const records = read(cursor);
    cursor = records.next;
    dropped.errors += records.dropped.errors;
    dropped.moves += records.dropped.moves;
    for (const record of records.errors) {
      errors.push(record.error);
      if (last_origin !== null) {
        travelled += Math.hypot(
          record.server[0] - last_origin[0],
          record.server[1] - last_origin[1],
          record.server[2] - last_origin[2],
        );
      }
      last_origin = record.server;
    }
    for (const record of records.moves) {
      steps.push(record.distance);
      max_gap = Math.max(max_gap, record.gap);
    }
  };

  const counts = { ...netCounts };
  const bytes = { up: page.__netplay.up, down: page.__netplay.down };
  const buttons = ["moveleft", "forward", "moveright", "back"];
  let held = -1;
  // snapshots as they arrive: cl.mtime[0] is the newest one's server time
  const server_start = cl.mtime[0];
  let server_time = server_start;
  let snapshots = 0;
  const start = performance.now();
  let arrived = start;
  let longest = 0;
  let next_collect = 1;
  let hidden = false;
  while (performance.now() - start < seconds * 1000) {
    await new Promise((done) => setTimeout(done, 5));
    const now = performance.now();
    const time = (now - start) / 1000;
    const button = Math.floor(time / 0.4) % buttons.length;
    if (button !== held) {
      if (held !== -1) await page.icaro.cmd("-" + buttons[held]);
      await page.icaro.cmd("+" + buttons[button]);
      held = button;
    }
    if (cl.mtime[0] !== server_time) {
      server_time = cl.mtime[0];
      snapshots++;
      longest = Math.max(longest, now - arrived);
      arrived = now;
    }
    if (time >= next_collect) {
      collect();
      next_collect++;
    }
    hidden ||= document.visibilityState === "hidden";
  }
  const end = performance.now();
  longest = Math.max(longest, end - arrived);
  if (held !== -1) await page.icaro.cmd("-" + buttons[held]);
  collect();

  const summary = (values: number[], lost: number) => {
    const sorted = values.slice().sort((a, b) => a - b);
    const rank = (q: number) =>
      sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
    const sum = sorted.reduce((a, b) => a + b, 0);
    return {
      count: sorted.length,
      mean: sorted.length > 0 ? sum / sorted.length : 0,
      p50: rank(0.5),
      p95: rank(0.95),
      max: rank(1),
      dropped: lost,
    };
  };
  const sent = netCounts.unreliableMessagesSent -
    counts.unreliableMessagesSent;
  const sentDropped = netCounts.fakeDroppedSent - counts.fakeDroppedSent;
  const received = netCounts.unreliableMessagesReceived -
    counts.unreliableMessagesReceived;
  const receivedDropped = netCounts.fakeDroppedReceived -
    counts.fakeDroppedReceived;
  const percent = (part: number, whole: number) =>
    whole > 0 ? 100 * part / whole : 0;
  const wall = (end - start) / 1000;

  return {
    client: {
      name: "netplay0",
      profile,
      seed,
      seconds: wall,
      predictionError: summary(errors, dropped.errors),
      remoteSteps: { ...summary(steps, dropped.moves), maxGap: max_gap },
      travelled,
      health: cl.stats[STAT_HEALTH],
      bytes: {
        up: page.__netplay.up - bytes.up,
        down: page.__netplay.down - bytes.down,
      },
      loss: {
        sent,
        sentDropped,
        up: percent(sentDropped, sent),
        received,
        receivedDropped,
        down: percent(receivedDropped, received + receivedDropped),
      },
    },
    connected: cls.state === ca_connected && cls.signon === SIGNONS,
    wasHidden: hidden,
    snapshots: {
      perSecond: snapshots / wall,
      longestGapMs: Math.round(longest),
      serverSeconds: server_time - server_start,
    },
  };
}

/** The kind of candidates the guest's connection uses: no relay, no server */
async function selectedPair() {
  const { peers } = (globalThis as unknown as page_state_t).__netplay;
  const stats = await peers[peers.length - 1].getStats();
  const reports = new Map<string, Record<string, unknown>>();
  stats.forEach((report, id) => reports.set(id, report));
  for (const report of reports.values()) {
    if (report.type !== "transport") continue;
    const pair = reports.get(report.selectedCandidatePairId as string);
    if (pair === undefined) continue;
    const end = (id: unknown) => {
      const candidate = reports.get(id as string)!;
      return {
        type: candidate.candidateType as string,
        protocol: candidate.protocol as string,
      };
    };
    return {
      local: end(pair.localCandidateId),
      remote: end(pair.remoteCandidateId),
    };
  }
  return null;
}

async function hostSample() {
  const page = globalThis as unknown as page_state_t;
  const src = page.__icaroDevSrc;
  const { sv } = await import(src + "server/state.ts");
  const { cl } = await import(src + "client/session.ts");
  const { STAT_HEALTH } = await import(src + "sim/engine_defs.ts");
  return {
    visibility: document.visibilityState,
    frames: page.__netplay.raf,
    time: sv.time as number,
    health: cl.stats[STAT_HEALTH] as number,
    wall: performance.now(),
  };
}

// THE HARNESS (Node)

/** What this uses of tools/browser/lib.js, which has no types */
interface browser_lib_t {
  devSrcProbe(src: string): void;
  devSrcUrl(root: string): string;
  launchBrowser(options: { extraArgs: string[] }): Promise<Browser>;
  openGame(page: Page, query: string, timeout: number): Promise<void>;
  requireLibreQuake(): void;
  startServer(options: {
    root: string;
    data: string;
    started(stop: () => unknown): void;
  }): Promise<void>;
  waitFrames(page: Page, frames: number): Promise<void>;
}

async function browserLib() {
  const lib: unknown = await import("../browser/lib.js");
  return lib as browser_lib_t;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, HOST, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What to end, newest first */
const cleanups: (() => unknown)[] = [];

async function cleanup() {
  while (cleanups.length > 0) {
    try {
      await cleanups.pop()!();
    } catch (error) {
      console.error(error);
    }
  }
}

function exited(child: ChildProcess) {
  return new Promise<void>((done) => {
    if (child.exitCode !== null || child.signalCode !== null) done();
    else child.once("exit", () => done());
  });
}

async function startLobby() {
  const port = await freePort();
  const child = spawn("deno", [
    "run",
    "--quiet",
    "--no-prompt",
    "--allow-net=" + HOST + ":" + port,
    "--allow-read",
    "--allow-env",
    fileURLToPath(import.meta.url),
    "lobby",
    String(port),
  ], { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await exited(child);
  });
  let log = "";
  await new Promise<void>((ready, failed) => {
    child.stdout!.on("data", (chunk) => {
      log += chunk;
      if (log.includes(LOBBY_READY)) ready();
    });
    child.stderr!.on("data", (chunk) => log += chunk);
    child.on("error", failed);
    child.on("exit", () => failed(new Error("the lobby exited:\n" + log)));
  });
  return port;
}

/** A request of the DevTools protocol, as Playwright sends it */
interface cdp_message_t {
  id: number;
  method: string;
  sessionId?: string;
}

/**
 * A Chromium whose pages are hidden as a player's are. Playwright's launch
 * makes every page act focused, so a page it opens never reports hidden;
 * connectOverCDP with noDefaults leaves a Chromium started here alone, except
 * that 1.66.0 turns focus emulation on anyway: hostTransport() drops that.
 */
async function launchHostBrowser() {
  const { chromium } = await import("playwright");
  const profile = mkdtempSync(join(tmpdir(), "icaro-netplay-host-"));
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }));
  const child = spawn(chromium.executablePath(), [
    "--headless",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--password-store=basic",
    "--enable-unsafe-webgpu",
    "--ignore-gpu-blocklist",
    "--mute-audio",
    NO_OUTSIDE,
    // Chromium's own calls home, which Playwright's launch turns off too
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-sync",
    "--no-pings",
    "--window-size=640,360",
    "about:blank",
  ], { stdio: "ignore" });
  cleanups.push(async () => {
    child.kill("SIGTERM");
    await exited(child);
  });
  const portFile = join(profile, "DevToolsActivePort");
  const deadline = Date.now() + 30_000;
  while (
    existsSync(portFile) === false ||
    readFileSync(portFile, "utf8").includes("\n") === false
  ) {
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error("the host's Chromium didn't start");
    }
    await sleep(100);
  }
  const [port, path] = readFileSync(portFile, "utf8").split("\n");
  const transport = await hostTransport("ws://" + HOST + ":" + port + path);
  return await chromium.connectOverCDP(transport, { noDefaults: true });
}

/**
 * The DevTools socket with focus emulation left off: the request to turn it
 * on is answered here and never sent, as turning it off again from another
 * CDP session doesn't release it
 */
async function hostTransport(url: string): Promise<ConnectOverCDPTransport> {
  const socket = new WebSocket(url);
  await new Promise((opened, failed) => {
    socket.onopen = opened;
    socket.onerror = () => failed(new Error("no DevTools socket at " + url));
  });
  const transport: ConnectOverCDPTransport = {
    send(message) {
      const { id, method, sessionId } = message as cdp_message_t;
      if (method === "Emulation.setFocusEmulationEnabled") {
        const reply = { id, sessionId, result: {} };
        queueMicrotask(() => transport.onmessage?.(reply));
      } else socket.send(JSON.stringify(message));
    },
    close: () => socket.close(),
  };
  socket.onmessage = (event) =>
    transport.onmessage?.(JSON.parse(event.data as string));
  socket.onclose = () => transport.onclose?.();
  return transport;
}

/**
 * Opens the game in a new page of the browser's, answers its question about
 * the local lobby, and collects its errors
 */
async function openPage(
  browser: Browser,
  query: URLSearchParams,
  own: boolean,
  errors: string[],
): Promise<Page> {
  const lib = await browserLib();
  // the host's default context, which connectOverCDP made
  const context = own === true ?
    await browser.newContext({ viewport: { width: 640, height: 360 } }) :
    browser.contexts()[0];
  await context.addInitScript(lib.devSrcProbe, lib.devSrcUrl(ROOT));
  await context.addInitScript(probe);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(String(error.stack ?? error)));
  await lib.openGame(page, String(query), OPEN_TIMEOUT);
  await page.waitForFunction(
    () => "icaro" in globalThis && "cls" in globalThis,
    null,
    { timeout: OPEN_TIMEOUT, polling: 100 },
  );
  await lib.waitFrames(page, 30); // quake.rc runs on the first frames
  // The page asks before using a ?server= that isn't its default
  // (engine_start.ts): press Y, as a player does
  const asked = await page.evaluate(unconfirmedLobby);
  if (asked !== query.get("server")) {
    throw new Error("the page asked about the lobby " + asked);
  }
  await page.keyboard.press("y");
  await lib.waitFrames(page, 2);
  if (await page.evaluate(unconfirmedLobby) !== null) {
    throw new Error("the page didn't take the yes to its lobby");
  }
  return page;
}

async function run(seconds: number, hidden: number) {
  const lib = await browserLib();
  const { DataDir_Get } = await import("../../src/platform/deno/data_dir.ts");
  lib.requireLibreQuake();

  const lobbyPort = await startLobby();
  await lib.startServer({
    root: ROOT,
    data: DataDir_Get(),
    started: (stop) => cleanups.push(stop),
  });

  const query = new URLSearchParams({
    base: "librequake",
    sw: "off",
    server: "ws://" + HOST + ":" + lobbyPort + "/mp",
  });
  const errors: string[] = [];

  const hostBrowser = await launchHostBrowser();
  cleanups.push(() => hostBrowser.close());
  const hostQuery = new URLSearchParams(query);
  hostQuery.set("listen", "4");
  const host = await openPage(hostBrowser, hostQuery, false, errors);
  const code = await host.evaluate(hostRoom, MAP);

  const guestBrowser = await lib.launchBrowser({
    extraArgs: ["--mute-audio", NO_OUTSIDE],
  });
  cleanups.push(() => guestBrowser.close());
  const guest = await openPage(guestBrowser, query, true, errors);
  const config = { profile: PROFILE, seed: SEED };
  await guest.evaluate(joinRoom, { code, ...config });
  // not waitForFunction: it takes an async predicate's promise for a yes
  const deadline = Date.now() + OPEN_TIMEOUT;
  while (await guest.evaluate(signedOn) === false) {
    if (Date.now() > deadline) throw new Error("the guest didn't sign on");
    await sleep(100);
  }
  const applied = await guest.evaluate(fakeCvars);
  if (JSON.stringify(applied) !== JSON.stringify(PROFILE)) {
    throw new Error("the guest's lag is " + JSON.stringify(applied));
  }
  await sleep(SETTLE * 1000);

  const shown = await guest.evaluate(measure, { seconds, ...config });
  const pair = await guest.evaluate(selectedPair);

  // Hide the host as a player does: another tab in front of its window
  const cover = await hostBrowser.contexts()[0].newPage();
  await cover.bringToFront();
  await sleep(1000);
  const before = await host.evaluate(hostSample);
  const measuring = guest.evaluate(measure, { seconds: hidden, ...config });
  let always_hidden = before.visibility === "hidden";
  let done = false as boolean;
  measuring.finally(() => done = true).catch(() => {});
  while (done === false) {
    await sleep(1000);
    const sample = await host.evaluate(hostSample);
    always_hidden &&= sample.visibility === "hidden";
  }
  const away = await measuring;
  const after = await host.evaluate(hostSample);

  const wall = (after.wall - before.wall) / 1000;
  const report = {
    map: MAP,
    seconds,
    settle: SETTLE,
    seed: SEED,
    runs: 1,
    results: [{
      port: lobbyPort,
      clients: [shown.client satisfies browser_client_result_t],
    }],
    hostShown: shown.snapshots,
    hostHidden: {
      client: away.client satisfies browser_client_result_t,
      snapshots: away.snapshots,
      host: {
        hiddenThroughout: always_hidden,
        animationFrames: after.frames - before.frames,
        serverSecondsPerSecond: (after.time - before.time) / wall,
        health: after.health,
      },
    },
    candidatePair: pair,
    pageErrors: errors,
  };
  console.log(JSON.stringify(report, null, 2));

  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (ok === false) failures.push(what);
  };
  for (const [name, window] of [["shown", shown], ["hidden", away]] as const) {
    const { client, snapshots } = window;
    const at = "host " + name + ": ";
    check(window.connected, at + "the guest lost the game");
    check(window.wasHidden === false, at + "the guest page was hidden too");
    check(client.predictionError.count > 0, at + "no move was acknowledged");
    check(client.travelled > 0, at + "the guest didn't move");
    check(client.health > 0, at + "the guest died");
    check(client.loss.sentDropped > 0, at + "no loss was injected");
    check(
      snapshots.serverSeconds >= MIN_SERVER_TIME_SHARE * client.seconds,
      at + "the server's time fell behind the clock",
    );
    check(
      snapshots.longestGapMs <= MAX_GAP_MS,
      at + "a gap of " + snapshots.longestGapMs + " ms between snapshots",
    );
  }
  check(always_hidden, "the host page didn't stay hidden");
  // the frame that was due as it was hidden may still run
  check(after.frames - before.frames <= 1, "the hidden host kept animating");
  check(errors.length === 0, "a page threw");
  if (failures.length > 0) {
    throw new Error("netplay-browser failed:\n" + failures.join("\n"));
  }
}

async function main() {
  let seconds = 10;
  let hidden = 60;
  for (const arg of process.argv.slice(2)) {
    const match = /^--(seconds|hidden)=(\d+)$/.exec(arg);
    if (match === null || Number(match[2]) === 0) {
      throw new Error(
        "usage: deno task netplay-browser [--seconds=<s>] [--hidden=<s>]",
      );
    }
    if (match[1] === "seconds") seconds = Number(match[2]);
    else hidden = Number(match[2]);
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => cleanup().then(() => process.exit(1)));
  }
  try {
    await run(seconds, hidden);
  } finally {
    await cleanup();
  }
}

if (import.meta.main) {
  if (typeof Deno !== "undefined" && Deno.args[0] === "lobby") {
    await serveLobby(Number(Deno.args[1]));
  } else {
    main().then(() => process.exit(0), (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
  }
}
