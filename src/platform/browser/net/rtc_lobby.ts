/// <reference lib="dom" />
// Origin: Icaro
// Web addition: the client side of the lobby for rooms hosted in browsers
// (docs/design/browser-hosted-rooms.md). The lobby is apps/lobby/lobby_rtc.ts, served by
// apps/lobby/worker/, and by apps/lobby/local_lobby.ts for local development.
//
// It is the WebRTC driver's signaller (src/platform/browser/net/webrtc.ts):
//   - joining: `connect rtc:<CODE>` asks join( code ), which opens a lobby
//     socket, sends LOBBY_JOIN and waits for the room and its ICE servers. A
//     lobby that checks joins (apps/lobby/turnstile.ts) first answers
//     LOBBY_VERIFY: the widget shows, and the JOIN goes again with its token.
//     The driver's offer, answer and candidates then go through that
//     socket, and the driver calls leave() once the host has accepted or
//     the connect has failed, so a joiner never holds a lobby socket.
//     Later, renewIce( code ) opens one for LOBBY_RENEW's fresh TURN
//     credentials, with the ticket the join gave, and closes it. A reconnect
//     to the same room sends that ticket with its JOIN, so it needs no new
//     Turnstile token while the ticket lasts.
//   - hosting: rtcLobbyHostRoom waits for the listen server the caller has
//     started, then registers it with LOBBY_HOST and keeps that socket open
//     for joiners' signals and the heartbeat. The room ends (its socket
//     closes) when hostShutdownServer calls rtcLobbyServerShutdown. A socket
//     that drops by itself is opened again, after growing random waits, and
//     the ticket from LOBBY_HOST takes the room back under the same code.
//
// Lobby frames are [type:1][length:2 LE][data], one per WebSocket message,
// as in src/platform/browser/net/websocket.ts.

import type { JoinStep } from "../../../net/framing.ts";
import { type NetPort, netPort } from "../../../net/framing.ts";
import {
  rtcHandleSignal,
  type RTCLobbyError,
  rtcSetSignaller,
  type RTCSignaller,
} from "./webrtc.ts";
import { sysPageBase, sysPageURL } from "../../sys.ts";
import { turnstileCancel, turnstileGetToken } from "../turnstile.ts";
import { hostHiddenSetHosting } from "../host_hidden.ts";
import {
  LOBBY_ERROR,
  LOBBY_HEARTBEAT,
  LOBBY_HOST,
  LOBBY_ICE,
  LOBBY_JOIN,
  LOBBY_RENEW,
  LOBBY_ROOMS,
  LOBBY_SIGNAL,
  LOBBY_SIGNAL_RELAY,
  LOBBY_VERIFY,
} from "../../../net/protocol/lobby.ts";

const conPrintf = (...args: Parameters<NetPort["conPrintf"]>) =>
  netPort.conPrintf(...args);
const conDPrintf = (...args: Parameters<NetPort["conDPrintf"]>) =>
  netPort.conDPrintf(...args);
const cvarSet = (name: string, val: string) => netPort.cvarSet(name, val);

/** The lobby's record of a room (apps/lobby/lobby_rtc.ts); id is its code */
interface RTCLobbyRoom {
  readonly [key: string]: unknown;
  id: string;
  /** the ?base= name of the content the room runs */
  base?: unknown;
  /** the host's ICARO_REVISION; an older host or lobby gives none */
  revision?: unknown;
  /** to a joiner: how long its ICE servers last, in seconds */
  iceTtl?: number;
  /** to a joiner: the ticket that renews them (apps/lobby/lobby_rtc.ts) */
  renew?: string;
  /** to a host: the ticket that takes a lost room back */
  ticket?: unknown;
}

/** One lobby WebSocket: a host's room, or a joiner's connect */
interface RTCLobbySession {
  socket: WebSocket;
  role: "host" | "joiner";
  /** the room's code, once known */
  code: string | null;
  room: RTCLobbyRoom | null;
  iceServers: RTCIceServer[] | null;
  closed: boolean;
  ending: boolean;
  /** host: the lobby socket closed by itself */
  onLost: (() => void) | null;
}

/** What a LOBBY_HOST request carries */
interface RTCLobbyHostRequest {
  map: string;
  maxPlayers: number;
  hostName: unknown;
  public: boolean;
  /** the host page's sysPageBase */
  base: string | null;
  /** ICARO_REVISION, so a joiner on another build hears before connecting */
  revision: number;
  options?: unknown;
  turnstile?: string;
  /** ask for a host ticket */
  resume: true;
  /** taking a lost room back: its code, ticket and player count */
  room?: string;
  ticket?: string;
  players?: number;
}

/** What taking a hosted room back needs */
interface RTCLobbyHosted {
  url: string;
  /** the first LOBBY_HOST's payload */
  request: RTCLobbyHostRequest;
  /** hostToken at the time: a stop or a new host moves it on */
  token: number;
}

/**
 * A hosted room that outlives its page's reload (context_loss.ts): the code and
 * the ticket that takes it back, and what it was listed as.
 */
