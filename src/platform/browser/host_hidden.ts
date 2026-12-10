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
import { VID_SetDynamicScale } from "./vid.ts";
import { WakeLock_Hold, WakeLock_Release } from "./wake_lock.ts";
import { isXRActive } from "./webxr.ts";

const Con_Printf = (...args: [string, ...unknown[]]) =>
  host_hidden_port.conPrintf(...args);
const MSG_WriteByte = (sb: SizeBufLike, c: number) =>
  host_hidden_port.msgWriteByte(sb, c);
const MSG_WriteString = (sb: SizeBufLike, s: string) =>
  host_hidden_port.msgWriteString(sb, s);
const DynRes_ResetTiming = (st: DynResStateLike) =>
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
 * under the 100 ms that Host_Frame counts in full.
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
export interface HostStall_t {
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
export function HostHidden_ChooseDriver(
  hosting: boolean,
  workerUsable: boolean,
): HostHiddenDriver {
  if (hosting !== true) return "raf";
  return workerUsable === true ? "worker" : "timer";
}

/** The watch on a shown host's animation loop. Times are in ms. */
export function HostStall_New(now: number): HostStall_t {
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
export function HostStall_LoopFrame(
  st: HostStall_t,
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
  _HostStall_Frame(st, start, end);
}

/** A tick ran a frame from start to end. */
export function HostStall_TickFrame(
  st: HostStall_t,
  start: number,
  end: number,
): void {
  st.ticked += end - start;
  _HostStall_Frame(st, start, end);
}

function _HostStall_Frame(st: HostStall_t, start: number, end: number) {
  st.frameStart = start;
  st.frameEnd = end;
  st.asked = false;
}

/**
 * After HostStall_TickDue said no at now: how soon to ask the Worker for one
 * more tick (ms), or 0 for none. At most one for each frame.
 */
export function HostStall_RetryDelay(st: HostStall_t, now: number): number {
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
export function HostStall_TickDue(
  st: HostStall_t,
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
export function HostHidden_ReturnMessage(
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

let hosthidden_frame: HostHiddenFrame | null = null; // src/app/main.ts's frame function
let hosthidden_hosting = false;
let hosthidden_hidden = false;
let hosthidden_driver: HostHiddenDriver = "raf";
let hosthidden_worker: Worker | null = null;
let hosthidden_worker_failed = false;
let hosthidden_timer: ReturnType<typeof setTimeout> | null = null;
let hosthidden_away_since = 0;
let hosthidden_dynres_level = 0;
const hosthidden_stall = HostStall_New(0);

// The frame function as the animation loop runs it: frame, watched
function _HostHidden_LoopFrame(timestamp: number): boolean {
  const start = performance.now();
  // set: HostHidden_Init sets it before it hands this function out
  const result = hosthidden_frame!(timestamp);
  HostStall_LoopFrame(hosthidden_stall, start, performance.now());
  return result;
}

/**
 * src/app/main.ts: frame( timestamp ) is the animation loop's body, with timestamps
 * on performance.now()'s clock. Returns the function to give that loop, so
 * its frames can be told from the ticker's. Safe to call more than once.
 */
export function HostHidden_Init(frame: HostHiddenFrame): HostHiddenFrame {
  const first = hosthidden_frame === null;
  hosthidden_frame = frame;
  if (first === true && typeof document !== "undefined") {
    hosthidden_hidden = document.visibilityState === "hidden";
    document.addEventListener("visibilitychange", () => {
      HostHidden_SetHidden(document.visibilityState === "hidden");
    });
  }
  return _HostHidden_LoopFrame;
}

/**
 * net_rtclobby.ts: a room hosted here was listed (true) or has ended
 * (false).
 */
export function HostHidden_SetHosting(on: boolean): void {
  if (on === hosthidden_hosting) return;
  hosthidden_hosting = on;
  if (on === true) {
    Object.assign(hosthidden_stall, HostStall_New(performance.now()));
    WakeLock_Hold(HOSTHIDDEN_WAKE_REASON);
    // tellJoiners is set while the server runs in a Worker
    Con_Printf(
      "%s",
      host_hidden_port.tellJoiners !== null ?
        HOSTHIDDEN_WORKER_WARNING :
        HOSTHIDDEN_WARNING,
    );
    // The room was listed after the tab was hidden: count the time away
    // from now, so the return is reported as for a hide while hosting
    if (hosthidden_hidden === true) {
      hosthidden_away_since = performance.now();
      hosthidden_dynres_level = host_hidden_port.dynresState.level;
    }
  } else {
    WakeLock_Release(HOSTHIDDEN_WAKE_REASON);
    hosthidden_away_since = 0;
  }
  _HostHidden_Update();
}

/** True while a room hosted here is running. */
export function HostHidden_IsHosting(): boolean {
  return hosthidden_hosting;
}

/** The ticker running now: "raf" (none), "worker" or "timer". */
export function HostHidden_Driver(): HostHiddenDriver {
  return hosthidden_driver;
}

/** The page was hidden (true) or shown again (false). */
export function HostHidden_SetHidden(hidden: boolean): void {
  if (hidden === hosthidden_hidden) return;
  hosthidden_hidden = hidden;
  // shown again: give the animation loop its time before calling it stalled
  if (hidden === false) {
    Object.assign(hosthidden_stall, HostStall_New(performance.now()));
  }

  if (hosthidden_hosting === true) {
    if (hidden === true) {
      hosthidden_away_since = performance.now();
      hosthidden_dynres_level = host_hidden_port.dynresState.level;
      HostHidden_TellJoiners(HOSTHIDDEN_AWAY_MESSAGE);
      // A phone may freeze the page as soon as this handler returns: send
      // the notice now rather than on the next tick
      _HostHidden_RunFrame();
    } else if (hosthidden_away_since !== 0) {
      Con_Printf(
        "%s",
        HostHidden_ReturnMessage(
          performance.now() - hosthidden_away_since,
          hosthidden_driver,
        ),
      );
      hosthidden_away_since = 0;
      HostHidden_TellJoiners(HOSTHIDDEN_BACK_MESSAGE);
      _HostHidden_RestoreDynRes();
    }
  }
}

/**
 * svc_print msg to every spawned remote client, as SV_BroadcastPrintf does
 * but without the host's own player (the loopback connection, driver 0),
 * which gets HostHidden_ReturnMessage instead. Returns how many were told:
 * 0 when the server runs in a Worker, which tells them itself.
 */
export function HostHidden_TellJoiners(msg: string): number {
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
    MSG_WriteByte(client.message, host_hidden_port.svcPrint);
    MSG_WriteString(client.message, msg);
    told++;
  }
  return told;
}

// vid_dynres reads the 20 Hz hidden frames as slow and steps the resolution
// down: put back the step the page had when it was hidden
function _HostHidden_RestoreDynRes() {
  const dynres_state = host_hidden_port.dynresState;
  const DYNRES_STEPS = host_hidden_port.dynresSteps;
  if (dynres_state.level === hosthidden_dynres_level) return;
  dynres_state.level = hosthidden_dynres_level;
  DynRes_ResetTiming(dynres_state);
  VID_SetDynamicScale(DYNRES_STEPS[hosthidden_dynres_level]);
}

function _HostHidden_RunFrame() {
  if (hosthidden_frame !== null) hosthidden_frame(performance.now());
}

// A tick from either ticker
function _HostHidden_Tick() {
  const start = performance.now();
  if (
    HostStall_TickDue(
      hosthidden_stall,
      start,
      hosthidden_hidden,
      isXRActive(),
    ) === false
  ) {
    _HostHidden_AskAgain(HostStall_RetryDelay(hosthidden_stall, start));
    return;
  }
  if (hosthidden_hidden === true) {
    _HostHidden_RunFrame();
  } else {
    // vid_dynres mustn't time a shown host's tick frames: their spacing says
    // nothing about the GPU or the display's refresh interval
    DynRes_ResetTiming(host_hidden_port.dynresState);
    _HostHidden_RunFrame();
    DynRes_ResetTiming(host_hidden_port.dynresState);
  }
  HostStall_TickFrame(hosthidden_stall, start, performance.now());
}

// The page's own timer isn't asked: it ticks again from the end of a frame,
// and a throttled page may be holding its timers back too
function _HostHidden_AskAgain(delay: number) {
  if (delay <= 0 || hosthidden_driver !== "worker") return;
  if (hosthidden_worker !== null) {
    hosthidden_worker.postMessage({ once: delay });
  }
}

function _HostHidden_Update() {
  const want = HostHidden_ChooseDriver(
    hosthidden_hosting,
    hosthidden_worker_failed === false && typeof Worker !== "undefined",
  );
  if (want === hosthidden_driver) return;
  _HostHidden_Stop();
  hosthidden_driver = want;
  if (want === "worker") {
    if (_HostHidden_StartWorker() === false) {
      hosthidden_driver = "timer";
      _HostHidden_StartTimer();
    }
  } else if (want === "timer") {
    _HostHidden_StartTimer();
  }
}

function _HostHidden_Stop() {
  if (hosthidden_worker !== null) hosthidden_worker.postMessage(0);
  if (hosthidden_timer !== null) {
    clearTimeout(hosthidden_timer);
    hosthidden_timer = null;
  }
}

function _HostHidden_StartWorker(): boolean {
  if (hosthidden_worker === null) {
    try {
      hosthidden_worker = new Worker(
        new URL("./host_tick_worker.ts", import.meta.url),
      );
    } catch (err) {
      console.log(
        "Hidden host ticker unavailable:",
        err instanceof Error ? err.message : String(err),
      );
      hosthidden_worker_failed = true;
      return false;
    }
    hosthidden_worker.onmessage = _HostHidden_OnTick;
    // A Worker that fails to load (a CSP refusal, a 404) reports it here:
    // fall back to the page's own timer
    hosthidden_worker.onerror = () => {
      hosthidden_worker_failed = true;
      if (hosthidden_worker !== null) hosthidden_worker.terminate();
      hosthidden_worker = null;
      if (hosthidden_driver === "worker") {
        hosthidden_driver = "raf";
        _HostHidden_Update();
      }
    };
  }
  hosthidden_worker.postMessage(HOSTHIDDEN_TICK_MS);
  return true;
}

function _HostHidden_OnTick() {
  // A tick queued before the driver stopped
  if (hosthidden_driver !== "worker") return;
  _HostHidden_Tick();
}

function _HostHidden_StartTimer() {
  hosthidden_timer = setTimeout(_HostHidden_OnTimer, HOSTHIDDEN_TICK_MS);
}

function _HostHidden_OnTimer() {
  hosthidden_timer = null;
  if (hosthidden_driver !== "timer") return;
  _HostHidden_Tick();
  // unless the frame ended the room, which stopped the ticker, or ended it
  // and listed another, which started a new one
  if (hosthidden_driver === "timer" && hosthidden_timer === null) {
    _HostHidden_StartTimer();
  }
}
