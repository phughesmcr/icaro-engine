// Origin: WinQuake/net.h; WinQuake/net_main.c
// quake's interface to the networking layer

import { MAX_DATAGRAM } from "../engine_defs.ts";
import { SZ_Clear, SZ_Write } from "../common.ts";
import { server_context } from "../server_context.ts";
import { net_state } from "./net_state.ts";
import { cvar_t } from "../cvar.ts";
import {
  NET_MAXMESSAGE,
  net_message,
  NET_RegisterPort,
  type QSocket,
  type SizeBufLike,
  WS_CHANNEL_BYTES,
  WS_CHANNEL_RELIABLE,
  WS_CHANNEL_UNRELIABLE,
  WS_MAX_MESSAGE_BYTES,
  WT_BuildHandshakeReplyFrame,
  WT_BuildHelloFrame,
  WT_HANDSHAKE_ACCEPT,
  WT_HANDSHAKE_REJECT,
  WT_MAX_FRAME_PAYLOAD,
  WT_PACKET_HEADER_BYTES,
  WT_PACKET_MAGIC,
  WT_ParseHandshakeReply,
  WT_ParseHello,
  WT_PROTOCOL_VERSION,
} from "../../platform/net_framing.ts";

export {
  NET_MAXMESSAGE,
  net_message,
  WS_CHANNEL_BYTES,
  WS_CHANNEL_RELIABLE,
  WS_CHANNEL_UNRELIABLE,
  WS_MAX_MESSAGE_BYTES,
  WT_BuildHandshakeReplyFrame,
  WT_BuildHelloFrame,
  WT_HANDSHAKE_ACCEPT,
  WT_HANDSHAKE_REJECT,
  WT_MAX_FRAME_PAYLOAD,
  WT_PACKET_HEADER_BYTES,
  WT_PACKET_MAGIC,
  WT_ParseHandshakeReply,
  WT_ParseHello,
  WT_PROTOCOL_VERSION,
};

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

// qsocket_t - network socket structure

export class qsocket_t implements QSocket {
  // Types only (declare: no emitted fields), for 5T0's typed net_qsocket.ts;
  // net.ts itself is typed in step 5T3.
  declare next: qsocket_t | null;
  declare connecttime: number;
  declare lastMessageTime: number;
  declare lastSendTime: number;
  declare disconnected: boolean;
  /** web-only: NET_GetMessage/NET_Send* saw the connection die (NET_NewQSocket) */
  declare lost: boolean;
  declare canSend: boolean;
  declare sendNext: boolean;
  declare driver: number;
  declare landriver: number;
  declare socket: number;
  /** the driver's own connection state (C: void *driverdata) */
  declare driverdata: unknown;
  declare ackSequence: number;
  declare hasAck: boolean;
  declare sendSequence: number;
  declare unreliableSendSequence: number;
  declare sendMessageLength: number;
  declare sendMessage: Uint8Array;
  declare receiveSequence: number;
  declare unreliableReceiveSequence: number;
  declare receiveMessageLength: number;
  declare receiveMessage: Uint8Array;
  declare addr: unknown;
  declare address: string;
  declare maxdatagram: number;

  constructor() {
    this.next = null;
    this.connecttime = 0;
    this.lastMessageTime = 0;
    this.lastSendTime = 0;

    this.disconnected = false;
    this.canSend = false;
    this.sendNext = false;

    this.driver = 0;
    this.landriver = 0;
    this.socket = 0;
    this.driverdata = null;

    this.ackSequence = 0;
    this.hasAck = false; // true once the peer has acknowledged a sequence
    this.sendSequence = 0;
    this.unreliableSendSequence = 0;
    // C's sendMessage and receiveMessage are NET_MAXMESSAGE arrays in every
    // socket. Only the loopback driver uses them here, and it sizes its own
    // queue (Loop_SizeQueue), so the socket pool doesn't hold 128 KB a slot.
    this.sendMessageLength = 0;
    this.sendMessage = new Uint8Array(0);

    this.receiveSequence = 0;
    this.unreliableReceiveSequence = 0;
    this.receiveMessageLength = 0;
    this.receiveMessage = new Uint8Array(0);

    this.addr = null;
    this.address = "";

    // Largest unreliable payload the driver can send as one datagram, or 0
    // if unknown. The WebTransport server sets it; SV_ClientDatagramSize
    // sizes the client's datagram from it.
    this.maxdatagram = 0;
  }
}

