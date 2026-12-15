// WebSocket server driver for Deno (no C counterpart)
// Accepts game clients over WebSocket (Deno.serve + Deno.upgradeWebSocket)
// beside the WebTransport driver, for browsers without WebTransport and for
// HTTP-only proxies such as a Cloudflare Tunnel. The wire format is in
// src/net/framing.ts (WS_CHANNEL_*): the WebTransport handshake, then
// one packet per
// WebSocket message, [channel][magic][sequence][ack][quake payload].
//
// Trade-off: everything shares one ordered TCP stream, so a lost segment
// delays every later message (head-of-line blocking), and "unreliable"
// updates are never lost, only late. To keep stale updates from piling up,
// unreliable sends are dropped while the socket is backed up or while the
// client is far behind in acknowledging what it has been sent.
//
// Sources:
// - Ironwail Quake/net_dgrm.c and Quake/net_main.c
//   (https://github.com/andrei-drexler/ironwail): the driver interface this
//   fills in (qGetMessage 0/1/2/-1, sendUnreliableMessage, canSendMessage).
//   Where it differs (sequencing header, send gating) it follows
//   webtransport_server.ts, which already differs from net_dgrm.c.
// - Deno.serve and Deno.upgradeWebSocket
//   (https://docs.deno.com/api/deno/http-server/,
//   https://docs.deno.com/api/deno/websockets/): the returned response must
//   answer the request, and upgradeWebSocket's idleTimeout (default 30 s)
//   closes a peer that stops answering the server's keepalive with a pong.
//   Browsers answer it themselves, so a client busy loading a map is not
//   dropped. The docs say nothing about bufferedAmount, a message size limit,
//   whether close() flushes queued sends, or TCP_NODELAY, so the close path
//   below waits for bufferedAmount to reach 0 itself, bounded by a deadline.

import { sysPrintf } from "../../src/platform/sys.ts";
import { joinLog, joinLogConnection } from "../../src/platform/join_log.ts";
import { WS_ClientAddress } from "../../src/platform/deno/client_address.ts";
import {
  NET_MAXMESSAGE,
  type NetReceived,
  type NetSent,
  type QSocket,
  WS_CHANNEL_BYTES,
  WS_CHANNEL_RELIABLE,
  WS_CHANNEL_UNRELIABLE,
  WS_MAX_MESSAGE_BYTES,
  WT_HANDSHAKE_ACCEPT,
  WT_HANDSHAKE_REJECT,
  WT_PACKET_HEADER_BYTES,
} from "../../src/net/framing.ts";
import {
  MAX_PENDING_MESSAGES_SERVER,
  MAX_UNRELIABLE_RUN_SERVER,
  netChannelBuildHandshakeReply,
  netChannelEnsureSequencer,
  netChannelInitSocketSequence,
  NetChannelSequencer,
  netChannelValidateClientHello,
  type PendingPacket,
} from "../../src/net/channel.ts";
import {
  connectionLost,
  joinLogBadHello,
  ServerAccept,
  type SessionReservation,
  type SocketAllocator,
  type SocketFreer,
} from "./connection_accept.ts";

// Server configuration (WS_SetConfig)
let serverPort = 0;
let serverHostname = "127.0.0.1";
let useTls = false;
let certFile = "cert.pem";
let keyFile = "key.pem";
// Trust ?ip=: set for lobby-spawned rooms, whose WebSocket clients all
// arrive through the lobby's proxy (apps/lobby/lobby_server.ts), and with -trustproxy.
// Only from loopback peers unless trustAnyPeer is set.
let trustQueryIp = false;
// Trust the forwarded address from any peer (a room's -trustproxy): for a
// listener only a non-loopback proxy can reach (client_address.ts).
let trustAnyPeer = false;