export interface RTCLobbyRoomClaim {
  code: string;
  ticket: string;
  hostName: unknown;
  public: boolean;
  options: unknown;
}

/** A Turnstile token source: turnstileGetToken, or a test's */
type RTCLobbyTokenSource = (
  sitekey: string,
  action: string,
) => Promise<string>;

const RTCLOBBY_MAX_ICE_TTL = 60 * 60; // seconds

// A renewal ticket (apps/lobby/lobby_rtc.ts TICKET_PATTERN)
const RTCLOBBY_TICKET = /^[A-HJ-NP-Z2-9]{24}$/;

// A browser-hosted room's code (apps/lobby/lobby_rtc.ts RTC_ROOM_CODE_PATTERN)
export const RTCLOBBY_ROOM_CODE = /^[A-HJ-NP-Z2-9]{8}$/;

// How the lobby's LOBBY_ERROR for a missing room begins (apps/lobby/lobby_rtc.ts
// _join and _signal): the room's host has left, so a reconnect to it gives up
// (webrtc.ts). tests/platform/browser/net/rtc_lobby_test.ts checks it against the lobby.
export const RTCLOBBY_ROOM_GONE = "Room not found";

// How the LOBBY_ERROR for a code held for its host begins
// (apps/lobby/lobby_rtc.ts ROOM_AWAY): the host may be back, so a join retries
export const RTCLOBBY_ROOM_AWAY = "Host reconnecting";

// How the LOBBY_ERROR for a room that can't be taken back begins
// (apps/lobby/lobby_rtc.ts ROOM_LOST): the host stops asking
export const RTCLOBBY_ROOM_LOST = "Can't restore the room";

// A lobby that refuses, or a widget that fails, this many times after showing
// the widget over the game is given up on
const RTCLOBBY_MAX_REFUSED_CHECKS = 3;

// STUN only, until the lobby sends its list
const RTCLOBBY_DEFAULT_ICE_SERVERS: RTCIceServer[] = [{
  urls: ["stun:stun.cloudflare.com:3478"],
}];

let RTCLOBBY_REQUEST_TIMEOUT_MS = 10000; // socket open, then the lobby's reply
let RTCLOBBY_SPAWN_TIMEOUT_MS = 60000; // the host's map loading, map fetch included
let RTCLOBBY_POLL_MS = 1000; // host: spawn, then player count
let RTCLOBBY_HEARTBEAT_MS = 30000; // the lobby drops a host silent for 90 s
// A host that lost the lobby waits before each try, doubling from the first to
// the last and somewhere in the upper half of that, so rooms dropped together
// (a lobby deploy) don't all come back at once
let RTCLOBBY_RETRY_MS = 2000;
let RTCLOBBY_RETRY_MAX_MS = 60000;
// A joiner's Turnstile widget: the connect gives up after 25 s
// (webrtc.ts RTC_CONNECT_TIMEOUT_MS), so the widget goes before then
let RTCLOBBY_JOIN_VERIFY_MS = 20000;

const _encoder = new TextEncoder();
const _decoder = new TextDecoder();

let rtcLobbyUrl: (() => string | null) | null = null; // () => the lobby's WebSocket URL, or null
let rtcLobbyListening: (() => boolean) | null = null; // () => true while the server accepts players
let rtcLobbyRevision = 0; // ICARO_REVISION, which net/ passes down
let hostSession: RTCLobbySession | null = null; // the hosted room's lobby session
let hostToken = 0; // bumped to cancel a HostRoom in progress
let hostTimer: ReturnType<typeof setInterval> | null = null;
// The wait before the next try for a lost room
let hostRetry:
  | { timer: ReturnType<typeof setTimeout>; done: () => void }
  | null = null;
let joinSession: RTCLobbySession | null = null; // a join in progress
let joinToken = 0; // bumped by each join, so a superseded one gives way
let hostClaim: RTCLobbyRoomClaim | null = null; // of the room with a ticket
let hostArmed = false; // the hosted room's map has spawned
let rulesSet = false; // the hosted room set noexit/samelevel
let hostVerifying = false; // the host is waiting on the Turnstile widget
let joinVerifying = false; // a join is waiting on the Turnstile widget
// The newest join's room and renewal ticket, kept after leave(): renewIce
// and a reconnect to that room send it
let joinTicket: { code: string; ticket: string } | null = null;

// Offers to reload this page at url, for a room on a newer build; the app sets
// it (rtcLobbySetReloadOffer). Offered once a room, so retries don't repeat it
let rtcLobbyReloadOffer: ((url: string) => void) | null = null;
let reloadOfferedFor: string | null = null;

export function rtcLobbySetReloadOffer(
  offer: ((url: string) => void) | null,
): void {
  rtcLobbyReloadOffer = offer;
  reloadOfferedFor = null;
}

