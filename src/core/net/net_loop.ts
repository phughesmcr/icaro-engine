// Origin: WinQuake/net_loop.c; WinQuake/net_loop.h
// loopback network driver

import { Con_Printf, SZ_Clear, SZ_Write } from "../common/common.ts";
import { Sys_Error } from "../../platform/sys.ts";
import {
  hostcache,
  hostname,
  NET_MAXMESSAGE,
  net_message,
  type qsocket_t,
} from "./net.ts";
import type {
  NetReceived,
  NetSent,
  SizeBufLike,
} from "../../platform/net_framing.ts";
import { net_state } from "./net_state.ts";
import { server_context } from "../server_context.ts";
import { NET_NewQSocket } from "./net_qsocket.ts";

let localconnectpending = false;
/** NET_Init puts this driver first; a sock.driver of 0 means loopback */
const LOOP_DRIVER = 0;

let loop_client: qsocket_t | null = null;
let loop_server: qsocket_t | null = null;

/**
 * Deliberate deviation: C's loopback queue is NET_MAXMESSAGE bytes, and
 * Loop_SendMessage calls Sys_Error when a reliable message doesn't fit behind
 * the datagrams already queued (QuakeSpasm and Ironwail too, where a
 * MAX_MSGLEN message plus one datagram can exceed it). Here the queue has
 * room for one more full message: unreliable messages stop at
 * LOOP_UNRELIABLE_BYTES, and a reliable message normally goes only when the
 * last one has been read (NET_CanSendMessage), so it fits. NET_SendToAll and
 * the client's keepalive skip that check, as in C, but their messages are
 * small.
 */
export const LOOP_QUEUE_BYTES = 2 * NET_MAXMESSAGE + 8;

/**
 * Deliberate deviation: C stops unreliable messages at NET_MAXMESSAGE, header
 * included, so a datagram within 3 bytes of MAX_DATAGRAM (also 64000) is
 * dropped even by an empty queue (QuakeSpasm net_loop.c). The 4 header bytes
 * come on top here, so every datagram the server can build is delivered.
 */
const LOOP_UNRELIABLE_BYTES = NET_MAXMESSAGE + 4;

function Loop_SizeQueue(sock: qsocket_t): void {
  if (sock.receiveMessage.length < LOOP_QUEUE_BYTES) {
    sock.receiveMessage = new Uint8Array(LOOP_QUEUE_BYTES);
  }
}

export function Loop_Init(): boolean {
  // In browser, we always support loopback (not dedicated)
  return true;
}

export function Loop_Shutdown(): void {
}

export function Loop_Listen(_state: boolean): void {
}

export function Loop_SearchForHosts(_xmit: boolean): void {
  const { sv, svs } = server_context;
  if (sv === null || !sv.active) {
    return;
  }

  net_state.hostCacheCount = 1;
  if (hostname.string === "UNNAMED") {
    hostcache[0].name = "local";
  } else {
    hostcache[0].name = hostname.string;
  }
  hostcache[0].map = sv.name;
  hostcache[0].users = net_state.net_activeconnections;
  hostcache[0].maxusers = svs !== null ? svs.maxclients : 0;
  hostcache[0].driver = LOOP_DRIVER;
  hostcache[0].cname = "local";
}

/**
 * Web-only: whether sock is the client end of the loopback connection, the
 * one a local game (single-player, or a room this browser hosts) uses.
 */
export function Loop_IsClientSocket(sock: qsocket_t | null): boolean {
  return loop_client !== null && sock === loop_client;
}

/**
 * Web-only: whether sock is the server end of the loopback connection, the
 * client_t of the player at this machine (single-player, or the host of a room
 * this browser runs). Every other client came in over a network driver.
 */
export function Loop_IsServerSocket(sock: qsocket_t | null): boolean {
  return loop_server !== null && sock === loop_server;
}

export function Loop_Connect(host: string | null): qsocket_t | null {
  if (host !== "local") {
    return null;
  }

  localconnectpending = true;

  if (!loop_client) {
    loop_client = NET_NewQSocket(LOOP_DRIVER);
    if (loop_client === null) {
      Con_Printf("Loop_Connect: no qsocket available\n");
      return null;
    }

    loop_client.address = "localhost";
  }
  Loop_SizeQueue(loop_client);

  loop_client.receiveMessageLength = 0;
  loop_client.sendMessageLength = 0;
  loop_client.canSend = true;

  if (!loop_server) {
    loop_server = NET_NewQSocket(LOOP_DRIVER);
    if (loop_server === null) {
      Con_Printf("Loop_Connect: no qsocket available\n");
      return null;
    }

    loop_server.address = "LOCAL";
  }
  Loop_SizeQueue(loop_server);

  loop_server.receiveMessageLength = 0;
  loop_server.sendMessageLength = 0;
  loop_server.canSend = true;

  loop_client.driverdata = loop_server;
  loop_server.driverdata = loop_client;

  return loop_client;
}

