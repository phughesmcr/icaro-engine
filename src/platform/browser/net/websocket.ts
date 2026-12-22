// Origin: Icaro; Ironwail Quake/net_dgrm.c; Ironwail Quake/net_main.c
// WebSocket network driver for multiplayer support
// New module: the client's connection to a game server (apps/room-server/) and
// its requests to the lobby. Rooms hosted in browsers are played over webrtc.ts,
// which shares the handshake and sequencing header (src/net/framing.ts).
//
// Trade-off: WebSocket runs over one TCP stream, so there are no unreliable
// datagrams. "Unreliable" messages are sent on the same ordered stream with a
// channel byte. A lost TCP segment holds back every later message until it is
// retransmitted (head-of-line blocking), so a lossy link stutters instead of
// dropping the odd update. To limit how much stale data can pile up, senders
// drop unreliable messages while the socket is backed up, and the receiver
// only ever delivers the newest of consecutive queued unreliable messages.
//
// Sources: the driver interface follows Ironwail's Quake/net_dgrm.c and
// Quake/net_main.c (https://github.com/andrei-drexler/ironwail) too;
// the server side is apps/room-server/websocket_server.ts.
// Cloudflare proxies WebSockets on every plan, closes idle ones and may drop
// them on restarts (https://developers.cloudflare.com/network/websockets/);
// a dropped connection ends like any lost connection.

import {
  ConnectTimeoutError,
  LobbyTimeoutError,
  NetClosingSet,
  NetConnectAttempt,
  netErrorMessage,
  netFailCaughtConnect,
  netFailConnect,
  netFailConnectToMainMenu,
  netWithTimeout,
} from "../../../net/connect.ts";
import {
  NET_MAXMESSAGE,
  NET_PACKET_HEADER_BYTES,
  NET_REMOVED_REASON,
  netBuildHello,
  netMessage,
  netMessageSet,
  netPort,
  WS_CHANNEL_BYTES,
  WS_CHANNEL_RELIABLE,
  WS_CHANNEL_UNRELIABLE,
  WS_MAX_MESSAGE_BYTES,
} from "../../../net/framing.ts";
import type {
  NetPort,
  NetReceived,
  NetSent,
  QSocket,
  SizeBufLike,
} from "../../../net/framing.ts";
import type { PendingPacket } from "../../../net/channel.ts";
import { netPrintable } from "../../../net/room_list.ts";
import { netResumeRoom, netResumeSecret } from "../../../net/resume_secret.ts";
import {
  MAX_PENDING_MESSAGES_CLIENT,
  netChannelInitSocketSequence,
  netChannelParseHandshakeReply,
  type NetChannelSequencer,
  netClientSequencer,
} from "../../../net/channel.ts";
import {
  LOBBY_ERROR,
  LOBBY_LIST,
  LOBBY_ROOMS,
} from "../../../net/protocol/lobby.ts";
import type { LobbyRooms } from "../../../net/transports.ts";
import { PAGE_LOBBY_META, pageSetting } from "../../page_settings.ts";

const conPrintf = (...args: Parameters<NetPort["conPrintf"]>) =>
  netPort.conPrintf(...args);
const conDPrintf = (...args: Parameters<NetPort["conDPrintf"]>) =>
  netPort.conDPrintf(...args);
const netNewQSocket = (
  driver: number,
  pending?: number,
  secret?: Uint8Array | null,
) => netPort.newQSocket(driver, pending, secret);
const netQuietConnect = () => netPort.quietConnect();
const mClearReturnOnError = () => netPort.clearReturnOnError();

let wsInitialized = false;

// This driver's index in netDrivers (net_dgrm.c's myDriverLevel)
let wsDriverlevel = -1;

// WebSocket.readyState values (the constants are not on every stub)
const WS_OPEN = 1;

// Timeouts. The connect deadline is shorter than
// clEstablishConnection's 60 s so a connect never completes after its caller gave up.
let WS_CONNECT_TIMEOUT_MS = 25000;
let WS_HANDSHAKE_TIMEOUT_MS = 10000;
let WS_CLOSE_FLUSH_MS = 1000;
let WS_LOBBY_TIMEOUT_MS = 10000;