// Throws if the room's host runs another protocol revision, saying whose page
// is the old one. No revision (an older host or lobby) passes: the server's
// hello still checks it (src/client/net/parse/signon.ts)
function _rtcLobbyCheckRevision(code: string): void {
  const theirs = joinSession?.room?.revision;
  if (typeof theirs !== "number" || theirs === rtcLobbyRevision) return;
  if (theirs < rtcLobbyRevision) {
    // At most 26 letters, the room the menu has
    throw _rtcLobbyError("Host must reload the page");
  }
  if (rtcLobbyReloadOffer !== null && reloadOfferedFor !== code) {
    reloadOfferedFor = code;
    rtcLobbyReloadOffer(sysPageURL(code));
  }
  throw _rtcLobbyError("Reload the page to join");
}

// Where a host gets a Turnstile token (src/platform/browser/turnstile.ts);
// tests replace it
let rtcLobbyTurnstileToken: RTCLobbyTokenSource = turnstileGetToken;

export function rtcLobbySetTurnstileTokenSource(
  getToken: RTCLobbyTokenSource | null,
): void {
  rtcLobbyTurnstileToken = getToken !== null ? getToken : turnstileGetToken;
}

/** Test hook: shorter timers. */
export function rtcLobbySetTimeouts(
  { requestMs, spawnMs, pollMs, heartbeatMs, joinVerifyMs, retryMs }: {
    requestMs?: number;
    spawnMs?: number;
    pollMs?: number;
    heartbeatMs?: number;
    joinVerifyMs?: number;
    retryMs?: number;
  } = {},
): void {
  if (requestMs !== undefined) RTCLOBBY_REQUEST_TIMEOUT_MS = requestMs;
  if (joinVerifyMs !== undefined) RTCLOBBY_JOIN_VERIFY_MS = joinVerifyMs;
  if (spawnMs !== undefined) RTCLOBBY_SPAWN_TIMEOUT_MS = spawnMs;
  if (pollMs !== undefined) RTCLOBBY_POLL_MS = pollMs;
  if (heartbeatMs !== undefined) RTCLOBBY_HEARTBEAT_MS = heartbeatMs;
  if (retryMs !== undefined) {
    RTCLOBBY_RETRY_MS = retryMs;
    RTCLOBBY_RETRY_MAX_MS = retryMs * 4;
  }
}

function _rtcLobbyFrame(type: number, value: unknown): Uint8Array {
  const data = typeof value === "string" ?
    _encoder.encode(value) :
    _encoder.encode(JSON.stringify(value));
  const frame = new Uint8Array(3 + data.length);
  frame[0] = type;
  frame[1] = data.length & 0xff;
  frame[2] = (data.length >> 8) & 0xff;
  frame.set(data, 3);
  return frame;
}

// value is the parsed JSON (LOBBY_ERROR's text), checked where it is read
function _rtcLobbyDecode(message: unknown) {
  if ((message instanceof ArrayBuffer) === false) return null;
  const bytes = new Uint8Array(message);
  if (bytes.length < 3 || bytes.length !== 3 + (bytes[1] | (bytes[2] << 8))) {
    return null;
  }
  const text = _decoder.decode(bytes.subarray(3));
  if (bytes[0] === LOBBY_ERROR) return { type: bytes[0], value: text };
  try {
    return { type: bytes[0], value: text.length > 0 ? JSON.parse(text) : null };
  } catch {
    return null;
  }
}

// An error the lobby (or reaching it) gave: the driver shows its text
function _rtcLobbyError(message: string, step?: JoinStep): RTCLobbyError {
  const error: RTCLobbyError = new Error(message);
  error.lobby = true;
  if (step !== undefined) error.step = step;
  return error;
}

// A host given up for something newer (another Start Game, or the server
// stopping): not a failure to report
function _rtcLobbyCancelled(): RTCLobbyError {
  const error = _rtcLobbyError("Hosting was cancelled");
  error.cancelled = true;
  return error;
}

function _rtcLobbySend(
  session: RTCLobbySession,
  type: number,
  value: unknown,
) {
  if (session.closed === true) return;
  try {
    session.socket.send(_rtcLobbyFrame(type, value));
  } catch (error) {
    conDPrintf("Lobby send failed: " + (error as Error).message + "\n");
  }
}

function _rtcLobbyClose(session: RTCLobbySession | null) {
  if (session === null || session.closed === true) return;
  session.closed = true;
  session.ending = true;
  try {
    session.socket.close(1000);
  } catch { /* already closed */ }
}

/**
 * Open a lobby socket, send one LOBBY_HOST or LOBBY_JOIN, and resolve to the
 * session once the lobby has replied with the room (LOBBY_ROOMS) and the ICE
 * servers (LOBBY_ICE). The socket stays open for signals. Rejects with the
 * lobby's LOBBY_ERROR text, or on a timeout or a closed socket. A lobby that
 * wants a Turnstile token first (LOBBY_VERIFY) rejects with an error whose
 * `turnstile` is { sitekey, action }.
 */
