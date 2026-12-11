/// <reference lib="dom" />
// Origin: Icaro
// Keeps a room hosted in this browser (net_rtclobby.ts) running while its
// tab is hidden, or shown but starved of animation frames. The frame loop is
// requestAnimationFrame (src/app/main.ts), which stops in a hidden tab, so the
// listen server stops and every joiner sees a frozen game. Measured in
// desktop Chrome 158 with the tab behind another tab
// (docs/design/browser-hosted-rooms.md, "Hidden host"): a hidden page's own
// setInterval( 50 ) runs once a second, while a dedicated Worker's runs
// every 50 ms and its messages reach the page at once. So while the host is
// hidden a Worker (host_tick_worker.ts) ticks at 20 Hz, WinQuake's sys_ticrate
// default, and each tick runs src/app/main.ts's frame function, the
// same one the animation loop runs, with one clock between them.
//
// A browser can also all but stop requestAnimationFrame while the page still
// says it is visible, with no visibilitychange: the desktop app's browser pane
// ran about 2 a second for 40 s (docs/archive/browser-check-2026-11-28.md). As in
// WinQuake, a frame adds at most 0.1 s of game time (host.ts
// _Host_FilterTime), so below 10 frames a second the server's clock falls
// behind and the whole room plays in slow motion. So the ticker runs all the
// while a room is hosted, and while the tab is shown its ticks watch the
// animation loop: once that has left the game idle for HOSTSTALL_IDLE_MS,
// every tick runs a frame, until HOSTSTALL_RECOVER_FRAMES animation frames in
// a row have come on time. The clamp is as in C, and single player and joiners
// have no ticker.
//
// A room whose server runs in the server Worker (server_worker_link.ts) keeps
// its own clock there; the ticker still runs the page's frames, which the
// host's own client needs to read what the server sends it, and the notices
// to the joiners are sent there (host_hidden_port.tellJoiners).
//
// Phones freeze a hidden page, Workers and all, so nothing here keeps a room
// alive on a locked phone. For those this module holds a Screen Wake Lock
// while hosting (so the screen doesn't lock by itself), warns the host when
// the room starts, and tells the joiners when the host's tab goes into the
// background and when it comes back. Joiners also show their own notice when
// the host goes quiet (cl_reconnect.ts), which covers a host that froze
// before it could say so.
//
// No browser global is touched at import time.

import type { SizeBufLike } from "../net/net_framing.ts";
import {
  type DynResStateLike,
  host_hidden_port,
} from "../ports/host_hidden_port.ts";
import { vidSetDynamicScale } from "./vid.ts";
import { wakeLockHold, wakeLockRelease } from "./wake_lock.ts";
import { isXRActive } from "./webxr.ts";

const conPrintf = (...args: [string, ...unknown[]]) =>
  host_hidden_port.conPrintf(...args);
const msgWriteByte = (sb: SizeBufLike, c: number) =>
  host_hidden_port.msgWriteByte(sb, c);
const msgWriteString = (sb: SizeBufLike, s: string) =>
  host_hidden_port.msgWriteString(sb, s);
const dynresResetTiming = (st: DynResStateLike) =>
  host_hidden_port.dynresResetTiming(st);

/**
 * The hidden host's tick: 20 Hz, WinQuake's sys_ticrate default. Each runs a
 * whole host frame, and so one tick of the listen server (host.ts
 * _Host_NetFrame).
 */
export const HOSTHIDDEN_TICK_MS = 50;

/**
 * A shown host is stalled when no frame of the animation loop has run for this
 * long, counted from the end of the last one so that a slow frame isn't a
 * stall. With the wait for the next tick, it keeps the gap between frames
 * under the 100 ms that hostFrame counts in full.
 */
export const HOSTSTALL_IDLE_MS = 40;

/** Animation frames in a row, each on time, that end a stall. */
export const HOSTSTALL_RECOVER_FRAMES = 5;

/**
 * ...each starting within this long of the one before: a loop that is back
 * keeps real time on its own.
 */
