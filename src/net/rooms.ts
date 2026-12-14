// Origin: Icaro
// Lobby servers and rooms: which transport, Turnstile, hosting and join links.

import {
  SYS_DEFAULT_LOBBY,
  sysCommandArgIsSafe,
  sysConnectURL,
  sysParseLobbyURL,
} from "../platform/sys.ts";
import {
  _browser,
  _netDriverReady,
  _netIsWebSocketURL,
  _netPageParam,
  type NetBrowserTransports,
  type NetRoom,
  type NetRoomConfig,
  netRtcDriverLevel,
  netWsDriverLevel,
  netWtDriverLevel,
} from "./transports.ts";

// Remote transport choice (no C counterpart)
//
// The browser client reaches lobbies and rooms over WebTransport or, where
// WebTransport is missing or an HTTP-only proxy sits in front (Cloudflare
// Tunnel), over WebSocket. Page parameters:
//   ?transport=ws        use WebSocket
//   ?transport=wt        use WebTransport (if the browser has it)
//   ?server=<url>        the lobby; a ws:// or wss:// URL implies WebSocket,
//                        any other scheme WebTransport. One that isn't the
//                        page's default is asked about first
// Without either, a page on localhost uses WebTransport and the local lobby
// (SYS_DEFAULT_LOBBY), and a page on any other host uses WebSocket and the
// lobby at /mp on its own host (wsDefaultServer): WebTransport's default
// lobby, https://localhost:4433, can't work for a public page, and WebTransport
// doesn't reach a lobby behind Cloudflare (docs/archive/always-on-hosting.md).

/**
 * The transport decision behind netUseWebSocket, from its inputs: whether
 * each driver is ready, the page's ?transport= and ?server= (null when
 * absent), and whether the page is local (wsPageIsLocal). An empty ?server=
 * counts as absent, as in netLobbyServer.
 */
export function netChooseWebSocket(
  wtReady: boolean,
  wsReady: boolean,
  transport: string | null,
  server: string | null,
  pageIsLocal: boolean,
): boolean {
  if (wtReady === false) return true;
  if (wsReady === false) return false;

  if (transport === "ws") return true;
  if (transport === "wt") return false;

  if (server !== null && server.length > 0) return _netIsWebSocketURL(server);

  return pageIsLocal === false;
}