function _rtcLobbyRequest(
  url: string,
  role: "host" | "joiner",
  type: number,
  value: unknown,
): Promise<RTCLobbySession> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      reject(
        _rtcLobbyError(
          "Could not reach the lobby: " + (error as Error).message,
          "lobby",
        ),
      );
      return;
    }

    socket.binaryType = "arraybuffer";
    const session: RTCLobbySession = {
      socket,
      role,
      code: null,
      room: null,
      iceServers: null,
      closed: false,
      ending: false,
      onLost: null,
    };
    let settled = false;

    const fail = (
      message: string,
      turnstile?: { sitekey: string; action: string },
      step: JoinStep = "lobby",
    ) => {
      if (settled === true) return;
      settled = true;
      clearTimeout(timer);
      _rtcLobbyClose(session);
      const error = _rtcLobbyError(message, step);
      if (turnstile !== undefined) error.turnstile = turnstile;
      if (role === "joiner") {
        if (message.startsWith(RTCLOBBY_ROOM_GONE)) error.roomGone = true;
        if (message.startsWith(RTCLOBBY_ROOM_AWAY)) error.roomAway = true;
      }
      reject(error);
    };
    const timer = setTimeout(
      () => fail("The lobby did not answer"),
      RTCLOBBY_REQUEST_TIMEOUT_MS,
    );

    socket.onopen = () => _rtcLobbySend(session, type, value);

    socket.onmessage = (event) => {
      const frame = _rtcLobbyDecode(event.data);
      if (frame === null) return;

      if (settled === false) {
        if (frame.type === LOBBY_ERROR) {
          fail(frame.value, undefined, "refused");
        } else if (frame.type === LOBBY_VERIFY) {
          const challenge = frame.value;
          if (
            challenge === null || typeof challenge !== "object" ||
            typeof challenge.sitekey !== "string" || challenge.sitekey === "" ||
            typeof challenge.action !== "string" || challenge.action === ""
          ) {
            fail(
              "Invalid verification request from the lobby",
              undefined,
              "check",
            );
          } else {
            fail("Verification required", {
              sitekey: challenge.sitekey,
              action: challenge.action,
            });
          }
        } else if (
          frame.type === LOBBY_ROOMS && frame.value !== null &&
          typeof frame.value.id === "string"
        ) {
          session.room = frame.value;
          const renew = frame.value.renew;
          if (
            role === "joiner" && typeof renew === "string" &&
            RTCLOBBY_TICKET.test(renew)
          ) {
            joinTicket = { code: frame.value.id, ticket: renew };
          }
        } else if (frame.type === LOBBY_ICE && session.room !== null) {
          session.iceServers = Array.isArray(frame.value) ?
            frame.value :
            RTCLOBBY_DEFAULT_ICE_SERVERS;
          settled = true;
          clearTimeout(timer);
          resolve(session);
        }
        return;
      }

      if (_rtcLobbyTakeLateIce(session, frame) === true) return;
      if (
        frame.type === LOBBY_SIGNAL_RELAY && frame.value !== null &&
        typeof frame.value.from === "string"
      ) {
        rtcHandleSignal(frame.value.from, frame.value.kind, frame.value.data);
      } else if (frame.type === LOBBY_ERROR) {
        conDPrintf("Lobby: " + frame.value + "\n");
      }
    };

    socket.onclose = () => {
      const lost = session.closed === false;
      session.closed = true;
      fail("Lost the connection to the lobby");
      if (lost === true && session.onLost !== null) session.onLost();
    };
    socket.onerror = () => {};
  });
}

/**
 * A LOBBY_ICE after the request settled: a host's fresh ICE servers, sent
 * before its TURN credentials expire (apps/lobby/lobby_rtc.ts _refreshIce). The
 * signaller's iceServers() hands them to joiners' connections from now on,
 * and to an open connection at its next ICE restart. True if the
 * frame was a LOBBY_ICE (an empty or malformed one keeps the old servers).
 */
function _rtcLobbyTakeLateIce(
  session: RTCLobbySession,
  frame: NonNullable<ReturnType<typeof _rtcLobbyDecode>>,
): boolean {
  if (frame.type !== LOBBY_ICE) return false;
  if (
    session.role === "host" && Array.isArray(frame.value) &&
    frame.value.length > 0
  ) {
    session.iceServers = frame.value;
  }
  return true;
}