export const HOSTSTALL_RECOVER_GAP_MS = 100;

/**
 * While stalled, a tick this soon after a frame ended runs none: ticks that
 * queued up behind a long frame mustn't run back to back.
 */
export const HOSTSTALL_MIN_IDLE_MS = 4;

/**
 * When such a tick is dropped, the Worker is asked for another this long
 * after the last frame began (or HOSTSTALL_MIN_IDLE_MS from now, if that is
 * later): the next regular one could leave more than 100 ms between frames.
 */
export const HOSTSTALL_RETRY_GAP_MS = 90;

/** The wake lock reason held while hosting (wake_lock.ts). */
export const HOSTHIDDEN_WAKE_REASON = "host";

/** The console warning when a room starts in this tab. */
export const HOSTHIDDEN_WARNING =
  "Keep this tab in front and the screen on while you host: in the " +
  "background the game slows or stops for everyone, and a phone stops it " +
  "when the screen locks.\n";

/**
 * The warning when the room's server runs in a Worker, whose clock keeps
 * going in a background tab: only a locked phone stops it.
 */
export const HOSTHIDDEN_WORKER_WARNING =
  "Keep the screen on while you host: a phone stops the game for everyone " +
  "when the screen locks.\n";

/** What the joiners are told when the host's tab is hidden. */
export const HOSTHIDDEN_AWAY_MESSAGE =
  "The host's game is in the background: play may stall until it returns\n";

/** What the joiners are told when it is shown again. */
export const HOSTHIDDEN_BACK_MESSAGE = "The host's game is back\n";

/** The ticker that backs up src/app/main.ts's animation loop (HostHidden_ChooseDriver). */
export type HostHiddenDriver = "raf" | "worker" | "timer";

/**
 * src/app/main.ts's frame function: timestamp in ms on performance.now()'s clock;
 * false when it ran no frame.
 */
export type HostHiddenFrame = (timestamp: number) => boolean;

/** The watch on a shown host's animation loop (HostStall_New). */
export interface HostStall {
  /** when the animation loop's last frame began */
  loopStart: number;
  /** and ended */
  loopEnd: number;
  /** when the last frame of either kind began */
  frameStart: number;
  /** and ended */
  frameEnd: number;
  /** a tick has been asked for since that frame */
  asked: boolean;
  /** time spent in tick frames since loopEnd */
  ticked: number;
  stalled: boolean;
  /** animation frames in a row that came on time */
  onTime: number;
}

/**
 * Which ticker backs up src/app/main.ts's animation loop: "raf" (none: the loop is on
 * its own), "worker" (host_tick_worker.ts) or "timer" (the page's own
 * setTimeout, which a hidden page runs at most once a second). Only a page
 * that hosts a room needs one.
 */
export function hostHiddenChooseDriver(
  hosting: boolean,
  workerUsable: boolean,
): HostHiddenDriver {
  if (hosting !== true) return "raf";
  return workerUsable === true ? "worker" : "timer";
}

/** The watch on a shown host's animation loop. Times are in ms. */
export function hostStallNew(now: number): HostStall {
  return {
    loopStart: now, // when the animation loop's last frame began
    loopEnd: now, // and ended
    frameStart: now, // when the last frame of either kind began
    frameEnd: now, // and ended
    asked: false, // a tick has been asked for since that frame
    ticked: 0, // time spent in tick frames since loopEnd
    stalled: false,
    onTime: 0, // animation frames in a row that came on time
  };
}

/** The animation loop ran a frame from start to end. */
export function hostStallLoopFrame(
  st: HostStall,
  start: number,
  end: number,
): void {
  if (st.stalled === true) {
    // Tick frames aren't the loop's lateness: on a slow machine they would
    // keep a loop that is back from ever counting as on time. Long ones can
    // fill almost all of a slow loop's wait, hence the first limit.
    if (
      start - st.loopStart <= HOSTSTALL_RECOVER_GAP_MS &&
      start - st.loopEnd - st.ticked < HOSTSTALL_IDLE_MS
    ) {
      st.onTime++;
    } else {
      st.onTime = 0;
    }
    if (st.onTime >= HOSTSTALL_RECOVER_FRAMES) st.stalled = false;
  }
  st.loopStart = start;
  st.loopEnd = end;
  st.ticked = 0;
  _hostStallFrame(st, start, end);
}

