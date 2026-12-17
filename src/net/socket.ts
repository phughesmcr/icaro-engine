// Origin: WinQuake/net.h; WinQuake/net_main.c
// quake's interface to the networking layer

import { MAX_DATAGRAM } from "../sim/limits.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  type NetReceived,
  type NetSent,
  type QSocket,
  type SizeBufLike,
} from "./framing.ts";

// Network constants

export const NET_NAMELEN = 64;

export const NET_HEADERSIZE = 2 * 4; // 2 * sizeof(unsigned int)
export const NET_DATAGRAMSIZE = MAX_DATAGRAM + NET_HEADERSIZE;

// NetHeader flags
export const NETFLAG_LENGTH_MASK = 0x0000ffff;
export const NETFLAG_DATA = 0x00010000;
export const NETFLAG_ACK = 0x00020000;
export const NETFLAG_NAK = 0x00040000;
export const NETFLAG_EOM = 0x00080000;
export const NETFLAG_UNRELIABLE = 0x00100000;
export const NETFLAG_CTL = 0x80000000;

export const NET_PROTOCOL_VERSION = 3;

// Connection request types
export const CCREQ_CONNECT = 0x01;
export const CCREQ_SERVER_INFO = 0x02;
export const CCREQ_PLAYER_INFO = 0x03;
export const CCREQ_RULE_INFO = 0x04;

// Connection reply types
export const CCREP_ACCEPT = 0x81;
export const CCREP_REJECT = 0x82;
export const CCREP_SERVER_INFO = 0x83;
export const CCREP_PLAYER_INFO = 0x84;
export const CCREP_RULE_INFO = 0x85;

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

/**
 * C: struct qsockaddr, the driver's own address
 * @see WinQuake/net.h qsockaddr
 */
type QSockAddr = unknown;

/**
 * net.h net_driver_t: a transport's functions, one entry of netDrivers
 * @see WinQuake/net.h net_driver_t
 */
export interface NetDriver {
  name: string;
  /** Init succeeded; the driver loops skip the others */
  initialized: boolean;
  /**
   * level is the driver's index in netDrivers, for the sockets it makes: C's
   * net_driverlevel, which a connect that awaits can't read when it finishes.
   * Returns whether the driver can run here (C: its control socket, or -1).
   * @see WinQuake/net.h net_driver_t.Init
   */
  init: (level: number) => boolean;
  /**
   * a server driver's listen resolves to whether it could listen
   * @see WinQuake/net.h net_driver_t.Listen
   */
  listen: (state: boolean) => void | Promise<boolean>;
  /** @see WinQuake/net.h net_driver_t.SearchForHosts */
  searchForHosts: (xmit: boolean) => void;
  /**
   * remote drivers connect asynchronously
   * @see WinQuake/net.h net_driver_t.Connect
   */
  connect: (
    host: string | null,
  ) => NetSocket | null | Promise<NetSocket | null>;
  /** @see WinQuake/net.h net_driver_t.CheckNewConnections */
  checkNewConnections: () => NetSocket | null;
  /** @see WinQuake/net.h net_driver_t.QGetMessage */
  qGetMessage: (sock: NetSocket) => NetReceived;
  /** @see WinQuake/net.h net_driver_t.QSendMessage */
  qSendMessage: (sock: NetSocket, data: SizeBufLike) => NetSent;
  /** @see WinQuake/net.h net_driver_t.SendUnreliableMessage */
  sendUnreliableMessage: (sock: NetSocket, data: SizeBufLike) => NetSent;
  /** @see WinQuake/net.h net_driver_t.CanSendMessage */
  canSendMessage: (sock: NetSocket) => boolean;
  /** @see WinQuake/net.h net_driver_t.CanSendUnreliableMessage */
  canSendUnreliableMessage: (sock: NetSocket) => boolean;
  /** @see WinQuake/net.h net_driver_t.Close */
  close: (sock: NetSocket) => void;
  /**
   * Web addition: keeps this peer's browser out until forgetRefused, where the
   * driver can know it again
   */
  refuse?: (sock: NetSocket) => void;
  forgetRefused?: () => void;
  /** @see WinQuake/net.h net_driver_t.Shutdown */
  shutdown: () => void;
}

// HostCache - server browser cache entry

/** @see WinQuake/net.h hostcache_t */
class HostCache {
  declare name: string;
  declare map: string;
  declare cname: string;
  declare users: number;
  declare maxusers: number;
  declare driver: number;
  declare ldriver: number;
  declare addr: QSockAddr;

  constructor() {
    this.name = "";
    this.map = "";
    this.cname = "";
    this.users = 0;
    this.maxusers = 0;
    this.driver = 0;
    this.ldriver = 0;
    this.addr = null;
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