// The WebRTC driver's signaller
const rtcLobbySignaller: RTCSignaller = {
  send(to, kind, data) {
    // A joiner addresses the room's code; a host, its joiners' peer ids.
    // A joiner's late candidates, after leave(), go nowhere.
    let session = null;
    if (joinSession !== null && joinSession.code === to) {
      session = joinSession;
    } else if (RTCLOBBY_ROOM_CODE.test(to) === false) session = hostSession;
    if (session !== null) {
      _rtcLobbySend(session, LOBBY_SIGNAL, { to, kind, data });
    }
  },

  iceServers() {
    const session = joinSession !== null ? joinSession : hostSession;
    return session !== null && session.iceServers !== null ?
      session.iceServers :
      RTCLOBBY_DEFAULT_ICE_SERVERS;
  },

  // How long a joining player's ICE servers last (a lobby with TURN says),
  // kept between a second and an hour: the lobby sets a timer's delay with it
  iceLifetimeMs() {
    const ttl = joinSession?.room?.iceTtl;
    return typeof ttl === "number" && ttl >= 1 ?
      Math.min(ttl, RTCLOBBY_MAX_ICE_TTL) * 1000 :
      null;
  },

  // A connected joiner's fresh ICE servers, on a socket of their own. A
  // lobby that gave no ticket (one from before tickets) takes the code alone.
  async renewIce(code: string): Promise<RTCIceServer[]> {
    const url = rtcLobbyUrl !== null ? rtcLobbyUrl() : null;
    if (url === null) throw _rtcLobbyError("No WebSocket lobby");
    const ticket = _rtcLobbyTicket(code);
    const session = await _rtcLobbyRequest(
      url,
      "joiner",
      LOBBY_RENEW,
      ticket !== null ? { room: code, renew: ticket } : code,
    );
    _rtcLobbyClose(session);
    // _rtcLobbyRequest resolves once LOBBY_ICE has set them
    return session.iceServers!;
  },

  // Before a joiner's offer: find the room through the lobby. The first
  // JOIN carries the code alone, or with the ticket of an earlier join of
  // the same room; a lobby that wants a Turnstile token says so.
  async join(code: string): Promise<RTCLobbySession> {
    const url = rtcLobbyUrl !== null ? rtcLobbyUrl() : null;
    if (url === null) {
      throw _rtcLobbyError(
        "Rooms hosted in browsers need a WebSocket lobby",
        "lobby",
      );
    }

    _rtcLobbyClose(joinSession);
    joinSession = null;
    // An older join's widget goes: this connect supersedes it
    if (joinVerifying === true) turnstileCancel();
    const token = ++joinToken;
    const superseded = () => _rtcLobbyError("Superseded by a newer connect");

    const ticket = _rtcLobbyTicket(code);
    const session = await _rtcLobbyRequestVerified({
      url,
      role: "joiner",
      type: LOBBY_JOIN,
      request: ticket !== null ? { room: code, renew: ticket } : code,
      withToken: (verified) =>
        ticket !== null ?
          { room: code, renew: ticket, turnstile: verified } :
          { room: code, turnstile: verified },
      current: () => token === joinToken,
      cancelled: superseded,
      setVerifying: (on) => joinVerifying = on,
      waitMs: RTCLOBBY_JOIN_VERIFY_MS,
    });
    if (token !== joinToken) {
      // A newer connect started while the lobby answered this one
      _rtcLobbyClose(session);
      throw superseded();
    }
    session.code = code;
    joinSession = session;
    return session;
  },

  // Throws if the joined room runs another build (_rtcLobbyCheckRevision) or
  // other content than this page: a map of the
  // same name would load in the host's place. The page first starts again on
  // the room's content if any player can have it. The lobby's word reaches
  // the address only as one of those names; an older lobby says nothing.
  checkContent(code: string) {
    _rtcLobbyCheckRevision(code);
    const base = joinSession?.room?.base;
    const own = sysPageBase();
    if (typeof base !== "string" || own === null || base === own) return;
    if (base !== "librequake" && base !== "icaro") {
      // At most 26 letters, the room the menu has
      throw _rtcLobbyError(
        base === "id1" ?
          "Room needs original Quake" :
          base === "rerelease" ?
          "Room needs 2021 rerelease" :
          "Room needs other game data",
        "data",
      );
    }
    const url = new URL(sysPageURL(code));
    url.searchParams.set("base", base);
    url.searchParams.delete("game"); // it ran over the content being left
    // not assign: Back would join the room from the old content again
    globalThis.location.replace(url.href);
    throw _rtcLobbyError("Loading the room's game...");
  },

  // After the host accepted the joiner, or the connect failed
  leave(session: RTCLobbySession | null | undefined) {
    if (session === null || session === undefined) return;
    _rtcLobbyClose(session);
    if (joinSession === session) joinSession = null;
  },
};

/**
 * Install the signaller. lobbyUrl() gives the lobby's WebSocket address (or
 * null when the page's lobby isn't reached over WebSocket); listening() says
 * whether the server accepts remote players.
 */
export function rtcLobbyInit(
  lobbyUrl: () => string | null,
  listening: () => boolean,
  revision: number,
): void {
  rtcLobbyUrl = lobbyUrl;
  rtcLobbyListening = listening;
  rtcLobbyRevision = revision;
  rtcSetSignaller(rtcLobbySignaller);

  // A joiner's lobby socket goes with the page; a host's room ends through
  // hostPageHide's hostShutdownServer
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    window.addEventListener("pagehide", () => {
      _rtcLobbyClose(joinSession);
      joinSession = null;
      if (joinVerifying === true) turnstileCancel();
    });
  }
}

/** True if hosting in this browser can work here: a WebSocket lobby. */
export function rtcLobbyCanHost(): boolean {
  return rtcLobbyUrl !== null && rtcLobbyUrl() !== null;
}