/** A tick ran a frame from start to end. */
export function hostStallTickFrame(
  st: HostStall,
  start: number,
  end: number,
): void {
  st.ticked += end - start;
  _hostStallFrame(st, start, end);
}

function _hostStallFrame(st: HostStall, start: number, end: number) {
  st.frameStart = start;
  st.frameEnd = end;
  st.asked = false;
}

/**
 * After HostStall_TickDue said no at now: how soon to ask the Worker for one
 * more tick (ms), or 0 for none. At most one for each frame.
 */
export function hostStallRetryDelay(st: HostStall, now: number): number {
  if (st.stalled !== true || st.asked === true) return 0;
  if (now - st.frameEnd >= HOSTSTALL_MIN_IDLE_MS) return 0;
  st.asked = true;
  return Math.max(
    HOSTSTALL_MIN_IDLE_MS,
    st.frameStart + HOSTSTALL_RETRY_GAP_MS - now,
  );
}

/**
 * Whether a tick at now should run a frame. A hidden page's every tick does.
 * A shown one's do while its animation loop is stalled. None do in WebXR,
 * whose session runs its own frames.
 */
export function hostStallTickDue(
  st: HostStall,
  now: number,
  hidden: boolean,
  xr: boolean,
): boolean {
  if (xr === true) return false;
  if (hidden === true) return true;
  if (st.stalled === false) {
    if (now - st.loopEnd < HOSTSTALL_IDLE_MS) return false;
    st.stalled = true;
    st.onTime = 0;
  }
  return now - st.frameEnd >= HOSTSTALL_MIN_IDLE_MS;
}

/**
 * The host's console line when its tab is shown again after awayMs hidden
 * with the given driver.
 */
export function hostHiddenReturnMessage(
  awayMs: number,
  driver: HostHiddenDriver,
): string {
  const seconds = Math.max(0, Math.round(awayMs / 1000));
  let line = "This tab was in the background for " + seconds + " s";
  if (driver === "timer") {
    line += ": this browser ran the game at about one frame a second";
  }
  return line + "\n";
}

let hostHiddenFrame: HostHiddenFrame | null = null; // src/app/main.ts's frame function
let hostHiddenHosting = false;
let hostHiddenHidden = false;
let hostHiddenActiveDriver: HostHiddenDriver = "raf";
let hostHiddenWorker: Worker | null = null;
let hostHiddenWorkerFailed = false;
let hostHiddenTimer: ReturnType<typeof setTimeout> | null = null;
let hostHiddenAwaySince = 0;
let hostHiddenDynresLevel = 0;
const hostHiddenStall = hostStallNew(0);

// The frame function as the animation loop runs it: frame, watched
function _hostHiddenLoopFrame(timestamp: number): boolean {
  const start = performance.now();
  // set: HostHidden_Init sets it before it hands this function out
  const result = hostHiddenFrame!(timestamp);
  hostStallLoopFrame(hostHiddenStall, start, performance.now());
  return result;
}

/**
 * src/app/main.ts: frame( timestamp ) is the animation loop's body, with timestamps
 * on performance.now()'s clock. Returns the function to give that loop, so
 * its frames can be told from the ticker's. Safe to call more than once.
 */
export function hostHiddenInit(frame: HostHiddenFrame): HostHiddenFrame {
  const first = hostHiddenFrame === null;
  hostHiddenFrame = frame;
  if (first === true && typeof document !== "undefined") {
    hostHiddenHidden = document.visibilityState === "hidden";
    document.addEventListener("visibilitychange", () => {
      hostHiddenSetHidden(document.visibilityState === "hidden");
    });
  }
  return _hostHiddenLoopFrame;
}

/**
 * net_rtclobby.ts: a room hosted here was listed (true) or has ended
 * (false).
 */
