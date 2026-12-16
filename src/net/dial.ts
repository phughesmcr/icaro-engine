// Origin: Icaro; WinQuake/net_main.c
// Connecting to a server: quiet and abandoned connects.

import { conPrintf } from "../console/print.ts";
import { hostcache, netDrivers, NetSocket } from "./socket.ts";
import { netState } from "./globals.ts";
import {
  _browser,
  _netDriverReady,
  netRtcDriverLevel,
  netWsDriverLevel,
} from "./transports.ts";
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
// is aborted here. A WebSocket connect runs on to its own deadline, and clEstablishConnection closes a socket that still arrives.
export function netAbortConnect(): void {
  if (_browser.rtc !== null && _browser.rtc.abortConnect !== undefined) {
    _browser.rtc.abortConnect();
  }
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
 * For remote connections (WebSocket or WebRTC), this returns a Promise.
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
    if (_netDriverReady(netWsDriverLevel) === false) {
      conPrintf("NET_Connect: no WebSocket for a remote connection\n");
      return null;
    }

    // Remote Connect is async, return the promise
    // If it fails, the error will propagate - do NOT fallback to loopback
    const ret = netDrivers[netWsDriverLevel].connect(
      _browser.ws !== null ? _browser.ws.toWebSocketURL(host) : host,
    );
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
