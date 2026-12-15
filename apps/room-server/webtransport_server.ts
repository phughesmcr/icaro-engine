// WebTransport server driver for Deno
// Handles incoming client connections via WebTransport/HTTP3

import { sysPrintf } from "../../src/platform/sys.ts";
import { joinLog, joinLogConnection } from "../../src/platform/join_log.ts";
import {
  QUIC_CloseEndpoints,
  QUIC_OpenEndpoints,
} from "../../src/platform/deno/quic_listen.ts";
import {
  NET_MAXMESSAGE,
  type NetReceived,
  type NetSent,
  type QSocket,
  WT_MAX_FRAME_PAYLOAD,
  WT_PACKET_HEADER_BYTES,
} from "../../src/net/framing.ts";
import {
  MAX_PENDING_MESSAGES_WT_SERVER,
  MAX_UNRELIABLE_RUN_SERVER,
  netChannelBuildAcceptReply,
  netChannelBuildRejectReply,
  netChannelEnsureSequencer,
  netChannelFramePacket,
  netChannelInitSocketSequence,
  NetChannelSequencer,
  netChannelValidateClientHello,
  type PendingPacket,
} from "../../src/net/channel.ts";
import {
  connectionLost,
  joinLogBadHello,
  ServerAccept,
  type SocketAllocator,
  type SocketFreer,
} from "./connection_accept.ts";

// Server configuration
let serverPort = 4433;
// -ip: the one address to bind, or null for the wildcards (quic_listen.ts)
let serverHostname: string | null = null;
let certFile = "cert.pem";
let keyFile = "key.pem";

