/// <reference lib="dom" />
// Origin: Icaro
// Reconnect after a lost multiplayer connection. WinQuake treats a dead
// connection as fatal (Host_Error in CL_ReadFromServer). A browser loses its
// connection far more often: iOS freezes a background page, or the phone
// moves from Wi-Fi to cellular. This module remembers the address of the
// remote server the client joined and, when the connection is lost (not when
// the player or the server ended it), runs the connect again with bounded,
// backing-off retries. The player gets a fresh slot: NetQuake has no identity
// to resume, so score and inventory start over.
//
// Browser-hosted WebRTC rooms ("rtc:<code>") are retried the same way: each
// attempt joins the room by code through the lobby again and offers the host a
// new peer connection (net_webrtc.ts). When the lobby says the room is gone
// (its host left), the driver calls CLR_GiveUp, which ends the retries at once
// with that reason instead of running through the remaining attempts.
//
// The same retries bring a client back after it left on purpose to download
// the server's map (CLR_PrepareRejoin, cl_parse.ts): one failed connect there,
// such as a WebRTC channel that never opens, would otherwise leave it dropped.
//
// While connected, it also tells the player when the server goes quiet
// (CLR_StallCheck): a browser-hosted room stops when its host's tab is hidden
// or the host's phone locks, and the joiner would otherwise see a frozen game
// with no word until net_messagetimeout (65 s) ends it.
//
// The module touches no browser global at import time: CL_Init calls
// CLR_Init, which registers the page listeners if the page has them.

import { NET_RegisterPort } from "../../platform/net/net_framing.ts";

export const CLR_MAX_ATTEMPTS = 6;
export const CLR_BACKOFF_BASE_MS = 1000;
export const CLR_BACKOFF_MAX_MS = 8000;
// A connection that stayed up this long is a fresh start: its next loss gets
// a full set of attempts. A shorter one (the server accepts us and drops us
// again) keeps counting, so a flapping server can't hold the client in a loop.
export const CLR_STABLE_MS = 15000;

/** Delay before attempt number n (0-based): 1 s, 2 s, 4 s, then 8 s. */
export function CLR_BackoffMs(n: number): number {
  if (n < 0) n = 0;
  return Math.min(CLR_BACKOFF_BASE_MS * Math.pow(2, n), CLR_BACKOFF_MAX_MS);
}

/**
 * True for an address a plain connect can be repeated for: a remote
 * WebTransport, WebSocket or WebRTC room address, not the loopback "local".
 */
export function CLR_IsReconnectable(host: unknown): boolean {
  if (typeof host !== "string" || host.length === 0) return false;
  if (host.toLowerCase() === "local") return false;
  return true;
}

/** Silence from the server, in ms, before the joiner is told. */
export const CLR_STALL_MS = 3000;
/** How often a connected client checks for silence. */
export const CLR_STALL_POLL_MS = 1000;

// Dependencies, set by CLR_Init (cl_main.ts; tests pass fakes):
//   connect( host )  async; true when the connect succeeded (quiet: shows no menu)
//   canReconnect()   false in a local game or demo, or when dedicated
//   isHidden()       true while the page is in the background
//   print( str )     console line
//   notify( str )    on-screen message
//   giveUp( str )    out of attempts: tell the player and return to the menu
//   messageAge()     seconds since the server's last message while in a
//                    game (signon done), else -1; optional
//   now()            milliseconds
//   setTimer( fn, ms ) / clearTimer( id )
export interface clr_deps_t {
  connect: (host: string) => Promise<boolean>;
  canReconnect: () => boolean;
  isHidden: () => boolean;
  print: (str: string) => void;
  notify: (str: string) => void;
  giveUp: (reason: string) => void;
  messageAge?: () => number;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => clr_timer_t;
  clearTimer: (id: clr_timer_t) => void;
}
/** Timer handle returned by clr_deps_t.setTimer. */
export type clr_timer_t = ReturnType<typeof setTimeout>;
let deps: clr_deps_t | null = null;

/** A retry or stall check ran before CLR_Init installed the dependencies */
export class ReconnectNotReadyError extends Error {
  constructor() {
    super("cl_reconnect used before CLR_Init");
    this.name = "ReconnectNotReadyError";
  }
}

/** The dependencies, for code that runs only after CLR_Init */
function CLR_Deps(): clr_deps_t {
  if (deps === null) throw new ReconnectNotReadyError();
  return deps;
}

