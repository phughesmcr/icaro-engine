// Origin: WinQuake/net_loop.c; WinQuake/net_loop.h
// loopback network driver

import { conPrintf } from "../console/print.ts";
import { szClear, szWrite } from "./sizebuf.ts";
import { sysError } from "../platform/sys.ts";
import { hostcache, hostname, type NetSocket } from "./socket.ts";
import { NET_MAXMESSAGE, netMessage } from "./framing.ts";
import type { NetReceived, NetSent, SizeBufLike } from "./framing.ts";
import { netState } from "./globals.ts";
import { netFreeQSocket, netNewQSocket } from "./socket_pool.ts";

let localconnectpending = false;
/** netInit puts this driver first; a sock.driver of 0 means loopback */
const LOOP_DRIVER = 0;

/** @see WinQuake/net_loop.c loop_client */
let loopClient: NetSocket | null = null;
/** @see WinQuake/net_loop.c loop_server */
let loopServer: NetSocket | null = null;

/**
 * Deliberate deviation: C's loopback queue is NET_MAXMESSAGE bytes, and
 * loopSendMessage calls Sys_Error when a reliable message doesn't fit behind
 * the datagrams already queued (QuakeSpasm and Ironwail too, where a
 * MAX_MSGLEN message plus one datagram can exceed it). Here the queue has
 * room for one more full message: unreliable messages stop at
 * LOOP_UNRELIABLE_BYTES, and a reliable message normally goes only when the
 * last one has been read (netCanSendMessage), so it fits. netSendToAll and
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

function loopSizeQueue(sock: NetSocket): void {
  if (sock.receiveMessage.length < LOOP_QUEUE_BYTES) {
    sock.receiveMessage = new Uint8Array(LOOP_QUEUE_BYTES);
  }
}

/** @see WinQuake/net_loop.c Loop_Init */
export function loopInit(): boolean {
  // In browser, we always support loopback (not dedicated)
  return true;
}

/** @see WinQuake/net_loop.c Loop_Shutdown */
export function loopShutdown(): void {
}

/** @see WinQuake/net_loop.c Loop_Listen */
export function loopListen(_state: boolean): void {
}

/** @see WinQuake/net_loop.c Loop_SearchForHosts */
export function loopSearchForHosts(_xmit: boolean): void {
  const { sv, svs } = netState;
  if (sv === null || !sv.active) {
    return;
  }

  netState.hostCacheCount = 1;
  if (hostname.string === "UNNAMED") {
    hostcache[0].name = "local";
  } else {
    hostcache[0].name = hostname.string;
  }
  hostcache[0].map = sv.name;
  hostcache[0].users = netState.netActiveConnections;
  hostcache[0].maxusers = svs !== null ? svs.maxclients : 0;
  hostcache[0].cname = "local";
}

/**
 * Web-only: whether sock is the client end of the loopback connection, the
 * one a local game (single-player, or a room this browser hosts) uses.
 */
export function loopIsClientSocket(sock: NetSocket | null): boolean {
  return loopClient !== null && sock === loopClient;
}

/**
 * Web-only: whether sock is the server end of the loopback connection, the
 * Client of the player at this machine (single-player, or the host of a room
 * this browser runs). Every other client came in over a network driver.
 */
export function loopIsServerSocket(sock: NetSocket | null): boolean {
  return loopServer !== null && sock === loopServer;
}

/**
 * @see WinQuake/net_loop.c Loop_Connect
 *
 * Deliberate deviation: C sets localconnectpending before it makes the two
 * ends, so a NET_NewQSocket that fails leaves the flag set and
 * Loop_CheckNewConnections reads a NULL loop_server or loop_client. Here the
 * flag is set once both ends exist, and a client end made by this call is
 * freed when the server end can't be.
 */
export function loopConnect(host: string | null): NetSocket | null {
  if (host !== "local") {
    return null;
  }

  let madeClient = false;
  if (loopClient === null) {
    loopClient = netNewQSocket(LOOP_DRIVER);
    if (loopClient === null) {
      conPrintf("Loop_Connect: no qsocket available\n");
      return null;
    }

    loopClient.address = "localhost";
    madeClient = true;
  }
  loopSizeQueue(loopClient);

  loopClient.receiveMessageLength = 0;
  loopClient.canSend = true;

  if (loopServer === null) {
    loopServer = netNewQSocket(LOOP_DRIVER);
    if (loopServer === null) {
      conPrintf("Loop_Connect: no qsocket available\n");
      if (madeClient) {
        netFreeQSocket(loopClient);
        loopClient = null;
      }
      return null;
    }

    loopServer.address = "LOCAL";
  }
  loopSizeQueue(loopServer);

  loopServer.receiveMessageLength = 0;
  loopServer.canSend = true;

  loopClient.driverdata = loopServer;
  loopServer.driverdata = loopClient;

  localconnectpending = true;
  return loopClient;
}