function _rtcLobbyPlayerCount(): number {
  const server = netPort.getServer();
  return server !== null ? server.activeClients : 0;
}

function _rtcLobbyWait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Register the listen server this page is starting with the lobby. The caller
 * has already queued its commands (maxplayers, listen, map); spawnCount is
 * svs.spawncount from before them, so a server that was running before
 * doesn't count. Resolves to the room record (its id is the code to share).
 * config: { map, hostName, public, options }; maxPlayers comes from the server.
 * exitRules: the caller set the room's noexit/samelevel, to undo at the end.
 */
export async function rtcLobbyHostRoom(
  config: Record<string, unknown>,
  spawnCount: number,
  exitRules: boolean,
  claim: { code: string; ticket: string } | null = null,
): Promise<RTCLobbyRoom> {
  const token = ++hostToken;
  _rtcLobbyEndHost();
  hostArmed = false;
  rulesSet = exitRules === true;

  const url = rtcLobbyUrl !== null ? rtcLobbyUrl() : null;
  if (url === null) {
    _rtcLobbyResetRules();
    throw _rtcLobbyError("Rooms hosted in browsers need a WebSocket lobby");
  }

  // Register only once joiners can be answered: the map is up and the
  // driver accepts offers
  const deadline = Date.now() + RTCLOBBY_SPAWN_TIMEOUT_MS;
  for (;;) {
    if (token !== hostToken) throw _rtcLobbyCancelled();
    const server = netPort.getServer();

    // The caller queued one map: a second spawn, or another map, means
    // the room's game ended before it registered and something else runs
    if (
      server !== null &&
      server.spawnCount !== spawnCount &&
      (server.spawnCount !== spawnCount + 1 ||
        (typeof config.map === "string" && server.name !== config.map))
    ) {
      _rtcLobbyResetRules();
      throw _rtcLobbyError("Another game started before the room was listed");
    }

    if (
      server !== null &&
      server.spawnCount !== spawnCount && server.active === true &&
      server.maxClients >= 2 &&
      rtcLobbyListening !== null && rtcLobbyListening() === true
    ) break;

    if (Date.now() > deadline) {
      // The room never registered, so its end won't reset the rules:
      // whatever runs now is an ordinary game
      _rtcLobbyResetRules();
      throw _rtcLobbyError("The game did not start");
    }
    await _rtcLobbyWait(RTCLOBBY_POLL_MS);
  }

  // From here hostShutdownServer ends this room, lobby or not. The awaits
  // below can clear hostArmed (rtcLobbyServerShutdown), but TypeScript
  // keeps this assignment's narrowing across them, so the later checks read
  // it as a boolean.
  hostArmed = true;

  const server = netPort.getServer();
  const request: RTCLobbyHostRequest = {
    map: server !== null ? server.name : "",
    maxPlayers: server !== null ? server.maxClients : 0,
    hostName: config.hostName,
    public: config.public === true,
    base: sysPageBase(),
    revision: rtcLobbyRevision,
    resume: true,
  };
  if (config.options !== undefined) request.options = config.options;

  // a room kept over a reload is asked for as a lost one is, check included
  const first = claim === null ?
    request :
    { ...request, room: claim.code, ticket: claim.ticket, players: 1 };

  let session;
  try {
    session = await _rtcLobbyRequestVerified({
      url,
      role: "host",
      type: LOBBY_HOST,
      request: first,
      withToken: (verified) => ({ ...first, turnstile: verified }),
      // The awaits can clear hostArmed; the cast reads it afresh
      current: () => token === hostToken && (hostArmed as boolean) === true,
      cancelled: _rtcLobbyCancelled,
      setVerifying: (on) => hostVerifying = on,
      waitMs: null,
    });
  } catch (error) {
    // Superseded while the lobby answered: a cancel, whatever it said
    if (token !== hostToken || (hostArmed as boolean) === false) {
      throw _rtcLobbyCancelled();
    }
    throw error;
  }
  if (token !== hostToken || (hostArmed as boolean) === false) {
    // The server stopped while the lobby answered
    _rtcLobbyEndRoom(session);
    throw _rtcLobbyCancelled();
  }

  // A request resolves only once the lobby has sent the room
  const room = session.room!;
  _rtcLobbyAdoptHost(session, { url, request, token });

  // Keep the room running while this tab is hidden, hold a wake lock and
  // warn the host (host_hidden.ts), until rtcLobbyServerShutdown
  hostHiddenSetHosting(true);

  // Heartbeat: every RTCLOBBY_HEARTBEAT_MS, and at once when the player
  // count changes, so the lobby's "room is full" stays right
  let sentPlayers = 1;
  let sentAt = Date.now();
  hostTimer = setInterval(() => {
    // None, or a lost one while the room is being taken back
    const current = hostSession;
    if (current === null || current.closed === true) return;
    const players = _rtcLobbyPlayerCount();
    const now = Date.now();
    if (players === sentPlayers && now - sentAt < RTCLOBBY_HEARTBEAT_MS) return;
    sentPlayers = players;
    sentAt = now;
    _rtcLobbySend(current, LOBBY_HEARTBEAT, { players });
  }, RTCLOBBY_POLL_MS);

  return room;
}

