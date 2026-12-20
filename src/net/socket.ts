// Origin: WinQuake/net.h; WinQuake/net_main.c
// quake's interface to the networking layer

import { Cvar } from "../console/cvar_registry.ts";
import { type NetDriver, type QSocket } from "./framing.ts";

export type { NetDriver };

export const HOSTCACHESIZE = 8;

export const MAX_NET_DRIVERS = 8;

/**
 * One connection's socket, made by netNewQSocket. net.h's fields for its
 * linked list, its UDP and serial drivers and its send buffer are left out.
 * @see WinQuake/net.h qsocket_t
 */
export class NetSocket implements QSocket {
  connecttime = 0;
  lastMessageTime = 0;
  /** set by netFreeQSocket: the socket is closed for good */
  disconnected = false;
  /** web-only: netGetMessage/netSend* saw the connection die */
  lost = false;
  /**
   * web-only: why the connection was lost, for svDropClient's log line, or "".
   * Fixed text only, as joinLog's reason is
   */
  lostReason = "";
  /** the secret of the client's hello, or null (QSocket.resumeSecret) */
  resumeSecret: Uint8Array | null = null;
  /** web-only: a full room let it in for a returning guest (netResumeQueued) */
  resumeAdmitted = false;
  canSend = true;
  /** its driver's index in netDrivers */
  driver = 0;
  /** the driver's own connection state (C: void *driverdata) */
  driverdata: unknown = null;
  ackSequence = 0;
  sendSequence = 0;
  receiveSequence = 0;
  unreliableReceiveSequence = 0;
  /** unreliables our own queue dropped before they were read */
  unreliableSkipped = 0;
  receiveMessageLength = 0;
  /**
   * C's is NET_MAXMESSAGE bytes in every socket. Only the loopback driver uses
   * it here, and sizes it (loopSizeQueue).
   */
  receiveMessage: Uint8Array = new Uint8Array(0);
  address = "UNSET ADDRESS";
  /**
   * Largest unreliable payload the driver can send as one datagram, or 0 if
   * unknown. The WebRTC and WebSocket hosts set it; svClientDatagramSize sizes the
   * client's datagram from it.
   */
  maxdatagram = 0;
}

// HostCache - server browser cache entry

/** @see WinQuake/net.h hostcache_t */
class HostCache {
  declare name: string;
  declare map: string;
  declare cname: string;
  declare users: number;
  declare maxusers: number;

  constructor() {
    this.name = "";
    this.map = "";
    this.cname = "";
    this.users = 0;
    this.maxusers = 0;
  }
}

// Network globals. The mutable ones (netActiveSockets, netTime and the
// rest) are fields of netState (globals.ts).

// net_main.c defines it and net.h extern's it; registered by netInit
export const hostname = new Cvar("hostname", "UNNAMED");

/**
 * Filled by netInit (and the game server), netState.netNumDrivers of them
 * @see WinQuake/net_bsd.c net_drivers
 */
export const netDrivers: NetDriver[] = [];

/**
 * net_main.c's message counters (remote sockets only, never loopback), which
 * net_stats prints. fakeDropped* are web-only: unreliables net_fakeloss threw
 * away; a dropped send still counts as sent, a dropped receive isn't received.
 */
export const netCounts = {
  messagesSent: 0,
  messagesReceived: 0,
  unreliableMessagesSent: 0,
  unreliableMessagesReceived: 0,
  fakeDroppedSent: 0,
  fakeDroppedReceived: 0,
};

export const hostcache: HostCache[] = new Array(HOSTCACHESIZE);
for (let i = 0; i < HOSTCACHESIZE; i++) {
  hostcache[i] = new HostCache();
}