export function hostHiddenSetHosting(on: boolean): void {
  if (on === hostHiddenHosting) return;
  hostHiddenHosting = on;
  if (on === true) {
    Object.assign(hostHiddenStall, hostStallNew(performance.now()));
    wakeLockHold(HOSTHIDDEN_WAKE_REASON);
    // tellJoiners is set while the server runs in a Worker
    conPrintf(
      "%s",
      host_hidden_port.tellJoiners !== null ?
        HOSTHIDDEN_WORKER_WARNING :
        HOSTHIDDEN_WARNING,
    );
    // The room was listed after the tab was hidden: count the time away
    // from now, so the return is reported as for a hide while hosting
    if (hostHiddenHidden === true) {
      hostHiddenAwaySince = performance.now();
      hostHiddenDynresLevel = host_hidden_port.dynresState.level;
    }
  } else {
    wakeLockRelease(HOSTHIDDEN_WAKE_REASON);
    hostHiddenAwaySince = 0;
  }
  _hostHiddenUpdate();
}

/** True while a room hosted here is running. */
export function hostHiddenIsHosting(): boolean {
  return hostHiddenHosting;
}

/** The ticker running now: "raf" (none), "worker" or "timer". */
export function hostHiddenDriver(): HostHiddenDriver {
  return hostHiddenActiveDriver;
}

/** The page was hidden (true) or shown again (false). */
export function hostHiddenSetHidden(hidden: boolean): void {
  if (hidden === hostHiddenHidden) return;
  hostHiddenHidden = hidden;
  // shown again: give the animation loop its time before calling it stalled
  if (hidden === false) {
    Object.assign(hostHiddenStall, hostStallNew(performance.now()));
  }

  if (hostHiddenHosting === true) {
    if (hidden === true) {
      hostHiddenAwaySince = performance.now();
      hostHiddenDynresLevel = host_hidden_port.dynresState.level;
      hostHiddenTellJoiners(HOSTHIDDEN_AWAY_MESSAGE);
      // A phone may freeze the page as soon as this handler returns: send
      // the notice now rather than on the next tick
      _hostHiddenRunFrame();
    } else if (hostHiddenAwaySince !== 0) {
      conPrintf(
        "%s",
        hostHiddenReturnMessage(
          performance.now() - hostHiddenAwaySince,
          hostHiddenActiveDriver,
        ),
      );
      hostHiddenAwaySince = 0;
      hostHiddenTellJoiners(HOSTHIDDEN_BACK_MESSAGE);
      _hostHiddenRestoreDynRes();
    }
  }
}

/**
 * svc_print msg to every spawned remote client, as svBroadcastPrintf does
 * but without the host's own player (the loopback connection, driver 0),
 * which gets HostHidden_ReturnMessage instead. Returns how many were told:
 * 0 when the server runs in a Worker, which tells them itself.
 */
export function hostHiddenTellJoiners(msg: string): number {
  if (host_hidden_port.tellJoiners !== null) {
    host_hidden_port.tellJoiners(msg);
    return 0;
  }
  let told = 0;
  const svs = host_hidden_port.svs;
  if (svs === null || svs.clients.length === 0) return 0;
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client == null || client.active !== true || client.spawned !== true) {
      continue;
    }
    const sock = client.netconnection;
    if (sock === null || sock === undefined || sock.driver === 0) continue;
    msgWriteByte(client.message, host_hidden_port.svcPrint);
    msgWriteString(client.message, msg);
    told++;
  }
  return told;
}

// vid_dynres reads the 20 Hz hidden frames as slow and steps the resolution
// down: put back the step the page had when it was hidden
function _hostHiddenRestoreDynRes() {
  const dynresState = host_hidden_port.dynresState;
  const DYNRES_STEPS = host_hidden_port.dynresSteps;
  if (dynresState.level === hostHiddenDynresLevel) return;
  dynresState.level = hostHiddenDynresLevel;
  dynresResetTiming(dynresState);
  vidSetDynamicScale(DYNRES_STEPS[hostHiddenDynresLevel]);
}