// Minimal structural types so tests can drive the driver with in-memory fakes.
interface BidiStream {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface WebTransportLike {
  ready: Promise<unknown>;
  closed: Promise<unknown>;
  incomingBidirectionalStreams: ReadableStream<BidiStream>;
  datagrams?: {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
    maxDatagramSize?: number;
  } | null;
  close(info?: unknown): void;
}

interface ClientConnection {
  id: number;
  webTransport: WebTransportLike;
  address: string;
  ip: string;
  sock: QSocket | null;
  reliableWriter: WritableStreamDefaultWriter<Uint8Array> | null;
  reliableReader: ReadableStreamDefaultReader<Uint8Array> | null;
  datagramWriter: WritableStreamDefaultWriter<Uint8Array> | null;
  datagramReader: ReadableStreamDefaultReader<Uint8Array> | null;
  // The session's datagram stream, for its live maxDatagramSize
  datagramStream: { maxDatagramSize?: number } | null;
  maxDatagramSize: number;
  sequencer: NetChannelSequencer;
  pendingMessages: PendingPacket[];
  // Game-facing state: false once the connection is dead or being closed.
  connected: boolean;
  // WT_Close was called: flushing the reliable queue before closing.
  closing: boolean;
  // The transport itself is gone; nothing more can be written.
  dead: boolean;
  closeFinished: boolean;
  closeFlushed: boolean;
  reliableReaderEnded: boolean;
  closeTimer: ReturnType<typeof setTimeout> | null;
  pendingAcceptTimer: ReturnType<typeof setTimeout> | null;
  // Resolves a reader that paused because pendingMessages is full.
  readResume: (() => void) | null;
  lastMessageTime: number;
  reliableWriteQueue: Uint8Array[];
  reliableWriteInFlight: boolean;
  unreliableQueuedPacket: Uint8Array | null;
  unreliableWriteInFlight: boolean;
  unreliableWriteStartedAt: number;
  datagramCooldownUntil: number;
  outboundDatagramsEnabled: boolean;
  pendingReliableWrites: number;
  pendingUnreliableWrites: number;
  oversizedDatagramLogged: boolean;
  oversizedInboundLogged: boolean;
  // Releases the session's limit slot; called once when the close finishes.
  releaseSession: (() => void) | null;
}

// Every connection that has finished the handshake and is not fully closed
const liveConnections = new Set<ClientConnection>();

// QUIC endpoints (IPv6 and/or IPv4, see quic_listen.ts)
let quicEndpoints: Deno.QuicEndpoint[] | null = null;

// Connection ID counter
let nextConnectionId = 1;

// Session limits (NET-2). A session is counted from QUIC accept until its
// transport closes; "handshaking" covers the time before a slot is assigned.
// Timeouts can be shortened through WT_SetConfig (tests do).
let WT_HANDSHAKE_TIMEOUT_MS = 10000;
// A socket handed out (accept.pending) longer than this is closed.
let WT_PENDING_ACCEPT_TIMEOUT_MS = 30000;
// Bounded wait for the final reliable frames (disconnect reason) on close.
let WT_CLOSE_FLUSH_MS = 1000;

// Inbound queue. Readers pause (QUIC flow control then throttles the peer)
// instead of disconnecting when the game loop falls behind, for example
// during a map load. A run of unreliable messages (moves) is kept up to
// MAX_UNRELIABLE_RUN_SERVER long.
const MAX_PENDING_MESSAGES = MAX_PENDING_MESSAGES_WT_SERVER;
const RESUME_PENDING_MESSAGES = 128;

// Write backpressure limits.
// - Reliable: queued and written in order, one in-flight write at a time.
// - Unreliable: per connection, single flight, one queued "latest" datagram.
//   A connection whose datagram write stalls or times out sends its
//   unreliable traffic on the reliable stream for a cooldown, then retries.
const MAX_PENDING_WRITES_UNRELIABLE = 2;
const MAX_PENDING_WRITES_RELIABLE = 64;
// Unreliable traffic rerouted onto the reliable stream is dropped beyond this
// backlog so it can never push a client into the reliable disconnect limit.
const MAX_UNRELIABLE_ON_RELIABLE = 8;
const WT_DATAGRAM_STALL_MS = 1000;
const WT_DATAGRAM_COOLDOWN_MS = 5000;

// Yield to the macrotask queue so setInterval (game loop) can run.
// reader.read() resolves via microtasks which can cascade without yielding.
// setTimeout(resolve, 0) ensures the game loop's setInterval gets a chance to fire.
function _yieldAfterRead(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function _isTimeoutLikeError(error: unknown): boolean {
  const msg = String(error).toLowerCase();
  return msg.includes("timed out") || msg.includes("timeout");
}

function _buildSequencedPacket(
  sock: QSocket,
  data: Uint8Array,
  dataLength: number,
): Uint8Array {
  const conn = accept.conn(sock);
  const seq = conn === null ?
    new NetChannelSequencer() :
    netChannelEnsureSequencer(conn);
  return seq.buildPacket(sock, data, dataLength);
}

function _disableOutboundDatagrams(
  conn: ClientConnection,
  reason: string,
): void {
  if (conn.outboundDatagramsEnabled === false) {
    return;
  }

  conn.outboundDatagramsEnabled = false;
  conn.unreliableQueuedPacket = null;

  _updatePendingWriteCounts(conn);
  sysPrintf(
    "WT_SendUnreliableMessage: disabling outbound datagrams for %s (%s)\n",
    conn.address,
    reason,
  );
}

// Session limits, the socket allocator (netNewQSocket, injected by
// game_server.ts) and the sockets handed out but not yet accepted
// (connection_accept.ts, shared with the WebSocket driver)
const accept = new ServerAccept<ClientConnection>(
  (conn) => _closeConnection(conn),
  (conn) => _resumeAfterShift(conn),
);

/** Set the socket allocator. */
export function WT_SetSocketAllocator(allocator: SocketAllocator | null): void {
  accept.allocator = allocator;
}

/**
 * Sockets handed out but not yet accepted; the WebSocket driver's allocator
 * adds them to its own count (game_server.ts).
 */
export function WT_GetPendingConnectionCount(): number {
  return accept.pending.length;
}

/** Set the socket freer. */
export function WT_SetSocketFreer(freer: SocketFreer | null): void {
  accept.freer = freer;
}

/**
 * Initialize the WebTransport server driver
 */
export function WT_Init(): boolean {
  sysPrintf("WebTransport server driver initialized\n");
  return true;
}

/**
 * Shutdown the WebTransport server driver
 */
export function WT_Shutdown(): void {
  sysPrintf("WebTransport server driver shutting down\n");

  if (quicEndpoints !== null) {
    QUIC_CloseEndpoints(quicEndpoints);
    quicEndpoints = null;
  }

  // Close all connections immediately (the process is going away)
  for (const conn of Array.from(liveConnections)) {
    conn.connected = false;
    conn.closing = true;
    _finishClose(conn);
  }
}

// Store cert/key for listen()
let serverCert = "";
let serverKey = "";

/**
 * Start or stop listening for connections.
 * Resolves to false if the listener could not be started (for example the
 * port is in use or the certificate can't be read), true otherwise.
 */
export async function WT_Listen(state: boolean): Promise<boolean> {
  if (state) {
    if (quicEndpoints !== null) return true; // Already listening

    try {
      // Read TLS certificate and key
      serverCert = await Deno.readTextFile(certFile);
      serverKey = await Deno.readTextFile(keyFile);

      // Create QUIC endpoints. Browsers may resolve localhost to ::1, so
      // listen on IPv6 as well as IPv4.
      const bound = QUIC_OpenEndpoints(serverPort, undefined, serverHostname);
      quicEndpoints = bound.endpoints;

      sysPrintf(
        "WebTransport server listening on port " + serverPort + " on " +
          bound.description + "\n",
      );

      // Start accepting connections in background
      for (const endpoint of quicEndpoints) {
        _acceptConnections(quicEndpoints, endpoint);
      }
      return true;
    } catch (error) {
      sysPrintf(
        "Failed to start WebTransport listener: " +
          (error as Error).message +
          "\n",
      );
      return false;
    }
  }

  if (quicEndpoints !== null) {
    QUIC_CloseEndpoints(quicEndpoints);
    quicEndpoints = null;
    sysPrintf("WebTransport server stopped listening\n");
  }
  return true;
}

/**
 * Background task to accept incoming connections on one endpoint. It runs
 * until WT_Listen(false) or WT_Shutdown replaces the endpoint set it belongs to.
 */
async function _acceptConnections(
  endpoints: Deno.QuicEndpoint[],
  endpoint: Deno.QuicEndpoint,
): Promise<void> {
  try {
    // Get listener from endpoint with TLS options
    const listener = endpoint.listen({
      cert: serverCert,
      key: serverKey,
      alpnProtocols: ["h3"], // HTTP/3 for WebTransport
    });

    // Accept connections using listener.accept() which returns QuicConn directly
    while (quicEndpoints === endpoints) {
      try {
        // Use listener.accept() to get QuicConn directly
        const conn = await listener.accept();

        const remoteAddr = conn.remoteAddr;
        const address = remoteAddr.hostname + ":" + remoteAddr.port;
        joinLogConnection("Connection from", address);

        _handleIncomingSession(
          // @ts-ignore - unstable API
          () => Deno.upgradeWebTransport(conn) as Promise<WebTransportLike>,
          address,
          remoteAddr.hostname,
          () => {
            try {
              conn.close();
            } catch { /* ignore */ }
          },
        );
      } catch (error) {
        if (quicEndpoints === endpoints) {
          // Among them a client that turned down the server's certificate
          joinLog(
            "Join refused",
            "",
            "QUIC connection failed",
            (error as Error).message,
          );
          // Delay before retrying to prevent 100% CPU spin if accept() fails repeatedly
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    }
  } catch (error) {
    if (quicEndpoints === endpoints) {
      joinLog(
        "Join refused",
        "",
        "the WebTransport listener stopped",
        (error as Error).message,
      );
    }
  }
}

interface Deadline {
  promise: Promise<never>;
  cancel(): void;
  /** True once promise has rejected, rather than been cancelled. */
  expired(): boolean;
}

function _deadline(ms: number, message: string): Deadline {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let expired = false;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timer = null;
      expired = true;
      reject(new Error(message));
    }, ms);
  });
  promise.catch(() => {});
  return {
    promise,
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    expired: () => expired,
  };
}