// Inbound queue. WebSocket has no way to pause reading, so a client that stops
// running frames (a hidden tab) can only coalesce unreliable messages; past
// this many queued reliable messages the connection is dropped.
const WS_MAX_PENDING_MESSAGES = MAX_PENDING_MESSAGES_CLIENT;

// Outbound backpressure, in bytes the browser has queued but not yet handed
// to TCP. Unreliable messages are dropped past the first limit (each drop
// still uses up a sequence number, so commands stored for prediction keep
// distinct sequences), wsCanSendMessage reports false past the second, and
// past the third the socket is treated as dead.
const WS_MAX_UNRELIABLE_BUFFERED = 16 * 1024;
const WS_MAX_RELIABLE_BUFFERED = 256 * 1024;
const WS_HARD_BUFFERED = 1024 * 1024;

// Default lobby for the WebSocket transport, used without ?server=. A page on
// localhost talks to a local `deno task lobby` (plain ws://, see
// apps/lobby/worker/README.md); any other page expects the lobby behind the same host at
// /mp.
const WS_DEFAULT_LOCAL_LOBBY = "ws://127.0.0.1:4433";
const WS_DEFAULT_LOBBY_PATH = "/mp";

/** A message to send: a sizebuf_t, or just its data and length */
type WSMessage = Pick<SizeBufLike, "data" | "cursize">;

/** A lobby reply frame: [type:1][length:2][data] */
interface WSLobbyFrame {
  type: number;
  data: Uint8Array;
}

interface WSTimeouts {
  connectMs?: number;
  handshakeMs?: number;
  closeFlushMs?: number;
  lobbyMs?: number;
}

// Active connections
const wsConnections = new Map<QSocket, WebSocketConnection>();

// Closed connections whose close has not finished (see NetClosingSet)
const wsClosing = new NetClosingSet<WebSocketConnection>();

/** One connect: the sockets its deadline closes */
type WSAttempt = NetConnectAttempt<WebSocket>;

// Outgoing message scratch: [channel:1][header:9][payload]. WebSocket.send
// copies the bytes before it returns, so one buffer serves every send.
const wsSendbuf = new Uint8Array(
  WS_CHANNEL_BYTES + NET_PACKET_HEADER_BYTES + NET_MAXMESSAGE,
);
const wsSendview = new DataView(wsSendbuf.buffer);

/**
 * A connection. A socket's driverdata is its connection (C's void
 * *driverdata), read as one at each driver entry; tests install plain objects
 * with some of these fields.
 */
class WebSocketConnection {
  declare socket: WebSocket;
  declare sequencer: NetChannelSequencer;
  declare pendingMessages: PendingPacket[];
  declare connected: boolean;
  declare error: unknown;
  declare sock: QSocket | null;
  declare closing: boolean;
  declare closeFinished: boolean;
  declare closeTimer: ReturnType<typeof setTimeout> | null;
  declare oversizedLogged: boolean;

  constructor(socket: WebSocket) {
    this.socket = socket;

    // Every server update is kept for clReadFromServer, up to the newest
    // MAX_QUEUED_UNRELIABLE_CLIENT, so none of their events is skipped
    this.sequencer = netClientSequencer({
      maxPendingMessages: WS_MAX_PENDING_MESSAGES,
    });
    this.pendingMessages = this.sequencer.pendingMessages;
    this.connected = false;
    this.error = null;
    this.sock = null;

    // Graceful close
    this.closing = false;
    this.closeFinished = false;
    this.closeTimer = null;

    this.oversizedLogged = false;
  }
}

/** sock's connection (C: void *driverdata), null once it has closed */
function _wsConnection(sock: QSocket): WebSocketConnection | null {
  return sock.driverdata as WebSocketConnection | null;
}

// URL helpers

