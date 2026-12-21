// Origin: Icaro
// Lobby servers and rooms: which transport, Turnstile, hosting and join links.

import { sysPageParam, sysParseLobbyURL } from "../platform/sys.ts";
import {
  _browser,
  _netDriverReady,
  type NetRoomConfig,
  netRtcDriverLevel,
  netWsDriverLevel,
} from "./transports.ts";
import type { LobbyRooms } from "./transports.ts";

// Rooms are hosted in players' browsers over WebRTC. The lobby, which lists
// them and passes the signals that connect them, is reached over WebSocket: at
// ?server=<ws or wss URL>, else at the page's default (wsDefaultServer): the
// lobby a game's page names (its icaro-lobby <meta>), else /mp on the page's
// own host, or a local `deno task lobby` for a page on localhost. A ?server=
// that isn't the default is asked about first.

/** True when the browser can reach another player: WebSocket or WebRTC. */
export function netMultiplayerAvailable(): boolean {
  return _netDriverReady(netWsDriverLevel) ||
    _netDriverReady(netRtcDriverLevel);
}

// The ?server= lobby the player said yes to (netAcceptLobby), for this page
// load only: it is never stored
let netAcceptedLobby: string | null = null;

/** The lobby for a page with no ?server= */
function _netDefaultLobby(): string | null {
  if (_browser.ws === null) return null;
  return sysParseLobbyURL(_browser.ws.defaultServer());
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
 * (a crafted link could point the player at an attacker's lobby).
 */
export function netUnconfirmedLobby(): string | null {
  const server = sysPageParam("server");
  if (server === null || server.length === 0) return null;
  const lobby = _netCheckPageLobby(server);
  if (lobby === null || lobby === netAcceptedLobby) return null;
  return lobby === _netDefaultLobby() ? null : lobby;
}

/** The player's yes to netUnconfirmedLobby's lobby, until the page goes */
export function netAcceptLobby(lobby: string): void {
  netAcceptedLobby = lobby;
}

/**
 * The lobby URL: ?server= checked by urlCfgLobbyServer, or the page's default. Null when ?server= is not a valid lobby address, or names a lobby
 * the player hasn't said yes to (callers refuse to connect rather than fall
 * back to a default).
 */
export function netLobbyServer(): string | null {
  const server = sysPageParam("server");
  if (server !== null && server.length > 0) {
    if (netUnconfirmedLobby() !== null) return null;
    return _netCheckPageLobby(server);
  }
  return _netDefaultLobby();
}

/** The lobby's room list */
export function netQueryRooms(serverUrl: string): Promise<LobbyRooms> {
  if (_browser.ws === null) {
    return Promise.reject(new Error("WebSocket transport not registered"));
  }
  return _browser.ws.queryRooms(serverUrl);
}

/**
 * The connect address that joins the room with code roomId: the WebRTC driver
 * joins it through the lobby (src/platform/browser/net/rtc_lobby.ts). Null
 * with no valid lobby, or for anything that isn't a room code, so a crafted
 * link can't end the quoted `connect` argument this goes into.
 */
export function netLobbyJoinURL(
  serverUrl: string | null,
  roomId: string | number,
): string | null {
  if (serverUrl === null || _browser.rtc === null) return null;
  const code = String(roomId);
  return _browser.rtc.roomCodePattern.test(code) ? "rtc:" + code : null;
}

/** The lobby address that hosts and joiners signal through */
export function netRtcLobbyURL(): string | null {
  if (_browser.ws === null) return null;
  const server = netLobbyServer();
  return server === null ? null : _browser.ws.lobbyURL(server);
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