export function Loop_CheckNewConnections(): qsocket_t | null {
  if (!localconnectpending) {
    return null;
  }

  localconnectpending = false;
  // Loop_Connect made both ends before it set localconnectpending (C reads
  // them unchecked too)
  const server = loop_server!;
  const client = loop_client!;
  server.sendMessageLength = 0;
  server.receiveMessageLength = 0;
  server.canSend = true;
  client.sendMessageLength = 0;
  client.receiveMessageLength = 0;
  client.canSend = true;
  return server;
}

function IntAlign(value: number): number {
  return (value + (4 - 1)) & (~(4 - 1)); // sizeof(int) = 4
}

export function Loop_GetMessage(sock: qsocket_t): NetReceived {
  if (sock.receiveMessageLength === 0) {
    return 0;
  }

  // Loop_SendMessage wrote 1, Loop_SendUnreliableMessage 2
  const ret = sock.receiveMessage[0] === 1 ? 1 : 2;
  const length = sock.receiveMessage[1] + (sock.receiveMessage[2] << 8);
  // alignment byte skipped here
  SZ_Clear(net_message);
  SZ_Write(net_message, sock.receiveMessage.subarray(4, 4 + length), length);

  const alignedLength = IntAlign(length + 4);
  sock.receiveMessageLength -= alignedLength;

  if (sock.receiveMessageLength > 0) {
    // shift remaining data down
    sock.receiveMessage.copyWithin(
      0,
      alignedLength,
      alignedLength + sock.receiveMessageLength,
    );
  }

  // C: ((qsocket_t *)sock->driverdata)->canSend, the other end of the pair
  const peer = sock.driverdata as qsocket_t | null;
  if (peer != null && ret === 1) {
    peer.canSend = true;
  }

  return ret;
}

export function Loop_SendMessage(sock: qsocket_t, data: SizeBufLike): NetSent {
  if (!sock.driverdata) {
    return -1;
  }

  // C: (qsocket_t *)sock->driverdata, the other end of the pair
  const peer = sock.driverdata as qsocket_t;
  const bufferLength = peer.receiveMessageLength;

  if ((bufferLength + data.cursize + 4) > LOOP_QUEUE_BYTES) {
    Sys_Error("Loop_SendMessage: overflow\n");
  }

  const offset = bufferLength;

  // message type
  peer.receiveMessage[offset] = 1;

  // length
  peer.receiveMessage[offset + 1] = data.cursize & 0xff;
  peer.receiveMessage[offset + 2] = data.cursize >> 8;

  // align
  // peer.receiveMessage[ offset + 3 ] is alignment padding

  // message
  for (let i = 0; i < data.cursize; i++) {
    peer.receiveMessage[offset + 4 + i] = data.data[i];
  }

  peer.receiveMessageLength = IntAlign(bufferLength + data.cursize + 4);

  sock.canSend = false;
  return 1;
}

export function Loop_SendUnreliableMessage(
  sock: qsocket_t,
  data: SizeBufLike,
): NetSent {
  if (!sock.driverdata) {
    return -1;
  }

  const peer = sock.driverdata as qsocket_t;
  const bufferLength = peer.receiveMessageLength;

  if ((bufferLength + data.cursize + 4) > LOOP_UNRELIABLE_BYTES) {
    return 0;
  }

  const offset = bufferLength;

  // message type
  peer.receiveMessage[offset] = 2;

  // length
  peer.receiveMessage[offset + 1] = data.cursize & 0xff;
  peer.receiveMessage[offset + 2] = data.cursize >> 8;

  // align
  // peer.receiveMessage[ offset + 3 ] is alignment padding

  // message
  for (let i = 0; i < data.cursize; i++) {
    peer.receiveMessage[offset + 4 + i] = data.data[i];
  }

  peer.receiveMessageLength = IntAlign(bufferLength + data.cursize + 4);
  return 1;
}

export function Loop_CanSendMessage(sock: qsocket_t): boolean {
  if (!sock.driverdata) {
    return false;
  }
  return sock.canSend;
}

export function Loop_CanSendUnreliableMessage(_sock: qsocket_t): boolean {
  return true;
}

export function Loop_Close(sock: qsocket_t): void {
  const peer = sock.driverdata as qsocket_t | null;
  if (peer != null) {
    peer.driverdata = null;
  }

  sock.receiveMessageLength = 0;
  sock.sendMessageLength = 0;
  sock.canSend = true;
  if (sock === loop_client) {
    loop_client = null;
  } else {
    loop_server = null;
  }
}
