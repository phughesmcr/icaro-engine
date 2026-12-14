// Origin: Icaro; WinQuake/net_main.c
// Connecting to a server: quiet and abandoned connects, WebSocket fallback.

import { conPrintf } from "../console/print.ts";
import { hostcache, netDrivers, NetSocket } from "./socket.ts";
import { netState } from "./globals.ts";
import {
  _browser,
  _netDriverReady,
  _netIsWebSocketURL,
  _netPageParam,
  netRtcDriverLevel,
  netWsDriverLevel,
  netWtDriverLevel,
} from "./transports.ts";
import { netUseWebSocket } from "./rooms.ts";
import { netFakeAdopt } from "./fake_link.ts";
import { setNetTime } from "./commands.ts";

// Module-level state

// Web-only (no C counterpart). Set while the client re-runs a connect behind
// the player's back (reconnect.ts): the drivers then skip the menu pages
// they show on failure, because the caller retries or reports for itself.
let netConnectIsQuiet = false;

export function netSetQuietConnect(quiet: boolean): void {
  netConnectIsQuiet = quiet;
}

export function netQuietConnect(): boolean {
  return netConnectIsQuiet;
}

// Web-only. clDisconnect gives up on any connect in flight. A WebRTC connect
// is aborted here. WebTransport and WebSocket connects run on to their own
// deadline, and clEstablishConnection closes a socket that still arrives.
let netConnectGeneration = 0;

export function netAbortConnect(): void {
  netConnectGeneration++;
  if (_browser.rtc !== null && _browser.rtc.abortConnect !== undefined) {
    _browser.rtc.abortConnect();
  }
}

// Web-only. The WebTransport driver sets this when it couldn't open its
// transport at all (UDP blocked, no QUIC route) and left the failure for
// netConnect to retry over WebSocket; netConnect clears it.
let netWtUnreachable = false;

export function netSetTransportUnreachable(value: boolean): void {
  netWtUnreachable = value;
}

/**
 * Web-only (no C counterpart). True when a failed WebTransport connect may be
 * retried over WebSocket: the WebSocket driver is ready and the page didn't
 * force WebTransport with ?transport=wt.
 */
export function netWebSocketFallbackAvailable(): boolean {
  return _netDriverReady(netWsDriverLevel) &&
    _netPageParam("transport") !== "wt";
}

/**
 * Web-only (no C counterpart). WebTransport rides on QUIC (UDP), which some
 * networks block. When the WebTransport driver reports it couldn't open its
 * transport (not that the server refused the player), try the same address once
 * over wss:// before giving up. netUseWebSocket only chooses a transport up
 * front, so this is the only place a failed WebTransport falls back.
 */
function netWebSocketFallback(
  promise: Promise<NetSocket | null>,
  host: string,
): Promise<NetSocket | null> {
  const generation = netConnectGeneration;
  return promise.then((sock) => {
    if (sock || netWtUnreachable === false) {
      return sock;
    }

    netWtUnreachable = false;
    if (generation !== netConnectGeneration) return null; // given up
    conPrintf("WebTransport is unreachable, trying WebSocket...\n");
    const wsUrl = _browser.ws !== null ?
      _browser.ws.toWebSocketURL(host) :
      host;
    return netDrivers[netWsDriverLevel].connect(wsUrl);
  });
}

/** Marks the socket netConnect made, or will make, for the fake cvars */
function netFakeAdoptConnect(
  result: NetSocket | null | Promise<NetSocket | null>,
): NetSocket | null | Promise<NetSocket | null> {
  if (result instanceof Promise) {
    // registered before the caller's, so it runs first
    result.then(netFakeAdopt, () => {});
  } else {
    netFakeAdopt(result);
  }
  return result;
}

/**
 * Connects to a host. For local connections, this is synchronous.
 * For remote connections (WebTransport or WebSocket), this returns a Promise.
 * @see WinQuake/net_main.c NET_Connect
 */
export function netConnect(
  host: string | null,
): NetSocket | null | Promise<NetSocket | null> {
  return netFakeAdoptConnect(_netConnect(host));
}

function _netConnect(
  host: string | null,
): NetSocket | null | Promise<NetSocket | null> {
  setNetTime();

  if (host && host.length === 0) {
    host = null;
  }

  if (host) {
    if (host.toLowerCase() === "local") {
      // only use loopback driver
      if (netDrivers[0].initialized === false) {
        return null;
      }
      const ret = netDrivers[0].connect(host);
      return ret;
    }

    if (netState.hostCacheCount) {
      const count = netState.hostCacheCount;
      for (let n = 0; n < count; n++) {
        if (host.toLowerCase() === hostcache[n].name.toLowerCase()) {
          host = hostcache[n].cname;
          break;
        }
      }
    }
  }

  // rtc:<ROOMCODE> joins a browser-hosted room over WebRTC
  const isRtcRoom = _browser.rtc !== null ?
    _browser.rtc.isRoomAddress(host) === true :
    (typeof host === "string" && /^rtc:/i.test(host) && host.length > 4);
  if (isRtcRoom === true) {
    if (_netDriverReady(netRtcDriverLevel) === false) {
      conPrintf("NET_Connect: WebRTC not available for remote connection\n");
      return null;
    }

    return netDrivers[netRtcDriverLevel].connect(host);
  }

  // Check if this looks like a remote address (not 'local')
  // For remote connections, ONLY use a remote driver - never fallback to loopback
  if (host && host !== "local") {
    // ws:// and wss:// addresses use the WebSocket driver; any other
    // address uses the page's transport (netUseWebSocket)
    const useWebSocket = _netIsWebSocketURL(host) || netUseWebSocket();
    const level = useWebSocket ? netWsDriverLevel : netWtDriverLevel;
    if (
      level < 0 || level >= netState.netNumDrivers ||
      !netDrivers[level].initialized
    ) {
      conPrintf(
        "NET_Connect: %s not available for remote connection\n",
        useWebSocket ? "WebSocket" : "WebTransport",
      );
      return null;
    }

    // Remote Connect is async, return the promise
    // If it fails, the error will propagate - do NOT fallback to loopback
    netWtUnreachable = false;
    const ret = netDrivers[level].connect(
      useWebSocket && _browser.ws !== null ?
        _browser.ws.toWebSocketURL(host) :
        host,
    );
    if (ret && useWebSocket === false && ret instanceof Promise) {
      return netWebSocketFallback(ret, host);
    }
    if (ret) return ret;

    // The driver failed to start connection
    conPrintf("NET_Connect: failed to connect to %s\n", host);
    return null;
  }

  // Local connection - use loopback driver
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (netDrivers[i].initialized === false) {
      continue;
    }
    const ret = netDrivers[i].connect(host);
    if (ret) {
      return ret;
    }
  }

  return null;
}