/**
 * Make `session` the hosted room's, and take the room back if its socket drops
 * by itself. The ticket stays here, out of the room record callers get. A lost
 * session stays hostSession: joiners' connections keep its ICE servers.
 */
function _rtcLobbyAdoptHost(
  session: RTCLobbySession,
  hosted: RTCLobbyHosted,
): void {
  const code = session.room!.id;
  const ticket = session.room!.ticket;
  delete session.room!.ticket;
  session.code = code;
  hostClaim = typeof ticket !== "string" ? null : {
    code,
    ticket,
    hostName: hosted.request.hostName,
    public: hosted.request.public,
    options: hosted.request.options,
  };
  session.onLost = () => {
    if (hostSession !== session) return;
    // An older lobby gives no ticket
    if (typeof ticket !== "string") {
      conPrintf("Lost the lobby: new players can't join room %s\n", code);
      _rtcLobbyEndHost();
      return;
    }
    conPrintf(
      "Lost the lobby: no one can join room %s until it's back\n",
      code,
    );
    void _rtcLobbyRestoreHost(code, ticket, hosted);
  };
  hostSession = session;
  if (session.closed === true) session.onLost(); // dropped already
}

function _rtcLobbyRetryWait(ms: number): Promise<void> {
  return new Promise<void>((done) => {
    hostRetry = { timer: setTimeout(done, ms), done };
  });
}

/**
 * Ask for the lost room `code` again until the lobby gives it back or says it
 * can't, or hosting ends (hostToken moves on).
 */
async function _rtcLobbyRestoreHost(
  code: string,
  ticket: string,
  hosted: RTCLobbyHosted,
): Promise<void> {
  const current = () => hosted.token === hostToken;
  const giveUp = (reason: string) => {
    conPrintf("Couldn't get room %s back: %s\n", code, reason);
    conPrintf("The game goes on, but the room's link no longer works\n");
    if (hostTimer !== null) clearInterval(hostTimer);
    hostTimer = null;
  };
  let refusedChecks = 0;

  for (
    let wait = RTCLOBBY_RETRY_MS;;
    wait = Math.min(wait * 2, RTCLOBBY_RETRY_MAX_MS)
  ) {
    await _rtcLobbyRetryWait(wait * (0.5 + Math.random() / 2));
    if (current() === false) return;

    const server = netPort.getServer();
    const request: RTCLobbyHostRequest = {
      ...hosted.request,
      map: server !== null ? server.name : hosted.request.map,
      maxPlayers: server !== null ?
        server.maxClients :
        hosted.request.maxPlayers,
      room: code,
      ticket,
      players: _rtcLobbyPlayerCount(),
    };
    let shown = 0; // 1 once the widget has shown
    let session: RTCLobbySession;
    try {
      session = await _rtcLobbyRequestVerified({
        url: hosted.url,
        role: "host",
        type: LOBBY_HOST,
        request,
        withToken: (verified) => ({ ...request, turnstile: verified }),
        current,
        cancelled: _rtcLobbyCancelled,
        setVerifying: (on) => {
          hostVerifying = on;
          if (on === true) shown = 1;
        },
        waitMs: null,
      });
    } catch (error) {
      if (current() === false) return;
      const reason = (error as Error).message;
      refusedChecks += shown;
      if (
        reason.startsWith(RTCLOBBY_ROOM_LOST) ||
        reason === "Verification cancelled" || // the host's Cancel
        refusedChecks >= RTCLOBBY_MAX_REFUSED_CHECKS
      ) {
        giveUp(reason);
        return;
      }
      conDPrintf("Lobby: " + reason + "\n");
      continue;
    }

    if (current() === false) {
      _rtcLobbyEndRoom(session);
      return;
    }
    // A lobby that knows no tickets made a new room
    if (session.room!.id !== code) {
      _rtcLobbyEndRoom(session);
      giveUp("this lobby can't restore rooms");
      return;
    }
    conPrintf("Room %s is back: its link works again\n", code);
    _rtcLobbyAdoptHost(session, hosted);
    return;
  }
}

// Close a hosted room's socket on purpose: the lobby forgets the room, so its
// link says at once that the game has ended
function _rtcLobbyEndRoom(session: RTCLobbySession | null): void {
  if (session === null) return;
  _rtcLobbySend(session, LOBBY_HEARTBEAT, { ended: true });
  _rtcLobbyClose(session);
}

/**
 * The ticket of the newest join of room `code`, or null. A joiner addresses
 * the room by the code it was given, which the lobby's record has in
 * capitals.
 */
function _rtcLobbyTicket(code: string): string | null {
  return joinTicket !== null && joinTicket.code === code.toUpperCase() ?
    joinTicket.ticket :
    null;
}