// net_landriver_t - low-level network driver interface

/**
 * C zero-fills net_driver_t and net_landriver_t: a pointer is null until a
 * driver fills its slot (NET_Init, or the game server), and only filled
 * slots are called. The one assertion that lets the pointers be typed as
 * non-null, so the send/receive path calls them without a guard.
 */
const NET_UNSET = null as never;

/** C: struct qsockaddr, the driver's own address */
export type qsockaddr = unknown;

export class net_landriver_t {
  // Only the fields; no LAN driver is ported (the web drivers are
  // net_driver_t entries)
  declare name: string;
  declare initialized: boolean;
  declare controlSock: number;
  declare Init: (() => number) | null;
  declare Shutdown: (() => void) | null;
  declare Listen: ((state: boolean) => void) | null;
  declare OpenSocket: ((port: number) => number) | null;
  declare CloseSocket: ((socket: number) => number) | null;
  declare Connect: ((socket: number, addr: qsockaddr) => number) | null;
  declare CheckNewConnections: (() => number) | null;
  declare Read:
    | ((
      socket: number,
      buf: Uint8Array,
      len: number,
      addr: qsockaddr,
    ) => number)
    | null;
  declare Write:
    | ((
      socket: number,
      buf: Uint8Array,
      len: number,
      addr: qsockaddr,
    ) => number)
    | null;
  declare Broadcast:
    | ((socket: number, buf: Uint8Array, len: number) => number)
    | null;
  declare AddrToString: ((addr: qsockaddr) => string) | null;
  declare StringToAddr: ((string: string, addr: qsockaddr) => number) | null;
  declare GetSocketAddr: ((socket: number, addr: qsockaddr) => number) | null;
  declare GetNameFromAddr: ((addr: qsockaddr, name: string) => number) | null;
  declare GetAddrFromName: ((name: string, addr: qsockaddr) => number) | null;
  declare AddrCompare: ((addr1: qsockaddr, addr2: qsockaddr) => number) | null;
  declare GetSocketPort: ((addr: qsockaddr) => number) | null;
  declare SetSocketPort: ((addr: qsockaddr, port: number) => number) | null;

  constructor() {
    this.name = "";
    this.initialized = false;
    this.controlSock = 0;
    this.Init = null;
    this.Shutdown = null;
    this.Listen = null;
    this.OpenSocket = null;
    this.CloseSocket = null;
    this.Connect = null;
    this.CheckNewConnections = null;
    this.Read = null;
    this.Write = null;
    this.Broadcast = null;
    this.AddrToString = null;
    this.StringToAddr = null;
    this.GetSocketAddr = null;
    this.GetNameFromAddr = null;
    this.GetAddrFromName = null;
    this.AddrCompare = null;
    this.GetSocketPort = null;
    this.SetSocketPort = null;
  }
}

// net_driver_t - high-level network driver interface