/** url as a WebSocket URL: http and https become ws and wss, and an address
 * with no scheme is wss:// */
export function wsToWebSocketURL(url: string): string {
  if (/^http:\/\//i.test(url)) return "ws://" + url.substring(7);
  if (/^https:\/\//i.test(url)) return "wss://" + url.substring(8);
  if (url.includes("://") === false) return "wss://" + url;
  return url;
}

/** The lobby's socket address, for a lobby as sysParseLobbyURL returns it */
export function wsLobbyURL(serverUrl: string): string {
  return serverUrl + "/lobby";
}

/**
 * True when the page is on this machine (localhost, a loopback address, a
 * file: page with no host) or there is no page at all (Deno). Such a page
 * expects a local `deno task lobby`; any other page is hosted.
 */
function wsPageIsLocal(): boolean {
  const loc = globalThis.location;
  if (
    loc == null || typeof loc.hostname !== "string" || loc.hostname.length === 0
  ) {
    return true;
  }

  const host = loc.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" ||
    host === "::1";
}

/**
 * The lobby to use when the page has no ?server=: the one the page was built
 * with (icaro.json), else see WS_DEFAULT_LOBBY_PATH.
 */
export function wsDefaultServer(): string {
  const own = pageSetting(PAGE_LOBBY_META);
  // the build takes wss: only (tools/client-build/game_settings.js). On
  // localhost too: a built game page keeps its lobby wherever it is served,
  // and ?server= names a local one
  if (own !== null && own.startsWith("wss://")) return own;
  if (wsPageIsLocal()) return WS_DEFAULT_LOCAL_LOBBY;

  const loc = globalThis.location;
  return (loc.protocol === "https:" ? "wss://" : "ws://") + loc.host +
    WS_DEFAULT_LOBBY_PATH;
}

/**
 * Shorten the connect, handshake and close-flush timeouts (tests use this).
 * Values that are not positive numbers leave the current setting.
 */
export function wsSetTimeouts(
  { connectMs = 0, handshakeMs = 0, closeFlushMs = 0, lobbyMs = 0 }:
    WSTimeouts = {},
): void {
  if (connectMs > 0) WS_CONNECT_TIMEOUT_MS = connectMs;
  if (handshakeMs > 0) WS_HANDSHAKE_TIMEOUT_MS = handshakeMs;
  if (closeFlushMs > 0) WS_CLOSE_FLUSH_MS = closeFlushMs;
  if (lobbyMs > 0) WS_LOBBY_TIMEOUT_MS = lobbyMs;
}

export function wsInit(level: number): boolean {
  if (typeof WebSocket === "undefined") {
    conPrintf("WebSocket not available in this browser\n");
    return false;
  }

  if (wsInitialized === false && typeof window !== "undefined") {
    // Send a clean disconnect when the page is hidden for good (browser only)
    window.addEventListener("pagehide", _onPageHide);
  }

  wsDriverlevel = level;
  wsInitialized = true;
  conPrintf("WebSocket driver initialized\n");

  return true;
}

function _onPageHide(): void {
  for (const conn of wsConnections.values()) {
    try {
      // Not a clc_disconnect, which would say the player left on purpose: a
      // reload, or a phone putting the page away, is a lost transport to the
      // server, which holds the place (sv_holdtime) for it to come back to.
      // The page is going away: close now. WebSocket sends the close
      // frame after the messages already queued.
      _wsCloseConnection(conn);
      _wsFinishClose(conn);
    } catch {
      // Ignore errors during shutdown
    }
  }

  wsConnections.clear();
}

export function wsShutdown(): void {
  for (const conn of wsConnections.values()) {
    try {
      _wsCloseConnection(conn);
    } catch {
      // Ignore errors during shutdown
    }
  }

  wsConnections.clear();
  wsInitialized = false;
}

/** Browser clients don't listen for connections */
export function wsListen(_state: boolean): void {
}

/** Browser clients don't accept connections */
export function wsCheckNewConnections(): null {
  return null;
}

// Socket helpers
//
// Every socket is opened with binaryType 'arraybuffer': the default 'blob'
// would make each message an asynchronous read.
function _wsOpenSocket(
  url: string,
  attempt: WSAttempt | null,
): WebSocket {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  if (attempt !== null) attempt.track(socket);
  return socket;
}

function _wsCloseSocket(
  socket: WebSocket,
  attempt: WSAttempt | null,
): void {
  if (attempt !== null) attempt.untrack(socket);
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
  try {
    socket.close();
  } catch { /* ignore */ }
}

// Resolves when the socket opens; rejects if it closes or errors first.
function _wsWaitOpen(socket: WebSocket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("WebSocket error"));
    socket.onclose = (event) =>
      reject(
        new Error(
          "WebSocket closed" +
            (event != null && typeof event.reason === "string" &&
                event.reason.length > 0 ?
              ": " + event.reason :
              ""),
        ),
      );
  });
}