// Minimal structural type so tests can drive the driver with in-memory fakes.
export interface WebSocketLike {
  readyState: number;
  bufferedAmount: number;
  binaryType: string;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

const WS_OPEN = 1;

interface ClientConnection {
  id: number;
  socket: WebSocketLike;
  address: string;
  ip: string;
  sock: QSocket | null;
  sequencer: NetChannelSequencer;
  pendingMessages: PendingPacket[];
  // The hello has been answered with an accept.
  accepted: boolean;
  // Game-facing state: false once the connection is dead or being closed.
  connected: boolean;
  closing: boolean;
  // The socket itself is gone; nothing more can be written.
  dead: boolean;
  closeFinished: boolean;
  closeRequested: boolean;
  closeDeadline: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  pendingAcceptTimer: ReturnType<typeof setTimeout> | null;
  // Last sequence written to the socket, for the ack-lag gate
  lastWrittenSequence: number;
  oversizedInboundLogged: boolean;
  releaseSession: (() => void) | null;
}

// Sockets handed out for connections that svCheckForNewClients has not accepted

// Every connection from upgrade until its close finishes
const liveConnections = new Set<ClientConnection>();

let nextConnectionId = 1;

// Session limits, as in webtransport_server.ts

// Timeouts (WS_SetConfig can shorten them; tests do)
let WS_HANDSHAKE_TIMEOUT_MS = 10000;
let WS_PENDING_ACCEPT_TIMEOUT_MS = 30000;
let WS_CLOSE_FLUSH_MS = 1000;
const WS_CLOSE_POLL_MS = 20;

// Inbound queue. A WebSocket can't be paused, so past this many queued
// messages the client is dropped. A run of unreliable ones (moves) counts for
// at most MAX_UNRELIABLE_RUN_SERVER.
const MAX_PENDING_MESSAGES = MAX_PENDING_MESSAGES_SERVER;

// Outbound backpressure in bytes queued on the socket. Deno's bufferedAmount
// stays 0 until the kernel's send buffer is full, so these only act on a
// badly stalled peer; the ack-lag gate below catches a slow one sooner.
const WS_MAX_UNRELIABLE_BUFFERED = 64 * 1024;
const WS_MAX_RELIABLE_BUFFERED = 1024 * 1024;
const WS_HARD_BUFFERED = 4 * 1024 * 1024;
// Unreliable sends stop while the client has acknowledged nothing from the
// last this-many packets (about a second at the default 60 Hz sys_ticrate),
// and resume once it catches up. Unacknowledged reliable packets count too.
export const WS_MAX_UNACKED_PACKETS = 60;

// Outgoing message scratch: [channel:1][header:9][payload]. WebSocket.send
// copies the bytes before it returns, so one buffer serves every send.
const ws_sendbuf = new Uint8Array(
  WS_CHANNEL_BYTES + WT_PACKET_HEADER_BYTES + NET_MAXMESSAGE,
);
const ws_sendview = new DataView(ws_sendbuf.buffer);

// Abort controller and server of the current Deno.serve listener
let listenAbort: AbortController | null = null;
let listenServer: Deno.HttpServer | null = null;

// Session limits, the socket allocator and the sockets handed out but not
// yet accepted (connection_accept.ts, shared with the WebTransport driver)
const accept = new ServerAccept<ClientConnection>((conn) =>
  _closeConnection(conn)
);

export function WS_SetSocketAllocator(allocator: SocketAllocator | null): void {
  accept.allocator = allocator;
}

export function WS_SetSocketFreer(freer: SocketFreer | null): void {
  accept.freer = freer;
}

/**
 * Sockets handed out but not yet accepted; the WebTransport driver's
 * allocator adds them to its own count.
 */
export function WS_GetPendingConnectionCount(): number {
  return accept.pending.length;
}

export function WS_Init(): boolean {
  sysPrintf("WebSocket server driver initialized\n");
  return true;
}

export function WS_Shutdown(): void {
  sysPrintf("WebSocket server driver shutting down\n");
  _stopListening();
  for (const conn of Array.from(liveConnections)) {
    conn.connected = false;
    conn.closing = true;
    _finishClose(conn);
  }
}

function _stopListening(): void {
  if (listenAbort !== null) {
    listenAbort.abort();
    listenAbort = null;
    listenServer = null;
  }
}

/**
 * Start or stop listening. Resolves to false if the listener could not be
 * started (port in use, unreadable certificate), true otherwise.
 */
export async function WS_Listen(state: boolean): Promise<boolean> {
  if (!state) {
    if (listenAbort !== null) {
      _stopListening();
      sysPrintf("WebSocket server stopped listening\n");
    }
    return true;
  }

  if (listenAbort !== null) return true;

  try {
    const abort = new AbortController();
    const options: Deno.ServeTcpOptions & Partial<Deno.TlsCertifiedKeyPem> = {
      port: serverPort,
      hostname: serverHostname,
      signal: abort.signal,
      onListen: ({ hostname, port }) => {
        sysPrintf(
          "WebSocket server listening on " + (useTls ? "wss" : "ws") + "://" +
            (hostname.includes(":") ? "[" + hostname + "]" : hostname) + ":" +
            port + "\n",
        );
      },
      onError: (error) => {
        joinLog(
          "Join refused",
          "",
          "WebSocket request error",
          (error as Error).message,
        );
        return new Response("Internal Server Error", { status: 500 });
      },
    };
    if (useTls) {
      options.cert = await Deno.readTextFile(certFile);
      options.key = await Deno.readTextFile(keyFile);
    }
    listenServer = Deno.serve(options, WS_HandleRequest);
    listenAbort = abort;
    return true;
  } catch (error) {
    sysPrintf(
      "Failed to start WebSocket listener: " + (error as Error).message + "\n",
    );
    return false;
  }
}

/**
 * HTTP handler: upgrade a WebSocket request into a game connection. Other
 * requests get 426 (Upgrade Required).
 */
export function WS_HandleRequest(
  req: Request,
  info: Deno.ServeHandlerInfo<Deno.NetAddr>,
): Response {
  if ((req.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
    // A browser or a health check, or a proxy that drops the Upgrade header
    joinLog("Join refused", "", "not a WebSocket request");
    return new Response("Icaro Engine game server: WebSocket only\n", {
      status: 426,
      headers: { upgrade: "websocket" },
    });
  }

  const remote = info.remoteAddr;
  const ip = WS_ClientAddress(
    new URL(req.url),
    req.headers,
    remote.hostname,
    trustQueryIp,
    trustAnyPeer,
  );
  const address = ip + ":" + remote.port;

  const slot = accept.reserve(ip);
  if (slot === null) {
    return new Response("Too many connections\n", { status: 503 });
  }

  let upgraded;
  try {
    upgraded = Deno.upgradeWebSocket(req);
  } catch (error) {
    slot.release();
    joinLog(
      "Join refused",
      "",
      "WebSocket upgrade failed",
      (error as Error).message,
    );
    return new Response("Bad Request\n", { status: 400 });
  }

  joinLogConnection("Connection from", address);
  _acceptSocket(
    upgraded.socket as unknown as WebSocketLike,
    address,
    ip,
    slot,
  );
  return upgraded.response;
}

function _acceptSocket(
  socket: WebSocketLike,
  address: string,
  ip: string,
  slot: SessionReservation,
): void {
  socket.binaryType = "arraybuffer";

  const sequencer = new NetChannelSequencer({
    maxPendingMessages: MAX_PENDING_MESSAGES,
    maxUnreliableRun: MAX_UNRELIABLE_RUN_SERVER,
  });
  const conn: ClientConnection = {
    id: nextConnectionId++,
    socket,
    address,
    ip,
    sock: null,
    sequencer,
    pendingMessages: sequencer.pendingMessages,
    accepted: false,
    connected: false,
    closing: false,
    dead: false,
    closeFinished: false,
    closeRequested: false,
    closeDeadline: 0,
    closeTimer: null,
    handshakeTimer: null,
    pendingAcceptTimer: null,
    lastWrittenSequence: -1,
    oversizedInboundLogged: false,
    releaseSession: () => slot.release(),
  };
  liveConnections.add(conn);

  conn.handshakeTimer = setTimeout(() => {
    conn.handshakeTimer = null;
    if (conn.accepted || conn.closing) return;
    joinLog("Join refused", address, "no handshake before the timeout");
    _closeConnection(conn);
  }, WS_HANDSHAKE_TIMEOUT_MS);

  socket.onmessage = (event: MessageEvent) => {
    if (!conn.accepted) {
      _onHello(conn, event.data, slot);
    } else {
      _onMessage(conn, event.data);
    }
  };
  socket.onclose = () => _onTransportClosed(conn);
  socket.onerror = () => _onTransportClosed(conn);
}

function _sendHandshakeReply(
  conn: ClientConnection,
  status: number,
  reason: string,
): void {
  try {
    conn.socket.send(netChannelBuildHandshakeReply(status, reason, false));
  } catch { /* the close event reports a dead socket */ }
}

function _rejectConnection(conn: ClientConnection, reason: string): void {
  _sendHandshakeReply(conn, WT_HANDSHAKE_REJECT, reason);
  _closeConnection(conn);
}

/**
 * The first message: the client hello. Reply with an accept and queue the
 * socket for svCheckForNewClients, or with a reject and close.
 */
function _onHello(
  conn: ClientConnection,
  raw: unknown,
  slot: SessionReservation,
): void {
  if (conn.closing) return;

  if (conn.handshakeTimer !== null) {
    clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
  }

  const hello = netChannelValidateClientHello(raw);
  if (!hello.ok) {
    joinLogBadHello(conn.address, hello.version);
    _rejectConnection(conn, hello.rejectReason);
    return;
  }

  // The allocator counts sockets still waiting to be accepted, so it never
  // hands out more sockets than there are free client slots (NET-1).
  const sock = accept.newSocket();
  if (sock === null) {
    joinLog("Join refused", conn.address, "server is full");
    _rejectConnection(conn, "Server is full");
    return;
  }

  slot.endHandshake();
  conn.accepted = true;
  conn.connected = true;

  sock.address = conn.address;
  sock.driverdata = conn;
  sock.connecttime = performance.now() / 1000;
  sock.lastMessageTime = performance.now() / 1000;
  netChannelInitSocketSequence(sock);
  // No path MTU on a TCP stream: svClientDatagramSize clamps this to
  // DATAGRAM_MTU (1400), what Ironwail's SV_SendClientDatagram (sv_main.c,
  // from FitzQuake) gives every nonlocal client.
  sock.maxdatagram = NET_MAXMESSAGE;
  conn.sock = sock;

  _sendHandshakeReply(conn, WT_HANDSHAKE_ACCEPT, "");

  accept.handOut(sock, conn, WS_PENDING_ACCEPT_TIMEOUT_MS);
}

function _protocolError(
  conn: ClientConnection,
  reason: string,
  detail = "",
): void {
  sysPrintf(
    "WebSocket %s: %s%s, disconnecting\n",
    conn.address,
    reason,
    detail,
  );
  connectionLost(conn, reason);
  conn.pendingMessages.length = 0;
}

/**
 * Queue one received game message for WS_QGetMessage.
 */
function _onMessage(conn: ClientConnection, raw: unknown): void {
  if (!conn.connected) return;

  if (!(raw instanceof ArrayBuffer) || raw.byteLength < WS_CHANNEL_BYTES + 1) {
    _protocolError(conn, "malformed message");
    return;
  }

  const bytes = new Uint8Array(raw);
  const channel = bytes[0];
  if (channel !== WS_CHANNEL_RELIABLE && channel !== WS_CHANNEL_UNRELIABLE) {
    _protocolError(conn, "unknown channel", " " + channel);
    return;
  }

  if (bytes.length > WS_MAX_MESSAGE_BYTES) {
    if (channel === WS_CHANNEL_UNRELIABLE) {
      if (!conn.oversizedInboundLogged) {
        conn.oversizedInboundLogged = true;
        sysPrintf(
          "Dropping oversized message (%d bytes) from %s\n",
          bytes.length,
          conn.address,
        );
      }
      return;
    }
    _protocolError(
      conn,
      "oversized message",
      " (" + bytes.length + " bytes)",
    );
    return;
  }

  const data = bytes.subarray(WS_CHANNEL_BYTES);
  if (!conn.sequencer.push(channel === WS_CHANNEL_RELIABLE, data)) {
    _protocolError(conn, "receive queue overflow");
  }
}

/**
 * The socket closed or errored. As in webtransport_server.ts: a socket
 * assigned to a client is left for WS_QGetMessage to report (-1 leads to
 * svDropClient -> netClose); one still pending is freed here.
 */
function _onTransportClosed(conn: ClientConnection): void {
  conn.dead = true;
  connectionLost(conn, "the connection closed");
  const sock = conn.sock;
  if (sock === null || sock.driverdata !== conn) {
    if (conn.accepted === false && conn.closing === false) {
      joinLog("Join dropped", conn.address, "closed before the handshake");
    }
    _finishClose(conn);
    return;
  }

  const pendingIdx = accept.pending.indexOf(sock);
  if (pendingIdx !== -1) {
    joinLog(
      "Join dropped",
      conn.address,
      "closed before the server took the connection",
    );
    accept.pending.splice(pendingIdx, 1);
    sock.driverdata = null;
    conn.sock = null;
    accept.free(sock);
    _finishClose(conn);
  }
}

function _clearTimers(conn: ClientConnection): void {
  if (conn.handshakeTimer !== null) {
    clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
  }
  if (conn.pendingAcceptTimer !== null) {
    clearTimeout(conn.pendingAcceptTimer);
    conn.pendingAcceptTimer = null;
  }
  if (conn.closeTimer !== null) {
    clearTimeout(conn.closeTimer);
    conn.closeTimer = null;
  }
}

function _bufferedAmount(conn: ClientConnection): number {
  const amount = conn.socket.bufferedAmount;
  return typeof amount === "number" ? amount : 0;
}

/**
 * Begin a graceful close: stop delivering messages, let the queued messages
 * (the disconnect reason) drain, then close the socket and wait for the
 * client's close, all bounded by WS_CLOSE_FLUSH_MS.
 */
function _closeConnection(conn: ClientConnection): void {
  if (conn.closing) return;
  conn.closing = true;
  conn.connected = false;
  _clearTimers(conn);

  if (conn.dead || conn.socket.readyState !== WS_OPEN) {
    _finishClose(conn);
    return;
  }

  conn.closeDeadline = Date.now() + WS_CLOSE_FLUSH_MS;
  _pollClose(conn);
}

function _pollClose(conn: ClientConnection): void {
  conn.closeTimer = null;
  if (conn.closeFinished) return;

  if (conn.dead || Date.now() >= conn.closeDeadline) {
    _finishClose(conn);
    return;
  }

  if (!conn.closeRequested && _bufferedAmount(conn) === 0) {
    conn.closeRequested = true;
    try {
      conn.socket.close(1000);
    } catch {
      _finishClose(conn);
      return;
    }
  }

  conn.closeTimer = setTimeout(() => _pollClose(conn), WS_CLOSE_POLL_MS);
}

function _finishClose(conn: ClientConnection): void {
  if (conn.closeFinished) return;
  conn.closeFinished = true;
  conn.connected = false;
  conn.dead = true;
  _clearTimers(conn);
  conn.pendingMessages.length = 0;

  const socket = conn.socket;
  socket.onmessage = null;
  socket.onclose = null;
  socket.onerror = null;
  try {
    socket.close(1000);
  } catch { /* ignore */ }

  liveConnections.delete(conn);
  const release = conn.releaseSession;
  conn.releaseSession = null;
  if (release !== null) release();
  joinLogConnection("Connection closed:", conn.address);
}

export function WS_SearchForHosts(_xmit: boolean): void {
  // Server doesn't search for other servers
}

export function WS_Connect(_host: string): null {
  // Server doesn't connect to other servers
  return null;
}

/**
 * Check for new incoming connections
 */
export function WS_CheckNewConnections(): QSocket | null {
  return accept.checkNewConnections();
}

/**
 * Get a message: 0 = none, 1 = reliable, 2 = unreliable, -1 = dead
 */
export function WS_QGetMessage(sock: QSocket): NetReceived {
  return accept.getMessage(sock);
}

// Common checks before a send; false if the connection can't send.
function _checkSendable(conn: ClientConnection): boolean {
  if (!conn.connected) return false;
  if (conn.socket.readyState !== WS_OPEN) {
    connectionLost(conn, "the connection closed");
    return false;
  }
  if (_bufferedAmount(conn) >= WS_HARD_BUFFERED) {
    sysPrintf(
      "WebSocket %s: send buffer stalled, disconnecting\n",
      conn.address,
    );
    connectionLost(conn, "it stopped reading");
    return false;
  }
  return true;
}

function _sendPacket(
  sock: QSocket,
  conn: ClientConnection,
  channel: number,
  data: { data: Uint8Array; cursize: number },
): void {
  const length = data.cursize;
  ws_sendbuf[0] = channel;
  const sequence = netChannelEnsureSequencer(conn).writePacketInto(
    sock,
    ws_sendbuf,
    ws_sendview,
    WS_CHANNEL_BYTES,
    data.data,
    length,
  );
  conn.lastWrittenSequence = sequence;

  conn.socket.send(
    ws_sendbuf.subarray(0, WS_CHANNEL_BYTES + WT_PACKET_HEADER_BYTES + length),
  );
}

/**
 * Send a reliable message. TCP handles ordering and retransmission.
 */
export function WS_QSendMessage(
  sock: QSocket,
  data: { data: Uint8Array; cursize: number },
): NetSent {
  const conn = accept.conn(sock);
  if (conn === null || !_checkSendable(conn)) return -1;

  if (data.cursize > NET_MAXMESSAGE) {
    sysPrintf(
      "WS_QSendMessage: message too large (%d bytes) for %s\n",
      data.cursize,
      conn.address,
    );
    return -1;
  }

  try {
    _sendPacket(sock, conn, WS_CHANNEL_RELIABLE, data);
  } catch (error) {
    sysPrintf(
      "WS_QSendMessage error for %s: %s\n",
      conn.address,
      (error as Error).message,
    );
    connectionLost(conn, "sending to it failed");
    return -1;
  }
  return 1;
}

// True while unreliable sends should be dropped (see WS_MAX_UNACKED_PACKETS)
function _unreliableBlocked(sock: QSocket, conn: ClientConnection): boolean {
  if (_bufferedAmount(conn) >= WS_MAX_UNRELIABLE_BUFFERED) return true;
  if (!netChannelEnsureSequencer(conn).peerSequenced) return false;
  return ((conn.lastWrittenSequence - (sock.ackSequence | 0)) | 0) >
    WS_MAX_UNACKED_PACKETS;
}

/**
 * Send an unreliable message on the stream, or drop it while the client is
 * backed up. A dropped message uses no sequence number.
 */
export function WS_SendUnreliableMessage(
  sock: QSocket,
  data: { data: Uint8Array; cursize: number },
): NetSent {
  const conn = accept.conn(sock);
  if (conn === null || !_checkSendable(conn)) return -1;

  if (data.cursize > NET_MAXMESSAGE || _unreliableBlocked(sock, conn)) {
    return 1;
  }

  try {
    _sendPacket(sock, conn, WS_CHANNEL_UNRELIABLE, data);
  } catch {
    // Unreliable: a failed send is a dropped message; the close event or
    // the next reliable send reports a dead socket.
  }
  return 1;
}

export function WS_CanSendMessage(sock: QSocket): boolean {
  const conn = accept.conn(sock);
  return conn !== null && conn.connected &&
    conn.socket.readyState === WS_OPEN &&
    _bufferedAmount(conn) < WS_MAX_RELIABLE_BUFFERED;
}

/**
 * False while unreliable sends would be dropped, so svSendClientDatagram
 * skips building the frame's datagram. Ironwail's
 * Datagram_CanSendUnreliableMessage (net_dgrm.c) always returns true; this
 * port's svSendClientDatagram gates on it QW-style, as for WebTransport.
 */
export function WS_CanSendUnreliableMessage(sock: QSocket): boolean {
  const conn = accept.conn(sock);
  if (conn === null || !conn.connected) return false;
  if (conn.socket.readyState !== WS_OPEN) return false;
  return !_unreliableBlocked(sock, conn);
}

/**
 * Close a connection. The socket is detached at once (netClose frees it
 * straight after); queued messages such as the svc_disconnect or kick reason
 * still drain in the background, bounded by WS_CLOSE_FLUSH_MS.
 */
export function WS_Close(sock: QSocket): void {
  const conn = accept.conn(sock);
  if (conn === null) return;

  sock.driverdata = null;
  conn.sock = null;
  const pendingIdx = accept.pending.indexOf(sock);
  if (pendingIdx !== -1) accept.pending.splice(pendingIdx, 1);

  _closeConnection(conn);
}

/**
 * Configure the server. hostname defaults to 127.0.0.1: the WebSocket
 * listener is meant to sit behind a local proxy (the lobby, cloudflared), or
 * with trustAnyPeer, behind a proxy that is the only way to reach it.
 */
export function WS_SetConfig(config: {
  port?: number;
  hostname?: string;
  tls?: boolean;
  certFile?: string;
  keyFile?: string;
  trustQueryIp?: boolean;
  trustAnyPeer?: boolean;
  maxSessionsPerIp?: number;
  maxHandshakingSessions?: number;
  handshakeTimeoutMs?: number;
  pendingAcceptTimeoutMs?: number;
  closeFlushMs?: number;
}): void {
  if (config.port) serverPort = config.port;
  if (config.hostname) serverHostname = config.hostname;
  if (config.tls !== undefined) useTls = config.tls;
  if (config.certFile) certFile = config.certFile;
  if (config.keyFile) keyFile = config.keyFile;
  if (config.trustQueryIp !== undefined) trustQueryIp = config.trustQueryIp;
  if (config.trustAnyPeer !== undefined) trustAnyPeer = config.trustAnyPeer;
  if (config.maxSessionsPerIp && config.maxSessionsPerIp > 0) {
    accept.maxPerIp = config.maxSessionsPerIp;
  }
  if (config.maxHandshakingSessions && config.maxHandshakingSessions > 0) {
    accept.maxHandshaking = config.maxHandshakingSessions;
  }
  if (config.handshakeTimeoutMs && config.handshakeTimeoutMs > 0) {
    WS_HANDSHAKE_TIMEOUT_MS = config.handshakeTimeoutMs;
  }
  if (config.pendingAcceptTimeoutMs && config.pendingAcceptTimeoutMs > 0) {
    WS_PENDING_ACCEPT_TIMEOUT_MS = config.pendingAcceptTimeoutMs;
  }
  if (config.closeFlushMs && config.closeFlushMs > 0) {
    WS_CLOSE_FLUSH_MS = config.closeFlushMs;
  }
}

/**
 * The listener's bound address, or null when not listening (tests use it
 * with port 0).
 */
export function WS_GetListenAddrForTest(): Deno.NetAddr | null {
  return listenServer !== null ? listenServer.addr as Deno.NetAddr : null;
}

/**
 * Test hook: run an already-open socket through the same path as an
 * upgraded request (session limits, handshake, socket allocation). Returns
 * false if a session limit rejected it.
 */
export function WS_AcceptSocketForTest(
  socket: WebSocketLike,
  address: string,
  ip: string,
): boolean {
  const slot = accept.reserve(ip);
  if (slot === null) return false;
  _acceptSocket(socket, address, ip, slot);
  return true;
}

/**
 * Test hook: driver bookkeeping counters.
 */
export function WS_GetSessionStatsForTest(): {
  handshaking: number;
  sessionsByIp: number;
  pending: number;
  live: number;
} {
  return { ...accept.stats(), live: liveConnections.size };
}