// { host, failure } while a remote connection is worth restoring; failure is
// what giveUp says once the attempts run out
let session: { host: string; failure: string } | null = null;
const CLR_LOST_FAILURE =
  "Lost connection to the server and could not reconnect";
const CLR_REJOIN_FAILURE =
  "Downloaded the map, but could not rejoin the server";
/** idle; waiting: a retry is scheduled; connecting: a retry is in flight */
type clr_phase_t = "idle" | "waiting" | "connecting";
let phase: clr_phase_t = "idle";
let attempts = 0;
let timer: clr_timer_t | null = null;
let epoch = 0; // bumped by cancel, so a stale connect result is ignored
let connectedAt = 0;
let listeners_installed = false;
let stall_timer: clr_timer_t | null = null;
let stall_shown = false;
let stall_visible_since = -1; // when the page was last shown (ms), -1 = hidden

export function CLR_Phase(): clr_phase_t {
  return phase;
}
export function CLR_Attempts(): number {
  return attempts;
}
export function CLR_HasSession(): boolean {
  return session !== null;
}

/**
 * Install the dependencies and, in a browser, the wake-up listeners. Safe to
 * call again: the listeners are installed once, the state is reset each time.
 */
export function CLR_Init(d: clr_deps_t): void {
  CLR_Cancel();
  deps = d;

  if (
    listeners_installed === false && typeof window !== "undefined" &&
    typeof document !== "undefined"
  ) {
    listeners_installed = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") CLR_OnWake();
    });
    window.addEventListener("pageshow", CLR_OnWake);
    window.addEventListener("online", CLR_OnWake);
  }
}

function _clearTimer() {
  if (timer !== null && deps !== null) deps.clearTimer(timer);
  timer = null;
}

function _stallStop() {
  if (stall_timer !== null && deps !== null) deps.clearTimer(stall_timer);
  stall_timer = null;
  if (stall_shown === true && deps !== null) deps.notify("");
  stall_shown = false;
  stall_visible_since = -1;
}

function _stallSchedule() {
  stall_timer = CLR_Deps().setTimer(() => {
    stall_timer = null;
    CLR_StallCheck();
    if (session !== null && phase === "idle") _stallSchedule();
  }, CLR_STALL_POLL_MS);
}

// "host" for a browser-hosted room, whose host may have hidden its tab
function _stallWho() {
  return session !== null && session.host.slice(0, 4).toLowerCase() === "rtc:" ?
    "host" :
    "server";
}

/**
 * One silence check while connected (run every CLR_STALL_POLL_MS; exported
 * for tests). After CLR_STALL_MS with no message from the server, prints a
 * line and keeps an on-screen notice up, with the seconds waited; a message
 * clears it. Skipped while this page is hidden, and for CLR_STALL_MS after it
 * is shown again, since a hidden page reads no messages of its own.
 */
export function CLR_StallCheck(): void {
  if (
    deps === null || session === null || phase !== "idle" ||
    typeof deps.messageAge !== "function"
  ) return;

  const now = deps.now();
  if (deps.isHidden() === true) {
    stall_visible_since = -1;
    return;
  }
  if (stall_visible_since < 0) stall_visible_since = now;

  const age = deps.messageAge();
  if (
    age < 0 || age * 1000 < CLR_STALL_MS ||
    now - stall_visible_since < CLR_STALL_MS
  ) {
    if (stall_shown === true) {
      stall_shown = false;
      deps.notify("");
      if (age >= 0) deps.print("The " + _stallWho() + " is back\n");
    }
    return;
  }

  const who = _stallWho();
  if (stall_shown === false) {
    stall_shown = true;
    deps.print(
      "No word from the " + who + " for " + Math.floor(age) + " s" +
        (who === "host" ? ": its game may be in the background" : "") +
        "\n",
    );
  }
  deps.notify("Waiting for the " + who + "... (" + Math.floor(age) + " s)");
}

/** A connect to host succeeded. */
export function CLR_Connected(host: string): void {
  _clearTimer();
  _stallStop();
  phase = "idle";
  if (CLR_IsReconnectable(host) === false) {
    session = null;
    attempts = 0;
    return;
  }

  session = { host, failure: CLR_LOST_FAILURE };
  connectedAt = deps !== null ? deps.now() : 0;

  if (deps !== null && typeof deps.messageAge === "function") {
    _stallSchedule();
  }
}

/**
 * The player (or the server) ended the connection, or started another one:
 * forget the session and drop any retry in flight.
 */