// Resolves to the next message as a Uint8Array, or null if the socket closes
// first. A text message is a protocol error. Messages that arrive before the
// caller sets its own handler go to later: Deno can deliver two in a row,
// without running the awaits in between as a browser does.
function _wsNextMessage(
  socket: WebSocket,
  later: unknown[] | null = null,
): Promise<Uint8Array | null> {
  return new Promise<Uint8Array | null>((resolve, reject) => {
    socket.onmessage = (event) => {
      socket.onmessage = later === null ?
        null :
        (next) => later.push(next.data);
      if (!(event.data instanceof ArrayBuffer)) {
        reject(new Error("unexpected text message from server"));
        return;
      }

      resolve(new Uint8Array(event.data));
    };
    socket.onerror = () => resolve(null);
    socket.onclose = () => resolve(null);
  });
}

// Lobby requests
//
// One request per socket to <base>/lobby, in the lobby's framed format
// [type:1][length:2][data], one frame per WebSocket message each way.
function _wsEncodeLobbyFrame(type: number, data: Uint8Array): Uint8Array {
  const frame = new Uint8Array(3 + data.length);
  frame[0] = type;
  frame[1] = data.length & 0xff;
  frame[2] = (data.length >> 8) & 0xff;
  frame.set(data, 3);
  return frame;
}

async function _wsLobbyRequest(
  serverUrl: string,
  type: number,
  data: Uint8Array,
): Promise<WSLobbyFrame> {
  const socket = _wsOpenSocket(wsLobbyURL(serverUrl), null);

  try {
    const opened = await netWithTimeout(
      _wsWaitOpen(socket).then(() => true),
      WS_LOBBY_TIMEOUT_MS,
      false,
    );
    if (opened === false) {
      throw new LobbyTimeoutError("Lobby connection timed out");
    }

    const reply = _wsNextMessage(socket);
    socket.send(_wsEncodeLobbyFrame(type, data));
    const message = await netWithTimeout(reply, WS_LOBBY_TIMEOUT_MS, undefined);
    if (message === undefined) {
      throw new LobbyTimeoutError("Lobby request timed out");
    }
    if (message === null) throw new Error("Connection closed");
    if (message.length < 3) throw new Error("Invalid lobby reply");

    const length = message[1] | (message[2] << 8);
    if (message.length !== 3 + length) throw new Error("Invalid lobby reply");

    return { type: message[0], data: message.subarray(3) };
  } finally {
    _wsCloseSocket(socket, null);
  }
}

function _wsLobbyErrorText(data: Uint8Array): string {
  const text = new TextDecoder().decode(data).trim();
  return text.length > 0 ? text : "Lobby request failed";
}