export class net_driver_t {
  declare name: string;
  declare initialized: boolean;
  /** the control socket, or -1 when the driver can't run */
  declare Init: () => number;
  /** a server driver's Listen resolves to whether it could listen */
  declare Listen: (state: boolean) => void | Promise<boolean>;
  declare SearchForHosts: (xmit: boolean) => void;
  /** remote drivers connect asynchronously */
  declare Connect: (
    host: string | null,
  ) => qsocket_t | null | Promise<qsocket_t | null>;
  declare CheckNewConnections: () => qsocket_t | null;
  declare QGetMessage: (sock: qsocket_t) => number;
  declare QSendMessage: (sock: qsocket_t, data: SizeBufLike) => number;
  declare SendUnreliableMessage: (sock: qsocket_t, data: SizeBufLike) => number;
  declare CanSendMessage: (sock: qsocket_t) => boolean;
  declare CanSendUnreliableMessage: (sock: qsocket_t) => boolean;
  declare Close: (sock: qsocket_t) => void;
  declare Shutdown: () => void;
  declare controlSock: number;

  constructor() {
    this.name = "";
    this.initialized = false;
    this.Init = NET_UNSET;
    this.Listen = NET_UNSET;
    this.SearchForHosts = NET_UNSET;
    this.Connect = NET_UNSET;
    this.CheckNewConnections = NET_UNSET;
    this.QGetMessage = NET_UNSET;
    this.QSendMessage = NET_UNSET;
    this.SendUnreliableMessage = NET_UNSET;
    this.CanSendMessage = NET_UNSET;
    this.CanSendUnreliableMessage = NET_UNSET;
    this.Close = NET_UNSET;
    this.Shutdown = NET_UNSET;
    this.controlSock = 0;
  }
}

// hostcache_t - server browser cache entry

export class hostcache_t {
  declare name: string;
  declare map: string;
  declare cname: string;
  declare users: number;
  declare maxusers: number;
  declare driver: number;
  declare ldriver: number;
  declare addr: qsockaddr;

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

// PollProcedure - for scheduled network polling

export class PollProcedure {
  declare next: PollProcedure | null;
  declare nextTime: number;
  declare procedure: (arg: unknown) => void;
  declare arg: unknown;

  constructor(
    next: PollProcedure | null,
    nextTime: number,
    procedure: (arg: unknown) => void,
    arg: unknown = null,
  ) {
    this.next = next || null;
    this.nextTime = nextTime || 0;
    this.procedure = procedure;
    this.arg = arg || null;
  }
}

// Network globals. The mutable ones (net_activeSockets, net_time,
// net_driverlevel and the rest) are fields of net_state (net_state.ts).

// net_main.c defines it and net.h extern's it; registered by NET_Init
export const hostname = new cvar_t("hostname", "UNNAMED");

export const net_drivers: net_driver_t[] = new Array(MAX_NET_DRIVERS);
for (let i = 0; i < MAX_NET_DRIVERS; i++) {
  net_drivers[i] = new net_driver_t();
}

export const net_numlandrivers = 0;
export const net_landrivers: net_landriver_t[] = new Array(MAX_NET_DRIVERS);
for (let i = 0; i < MAX_NET_DRIVERS; i++) {
  net_landrivers[i] = new net_landriver_t();
}

export const serialAvailable = false;
export const ipxAvailable = false;
export const tcpipAvailable = false;

export const my_ipx_address = "";
export const my_tcpip_address = "";

/**
 * net_main.c's message counters (remote sockets only, never loopback), which
 * net_stats prints. fakeDropped* are web-only: unreliables net_fakeloss threw
 * away; a dropped send still counts as sent, a dropped receive isn't received.
 */
export const net_counts = {
  messagesSent: 0,
  messagesReceived: 0,
  unreliableMessagesSent: 0,
  unreliableMessagesReceived: 0,
  fakeDroppedSent: 0,
  fakeDroppedReceived: 0,
};

export const hostcache: hostcache_t[] = new Array(HOSTCACHESIZE);
for (let i = 0; i < HOSTCACHESIZE; i++) {
  hostcache[i] = new hostcache_t();
}

NET_RegisterPort({
  getDriverLevel: () => net_state.net_driverlevel,
  // server.ts fills server_context's sv and svs
  getServer: () => server_context,
  szClear: SZ_Clear,
  szWrite: SZ_Write,
});
