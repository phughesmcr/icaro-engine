// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Ported from: WinQuake/net.h -- quake's interface to the networking layer

import { MAX_DATAGRAM } from "./engine_defs.ts";
import { SZ_Clear, SZ_Write } from "./common.ts";
import { server_context } from "./server_context.ts";
import { net_state } from "./net_state.ts";
import { cvar_t } from "./cvar.ts";
import {
  NET_MAXMESSAGE,
  net_message,
  NET_RegisterPort,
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
} from "../platform/net_framing.ts";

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

export class qsocket_t {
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

export class net_landriver_t {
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
  constructor() {
    this.name = "";
    this.initialized = false;
    this.Init = null;
    this.Listen = null;
    this.SearchForHosts = null;
    this.Connect = null;
    this.CheckNewConnections = null;
    this.QGetMessage = null;
    this.QSendMessage = null;
    this.SendUnreliableMessage = null;
    this.CanSendMessage = null;
    this.CanSendUnreliableMessage = null;
    this.Close = null;
    this.Shutdown = null;
    this.controlSock = 0;
  }
}

// hostcache_t - server browser cache entry

export class hostcache_t {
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
  constructor(next, nextTime, procedure, arg) {
    this.next = next || null;
    this.nextTime = nextTime || 0;
    this.procedure = procedure || null;
    this.arg = arg || null;
  }
}

// Network globals. The mutable ones (net_activeSockets, net_time,
// net_driverlevel and the rest) are fields of net_state (net_state.ts).

// net_main.c defines it and net.h extern's it; registered by NET_Init
export const hostname = new cvar_t("hostname", "UNNAMED");

export const net_drivers = new Array(MAX_NET_DRIVERS);
for (let i = 0; i < MAX_NET_DRIVERS; i++) {
  net_drivers[i] = new net_driver_t();
}

export const net_numlandrivers = 0;
export const net_landrivers = new Array(MAX_NET_DRIVERS);
for (let i = 0; i < MAX_NET_DRIVERS; i++) {
  net_landrivers[i] = new net_landriver_t();
}

export const serialAvailable = false;
export const ipxAvailable = false;
export const tcpipAvailable = false;

export const my_ipx_address = "";
export const my_tcpip_address = "";

export const messagesSent = 0;
export const messagesReceived = 0;
export const unreliableMessagesSent = 0;
export const unreliableMessagesReceived = 0;

export const hostcache = new Array(HOSTCACHESIZE);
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