/** Room list from the lobby, and whether it lists players' rooms at all */
export async function wsQueryRooms(serverUrl: string): Promise<LobbyRooms> {
  if (wsInitialized === false) throw new Error("WebSocket not initialized");

  conDPrintf("Querying rooms from " + wsLobbyURL(serverUrl) + "\n");

  try {
    // Ask for rooms hosted in browsers too when this browser can join them, and
    // for info, so the reply says whether the lobby lists player rooms
    // (apps/lobby/lobby_rtc.ts Lobby_WantsRtcRooms, Lobby_WantsListInfo)
    const request = new TextEncoder().encode(
      typeof RTCPeerConnection !== "undefined" ?
        '{"rtc":true,"info":true}' :
        '{"info":true}',
    );
    const reply = await _wsLobbyRequest(serverUrl, LOBBY_LIST, request);
    if (reply.type === LOBBY_ERROR) {
      throw new Error(_wsLobbyErrorText(reply.data));
    }
    if (reply.type !== LOBBY_ROOMS) {
      throw new Error("Unexpected response type: " + reply.type);
    }

    let body: unknown;
    try {
      body = reply.data.length > 0 ?
        JSON.parse(new TextDecoder().decode(reply.data)) :
        [];
    } catch (e) {
      throw new Error("Failed to parse room list: " + netErrorMessage(e));
    }

    // A bare array is an older lobby, which lists rooms
    const list =
      (Array.isArray(body) ? { publicRooms: true, rooms: body } : body) as
        | Partial<LobbyRooms>
        | null;
    if (
      list === null || typeof list.publicRooms !== "boolean" ||
      Array.isArray(list.rooms) === false
    ) {
      throw new Error("Invalid room list response");
    }

    conDPrintf("Got " + list.rooms.length + " rooms\n");
    return { publicRooms: list.publicRooms, rooms: list.rooms };
  } catch (e) {
    // the lobby's text is untrusted: a line, an escape or a colour byte in
    // it must not reach the console
    conPrintf(
      "WS_QueryRooms error: %s\n",
      netPrintable(netErrorMessage(e), 120),
    );
    throw e;
  }
}

/**
 * Connect to a game server (apps/room-server/) over WebSocket: host is its
 * ws:// or wss:// address, or a host[:port] that wsToWebSocketURL completes.
 */
export async function wsConnect(host: string | null): Promise<QSocket | null> {
  if (wsInitialized === false) {
    conPrintf("WebSocket not initialized\n");
    return null;
  }

  // netConnect's driver loop can pass a null host; there is no address
  if (host === null) return null;

  // clEstablishConnection has just closed the previous connection.
  await wsClosing.wait();

  const url = wsToWebSocketURL(host);
  if (URL.canParse(url) === false) {
    conPrintf("WebSocket: bad address " + host + "\n");
    return netFailConnectToMainMenu(netQuietConnect());
  }

  conPrintf("WebSocket connecting to " + url + "\n");

  const attempt = new NetConnectAttempt<WebSocket>(
    WS_CONNECT_TIMEOUT_MS,
    netQuietConnect(),
  );

  try {
    return await _wsConnectDirect(url, host, attempt);
  } finally {
    attempt.finish();
  }
}

