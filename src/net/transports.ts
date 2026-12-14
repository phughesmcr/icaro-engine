// Origin: Icaro; WinQuake/net_main.c
// The registered transports, their driver levels and the local driver.

import { type NetDriver, netDrivers, NetSocket } from "./socket.ts";
import { netState } from "./globals.ts";
import { loopIsClientSocket, loopIsServerSocket } from "./loopback.ts";

// Browser remote transports and lobby helpers registered by the browser entry
// (apps/web/src/net_browser.ts). Dedicated servers and headless runs leave this
// empty
// and register only their own drivers (or use loopback alone).
/** A lobby's room record (its id, and the port of a room on a server) */
export interface NetRoom {
  id: string | number;
  port?: number | string | null;
}

/** Settings for a new room; netCreateRoom adds the Turnstile token */
export type NetRoomConfig = Record<string, unknown>;

/** WebTransport's remote driver and lobby calls (webtransport.ts) */
interface NetWtTransport {
  available: () => boolean;
  driver: NetDriver;
  queryRooms: (serverUrl: string) => Promise<unknown>;
  createRoom: (
    serverUrl: string,
    config: NetRoomConfig,
  ) => Promise<unknown>;
}

/** WebSocket's remote driver and lobby calls (websocket.ts) */
interface NetWsTransport extends NetWtTransport {
  isWebSocketURL?: (url: string) => boolean;
  toWebSocketURL: (url: string) => string;
  defaultServer: () => string;
  pageIsLocal: () => boolean;
  serverBase: (serverUrl: string) => string;
  lobbyURL: (serverUrl: string) => string | null;
  roomURL: (serverUrl: string, roomId: string) => string;
}

/** WebRTC's driver and browser-hosted rooms (webrtc.ts, rtc_lobby.ts) */
interface NetRtcTransport {
  available: () => boolean;
  driver: NetDriver;
  isRoomAddress: (host: string | null) => boolean;
  abortConnect?: () => void;
  initLobby: (
    lobbyUrl: () => string | null,
    listening: () => boolean,
  ) => void;
  canHost: () => boolean;
  hostRoom: (
    config: NetRoomConfig,
    spawnCount: number,
    exitRules: boolean,
  ) => Promise<unknown>;
  roomCodePattern: RegExp;
}

/** What the browser entry registers (net_browser.ts) */
export interface NetBrowserTransports {
  wt: NetWtTransport | null;
  ws: NetWsTransport | null;
  rtc: NetRtcTransport | null;
  /** urlCfgLobbyServer: the checked lobby address, or null */
  lobbyServerCheck: ((server: string) => string | null) | null;
  getTurnstileToken:
    | ((sitekey: string, action: string) => Promise<string>)
    | null;
}

/**
 * Web-only: a driver that takes loopback's place as netDrivers[0] when the
 * tab's server runs in a Worker (docs/design/server-worker.md): one end of
 * the MessagePort connection (src/net/message_port.ts).
 */
interface NetLocalDriver extends NetDriver {
  /** "client" on the page, "server" in the Worker */
  readonly side: "client" | "server";
  /** whether sock is this driver's current connection */
  isConnection(sock: NetSocket | null): boolean;
}

export let netLocalDriver: NetLocalDriver | null = null;

/**
 * Web-only: puts driver in loopback's place, or loopback back with null.
 * netInit reads it, so call it first.
 */
export function netSetLocalDriver(driver: NetLocalDriver | null): void {
  netLocalDriver = driver;
}

/**
 * Whether sock is the client's end of the connection to this tab's server:
 * loopback's, or the local driver's on the page (net_loop.c's
 * loopClient).
 */
export function netIsLocalClientSocket(sock: NetSocket | null): boolean {
  if (netLocalDriver !== null) {
    return netLocalDriver.side === "client" &&
      netLocalDriver.isConnection(sock);
  }
  return loopIsClientSocket(sock);
}

/**
 * Whether sock is the server's end of the connection to this tab's player:
 * loopback's, or the local driver's in the Worker (net_loop.c's
 * loopServer).
 */
export function netIsLocalServerSocket(sock: NetSocket | null): boolean {
  if (netLocalDriver !== null) {
    return netLocalDriver.side === "server" &&
      netLocalDriver.isConnection(sock);
  }
  return loopIsServerSocket(sock);
}

export let _browser: NetBrowserTransports = {
  wt: null,
  ws: null,
  rtc: null,
  lobbyServerCheck: null,
  getTurnstileToken: null,
};

/**
 * Registers browser remote transports (WebTransport, WebSocket, WebRTC) and
 * lobby/Turnstile hooks. Call before netInit() in browser entries.
 */
export function netSetBrowserTransports(
  config: Partial<NetBrowserTransports> | null | undefined,
): void {
  _browser = {
    wt: config?.wt ?? null,
    ws: config?.ws ?? null,
    rtc: config?.rtc ?? null,
    lobbyServerCheck: config?.lobbyServerCheck ?? null,
    getTurnstileToken: config?.getTurnstileToken ?? null,
  };
}

// Driver levels of the browser's remote transports, -1 when not registered
// (see netInit). The game server replaces these slots with its own drivers.
export let netWtDriverLevel = -1;

export let netWsDriverLevel = -1;

export let netRtcDriverLevel = -1;

export function netSetWtDriverLevel(level: number): void {
  netWtDriverLevel = level;
}

export function netSetWsDriverLevel(level: number): void {
  netWsDriverLevel = level;
}

export function netSetRtcDriverLevel(level: number): void {
  netRtcDriverLevel = level;
}

export function _netIsWebSocketURL(url: string): boolean {
  if (_browser.ws !== null && _browser.ws.isWebSocketURL !== undefined) {
    return _browser.ws.isWebSocketURL(url);
  }
  return typeof url === "string" && /^wss?:\/\//i.test(url);
}

export function _netPageParam(name: string): string | null {
  const loc = globalThis.location;
  if (loc == null || typeof loc.search !== "string") return null;
  return new URLSearchParams(loc.search).get(name);
}

export function _netDriverReady(level: number): boolean {
  return level >= 0 && level < netState.netNumDrivers &&
    netDrivers[level].initialized === true;
}

/**
 * Web-only (no C counterpart). A send that fails is a lost connection only when
 * the driver has given up on it; a message too large fails without that.
 */
export function netConnectionDead(sock: NetSocket): boolean {
  const conn = sock.driverdata;
  if (conn == null) return true;
  if (typeof conn !== "object") return false;
  return ("connected" in conn && conn.connected === false) ||
    ("error" in conn && conn.error !== undefined && conn.error !== null);
}