function _hostHiddenRunFrame() {
  if (hostHiddenFrame !== null) hostHiddenFrame(performance.now());
}

// A tick from either ticker
function _hostHiddenTick() {
  const start = performance.now();
  if (
    hostStallTickDue(
      hostHiddenStall,
      start,
      hostHiddenHidden,
      isXRActive(),
    ) === false
  ) {
    _hostHiddenAskAgain(hostStallRetryDelay(hostHiddenStall, start));
    return;
  }
  if (hostHiddenHidden === true) {
    _hostHiddenRunFrame();
  } else {
    // vid_dynres mustn't time a shown host's tick frames: their spacing says
    // nothing about the GPU or the display's refresh interval
    dynresResetTiming(host_hidden_port.dynresState);
    _hostHiddenRunFrame();
    dynresResetTiming(host_hidden_port.dynresState);
  }
  hostStallTickFrame(hostHiddenStall, start, performance.now());
}

// The page's own timer isn't asked: it ticks again from the end of a frame,
// and a throttled page may be holding its timers back too
function _hostHiddenAskAgain(delay: number) {
  if (delay <= 0 || hostHiddenActiveDriver !== "worker") return;
  if (hostHiddenWorker !== null) {
    hostHiddenWorker.postMessage({ once: delay });
  }
}

function _hostHiddenUpdate() {
  const want = hostHiddenChooseDriver(
    hostHiddenHosting,
    hostHiddenWorkerFailed === false && typeof Worker !== "undefined",
  );
  if (want === hostHiddenActiveDriver) return;
  _hostHiddenStop();
  hostHiddenActiveDriver = want;
  if (want === "worker") {
    if (_hostHiddenStartWorker() === false) {
      hostHiddenActiveDriver = "timer";
      _hostHiddenStartTimer();
    }
  } else if (want === "timer") {
    _hostHiddenStartTimer();
  }
}

function _hostHiddenStop() {
  if (hostHiddenWorker !== null) hostHiddenWorker.postMessage(0);
  if (hostHiddenTimer !== null) {
    clearTimeout(hostHiddenTimer);
    hostHiddenTimer = null;
  }
}

function _hostHiddenStartWorker(): boolean {
  if (hostHiddenWorker === null) {
    try {
      hostHiddenWorker = new Worker(
        new URL("./host_tick_worker.ts", import.meta.url),
      );
    } catch (err) {
      console.log(
        "Hidden host ticker unavailable:",
        err instanceof Error ? err.message : String(err),
      );
      hostHiddenWorkerFailed = true;
      return false;
    }
    hostHiddenWorker.onmessage = _hostHiddenOnTick;
    // A Worker that fails to load (a CSP refusal, a 404) reports it here:
    // fall back to the page's own timer
    hostHiddenWorker.onerror = () => {
      hostHiddenWorkerFailed = true;
      if (hostHiddenWorker !== null) hostHiddenWorker.terminate();
      hostHiddenWorker = null;
      if (hostHiddenActiveDriver === "worker") {
        hostHiddenActiveDriver = "raf";
        _hostHiddenUpdate();
      }
    };
  }
  hostHiddenWorker.postMessage(HOSTHIDDEN_TICK_MS);
  return true;
}

function _hostHiddenOnTick() {
  // A tick queued before the driver stopped
  if (hostHiddenActiveDriver !== "worker") return;
  _hostHiddenTick();
}

function _hostHiddenStartTimer() {
  hostHiddenTimer = setTimeout(_hostHiddenOnTimer, HOSTHIDDEN_TICK_MS);
}

function _hostHiddenOnTimer() {
  hostHiddenTimer = null;
  if (hostHiddenActiveDriver !== "timer") return;
  _hostHiddenTick();
  // unless the frame ended the room, which stopped the ticker, or ended it
  // and listed another, which started a new one
  if (hostHiddenActiveDriver === "timer" && hostHiddenTimer === null) {
    _hostHiddenStartTimer();
  }
}