/** Open the game socket, send the hello and wait for the server's reply. */
async function _wsConnectDirect(
  url: string,
  originalHost: string,
  attempt: WSAttempt,
): Promise<QSocket | null> {
  let socket: WebSocket | null = null;

  try {
    socket = _wsOpenSocket(url, attempt);
    await attempt.wait(_wsWaitOpen(socket));

    conPrintf("WebSocket connection established\n");

    // Connect handshake: the server assigns a client slot or says why not
    const early: unknown[] = [];
    const replyPromise = _wsNextMessage(socket, early);
    socket.send(
      netBuildHello(netResumeSecret(netResumeRoom(originalHost))),
    );
    const payload = await attempt.wait(
      netWithTimeout(replyPromise, WS_HANDSHAKE_TIMEOUT_MS, undefined),
    );

    if (payload === undefined) {
      throw new Error("no handshake reply from server");
    }
    if (payload === null) {
      throw new Error("server closed the connection during the handshake");
    }

    const reply = netChannelParseHandshakeReply(
      payload,
      "invalid handshake reply (server may be running an older version)",
    );
    if (reply.ok === false) {
      throw new Error(reply.error);
    }

    if (reply.versionMismatch === true) {
      conDPrintf("Server revision " + reply.version + "\n");
    }

    if (reply.accepted === false) {
      conPrintf("Server refused connection: " + reply.reason + "\n");
      _wsCloseSocket(socket, attempt);
      socket = null;
      if (attempt.quiet === true && reply.reason === NET_REMOVED_REASON) {
        netPort.giveUpReconnect(reply.reason); // no retry will get in
      }
      return netFailConnect(reply.reason, attempt.quiet, true);
    }

    if (attempt.aborted === true) {
      throw new ConnectTimeoutError();
    }

    // No await from here on: the socket is either handed to the caller or
    // never allocated, so a failed connect cannot leak it.
    const sock = netNewQSocket(wsDriverlevel);
    if (sock === null) {
      throw new Error("no free sockets");
    }

    attempt.untrack(socket);

    sock.address = originalHost;
    netChannelInitSocketSequence(sock);

    const conn = new WebSocketConnection(socket);
    conn.connected = true;
    conn.sock = sock;
    sock.driverdata = conn;
    wsConnections.set(sock, conn);

    socket.onopen = null;
    // the server's first message, if it came in with the handshake reply
    for (const data of early) _wsOnMessage(conn, data);
    socket.onmessage = (event) => _wsOnMessage(conn, event.data);
    socket.onerror = () => {
      if (conn.closing !== true && conn.connected === true) {
        conPrintf("WebSocket connection error\n");
        conn.error = new Error("WebSocket error");
      }
    };
    // Per original Quake design: don't set sock.disconnected here. A
    // closed connection makes wsQGetMessage return -1, which leads to
    // hostError -> clDisconnect -> netClose.
    socket.onclose = () => {
      if (conn.closing !== true && conn.connected === true) {
        conPrintf("WebSocket connection closed\n");
      }
      conn.connected = false;
      _wsFinishClose(conn);
    };

    // Connected: a later failure no longer returns to the Join menu
    // (_Datagram_Connect clears m_return_onerror here).
    mClearReturnOnError();
    return sock;
  } catch (error) {
    if (socket !== null) {
      _wsCloseSocket(socket, attempt);
    }

    return netFailCaughtConnect(
      attempt,
      error,
      WS_CONNECT_TIMEOUT_MS,
      "WebSocket",
      "direct connect",
    );
  }
}

/** Queue one received message for wsQGetMessage. */
function _wsOnMessage(conn: WebSocketConnection, raw: unknown): void {
  if (conn.connected !== true) return;

  if (!(raw instanceof ArrayBuffer) || raw.byteLength < WS_CHANNEL_BYTES + 1) {
    _wsProtocolError(conn, "malformed message from server");
    return;
  }

  const bytes = new Uint8Array(raw);
  const channel = bytes[0];
  if (channel !== WS_CHANNEL_RELIABLE && channel !== WS_CHANNEL_UNRELIABLE) {
    _wsProtocolError(conn, "unknown channel " + channel + " from server");
    return;
  }

  if (bytes.length > WS_MAX_MESSAGE_BYTES) {
    if (channel === WS_CHANNEL_UNRELIABLE) {
      if (conn.oversizedLogged !== true) {
        conn.oversizedLogged = true;
        conPrintf(
          "Dropping oversized message from server (" + bytes.length +
            " bytes)\n",
        );
      }
      return;
    }

    _wsProtocolError(
      conn,
      "oversized reliable message (" + bytes.length + " bytes)",
    );
    return;
  }

  const data = bytes.subarray(WS_CHANNEL_BYTES);
  if (conn.sequencer.push(channel === WS_CHANNEL_RELIABLE, data) === false) {
    _wsProtocolError(conn, "receive queue overflow");
  }
}

function _wsProtocolError(conn: WebSocketConnection, reason: string): void {
  conPrintf("WebSocket: " + reason + ", disconnecting\n");
  conn.connected = false;
  conn.error = new Error(reason);
  conn.sequencer.clear();
}