function _race<T>(promise: Promise<T>, deadline: Deadline): Promise<T> {
  promise.catch(() => {});
  return Promise.race([promise, deadline.promise]);
}

/**
 * Upgrade, handshake and register one incoming session. Every exit path
 * releases the session slot, and the handshake is bounded by a deadline.
 * Resolves once the session is either registered or closed.
 */
async function _handleIncomingSession(
  upgrade: () => Promise<WebTransportLike>,
  address: string,
  ip: string,
  abortRaw: () => void,
): Promise<void> {
  const slot = accept.reserve(ip);
  if (slot === null) {
    abortRaw();
    return;
  }

  const deadline = _deadline(
    WT_HANDSHAKE_TIMEOUT_MS,
    "handshake timed out",
  );
  let wt: WebTransportLike | null = null;
  const upgrading = upgrade();

  try {
    try {
      wt = await _race(upgrading, deadline);
    } catch (error) {
      // An upgrade that completes after the deadline is closed straight away.
      upgrading.then((late) => {
        try {
          late.close();
        } catch { /* ignore */ }
      }, () => {});
      throw error;
    }
    const session = wt;
    // Released whenever the transport ends, however that happens.
    session.closed.then(
      () => slot.release(),
      () => slot.release(),
    );
    await _handleWebTransportSession(
      session,
      address,
      ip,
      deadline,
      () => slot.release(),
    );
  } catch (error) {
    if (deadline.expired()) {
      joinLog("Join refused", address, "no handshake before the timeout");
    } else {
      joinLog(
        "Join dropped",
        address,
        "the handshake failed",
        (error as Error).message,
      );
    }
    if (wt !== null) {
      try {
        wt.close();
      } catch { /* ignore */ }
    } else {
      abortRaw();
      slot.release();
    }
  } finally {
    deadline.cancel();
    slot.endHandshake();
  }
}

function _newConnection(
  wt: WebTransportLike,
  address: string,
  ip: string,
): ClientConnection {
  const sequencer = new NetChannelSequencer({
    maxUnreliableRun: MAX_UNRELIABLE_RUN_SERVER,
  });
  return {
    id: nextConnectionId++,
    webTransport: wt,
    address,
    ip,
    sock: null,
    reliableWriter: null,
    reliableReader: null,
    datagramWriter: null,
    datagramReader: null,
    datagramStream: null,
    maxDatagramSize: 0,
    sequencer,
    pendingMessages: sequencer.pendingMessages,
    connected: true,
    closing: false,
    dead: false,
    closeFinished: false,
    closeFlushed: false,
    reliableReaderEnded: false,
    closeTimer: null,
    pendingAcceptTimer: null,
    readResume: null,
    lastMessageTime: Date.now(),
    reliableWriteQueue: [],
    reliableWriteInFlight: false,
    unreliableQueuedPacket: null,
    unreliableWriteInFlight: false,
    unreliableWriteStartedAt: 0,
    datagramCooldownUntil: 0,
    outboundDatagramsEnabled: true,
    pendingReliableWrites: 0,
    pendingUnreliableWrites: 0,
    oversizedDatagramLogged: false,
    oversizedInboundLogged: false,
    releaseSession: null,
  };
}

/**
 * Handle an already-upgraded WebTransport session: wait for the first
 * stream and the client hello, then either assign a socket or reject.
 */