/**
 * C: (qsocket_t *)sock->driverdata, the other end of the pair, or null once
 * either end has closed. The one place loopback reads driverdata.
 */
function loopPeer(sock: NetSocket): NetSocket | null {
  return sock.driverdata as NetSocket | null;
}

/** @see WinQuake/net_loop.c Loop_CheckNewConnections */
export function loopCheckNewConnections(): NetSocket | null {
  if (!localconnectpending) {
    return null;
  }

  localconnectpending = false;
  // loopConnect sets localconnectpending only once both ends exist
  const server = loopServer!;
  const client = loopClient!;
  server.receiveMessageLength = 0;
  server.canSend = true;
  client.receiveMessageLength = 0;
  client.canSend = true;
  return server;
}

/** @see WinQuake/net_loop.c IntAlign */
function intAlign(value: number): number {
  return (value + (4 - 1)) & (~(4 - 1)); // sizeof(int) = 4
}

/** @see WinQuake/net_loop.c Loop_GetMessage */
export function loopGetMessage(sock: NetSocket): NetReceived {
  if (sock.receiveMessageLength === 0) {
    return 0;
  }

  // loopSendMessage wrote 1, loopSendUnreliableMessage 2
  const ret = sock.receiveMessage[0] === 1 ? 1 : 2;
  const length = sock.receiveMessage[1] + (sock.receiveMessage[2] << 8);
  // alignment byte skipped here
  szClear(netMessage);
  szWrite(netMessage, sock.receiveMessage.subarray(4, 4 + length), length);

  const alignedLength = intAlign(length + 4);
  sock.receiveMessageLength -= alignedLength;

  if (sock.receiveMessageLength > 0) {
    // shift remaining data down
    sock.receiveMessage.copyWithin(
      0,
      alignedLength,
      alignedLength + sock.receiveMessageLength,
    );
  }

  // C: ((qsocket_t *)sock->driverdata)->canSend
  const peer = loopPeer(sock);
  if (peer !== null && ret === 1) {
    peer.canSend = true;
  }

  return ret;
}

/** @see WinQuake/net_loop.c Loop_SendMessage */
export function loopSendMessage(sock: NetSocket, data: SizeBufLike): NetSent {
  const peer = loopPeer(sock);
  if (peer === null) {
    return -1;
  }

  const bufferLength = peer.receiveMessageLength;

  if ((bufferLength + data.cursize + 4) > LOOP_QUEUE_BYTES) {
    sysError("Loop_SendMessage: overflow\n");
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

  peer.receiveMessageLength = intAlign(bufferLength + data.cursize + 4);

  sock.canSend = false;
  return 1;
}

/** @see WinQuake/net_loop.c Loop_SendUnreliableMessage */
export function loopSendUnreliableMessage(
  sock: NetSocket,
  data: SizeBufLike,
): NetSent {
  const peer = loopPeer(sock);
  if (peer === null) {
    return -1;
  }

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

  peer.receiveMessageLength = intAlign(bufferLength + data.cursize + 4);
  return 1;
}

/** @see WinQuake/net_loop.c Loop_CanSendMessage */
export function loopCanSendMessage(sock: NetSocket): boolean {
  if (loopPeer(sock) === null) {
    return false;
  }
  return sock.canSend;
}

/** @see WinQuake/net_loop.c Loop_CanSendUnreliableMessage */
export function loopCanSendUnreliableMessage(_sock: NetSocket): boolean {
  return true;
}

/** Web-only: the pair is gone once either end has closed. */
export function loopIsDead(sock: NetSocket): boolean {
  return loopPeer(sock) === null;
}

/** @see WinQuake/net_loop.c Loop_Close */
export function loopClose(sock: NetSocket): void {
  const peer = loopPeer(sock);
  if (peer !== null) {
    peer.driverdata = null;
  }

  sock.receiveMessageLength = 0;
  sock.canSend = true;
  if (sock === loopClient) {
    loopClient = null;
  } else {
    loopServer = null;
  }
}