/** Returns 0 = no message, 1 = reliable, 2 = unreliable, -1 = error */
export function wsQGetMessage(sock: QSocket): NetReceived {
  const conn = _wsConnection(sock);
  if (conn == null) return -1;

  const seq = conn.sequencer;
  if (conn.connected !== true && seq.pendingCount === 0) {
    return -1;
  }

  for (;;) {
    const next = seq.nextPacket(sock);
    if (next === null) break;

    // Never let a server-sized payload overflow netMessage (netMessageSet
    // would refuse it and end the connection).
    if (next.payload.length > netMessage.maxsize) {
      if (next.reliable === false) {
        if (conn.oversizedLogged !== true) {
          conn.oversizedLogged = true;
          conPrintf(
            "Dropping oversized message from server (" + next.payload.length +
              " bytes)\n",
          );
        }
        continue;
      }

      _wsProtocolError(
        conn,
        "oversized reliable message from server (" + next.payload.length +
          " bytes)",
      );
      return -1;
    }

    if (netMessageSet(next.payload, next.payload.length) === false) {
      _wsProtocolError(conn, "unreadable message from server");
      return -1;
    }

    return next.reliable === true ? 1 : 2;
  }

  if (conn.connected === true) {
    return 0;
  }

  return -1;
}

function _wsBufferedAmount(conn: WebSocketConnection): number {
  const amount = conn.socket.bufferedAmount;
  return typeof amount === "number" ? amount : 0;
}

/** [channel][magic][sequence][ack][payload] from the send scratch buffer. */
function _wsSendPacket(
  sock: QSocket,
  conn: WebSocketConnection,
  channel: number,
  data: WSMessage,
): void {
  const length = data.cursize;
  wsSendbuf[0] = channel;
  conn.sequencer.writePacketInto(
    sock,
    wsSendbuf,
    wsSendview,
    WS_CHANNEL_BYTES,
    data.data,
    length,
  );
  conn.socket.send(
    wsSendbuf.subarray(0, WS_CHANNEL_BYTES + NET_PACKET_HEADER_BYTES + length),
  );
}

// Common checks before a send; returns false if the connection can't send.
function _wsCheckSendable(conn: WebSocketConnection): boolean {
  if (conn.error !== null) {
    conn.connected = false;
    return false;
  }

  if (conn.socket.readyState !== WS_OPEN) {
    conn.connected = false;
    return false;
  }

  if (_wsBufferedAmount(conn) >= WS_HARD_BUFFERED) {
    conPrintf("WebSocket: send buffer stalled, disconnecting\n");
    conn.connected = false;
    conn.error = new Error("send buffer stalled");
    return false;
  }

  return true;
}

/** Send a reliable message. TCP handles ordering and retransmission. */
export function wsQSendMessage(sock: QSocket, data: WSMessage): NetSent {
  const conn = _wsConnection(sock);
  if (conn == null || conn.connected !== true) return -1;
  if (_wsCheckSendable(conn) === false) return -1;

  if (data.cursize > NET_MAXMESSAGE) {
    conPrintf(
      "WS_QSendMessage: message too large (" + data.cursize + " bytes)\n",
    );
    return -1;
  }

  try {
    _wsSendPacket(sock, conn, WS_CHANNEL_RELIABLE, data);
  } catch (error) {
    conPrintf("WS_QSendMessage error: " + netErrorMessage(error) + "\n");
    conn.connected = false;
    conn.error = error;
    return -1;
  }

  return 1;
}

/**
 * Send an unreliable message on the same stream, or drop it while the socket is
 * backed up (see WS_MAX_UNRELIABLE_BUFFERED).
 */