async function _handleWebTransportSession(
  wt: WebTransportLike,
  address: string,
  ip: string,
  deadline: Deadline,
  releaseSession: () => void,
): Promise<void> {
  await _race(wt.ready, deadline);

  const conn = _newConnection(wt, address, ip);
  conn.releaseSession = releaseSession;
  liveConnections.add(conn);
  wt.closed.then(
    () => _onTransportClosed(conn),
    () => _onTransportClosed(conn),
  );

  // Accept the first bidirectional stream (reliable channel)
  const streamReader = wt.incomingBidirectionalStreams.getReader();
  let stream: BidiStream | undefined;
  try {
    const result = await _race(streamReader.read(), deadline);
    stream = result.done ? undefined : result.value;
  } finally {
    try {
      streamReader.releaseLock();
    } catch { /* ignore */ }
  }

  if (!stream) {
    joinLog("Join dropped", address, "closed before the handshake");
    _closeConnection(conn);
    return;
  }

  conn.reliableWriter = stream.writable.getWriter();
  conn.reliableReader = stream.readable.getReader();

  // Connect handshake: the first frame must be a client hello.
  const helloBytes = await _race(
    _readFramedMessage(conn.reliableReader),
    deadline,
  );
  const hello = netChannelValidateClientHello(helloBytes);
  if (!hello.ok) {
    if (helloBytes === null) {
      joinLog("Join dropped", address, "closed before the handshake");
    } else {
      joinLogBadHello(address, hello.version);
    }
    _rejectConnection(conn, hello.rejectReason);
    return;
  }

  // Unreliable channel via WebTransport datagrams
  const datagrams = wt.datagrams;
  if (!datagrams) {
    joinLog("Join refused", address, "no WebTransport datagrams");
    _rejectConnection(conn, "WebTransport datagrams unavailable");
    return;
  }

  if (conn.dead) {
    joinLog("Join dropped", address, "closed before the handshake");
    _closeConnection(conn);
    return;
  }

  // Create a socket for this game connection. The allocator counts sockets
  // still waiting to be accepted, so it never hands out more sockets than
  // there are free client slots (NET-1).
  const sock = accept.newSocket();
  if (!sock) {
    joinLog("Join refused", address, "server is full");
    _rejectConnection(conn, "Server is full");
    return;
  }

  conn.datagramWriter = datagrams.writable.getWriter();
  conn.datagramReader = datagrams.readable.getReader();
  conn.datagramStream = datagrams;

  sock.address = conn.address;
  sock.driverdata = conn;
  sock.connecttime = performance.now() / 1000;
  sock.lastMessageTime = performance.now() / 1000;
  netChannelInitSocketSequence(sock);
  conn.sock = sock;
  _refreshMaxDatagramSize(conn);

  _queueReliableFrame(conn, netChannelBuildAcceptReply(true));

  accept.handOut(sock, conn, WT_PENDING_ACCEPT_TIMEOUT_MS);

  _startBackgroundReaders(conn);
}

function _rejectConnection(conn: ClientConnection, reason: string): void {
  if (conn.reliableWriter !== null && !conn.dead) {
    _queueReliableFrame(conn, netChannelBuildRejectReply(reason, true));
  }
  _closeConnection(conn);
}

/** nextPacket's onAfterShift: resumes a paused reader once the queue drains */
function _resumeAfterShift(conn: ClientConnection): void {
  if (
    conn.readResume != null &&
    conn.sequencer.pendingCount <= RESUME_PENDING_MESSAGES
  ) {
    _wakeReader(conn);
  }
}

function _wakeReader(conn: ClientConnection): void {
  const resume = conn.readResume;
  if (resume != null) {
    conn.readResume = null;
    resume();
  }
}

function _pushPendingMessage(
  conn: ClientConnection,
  reliable: boolean,
  data: Uint8Array,
): void {
  conn.sequencer.push(reliable, data);
}

/**
 * Start background readers for reliable stream + unreliable datagrams.
 */
function _startBackgroundReaders(
  conn: ClientConnection,
): void {
  // Read reliable messages from the first bidirectional stream
  (async () => {
    let cleanEnd = false;
    try {
      while (conn.connected && conn.reliableReader) {
        // Backpressure: stop reading until the game loop catches up.
        if (conn.pendingMessages.length >= MAX_PENDING_MESSAGES) {
          await new Promise<void>((resolve) => {
            conn.readResume = resolve;
          });
          continue;
        }

        const data = await _readFramedMessage(conn.reliableReader);
        if (data === null) {
          cleanEnd = true;
          break;
        }

        if (conn.connected) {
          _pushPendingMessage(conn, true, data);
          conn.lastMessageTime = Date.now();
        }

        // Yield to macrotask queue after reading so the game loop can run
        await _yieldAfterRead();
      }
    } catch (error) {
      if (conn.connected) {
        sysPrintf(
          "Reliable reader error for %s: %s\n",
          conn.address,
          String(error),
        );
        if (String(error).includes("oversized reliable frame")) {
          connectionLost(conn, "oversized message");
        }
      }
    }
    if (conn.connected) {
      if (cleanEnd) {
        sysPrintf("Client %s closed its stream\n", conn.address);
      }
      // A finished reader means the peer is gone (NET-2).
      connectionLost(conn, "the connection closed");
    }
    conn.reliableReaderEnded = true;
    try {
      conn.reliableReader?.releaseLock();
    } catch { /* ignore */ }
    _maybeFinishClose(conn);
  })();

  // Read unreliable messages from datagrams
  (async () => {
    try {
      while (conn.connected && conn.datagramReader) {
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await conn.datagramReader.read();
        } catch (error) {
          if (_isTimeoutLikeError(error)) {
            // WebTransport datagram reads can timeout when no moves arrive yet.
            // Keep the connection alive and continue polling.
            await _yieldAfterRead();
            continue;
          }
          throw error;
        }

        const { value, done } = result;
        if (done) {
          // The datagram stream only ends with the session.
          connectionLost(conn, "the connection closed");
          break;
        }
        if (value === undefined || value.length === 0) {
          // Some runtimes can surface empty datagrams repeatedly.
          // Yield here to avoid microtask spin that starves timers.
          await _yieldAfterRead();
          continue;
        }

        if (value.length > WT_MAX_FRAME_PAYLOAD) {
          if (!conn.oversizedInboundLogged) {
            conn.oversizedInboundLogged = true;
            sysPrintf(
              "Dropping oversized datagram (%d bytes) from %s\n",
              value.length,
              conn.address,
            );
          }
          continue;
        }

        if (conn.connected) {
          _pushPendingMessage(conn, false, new Uint8Array(value));
          conn.lastMessageTime = Date.now();
        }

        // Yield to macrotask queue after reading so the game loop can run
        await _yieldAfterRead();
      }
    } catch (error) {
      if (conn.connected) {
        sysPrintf(
          "Datagram reader error for %s: %s\n",
          conn.address,
          String(error),
        );
        connectionLost(conn, "the connection closed");
      }
    }
    // Release the reader lock when done
    try {
      conn.datagramReader?.releaseLock();
    } catch { /* ignore */ }
  })();
}