/** What _rtcLobbyRequestVerified needs. */
interface RTCLobbyVerifiedRequest {
  url: string;
  role: "host" | "joiner";
  type: number;
  /** the first request's payload */
  request: unknown;
  /** the payload again, with the widget's token */
  withToken: (token: string) => unknown;
  /** false once a newer request or a shutdown has taken over */
  current: () => boolean;
  /** the error for a request given up for a newer one */
  cancelled: () => RTCLobbyError;
  /** set while the widget is up, so whoever ends the request removes it */
  setVerifying: (on: boolean) => void;
  /** how long the widget may stay up, or null for as long as it takes */
  waitMs: number | null;
}

/**
 * Send a LOBBY_HOST or LOBBY_JOIN. A lobby that checks them
 * (apps/lobby/turnstile.ts) answers the first request with LOBBY_VERIFY: show the
 * widget, then ask once more with its token.
 */
async function _rtcLobbyRequestVerified(
  r: RTCLobbyVerifiedRequest,
): Promise<RTCLobbySession> {
  let challenge: { sitekey: string; action: string };
  try {
    return await _rtcLobbyRequest(r.url, r.role, r.type, r.request);
  } catch (error) {
    // _rtcLobbyRequest rejects with _rtcLobbyError's errors
    const lobbyError = error as RTCLobbyError;
    if (lobbyError.turnstile === undefined) throw error;
    challenge = lobbyError.turnstile;
  }

  if (r.current() === false) throw r.cancelled();

  let verified: string;
  let timer: ReturnType<typeof setTimeout> | null = null;
  r.setVerifying(true);
  try {
    const widget = rtcLobbyTurnstileToken(challenge.sitekey, challenge.action);
    if (r.waitMs === null) {
      verified = await widget;
    } else {
      const waitMs = r.waitMs;
      verified = await Promise.race([
        widget,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            // First, so the race takes this error rather than the widget's
            // "Verification cancelled"
            reject(
              _rtcLobbyError("Verification timed out. Try again.", "check"),
            );
            turnstileCancel();
          }, waitMs);
        }),
      ]);
    }
  } catch (error) {
    // A newer request, or the server stopping, removes the widget
    if (r.current() === false) throw r.cancelled();
    throw _rtcLobbyError(
      error instanceof Error ? error.message : String(error),
      "check",
    );
  } finally {
    if (timer !== null) clearTimeout(timer);
    r.setVerifying(false);
  }

  if (r.current() === false) throw r.cancelled();

  try {
    return await _rtcLobbyRequest(r.url, r.role, r.type, r.withToken(verified));
  } catch (error) {
    // The lobby refused the token it asked for
    if ((error as RTCLobbyError).turnstile !== undefined) {
      throw _rtcLobbyError("Verification failed. Try again.", "check");
    }
    throw error;
  }
}

function _rtcLobbyEndHost() {
  if (hostVerifying === true) turnstileCancel();

  if (hostTimer !== null) {
    clearInterval(hostTimer);
    hostTimer = null;
  }
  if (hostRetry !== null) {
    clearTimeout(hostRetry.timer);
    hostRetry.done(); // the retry sees the token moved and ends
    hostRetry = null;
  }
  _rtcLobbyEndRoom(hostSession);
  hostSession = null;
  hostClaim = null;
}

/**
 * Leaves the hosted room to the page's next load: its socket closes without
 * ending the room, so the lobby holds the code for the ticket, and the server's
 * shutdown as the page goes has no room left to end. null when there is no
 * room that can be taken back.
 */
export function rtcLobbyHandOverRoom(): RTCLobbyRoomClaim | null {
  const claim = hostClaim;
  if (claim === null) return null;
  _rtcLobbyClose(hostSession);
  hostSession = null;
  hostArmed = false;
  hostToken++;
  _rtcLobbyEndHost();
  return claim;
}

/**
 * hostShutdownServer ends the hosted room: its lobby socket closes, which
 * removes the room, and the exit rules it set go back to the C's defaults so
 * a later single-player game isn't affected. Before the room's own map has
 * spawned (the "disconnect" ahead of its "map"), this does nothing, unless
 * spawnDropped: the player left, so that map isn't coming.
 */
export function rtcLobbyServerShutdown(spawnDropped = false): void {
  if (hostArmed === false && spawnDropped === false) return;

  hostArmed = false;
  if (hostSession !== null) {
    conDPrintf("Closing lobby room %s\n", hostSession.code);
  }
  hostToken++;
  _rtcLobbyEndHost();
  _rtcLobbyResetRules();
  hostHiddenSetHosting(false);
}

function _rtcLobbyResetRules() {
  if (rulesSet === false) return;
  rulesSet = false;
  cvarSet("noexit", "0");
  cvarSet("samelevel", "0");
}

/** The lobby sessions, for tests (rtcLobbyGetStateForTest). */
interface RTCLobbyStateForTest {
  host: RTCLobbySession | null;
  join: RTCLobbySession | null;
}

/** Test hook: the open sessions. */
export function rtcLobbyGetStateForTest(): RTCLobbyStateForTest {
  return { host: hostSession, join: joinSession };
}
