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
export function clrBackoffMs(n: number): number {
  if (n < 0) n = 0;
  return Math.min(CLR_BACKOFF_BASE_MS * Math.pow(2, n), CLR_BACKOFF_MAX_MS);
}

/**
 * True for an address a plain connect can be repeated for: a remote
 * WebTransport, WebSocket or WebRTC room address, not the loopback "local".
 */
export function clrIsReconnectable(host: unknown): boolean {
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
export interface ClrDeps {
  connect: (host: string) => Promise<boolean>;
  canReconnect: () => boolean;
  isHidden: () => boolean;
  print: (str: string) => void;
  notify: (str: string) => void;
  giveUp: (reason: string) => void;
  messageAge?: () => number;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => ClrTimer;
  clearTimer: (id: ClrTimer) => void;
}
/** Timer handle returned by clr_deps_t.setTimer. */
export type ClrTimer = ReturnType<typeof setTimeout>;
let deps: ClrDeps | null = null;

/** A retry or stall check ran before CLR_Init installed the dependencies */
export class ReconnectNotReadyError extends Error {
  constructor() {
    super("cl_reconnect used before CLR_Init");
    this.name = "ReconnectNotReadyError";
  }
}

/** The dependencies, for code that runs only after CLR_Init */
function clrDeps(): ClrDeps {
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
type ClrPhase = "idle" | "waiting" | "connecting";
let phase: ClrPhase = "idle";
let attempts = 0;
let timer: ClrTimer | null = null;
let epoch = 0; // bumped by cancel, so a stale connect result is ignored
let connectedAt = 0;
let listenersInstalled = false;
let stallTimer: ClrTimer | null = null;
let stallShown = false;
let stallVisibleSince = -1; // when the page was last shown (ms), -1 = hidden

export function clrPhase(): ClrPhase {
  return phase;
}
export function clrAttempts(): number {
  return attempts;
}
export function clrHasSession(): boolean {
  return session !== null;
}

/**
 * Install the dependencies and, in a browser, the wake-up listeners. Safe to
 * call again: the listeners are installed once, the state is reset each time.
 */
export function clrInit(d: ClrDeps): void {
  clrCancel();
  deps = d;

  if (
    listenersInstalled === false && typeof window !== "undefined" &&
    typeof document !== "undefined"
  ) {
    listenersInstalled = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") clrOnWake();
    });
    window.addEventListener("pageshow", clrOnWake);
    window.addEventListener("online", clrOnWake);
  }
}

function _clearTimer() {
  if (timer !== null && deps !== null) deps.clearTimer(timer);
  timer = null;
}

function _stallStop() {
  if (stallTimer !== null && deps !== null) deps.clearTimer(stallTimer);
  stallTimer = null;
  if (stallShown === true && deps !== null) deps.notify("");
  stallShown = false;
  stallVisibleSince = -1;
}

function _stallSchedule() {
  stallTimer = clrDeps().setTimer(() => {
    stallTimer = null;
    clrStallCheck();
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
export function clrStallCheck(): void {
  if (
    deps === null || session === null || phase !== "idle" ||
    typeof deps.messageAge !== "function"
  ) return;

  const now = deps.now();
  if (deps.isHidden() === true) {
    stallVisibleSince = -1;
    return;
  }
  if (stallVisibleSince < 0) stallVisibleSince = now;

  const age = deps.messageAge();
  if (
    age < 0 || age * 1000 < CLR_STALL_MS ||
    now - stallVisibleSince < CLR_STALL_MS
  ) {
    if (stallShown === true) {
      stallShown = false;
      deps.notify("");
      if (age >= 0) deps.print("The " + _stallWho() + " is back\n");
    }
    return;
  }

  const who = _stallWho();
  if (stallShown === false) {
    stallShown = true;
    deps.print(
      "No word from the " + who + " for " + Math.floor(age) + " s" +
        (who === "host" ? ": its game may be in the background" : "") +
        "\n",
    );
  }
  deps.notify("Waiting for the " + who + "... (" + Math.floor(age) + " s)");
}

/** A connect to host succeeded. */
export function clrConnected(host: string): void {
  _clearTimer();
  _stallStop();
  phase = "idle";
  if (clrIsReconnectable(host) === false) {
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
export function clrCancel(): void {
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
export function clrCanReconnect(): boolean {
  return deps !== null && session !== null && deps.canReconnect() === true;
}

function _schedule(ms: number) {
  _clearTimer();
  phase = "waiting";
  timer = clrDeps().setTimer(_attempt, ms);
}

/** The connection died (CL_Disconnect saw it). Start the retries. */
export function clrConnectionLost(): boolean {
  if (clrCanReconnect() === false) {
    clrCancel();
    return false;
  }

  if (phase !== "idle") return true;

  // CLR_CanReconnect returned true: deps and session are set
  const d = clrDeps();
  if (d.now() - connectedAt >= CLR_STABLE_MS) attempts = 0;
  if (attempts >= CLR_MAX_ATTEMPTS) {
    // A server that keeps accepting and dropping us: stop
    clrCancel();
    d.giveUp(CLR_LOST_FAILURE);
    return false;
  }

  _stallStop();
  d.print("Connection to " + session!.host + " lost\n");
  d.notify("Reconnecting...");
  _schedule(clrBackoffMs(attempts));
  return true;
}

async function _attempt() {
  timer = null;
  if (session === null) return;

  // Only deps.setTimer (set by CLR_Init) or CLR_OnWake (checks deps) run this
  const d = clrDeps();
  if (d.canReconnect() === false) {
    clrCancel();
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
    clrConnected(host);
    d.print("Reconnected\n");
    d.notify("");
    return;
  }

  if (attempts >= CLR_MAX_ATTEMPTS) {
    const failure = session.failure;
    clrCancel();
    d.notify("");
    d.giveUp(failure);
    return;
  }

  _schedule(clrBackoffMs(attempts));
}

/**
 * The client has just disconnected from host to download its map. Returns the
 * function to call once the map is here: it connects again at once (or when the
 * page is next shown), with the same bounded retries as a lost connection. It
 * does nothing if the player has disconnected, connected elsewhere or started a
 * game meanwhile, so call this after the disconnect, which cancels. Returns
 * null for an address with nothing to retry ("local").
 */
export function clrPrepareRejoin(host: string): (() => void) | null {
  if (deps === null || clrIsReconnectable(host) === false) return null;

  const myEpoch = epoch;
  return () => {
    if (
      // deps is never reset to null once set (CLR_PrepareRejoin checked it)
      myEpoch !== epoch || phase !== "idle" ||
      clrDeps().canReconnect() === false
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
export function clrGiveUp(reason: string): boolean {
  if (deps === null || session === null || phase !== "connecting") return false;
  clrCancel();
  deps.notify("");
  deps.giveUp(reason);
  return true;
}

/**
 * The page became visible, was shown again, or the browser came back online:
 * if a retry is waiting, run it now.
 */
export function clrOnWake(): void {
  if (deps === null || session === null || phase !== "waiting") return;
  _clearTimer();
  _attempt();
}

NET_RegisterPort({ giveUpReconnect: clrGiveUp });