export function wsSendUnreliableMessage(
  sock: QSocket,
  data: WSMessage,
): NetSent {
  const conn = _wsConnection(sock);
  if (conn == null || conn.connected !== true) {
    conDPrintf("WS_SendUnreliableMessage: no connection\n");
    return -1;
  }

  if (_wsCheckSendable(conn) === false) return -1;

  if (
    data.cursize > NET_MAXMESSAGE ||
    _wsBufferedAmount(conn) >= WS_MAX_UNRELIABLE_BUFFERED
  ) {
    sock.sendSequence = (sock.sendSequence + 1) | 0;
    return 1;
  }

  try {
    _wsSendPacket(sock, conn, WS_CHANNEL_UNRELIABLE, data);
  } catch {
    // Unreliable: a failed send is a dropped message; the next reliable
    // send or the close event reports a dead socket.
  }

  return 1;
}

export function wsCanSendMessage(sock: QSocket): boolean {
  const conn = _wsConnection(sock);
  if (conn == null) return false;

  return conn.connected === true && conn.socket.readyState === WS_OPEN &&
    _wsBufferedAmount(conn) < WS_MAX_RELIABLE_BUFFERED;
}

/**
 * True while connected: a message that can't go out now is dropped by
 * wsSendUnreliableMessage, which still uses up its sequence number.
 */
export function wsCanSendUnreliableMessage(sock: QSocket): boolean {
  const conn = _wsConnection(sock);
  if (conn == null) return false;

  return conn.connected === true && conn.socket.readyState === WS_OPEN;
}

/**
 * Graceful close: stop delivering messages and give the server
 * WS_CLOSE_FLUSH_MS to act on the clc_disconnect already sent and close the
 * socket itself (its close is what wsClosing waits for);
 * then close from this end.
 */
function _wsCloseConnection(conn: WebSocketConnection): void {
  if (conn.closing === true) return;
  conn.closing = true;
  conn.connected = false;
  if (conn.closeFinished !== true) wsClosing.add(conn);

  if (conn.error !== null || conn.socket.readyState !== WS_OPEN) {
    _wsFinishClose(conn);
    return;
  }

  conn.closeTimer = setTimeout(() => {
    conn.closeTimer = null;
    _wsFinishClose(conn);
  }, WS_CLOSE_FLUSH_MS);
}

function _wsFinishClose(conn: WebSocketConnection): void {
  if (conn.closeFinished === true) return;
  conn.closeFinished = true;
  conn.connected = false;

  if (conn.closeTimer !== null) {
    clearTimeout(conn.closeTimer);
    conn.closeTimer = null;
  }

  const socket = conn.socket;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
  try {
    socket.close(1000);
  } catch { /* ignore */ }

  wsClosing.finished(conn);
}

/**
 * Close a connection. The socket is detached at once (netClose frees it
 * straight after); the close finishes in the background.
 */
export function wsClose(sock: QSocket): void {
  const conn = _wsConnection(sock);
  if (conn == null) return;

  _wsCloseConnection(conn);

  wsConnections.delete(sock);
  conn.sock = null;
  sock.driverdata = null;
}

/**
 * Whether this driver has given up on sock's connection (NetDriver.isDead):
 * closed, no longer connected, or failed. A message too large fails a send
 * without it.
 */
export function wsIsDead(sock: QSocket): boolean {
  const conn = _wsConnection(sock);
  return conn === null || conn.connected !== true ||
    (conn.error !== null && conn.error !== undefined);
}

/** The WebSocket entry both hosts pass to netSetBrowserTransports. */
export function wsTransport() {
  return {
    available: () => typeof WebSocket !== "undefined",
    driver: {
      name: "WebSocket",
      initialized: false,
      init: wsInit,
      listen: wsListen,
      connect: wsConnect,
      checkNewConnections: wsCheckNewConnections,
      qGetMessage: wsQGetMessage,
      qSendMessage: wsQSendMessage,
      sendUnreliableMessage: wsSendUnreliableMessage,
      canSendMessage: wsCanSendMessage,
      canSendUnreliableMessage: wsCanSendUnreliableMessage,
      close: wsClose,
      isDead: wsIsDead,
      shutdown: wsShutdown,
    },
    queryRooms: wsQueryRooms,
    toWebSocketURL: wsToWebSocketURL,
    defaultServer: wsDefaultServer,
    lobbyURL: wsLobbyURL,
  };
}