/**
 * Read a framed message from the stream
 * Frame format: [length:2][data:N]
 * Returns: Uint8Array or null on EOF. Throws on oversized frames.
 */
const _emptyMessage = new Uint8Array(0);
async function _readFramedMessage(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<Uint8Array | null> {
  // Read header (2 bytes)
  const header = await _readExact(reader, 2);
  if (header === null) {
    return null;
  }

  const length = header[0] | (header[1] << 8);

  if (length === 0) {
    return _emptyMessage;
  }

  if (length > WT_MAX_FRAME_PAYLOAD) {
    throw new Error(
      "oversized reliable frame (" + length + " bytes, max " +
        WT_MAX_FRAME_PAYLOAD + ")",
    );
  }

  // Read message data
  return await _readExact(reader, length);
}

// Buffer for leftover bytes from previous reads (per-reader tracking)
const _readerBuffers = new WeakMap<
  ReadableStreamDefaultReader<Uint8Array>,
  { data: Uint8Array | null; offset: number }
>();

function _getReaderBuffer(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): { data: Uint8Array | null; offset: number } {
  let buf = _readerBuffers.get(reader);
  if (!buf) {
    buf = { data: null, offset: 0 };
    _readerBuffers.set(reader, buf);
  }
  return buf;
}

/**
 * Read exactly n bytes from a reader, with buffering for leftover bytes.
 * Always copies data into a new Uint8Array to avoid holding references to
 * QUIC stream internal buffers (which can cause buffer starvation and
 * event loop freezes in Deno's QUIC stack).
 */
async function _readExact(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  n: number,
): Promise<Uint8Array | null> {
  const buf = _getReaderBuffer(reader);
  const output = new Uint8Array(n);
  let offset = 0;

  // Drain leftover bytes from previous read
  if (buf.data !== null) {
    const available = buf.data.length - buf.offset;
    const bytesToCopy = Math.min(available, n);
    output.set(buf.data.subarray(buf.offset, buf.offset + bytesToCopy), 0);
    offset = bytesToCopy;
    buf.offset += bytesToCopy;

    if (buf.offset >= buf.data.length) {
      buf.data = null;
      buf.offset = 0;
    }
  }

  // Read from stream until we have n bytes
  while (offset < n) {
    let readResult: ReadableStreamReadResult<Uint8Array>;
    try {
      readResult = await reader.read();
    } catch (error) {
      if (_isTimeoutLikeError(error)) {
        await _yieldAfterRead();
        continue;
      }
      throw error;
    }

    const { value, done } = readResult;
    if (done) return null;
    if (value === undefined || value.length === 0) return null;

    const bytesToCopy = Math.min(value.length, n - offset);
    output.set(value.subarray(0, bytesToCopy), offset);
    offset += bytesToCopy;

    // Save leftover bytes for next call
    if (bytesToCopy < value.length) {
      buf.data = value;
      buf.offset = bytesToCopy;
    }
  }

  return output;
}

/**
 * The transport closed or errored.
 *
 * Per original Quake design (net_main.c):
 * - sock.disconnected is ONLY set by netFreeQSocket (after freeing)
 * - We should NOT set it here for sockets assigned to clients
 * - Just set conn.connected = false, which makes WT_QGetMessage return -1
 * - This triggers svDropClient -> netClose -> WT_Close + netFreeQSocket
 *
 * Exception: sockets still in accept.pending were never assigned to a client,
 * so we must clean them up directly (including setting disconnected and freeing).
 *
 * WT_Close detaches the socket before the transport closes, so this only
 * touches the socket while it still points at this connection.
 */
function _onTransportClosed(conn: ClientConnection): void {
  conn.dead = true;
  const sock = conn.sock;
  if (sock !== null && sock.driverdata === conn) {
    _handleConnectionDeath(sock, conn);
  } else {
    conn.connected = false;
    _finishClose(conn);
  }
}

function _handleConnectionDeath(sock: QSocket, conn: ClientConnection): void {
  if (sock.driverdata !== conn) {
    return;
  }

  connectionLost(conn, "the connection closed");
  conn.dead = true;
  conn.reliableWriteQueue.length = 0;
  conn.unreliableQueuedPacket = null;
  conn.outboundDatagramsEnabled = false;
  _updatePendingWriteCounts(conn);
  _wakeReader(conn);

  // Cancel readers to unblock any stuck reader.read() calls in _readExact.
  // Without this, reader loops can spin indefinitely after the transport closes.
  try {
    if (conn.reliableReader) {
      conn.reliableReader.cancel().catch(() => {});
    }
    if (conn.datagramReader) {
      conn.datagramReader.cancel().catch(() => {});
    }
  } catch { /* ignore */ }

  // Check if socket is still in pending queue (never assigned to a client)
  const pendingIdx = accept.pending.indexOf(sock);
  if (pendingIdx !== -1) {
    // Socket never made it to a client slot - clean up directly
    joinLog(
      "Join dropped",
      conn.address,
      "closed before the server took the connection",
    );
    accept.pending.splice(pendingIdx, 1);
    _clearPendingAcceptTimer(conn);
    sock.driverdata = null;
    conn.sock = null;

    // Free the socket back to the engine (only for pending sockets)
    accept.free(sock);
    _finishClose(conn);
  }
  // For sockets already assigned to clients:
  // - DON'T set sock.disconnected = true (would skip netClose cleanup)
  // - conn.connected = false makes WT_QGetMessage return -1
  // - This triggers svDropClient -> netClose -> WT_Close + netFreeQSocket
}

function _clearPendingAcceptTimer(conn: ClientConnection): void {
  if (conn.pendingAcceptTimer !== null) {
    clearTimeout(conn.pendingAcceptTimer);
    conn.pendingAcceptTimer = null;
  }
}

/**
 * Begin a graceful close: stop delivering messages to the game, flush the
 * queued reliable frames (the disconnect reason), send FIN, and close the
 * transport once the peer has reacted or WT_CLOSE_FLUSH_MS has passed.
 */
function _closeConnection(conn: ClientConnection): void {
  if (conn.closing) return;
  conn.closing = true;
  conn.connected = false;
  _clearPendingAcceptTimer(conn);
  conn.unreliableQueuedPacket = null;
  conn.outboundDatagramsEnabled = false;
  _updatePendingWriteCounts(conn);
  _wakeReader(conn);

  try {
    conn.datagramReader?.cancel().catch(() => {});
  } catch { /* ignore */ }

  if (conn.dead || conn.reliableWriter === null) {
    _finishClose(conn);
    return;
  }

  conn.closeTimer = setTimeout(() => {
    conn.closeTimer = null;
    _finishClose(conn);
  }, WT_CLOSE_FLUSH_MS);

  if (!conn.reliableWriteInFlight) {
    _pumpReliableWrites(conn);
  }
}

function _maybeFinishClose(conn: ClientConnection): void {
  if (
    conn.closing && conn.closeFlushed &&
    (conn.reliableReaderEnded || conn.reliableReader === null || conn.dead)
  ) {
    _finishClose(conn);
  }
}

function _finishClose(conn: ClientConnection): void {
  if (conn.closeFinished) return;
  conn.closeFinished = true;
  conn.connected = false;
  conn.dead = true;
  _clearPendingAcceptTimer(conn);
  if (conn.closeTimer !== null) {
    clearTimeout(conn.closeTimer);
    conn.closeTimer = null;
  }
  conn.reliableWriteQueue.length = 0;
  conn.unreliableQueuedPacket = null;
  _updatePendingWriteCounts(conn);
  _wakeReader(conn);

  try {
    conn.reliableReader?.cancel().catch(() => {});
  } catch { /* ignore */ }
  try {
    conn.datagramReader?.cancel().catch(() => {});
  } catch { /* ignore */ }
  conn.reliableWriter = null;
  conn.datagramWriter = null;

  try {
    conn.webTransport.close();
  } catch { /* ignore */ }

  liveConnections.delete(conn);
  const release = conn.releaseSession;
  conn.releaseSession = null;
  if (release !== null) release();
  joinLogConnection("Connection closed:", conn.address);
}

/**
 * Search for hosts (server doesn't search)
 */
export function WT_SearchForHosts(_xmit: boolean): void {
  // Server doesn't search for other servers
}

/**
 * Connect (server doesn't connect out)
 */
export function WT_Connect(_host: string): null {
  // Server doesn't connect to other servers
  return null;
}

/** The next accepted session's socket, or null. */
export function WT_CheckNewConnections(): QSocket | null {
  return accept.checkNewConnections();
}

/** Get a message: 0 = none, 1 = reliable, 2 = unreliable, -1 = dead. */
export function WT_QGetMessage(sock: QSocket): NetReceived {
  return accept.getMessage(sock);
}

function _updatePendingWriteCounts(conn: ClientConnection): void {
  conn.pendingReliableWrites = conn.reliableWriteQueue.length +
    (conn.reliableWriteInFlight ? 1 : 0);

  if (conn.outboundDatagramsEnabled === false || conn.datagramWriter === null) {
    conn.pendingUnreliableWrites = 0;
    return;
  }

  conn.pendingUnreliableWrites = (conn.unreliableWriteInFlight ? 1 : 0) +
    (conn.unreliableQueuedPacket !== null ? 1 : 0);
}

function _canWriteReliable(conn: ClientConnection): boolean {
  return !conn.dead && conn.reliableWriter !== null &&
    (conn.connected || conn.closing);
}

function _queueReliableFrame(conn: ClientConnection, frame: Uint8Array): void {
  conn.reliableWriteQueue.push(frame);
  _updatePendingWriteCounts(conn);
  _pumpReliableWrites(conn);
}

function _pumpReliableWrites(conn: ClientConnection): void {
  if (!_canWriteReliable(conn) || conn.reliableWriteInFlight) {
    return;
  }

  conn.reliableWriteInFlight = true;
  _updatePendingWriteCounts(conn);

  (async () => {
    while (_canWriteReliable(conn)) {
      const frame = conn.reliableWriteQueue.shift();
      if (frame === undefined) {
        break;
      }

      _updatePendingWriteCounts(conn);

      try {
        await conn.reliableWriter!.write(frame);
      } catch (err) {
        if (!conn.dead) {
          sysPrintf(
            "WT_QSendMessage: write FAILED: %s\n",
            (err as Error).message,
          );
        }
        connectionLost(conn, "sending to it failed");
        conn.dead = true;
        break;
      }
    }

    conn.reliableWriteInFlight = false;
    _updatePendingWriteCounts(conn);

    if (conn.closing && !conn.closeFinished) {
      if (conn.reliableWriteQueue.length > 0 && _canWriteReliable(conn)) {
        _pumpReliableWrites(conn);
        return;
      }
      // Everything queued has been written: send FIN, then wait for the peer.
      const writer = conn.reliableWriter;
      if (writer !== null && !conn.dead) {
        try {
          await writer.close();
        } catch { /* ignore */ }
      }
      conn.closeFlushed = true;
      _maybeFinishClose(conn);
      return;
    }

    // Covers a race where data was queued between shift() and inFlight=false.
    if (_canWriteReliable(conn) && conn.reliableWriteQueue.length > 0) {
      _pumpReliableWrites(conn);
    }
  })();
}

function _datagramLaneUsable(conn: ClientConnection): boolean {
  if (
    conn.outboundDatagramsEnabled === false ||
    conn.datagramWriter === null
  ) {
    return false;
  }

  const now = performance.now();
  if (now < conn.datagramCooldownUntil) {
    return false;
  }

  // A write that has not completed for a long time means this client's
  // datagram path is stalled; reroute until it settles.
  if (
    conn.unreliableWriteInFlight &&
    now - conn.unreliableWriteStartedAt > WT_DATAGRAM_STALL_MS
  ) {
    return false;
  }

  return true;
}

function _pumpUnreliableWrites(conn: ClientConnection): void {
  if (
    conn.unreliableWriteInFlight || conn.datagramWriter === null ||
    !conn.connected
  ) {
    return;
  }

  const packet = conn.unreliableQueuedPacket;
  if (packet === null) {
    return;
  }

  conn.unreliableQueuedPacket = null;
  conn.unreliableWriteInFlight = true;
  conn.unreliableWriteStartedAt = performance.now();
  _updatePendingWriteCounts(conn);

  const onDone = (error: unknown) => {
    conn.unreliableWriteInFlight = false;

    if (error !== null && conn.connected) {
      if (_isTimeoutLikeError(error)) {
        // Datagram write timeouts are observed in Deno under load. Send
        // unreliable traffic on the reliable stream for a while, then retry
        // datagrams instead of giving up on them for good.
        conn.datagramCooldownUntil = performance.now() +
          WT_DATAGRAM_COOLDOWN_MS;
        conn.unreliableQueuedPacket = null;
      } else {
        _disableOutboundDatagrams(conn, String(error));
      }
    }

    _updatePendingWriteCounts(conn);

    if (conn.unreliableQueuedPacket !== null && _datagramLaneUsable(conn)) {
      _pumpUnreliableWrites(conn);
    }
  };

  try {
    conn.datagramWriter.write(packet).then(() => onDone(null), onDone);
  } catch (error) {
    onDone(error);
  }
}

/**
 * Send a reliable message.
 */
export function WT_QSendMessage(
  sock: QSocket,
  data: { data: Uint8Array; cursize: number },
): NetSent {
  const conn = accept.conn(sock);
  if (!conn || !conn.connected || !conn.reliableWriter) {
    return -1;
  }

  // Backpressure: if too many reliable writes are queued, connection is dead/zombie.
  const pendingReliable = conn.reliableWriteQueue.length +
    (conn.reliableWriteInFlight ? 1 : 0);
  if (pendingReliable >= MAX_PENDING_WRITES_RELIABLE) {
    sysPrintf(
      "WT_QSendMessage: %d reliable pending writes for %s, disconnecting\n",
      pendingReliable,
      conn.address,
    );
    connectionLost(conn, "it stopped reading");
    return -1;
  }

  // A bigger one would not fit the frame's 16-bit length (WT_MAX_FRAME_PAYLOAD)
  if (data.cursize > NET_MAXMESSAGE) {
    sysPrintf(
      "WT_QSendMessage: %d-byte message for %s is over NET_MAXMESSAGE\n",
      data.cursize,
      conn.address,
    );
    return -1;
  }

  const packet = _buildSequencedPacket(sock, data.data, data.cursize);

  // Frame the message: [length:2][data:N]
  _queueReliableFrame(conn, netChannelFramePacket(packet));

  return 1;
}

// Send unreliable data on the reliable stream, or drop it when the stream is
// already backed up (unreliable data may always be dropped).
function _sendUnreliableOnReliable(
  sock: QSocket,
  conn: ClientConnection,
  data: { data: Uint8Array; cursize: number },
): NetSent {
  if (conn.pendingReliableWrites >= MAX_UNRELIABLE_ON_RELIABLE) {
    return 1;
  }
  return WT_QSendMessage(sock, data);
}

/**
 * Re-read the session's datagram limit and pass it to the engine as
 * sock.maxdatagram (less the transport header), which svClientDatagramSize
 * sizes the client's datagram from. Deno's maxDatagramSize is live: it
 * starts near QUIC's 1200-byte minimum and grows as path MTU discovery
 * probes (on localhost, about 1160 at accept and 1410 half a second later).
 * WT_SendUnreliableMessage checks the same conn.maxDatagramSize, so the two
 * agree within a frame. An unreadable value keeps the last one.
 */
function _refreshMaxDatagramSize(conn: ClientConnection): void {
  const size = conn.datagramStream?.maxDatagramSize;
  if (typeof size === "number" && Number.isFinite(size) && size > 0) {
    conn.maxDatagramSize = size;
  }
  if (conn.sock !== null) {
    conn.sock.maxdatagram = conn.maxDatagramSize > WT_PACKET_HEADER_BYTES ?
      conn.maxDatagramSize - WT_PACKET_HEADER_BYTES :
      0;
  }
}

/**
 * Send an unreliable message over WebTransport datagrams.
 */
export function WT_SendUnreliableMessage(
  sock: QSocket,
  data: { data: Uint8Array; cursize: number },
): NetSent {
  const conn = accept.conn(sock);
  if (!conn || !conn.connected) return -1;

  if (!_datagramLaneUsable(conn)) {
    return _sendUnreliableOnReliable(sock, conn, data);
  }

  if (
    conn.maxDatagramSize > 0 &&
    WT_PACKET_HEADER_BYTES + data.cursize > conn.maxDatagramSize
  ) {
    // Too large for the path MTU: send it on the reliable stream instead of
    // losing it, and say so once per connection.
    if (!conn.oversizedDatagramLogged) {
      conn.oversizedDatagramLogged = true;
      sysPrintf(
        "WT_SendUnreliableMessage: %d-byte update exceeds max datagram size %d for %s; using reliable stream\n",
        WT_PACKET_HEADER_BYTES + data.cursize,
        conn.maxDatagramSize,
        conn.address,
      );
    }
    return _sendUnreliableOnReliable(sock, conn, data);
  }

  const packet = _buildSequencedPacket(sock, data.data, data.cursize);

  // Only keep the latest unreliable packet while one write is in flight.
  conn.unreliableQueuedPacket = packet;
  _updatePendingWriteCounts(conn);
  _pumpUnreliableWrites(conn);

  return 1;
}

/**
 * Check if we can send a reliable message
 */
export function WT_CanSendMessage(sock: QSocket): boolean {
  const conn = accept.conn(sock);
  return conn !== null &&
    conn.connected &&
    conn.reliableWriter !== null &&
    conn.pendingReliableWrites < MAX_PENDING_WRITES_RELIABLE;
}

/**
 * Check if we can send an unreliable message
 */
export function WT_CanSendUnreliableMessage(sock: QSocket): boolean {
  const conn = accept.conn(sock);
  if (conn === null || conn.connected === false) {
    return false;
  }

  // svSendClientDatagram asks this before it builds the frame's datagram
  _refreshMaxDatagramSize(conn);

  if (!_datagramLaneUsable(conn)) {
    return conn.reliableWriter !== null &&
      conn.pendingReliableWrites < MAX_UNRELIABLE_ON_RELIABLE;
  }

  return !(conn.unreliableWriteInFlight &&
    conn.unreliableQueuedPacket !== null) &&
    conn.pendingUnreliableWrites < MAX_PENDING_WRITES_UNRELIABLE;
}

/**
 * Close a connection. The socket is detached at once (netClose frees it
 * straight after); queued reliable frames such as the svc_disconnect or kick
 * reason are still flushed in the background, bounded by WT_CLOSE_FLUSH_MS.
 */
export function WT_Close(sock: QSocket): void {
  const conn = accept.conn(sock);
  if (!conn) return;

  sock.driverdata = null;
  conn.sock = null;
  const pendingIdx = accept.pending.indexOf(sock);
  if (pendingIdx !== -1) {
    accept.pending.splice(pendingIdx, 1);
  }

  _closeConnection(conn);
}

/**
 * Configure the server
 */
export function WT_SetConfig(config: {
  port?: number;
  hostname?: string | null;
  certFile?: string;
  keyFile?: string;
  maxSessionsPerIp?: number;
  maxHandshakingSessions?: number;
  handshakeTimeoutMs?: number;
  pendingAcceptTimeoutMs?: number;
  closeFlushMs?: number;
}): void {
  if (config.port) serverPort = config.port;
  if (config.hostname !== undefined) serverHostname = config.hostname;
  if (config.certFile) certFile = config.certFile;
  if (config.keyFile) keyFile = config.keyFile;
  if (config.maxSessionsPerIp && config.maxSessionsPerIp > 0) {
    accept.maxPerIp = config.maxSessionsPerIp;
  }
  if (config.maxHandshakingSessions && config.maxHandshakingSessions > 0) {
    accept.maxHandshaking = config.maxHandshakingSessions;
  }
  if (config.handshakeTimeoutMs && config.handshakeTimeoutMs > 0) {
    WT_HANDSHAKE_TIMEOUT_MS = config.handshakeTimeoutMs;
  }
  if (config.pendingAcceptTimeoutMs && config.pendingAcceptTimeoutMs > 0) {
    WT_PENDING_ACCEPT_TIMEOUT_MS = config.pendingAcceptTimeoutMs;
  }
  if (config.closeFlushMs && config.closeFlushMs > 0) {
    WT_CLOSE_FLUSH_MS = config.closeFlushMs;
  }
}

/**
 * Get the maximum pendingWrites count across all active connections.
 * Used for heartbeat diagnostics to detect write backpressure building up.
 */
export function WT_GetMaxPendingWrites(): number {
  let max = 0;
  for (const conn of liveConnections) {
    const pendingTotal = conn.pendingReliableWrites +
      conn.pendingUnreliableWrites;
    if (pendingTotal > max) {
      max = pendingTotal;
    }
  }
  return max;
}

/**
 * Test hook: run an already-upgraded session through the same path as a
 * real QUIC connection (session limits, handshake, socket allocation).
 * Resolves once the handshake has finished one way or the other.
 */
export function WT_AcceptSessionForTest(
  wt: WebTransportLike,
  address: string,
  ip: string,
): Promise<void> {
  return _handleIncomingSession(() => Promise.resolve(wt), address, ip, () => {
    try {
      wt.close();
    } catch { /* ignore */ }
  });
}

/**
 * Test hook: driver bookkeeping counters.
 */
export function WT_GetSessionStatsForTest(): {
  handshaking: number;
  sessionsByIp: number;
  pending: number;
  live: number;
} {
  return { ...accept.stats(), live: liveConnections.size };
}