/** True when remote connections should use the WebSocket driver. */
export function netUseWebSocket(): boolean {
  return netChooseWebSocket(
    _netDriverReady(netWtDriverLevel),
    _netDriverReady(netWsDriverLevel),
    _netPageParam("transport"),
    _netPageParam("server"),
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
}

/**
 * True when the browser has a remote transport at all: WebTransport or
 * WebSocket for lobby rooms, or WebRTC for rooms hosted in browsers.
 */
export function netMultiplayerAvailable(): boolean {
  return _netDriverReady(netWtDriverLevel) ||
    _netDriverReady(netWsDriverLevel) ||
    _netDriverReady(netRtcDriverLevel);
}

// The ?server= lobby the player said yes to (netAcceptLobby), for this page
// load only: it is never stored
let netAcceptedLobby: string | null = null;

// The lobby for a page with no ?server=, over WebSocket or WebTransport
function _netDefaultLobby(useWebSocket: boolean): string | null {
  if (useWebSocket) {
    if (_browser.ws === null) return null;
    return sysParseLobbyURL(_browser.ws.defaultServer());
  }
  return SYS_DEFAULT_LOBBY;
}

function _netCheckPageLobby(server: string): string | null {
  return _browser.lobbyServerCheck !== null ?
    _browser.lobbyServerCheck(server) :
    sysParseLobbyURL(server);
}

/**
 * The valid ?server= lobby the player has yet to say yes to, or null. A link
 * can name any lobby, so one that isn't the page's default (what it would use
 * with no ?server=) isn't connected to until netAcceptLobby
 * (multiplayer-security.md, S7).
 */
export function netUnconfirmedLobby(): string | null {
  const server = _netPageParam("server");
  if (server === null || server.length === 0) return null;
  const lobby = _netCheckPageLobby(server);
  if (lobby === null || lobby === netAcceptedLobby) return null;
  const useWebSocket = netChooseWebSocket(
    _netDriverReady(netWtDriverLevel),
    _netDriverReady(netWsDriverLevel),
    _netPageParam("transport"),
    null,
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
  return lobby === _netDefaultLobby(useWebSocket) ? null : lobby;
}

/** The player's yes to netUnconfirmedLobby's lobby, until the page goes */
export function netAcceptLobby(lobby: string): void {
  netAcceptedLobby = lobby;
}

/**
 * The lobby URL: ?server= checked by urlCfgLobbyServer, or the transport's
 * default. Null when ?server= is not a valid lobby address, or names a lobby
 * the player hasn't said yes to (callers refuse to connect rather than fall
 * back to a default).
 */
export function netLobbyServer(): string | null {
  const server = _netPageParam("server");
  if (server !== null && server.length > 0) {
    if (netUnconfirmedLobby() !== null) return null;
    return _netCheckPageLobby(server);
  }
  return _netDefaultLobby(netUseWebSocket());
}

// A WebSocket connect address built on a checked lobby, or null.
function _netWebSocketConnectURL(
  serverUrl: string,
  build: (lobby: string) => string,
): string | null {
  const lobby = sysParseLobbyURL(serverUrl);
  if (lobby === null) return null;
  const url = build(lobby);
  return sysCommandArgIsSafe(url) ? url : null;
}

function _netServerUsesWebSocket(serverUrl: string): boolean {
  return _netIsWebSocketURL(serverUrl) || netUseWebSocket();
}

// netQueryRooms / netCreateRoom
//
// The lobby's room list, and a new room, over the chosen transport.
export function netQueryRooms(serverUrl: string): Promise<unknown> {
  if (_netServerUsesWebSocket(serverUrl)) {
    if (_browser.ws === null) {
      return Promise.reject(new Error("WebSocket transport not registered"));
    }
    return _browser.ws.queryRooms(serverUrl);
  }
  if (_browser.wt === null) {
    return Promise.reject(new Error("WebTransport transport not registered"));
  }
  return _browser.wt.queryRooms(serverUrl);
}

function _netCreateRoomOnce(
  serverUrl: string,
  config: NetRoomConfig,
): Promise<unknown> {
  if (_netServerUsesWebSocket(serverUrl)) {
    if (_browser.ws === null) {
      return Promise.reject(new Error("WebSocket transport not registered"));
    }
    return _browser.ws.createRoom(serverUrl, config);
  }
  if (_browser.wt === null) {
    return Promise.reject(new Error("WebTransport transport not registered"));
  }
  return _browser.wt.createRoom(serverUrl, config);
}

// Where netCreateRoom gets a Turnstile token; tests replace it
let netTurnstileTokenOverride: NetBrowserTransports[
  "getTurnstileToken"
] = null;

export function netSetTurnstileTokenSource(
  getToken: NetBrowserTransports["getTurnstileToken"],
): void {
  netTurnstileTokenOverride = getToken !== null ? getToken : null;
}

function _netGetTurnstileToken(
  sitekey: string,
  action: string,
): Promise<string> {
  const fn = netTurnstileTokenOverride ?? _browser.getTurnstileToken;
  if (fn === null) {
    return Promise.reject(new Error("Turnstile verification is not available"));
  }
  return fn(sitekey, action);
}

/** netLobbyVerifyError's error: the Turnstile challenge to answer */
interface NetVerifyError extends Error {
  turnstile: { sitekey: string; action: string };
}

function _netIsVerifyError(e: unknown): e is NetVerifyError {
  return e !== null && typeof e === "object" && "turnstile" in e &&
    e.turnstile !== undefined;
}

// A lobby that checks room creation answers a first request with
// LOBBY_VERIFY (apps/lobby/turnstile.ts): show the widget, then ask once more
// with its token.
export async function netCreateRoom(
  serverUrl: string,
  config: NetRoomConfig,
): Promise<unknown> {
  try {
    return await _netCreateRoomOnce(serverUrl, config);
  } catch (error) {
    if (_netIsVerifyError(error) === false) throw error;
    const token = await _netGetTurnstileToken(
      error.turnstile.sitekey,
      error.turnstile.action,
    );

    try {
      return await _netCreateRoomOnce(serverUrl, {
        ...config,
        turnstile: token,
      });
    } catch (retryError) {
      // The lobby refused the token it asked for
      if (_netIsVerifyError(retryError)) {
        throw new Error("Verification failed. Try again.");
      }
      throw retryError;
    }
  }
}

/**
 * The error for a LOBBY_VERIFY reply to a room request: its `turnstile` is
 * { sitekey, action }, for netCreateRoom.
 */
export function netLobbyVerifyError(
  data: Uint8Array,
): NetVerifyError | Error {
  let challenge = null;

  try {
    challenge = JSON.parse(new TextDecoder().decode(data));
  } catch {
    challenge = null;
  }

  if (
    challenge === null || typeof challenge !== "object" ||
    typeof challenge.sitekey !== "string" || challenge.sitekey === "" ||
    typeof challenge.action !== "string" || challenge.action === ""
  ) {
    return new Error("Invalid verification request from server");
  }

  const error: NetVerifyError = Object.assign(
    new Error("Verification required"),
    { turnstile: { sitekey: challenge.sitekey, action: challenge.action } },
  );
  return error;
}

/**
 * The connect address that joins room roomId through the lobby (which
 * re-creates a room that has expired). The result is quoted into a `connect`
 * command, so the lobby is checked and the room id encoded: null when either
 * could end the quoted argument (see sysConnectURL).
 */
export function netLobbyJoinURL(
  serverUrl: string | null,
  roomId: string | number,
): string | null {
  if (serverUrl === null) return null;

  // A room hosted in a browser: the WebRTC driver joins it through the
  // lobby (src/platform/browser/net/rtc_lobby.ts)
  if (
    _browser.rtc !== null &&
    _browser.rtc.roomCodePattern.test(String(roomId))
  ) {
    return "rtc:" + roomId;
  }

  if (_netServerUsesWebSocket(serverUrl)) {
    const ws = _browser.ws;
    if (ws === null) return null;
    return _netWebSocketConnectURL(serverUrl, (lobby) => {
      const params = new URLSearchParams();
      params.set("room", String(roomId));
      return ws.serverBase(lobby) + "?" + params.toString();
    });
  }

  return sysConnectURL(serverUrl, roomId, null);
}

/**
 * Web addition: the lobby address for rooms hosted in browsers. Their
 * signalling needs a lobby socket that stays open, which only the WebSocket
 * lobby has, so this is null when the page reaches its lobby over
 * WebTransport.
 */
export function netRtcLobbyURL(): string | null {
  if (_browser.ws === null) return null;
  const server = netLobbyServer();
  if (server === null || _netServerUsesWebSocket(server) === false) {
    return null;
  }
  return _browser.ws.lobbyURL(server);
}

// netCanHostInBrowser / netHostRoom
//
// Web addition: host a room in this browser
// (src/platform/browser/net/rtc_lobby.ts). The caller
// starts the listen server; netHostRoom registers it with the lobby once its
// map is up.
export function netCanHostInBrowser(): boolean {
  return _netDriverReady(netRtcDriverLevel) &&
    _browser.rtc !== null &&
    _browser.rtc.canHost() === true;
}

/**
 * Whether Start Game's Host on starts at "This browser", from its inputs:
 * whether this browser can host, and the page's ?server= (null when absent)
 * and whether the page is local (wsPageIsLocal). Off localhost with no
 * ?server=, the lobby is the Cloudflare one (apps/lobby/worker/), which can't
 * start rooms on a server, so "Lobby server" would fail there. An empty
 * ?server= counts as absent, as in netLobbyServer.
 */
export function netChooseHostInBrowser(
  canHost: boolean,
  server: string | null,
  pageIsLocal: boolean,
): boolean {
  if (canHost === false) return false;
  if (server !== null && server.length > 0) return false;
  return pageIsLocal === false;
}

/** Start Game's first Host on choice: true for "This browser". */
export function netDefaultHostInBrowser(): boolean {
  return netChooseHostInBrowser(
    netCanHostInBrowser(),
    _netPageParam("server"),
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
}

export function netHostRoom(
  config: NetRoomConfig,
  spawnCount: number,
  exitRules: boolean,
): Promise<unknown> {
  if (_browser.rtc === null) {
    return Promise.reject(new Error("WebRTC hosting not available"));
  }
  return _browser.rtc.hostRoom(config, spawnCount, exitRules);
}

/**
 * The connect address of a room the lobby has just returned: its own port for
 * WebTransport, the lobby's /room/<id> proxy path for WebSocket. Null when
 * the lobby, room id or port is not safe to quote into a `connect` command.
 */
export function netRoomURL(
  serverUrl: string | null,
  room: NetRoom,
): string | null {
  if (serverUrl === null) return null;

  if (_netServerUsesWebSocket(serverUrl)) {
    const ws = _browser.ws;
    if (ws === null) return null;
    return _netWebSocketConnectURL(
      serverUrl,
      (lobby) => ws.roomURL(lobby, String(room.id)),
    );
  }

  if (room.port == null) {
    return netLobbyJoinURL(serverUrl, room.id);
  }

  return sysConnectURL(serverUrl, null, Number(room.port));
}