export function CLR_Cancel(): void {
  _clearTimer();
  _stallStop();
  epoch++;
  session = null;
  phase = "idle";
  attempts = 0;
}

/**
 * True when a lost connection should be restored rather than treated as fatal.
 */
export function CLR_CanReconnect(): boolean {
  return deps !== null && session !== null && deps.canReconnect() === true;
}

function _schedule(ms: number) {
  _clearTimer();
  phase = "waiting";
  timer = CLR_Deps().setTimer(_attempt, ms);
}

/** The connection died (CL_Disconnect saw it). Start the retries. */
export function CLR_ConnectionLost(): boolean {
  if (CLR_CanReconnect() === false) {
    CLR_Cancel();
    return false;
  }

  if (phase !== "idle") return true;

  // CLR_CanReconnect returned true: deps and session are set
  const d = CLR_Deps();
  if (d.now() - connectedAt >= CLR_STABLE_MS) attempts = 0;
  if (attempts >= CLR_MAX_ATTEMPTS) {
    // A server that keeps accepting and dropping us: stop
    CLR_Cancel();
    d.giveUp(CLR_LOST_FAILURE);
    return false;
  }

  _stallStop();
  d.print("Connection to " + session!.host + " lost\n");
  d.notify("Reconnecting...");
  _schedule(CLR_BackoffMs(attempts));
  return true;
}

async function _attempt() {
  timer = null;
  if (session === null) return;

  // Only deps.setTimer (set by CLR_Init) or CLR_OnWake (checks deps) run this
  const d = CLR_Deps();
  if (d.canReconnect() === false) {
    CLR_Cancel();
    return;
  }

  // Retry when the page returns: a hidden page's network is unreliable and
  // its timers may be frozen.
  if (d.isHidden() === true) {
    phase = "waiting";
    return;
  }

  const myEpoch = epoch;
  const host = session.host;
  attempts++;
  phase = "connecting";
  d.print(
    "Reconnecting to " + host + " (" + attempts + "/" + CLR_MAX_ATTEMPTS +
      ")...\n",
  );
  d.notify("Reconnecting... (" + attempts + "/" + CLR_MAX_ATTEMPTS + ")");

  let ok = false;
  try {
    ok = await d.connect(host);
  } catch {
    ok = false;
  }

  if (myEpoch !== epoch) return; // cancelled while connecting

  if (ok === true) {
    CLR_Connected(host);
    d.print("Reconnected\n");
    d.notify("");
    return;
  }

  if (attempts >= CLR_MAX_ATTEMPTS) {
    const failure = session.failure;
    CLR_Cancel();
    d.notify("");
    d.giveUp(failure);
    return;
  }

  _schedule(CLR_BackoffMs(attempts));
}

/**
 * The client has just disconnected from host to download its map. Returns the
 * function to call once the map is here: it connects again at once (or when the
 * page is next shown), with the same bounded retries as a lost connection. It
 * does nothing if the player has disconnected, connected elsewhere or started a
 * game meanwhile, so call this after the disconnect, which cancels. Returns
 * null for an address with nothing to retry ("local").
 */
export function CLR_PrepareRejoin(host: string): (() => void) | null {
  if (deps === null || CLR_IsReconnectable(host) === false) return null;

  const myEpoch = epoch;
  return () => {
    if (
      // deps is never reset to null once set (CLR_PrepareRejoin checked it)
      myEpoch !== epoch || phase !== "idle" ||
      CLR_Deps().canReconnect() === false
    ) return;
    session = { host, failure: CLR_REJOIN_FAILURE };
    attempts = 0;
    _schedule(0);
  };
}

/**
 * A retry's connect learnt that the server is gone for good (a browser-hosted
 * room whose host left): stop retrying and tell the player why. Only a retry in
 * flight is ended; returns false (and does nothing) otherwise, so a connect the
 * player started reports its own failure.
 */
export function CLR_GiveUp(reason: string): boolean {
  if (deps === null || session === null || phase !== "connecting") return false;
  CLR_Cancel();
  deps.notify("");
  deps.giveUp(reason);
  return true;
}

/**
 * The page became visible, was shown again, or the browser came back online:
 * if a retry is waiting, run it now.
 */
export function CLR_OnWake(): void {
  if (deps === null || session === null || phase !== "waiting") return;
  _clearTimer();
  _attempt();
}

NET_RegisterPort({ giveUpReconnect: CLR_GiveUp });
