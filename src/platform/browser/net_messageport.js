// MessagePort & PacketChannel network driver for Dedicated Worker rooms
// (docs/browser-hosted-rooms.md, Option B).
//
// Serves two roles with the same ICARO handshake and sequencing protocol
// (src/platform/net_channel.ts):
//   - client (host tab): connects to the Dedicated Worker server over a
//     MessagePort ("worker:local"), so the host's own client runs prediction,
//     lerp, and decoupled frame rate just like any remote guest.
//   - server (inside room_host_worker.js): accepts the host tab's MessagePort
//     AND remote guests' PacketChannels (either directly transferred
//     RTCDataChannel pairs or MessagePort-relayed bridges).

import {
  NET_MAXMESSAGE,
  net_message,
  net_port,
  WS_CHANNEL_BYTES,
  WS_CHANNEL_RELIABLE,
  WS_CHANNEL_UNRELIABLE,
  WT_HANDSHAKE_ACCEPT,
  WT_HANDSHAKE_REJECT,
  WT_MAX_FRAME_PAYLOAD,
  WT_PACKET_HEADER_BYTES,
  WT_PROTOCOL_VERSION,
} from "../net_framing.ts";
import {
  MAX_PENDING_MESSAGES_CLIENT,
  MAX_PENDING_MESSAGES_SERVER,
  NetChannel_BuildHandshakeReply,
  NetChannel_BuildHello,
  NetChannel_EnsureSequencer,
  NetChannel_InitSocketSequence,
  NetChannel_ParseHandshakeReply,
  NetChannel_Sequencer,
  NetChannel_ValidateClientHello,
} from "../net_channel.ts";

const Con_Printf = (...args) => net_port.conPrintf(...args);
const Con_DPrintf = (...args) => net_port.conDPrintf(...args);
const SZ_Clear = (buf) => net_port.szClear(buf);
const SZ_Write = (buf, data, len) => net_port.szWrite(buf, data, len);

/** Wire sentinel byte indicating the peer closed its MessagePort channel. */
export const MP_CHANNEL_CLOSE = 0xff;

/** Default max datagram payload for RTCDataChannel peers (1200 - 9 header). */
export const MP_RTC_MAX_DATAGRAM = 1200 - WT_PACKET_HEADER_BYTES;

const MP_MAX_UNRELIABLE_BUFFERED = 16 * 1024;
const MP_MAX_RELIABLE_BUFFERED = 256 * 1024;
const MP_HARD_BUFFERED = 1024 * 1024;

let mp_initialized = false;
let mp_listening = false;
let mp_driverlevel = -1;
let mp_handshakeTimeoutMs = 10000;

// Socket allocator/freer overrides (used inside room_host_worker.js)
let mp_newQSocket = null;
let mp_freeQSocket = null;

// Client-side registered port to the local Dedicated Worker server
let mp_hostPort = null;
let mp_client = null;

// Server-side pending accepted sockets + all active connections (both roles)
const mp_pending = [];
const mp_connections = new Map(); // qsocket_t -> MPConnection
const mp_live = new Set(); // all open MPConnections

// Outgoing packet scratch: [magic:1][seq:4][ack:4][payload]
const mp_sendbuf = new Uint8Array(WT_PACKET_HEADER_BYTES + NET_MAXMESSAGE);
const mp_sendview = new DataView(mp_sendbuf.buffer);

function _toUint8Array(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

function _encodePortFrame(channelByte, data) {
  const frame = new Uint8Array(WS_CHANNEL_BYTES + data.length);
  frame[0] = channelByte;
  frame.set(data, WS_CHANNEL_BYTES);
  return frame;
}

function _postPortFrame(port, frame) {
  try {
    port.postMessage(frame, [frame.buffer]);
  } catch {
    // Fallback for minimal mock ports that ignore transferables
    port.postMessage(frame);
  }
}

/**
 * Wraps a MessagePort as a narrow PacketChannel (src/platform/net_channel.ts).
 * Uses a 1-byte lane tag (0 = reliable, 1 = unreliable, 0xff = close).
 */
export function MP_CreateMessagePortChannel(port, options = {}) {
  const maxDatagram = options.maxDatagram ?? NET_MAXMESSAGE;
  let closed = false;
  let onMessage = options.onMessage ?? null;
  let onClose = options.onClose ?? null;

  const notifyClose = () => {
    if (closed === true) return;
    closed = true;
    const cb = onClose;
    onMessage = null;
    onClose = null;
    port.onmessage = null;
    try {
      port.close();
    } catch { /* ignore */ }
    if (cb !== null) cb();
  };

  port.onmessage = (event) => {
    if (closed === true) return;
    const bytes = _toUint8Array(event.data);
    if (bytes === null || bytes.length === 0) return;
    const channelByte = bytes[0];
    if (channelByte === MP_CHANNEL_CLOSE) {
      notifyClose();
      return;
    }
    if (
      channelByte !== WS_CHANNEL_RELIABLE &&
      channelByte !== WS_CHANNEL_UNRELIABLE
    ) {
      return;
    }
    if (bytes.length <= WS_CHANNEL_BYTES) return;
    if (onMessage !== null) {
      onMessage(
        bytes.subarray(WS_CHANNEL_BYTES),
        channelByte === WS_CHANNEL_RELIABLE,
      );
    }
  };
  if (typeof port.start === "function") {
    port.start();
  }

  return {
    maxDatagram,
    setHandlers(handlers) {
      onMessage = handlers.onMessage ?? null;
      onClose = handlers.onClose ?? null;
    },
    isOpen() {
      return closed === false;
    },
    isUnreliableOpen() {
      return closed === false;
    },
    sendReliable(data) {
      if (closed === true) throw new Error("MessagePort channel closed");
      _postPortFrame(port, _encodePortFrame(WS_CHANNEL_RELIABLE, data));
    },
    sendUnreliable(data) {
      if (closed === true) return;
      _postPortFrame(port, _encodePortFrame(WS_CHANNEL_UNRELIABLE, data));
    },
    bufferedAmount() {
      return 0;
    },
    unreliableBufferedAmount() {
      return 0;
    },
    close() {
      if (closed === true) return;
      closed = true;
      onMessage = null;
      onClose = null;
      port.onmessage = null;
      try {
        const fin = new Uint8Array([MP_CHANNEL_CLOSE]);
        _postPortFrame(port, fin);
      } catch { /* ignore */ }
      try {
        port.close();
      } catch { /* ignore */ }
    },
  };
}

/**
 * Wraps a pair of RTCDataChannels (transferred into the Dedicated Worker)
 * as a narrow PacketChannel (src/platform/net_channel.ts).
 */
export function MP_CreateDataChannelPair(reliable, unreliable, options = {}) {
  const maxDatagram = options.maxDatagram ?? MP_RTC_MAX_DATAGRAM;
  let closed = false;
  let onMessage = options.onMessage ?? null;
  let onClose = options.onClose ?? null;

  const notifyClose = () => {
    if (closed === true) return;
    closed = true;
    const cb = onClose;
    onMessage = null;
    onClose = null;
    for (const ch of [reliable, unreliable]) {
      if (ch === null || ch === undefined) continue;
      ch.onmessage = null;
      ch.onclose = null;
      ch.onerror = null;
      try {
        ch.close();
      } catch { /* ignore */ }
    }
    if (cb !== null) cb();
  };

  if (reliable !== null && reliable !== undefined) {
    reliable.binaryType = "arraybuffer";
    reliable.onmessage = (event) => {
      if (closed === true || onMessage === null) return;
      const bytes = _toUint8Array(event.data);
      if (bytes !== null && bytes.length > 0) onMessage(bytes, true);
    };
    reliable.onclose = notifyClose;
    reliable.onerror = notifyClose;
  }

  if (unreliable !== null && unreliable !== undefined) {
    unreliable.binaryType = "arraybuffer";
    unreliable.onmessage = (event) => {
      if (closed === true || onMessage === null) return;
      const bytes = _toUint8Array(event.data);
      if (bytes !== null && bytes.length > 0) onMessage(bytes, false);
    };
    unreliable.onclose = notifyClose;
    unreliable.onerror = notifyClose;
  }

  const channelBuffered = (ch) =>
    ch !== null && ch !== undefined && typeof ch.bufferedAmount === "number" ?
      ch.bufferedAmount :
      0;

  return {
    maxDatagram,
    setHandlers(handlers) {
      onMessage = handlers.onMessage ?? null;
      onClose = handlers.onClose ?? null;
    },
    isOpen() {
      return closed === false && reliable !== null && reliable !== undefined &&
        reliable.readyState === "open";
    },
    isUnreliableOpen() {
      return closed === false && unreliable !== null &&
        unreliable !== undefined && unreliable.readyState === "open";
    },
    sendReliable(data) {
      if (closed === true || reliable === null || reliable === undefined) {
        throw new Error("RTCDataChannel closed");
      }
      reliable.send(data);
    },
    sendUnreliable(data) {
      if (closed === true) return;
      if (data.length > maxDatagram + WT_PACKET_HEADER_BYTES) {
        if (channelBuffered(reliable) < MP_MAX_RELIABLE_BUFFERED) {
          reliable.send(data);
        }
        return;
      }
      if (
        unreliable === null || unreliable === undefined ||
        unreliable.readyState !== "open" ||
        channelBuffered(unreliable) >= MP_MAX_UNRELIABLE_BUFFERED
      ) {
        return;
      }
      unreliable.send(data);
    },
    bufferedAmount() {
      return channelBuffered(reliable);
    },
    unreliableBufferedAmount() {
      return channelBuffered(unreliable);
    },
    close() {
      if (closed === true) return;
      closed = true;
      onMessage = null;
      onClose = null;
      for (const ch of [reliable, unreliable]) {
        if (ch === null || ch === undefined) continue;
        ch.onmessage = null;
        ch.onclose = null;
        ch.onerror = null;
        try {
          ch.close();
        } catch { /* ignore */ }
      }
    },
  };
}

/**
 * Main-thread fallback relay: bridges a remote peer's RTCDataChannel pair onto
 * a MessagePort when a browser cannot transfer RTCDataChannel into a Worker.
 */
export function MP_BridgeDataChannelsToPort(
  reliable,
  unreliable,
  port,
  onClosed = null,
) {
  let closed = false;

  const closeAll = () => {
    if (closed === true) return;
    closed = true;
    port.onmessage = null;
    try {
      const fin = new Uint8Array([MP_CHANNEL_CLOSE]);
      _postPortFrame(port, fin);
    } catch { /* ignore */ }
    try {
      port.close();
    } catch { /* ignore */ }
    for (const ch of [reliable, unreliable]) {
      if (ch === null || ch === undefined) continue;
      ch.onmessage = null;
      ch.onclose = null;
      ch.onerror = null;
      try {
        ch.close();
      } catch { /* ignore */ }
    }
    if (typeof onClosed === "function") onClosed();
  };

  if (reliable !== null && reliable !== undefined) {
    reliable.binaryType = "arraybuffer";
    reliable.onmessage = (event) => {
      if (closed === true) return;
      const bytes = _toUint8Array(event.data);
      if (bytes !== null && bytes.length > 0) {
        _postPortFrame(port, _encodePortFrame(WS_CHANNEL_RELIABLE, bytes));
      }
    };
    reliable.onclose = closeAll;
    reliable.onerror = closeAll;
  }

  if (unreliable !== null && unreliable !== undefined) {
    unreliable.binaryType = "arraybuffer";
    unreliable.onmessage = (event) => {
      if (closed === true) return;
      const bytes = _toUint8Array(event.data);
      if (bytes !== null && bytes.length > 0) {
        _postPortFrame(port, _encodePortFrame(WS_CHANNEL_UNRELIABLE, bytes));
      }
    };
    unreliable.onclose = closeAll;
    unreliable.onerror = closeAll;
  }

  port.onmessage = (event) => {
    if (closed === true) return;
    const bytes = _toUint8Array(event.data);
    if (bytes === null || bytes.length === 0) return;
    const lane = bytes[0];
    if (lane === MP_CHANNEL_CLOSE) {
      closeAll();
      return;
    }
    const payload = bytes.subarray(WS_CHANNEL_BYTES);
    if (payload.length === 0) return;
    if (lane === WS_CHANNEL_RELIABLE) {
      if (reliable !== null && reliable.readyState === "open") {
        try {
          reliable.send(payload);
        } catch {
          closeAll();
        }
      }
    } else if (lane === WS_CHANNEL_UNRELIABLE) {
      if (
        unreliable !== null && unreliable.readyState === "open" &&
        (typeof unreliable.bufferedAmount !== "number" ||
          unreliable.bufferedAmount < MP_MAX_UNRELIABLE_BUFFERED)
      ) {
        try {
          unreliable.send(payload);
        } catch { /* drop unreliable */ }
      }
    }
  };
  if (typeof port.start === "function") {
    port.start();
  }

  return { close: closeAll };
}

class MPConnection {
  constructor(role, address, channel, options = {}) {
    this.role = role; // "host" | "client"
    this.address = address;
    this.channel = channel;
    this.privileged = options.privileged === true;
    this.accepted = false;
    this.connected = false;
    this.closing = false;
    this.dead = false;
    this.error = null;
    this.sock = null;
    this.replyResolve = null;
    this.handshakeTimer = null;
    this.oversizedLogged = false;
    this.sequencer = new NetChannel_Sequencer({
      maxPendingMessages: role === "host" ?
        MAX_PENDING_MESSAGES_SERVER :
        MAX_PENDING_MESSAGES_CLIENT,
    });
    this.pendingMessages = this.sequencer.pendingMessages;
  }
}

function _allocSocket(pending = 0) {
  if (mp_newQSocket !== null) return mp_newQSocket(pending);
  return net_port.newQSocket(pending);
}

function _freeSocket(sock) {
  if (mp_freeQSocket !== null) mp_freeQSocket(sock);
  else net_port.freeQSocket(sock);
}

export function MP_SetDriverLevel(level) {
  mp_driverlevel = level;
}

export function MP_SetSocketAllocator(allocator) {
  mp_newQSocket = allocator ?? null;
}

export function MP_SetSocketFreer(freer) {
  mp_freeQSocket = freer ?? null;
}

export function MP_SetTimeouts({ handshakeMs } = {}) {
  if (handshakeMs > 0) mp_handshakeTimeoutMs = handshakeMs;
}

/** Registers the client-side MessagePort pointing to the local Worker room. */
export function MP_SetHostPort(port) {
  mp_hostPort = port ?? null;
}

/** True for "worker:local" (host tab connecting to its own Dedicated Worker). */
export function MP_IsWorkerAddress(host) {
  return typeof host === "string" &&
    host.slice(0, 7).toLowerCase() === "worker:" && host.length > 7;
}

export function MP_Init() {
  mp_initialized = true;
  return 0;
}

export function MP_Listen(state) {
  mp_listening = state === true;
}

export function MP_SearchForHosts(_xmit) {}

export function MP_Shutdown() {
  for (const conn of [...mp_live]) {
    _MP_CloseConnection(conn);
  }
  for (const sock of mp_pending) {
    sock.driverdata = null;
    _freeSocket(sock);
  }
  mp_pending.length = 0;
  mp_connections.clear();
  mp_live.clear();
  mp_client = null;
  mp_hostPort = null;
  mp_listening = false;
  mp_initialized = false;
}

function _MP_ClearTimers(conn) {
  if (conn.handshakeTimer !== null) {
    clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
  }
}

function _MP_CloseConnection(conn) {
  if (conn.closing === true) return;
  conn.closing = true;
  conn.connected = false;
  conn.dead = true;
  _MP_ClearTimers(conn);

  if (conn.replyResolve !== null) {
    const resolve = conn.replyResolve;
    conn.replyResolve = null;
    resolve(null);
  }

  try {
    conn.channel.close();
  } catch { /* ignore */ }

  mp_live.delete(conn);
  if (mp_client === conn && conn.sock === null) {
    mp_client = null;
  }
}

function _MP_ProtocolError(conn, reason) {
  Con_Printf("MessagePort %s: %s, disconnecting\n", conn.address, reason);
  conn.connected = false;
  conn.error = new Error(reason);
  conn.sequencer.clear();
  if (conn.sock === null) _MP_CloseConnection(conn);
}

function _MP_OnTransportClosed(conn) {
  if (conn.dead === true) return;
  conn.dead = true;
  conn.connected = false;
  _MP_ClearTimers(conn);

  if (conn.replyResolve !== null) {
    const resolve = conn.replyResolve;
    conn.replyResolve = null;
    resolve(null);
  }

  const sock = conn.sock;
  if (sock !== null) {
    const idx = mp_pending.indexOf(sock);
    if (idx !== -1) {
      mp_pending.splice(idx, 1);
      sock.driverdata = null;
      conn.sock = null;
      _freeSocket(sock);
    }
  }
  _MP_CloseConnection(conn);
}

function _MP_OnHello(conn, payload) {
  if (conn.closing === true) return;
  _MP_ClearTimers(conn);

  const hello = NetChannel_ValidateClientHello(payload);
  if (hello.ok === false) {
    Con_Printf("Rejecting %s: %s\n", conn.address, hello.logReason);
    try {
      conn.channel.sendReliable(
        NetChannel_BuildHandshakeReply(
          WT_HANDSHAKE_REJECT,
          hello.rejectReason,
          false,
        ),
      );
    } catch { /* ignore */ }
    _MP_CloseConnection(conn);
    return;
  }

  const sock = _allocSocket(mp_pending.length);
  if (sock === null) {
    Con_Printf("No free client slots for %s\n", conn.address);
    try {
      conn.channel.sendReliable(
        NetChannel_BuildHandshakeReply(
          WT_HANDSHAKE_REJECT,
          "Server is full",
          false,
        ),
      );
    } catch { /* ignore */ }
    _MP_CloseConnection(conn);
    return;
  }

  conn.accepted = true;
  conn.connected = true;

  const now = performance.now() / 1000;
  sock.driver = mp_driverlevel >= 0 ?
    mp_driverlevel :
    net_port.getDriverLevel();
  sock.address = conn.address;
  sock.driverdata = conn;
  // Set every time: an injected allocator (MP_SetSocketAllocator) may hand
  // back a pooled socket without NET_NewQSocket's reset
  sock.privileged = conn.privileged === true;
  sock.connecttime = now;
  sock.lastMessageTime = now;
  NetChannel_InitSocketSequence(sock, true);
  sock.maxdatagram = conn.channel.maxDatagram;
  conn.sock = sock;

  try {
    conn.channel.sendReliable(
      NetChannel_BuildHandshakeReply(WT_HANDSHAKE_ACCEPT, "", false),
    );
  } catch {
    _MP_OnTransportClosed(conn);
    return;
  }

  mp_pending.push(sock);
}

function _MP_OnPacket(conn, payload, reliable) {
  if (conn.accepted === false) {
    if (reliable === false) return;
    if (conn.role === "host") {
      _MP_OnHello(conn, payload);
      return;
    }
    const resolve = conn.replyResolve;
    if (resolve === null) return;
    conn.replyResolve = null;
    conn.accepted = true;
    resolve(payload);
    return;
  }

  if (conn.connected !== true || conn.closing === true || conn.dead === true) {
    return;
  }
  if (payload.length === 0) {
    _MP_ProtocolError(conn, "malformed message");
    return;
  }
  if (payload.length > WT_MAX_FRAME_PAYLOAD) {
    if (reliable === false) {
      if (conn.oversizedLogged !== true) {
        conn.oversizedLogged = true;
        Con_Printf(
          "Dropping oversized message from %s (%d bytes)\n",
          conn.address,
          payload.length,
        );
      }
      return;
    }
    _MP_ProtocolError(
      conn,
      "oversized reliable message (" + payload.length + " bytes)",
    );
    return;
  }

  if (conn.sequencer.push(reliable, payload) === false) {
    _MP_ProtocolError(conn, "receive queue overflow");
  }
}

/**
 * Server (inside Dedicated Worker): accept any PacketChannel (a host
 * MessagePort, a transferred RTCDataChannel pair, or a MessagePort relay).
 */
export function MP_AcceptChannel(channel, address, options = {}) {
  if (mp_initialized === false || mp_listening !== true) {
    try {
      channel.close();
    } catch { /* ignore */ }
    return null;
  }

  const conn = new MPConnection("host", address, channel, options);
  mp_live.add(conn);

  channel.setHandlers({
    onMessage: (payload, reliable) => _MP_OnPacket(conn, payload, reliable),
    onClose: () => _MP_OnTransportClosed(conn),
  });

  conn.handshakeTimer = setTimeout(() => {
    conn.handshakeTimer = null;
    if (conn.accepted === true || conn.closing === true) return;
    Con_Printf("MessagePort %s: handshake timed out\n", conn.address);
    _MP_CloseConnection(conn);
  }, mp_handshakeTimeoutMs);

  return conn;
}

/** Server convenience wrapper for accepting a raw MessagePort. */
export function MP_AcceptPort(port, address, options = {}) {
  const channel = MP_CreateMessagePortChannel(port, {
    maxDatagram: options.maxDatagram ?? NET_MAXMESSAGE,
  });
  return MP_AcceptChannel(channel, address, options);
}

/** Client (host tab): connect over the registered MessagePort to the Worker. */
export async function MP_Connect(host) {
  if (mp_initialized === false || mp_hostPort === null) {
    Con_Printf("MessagePort: no active worker host port\n");
    return null;
  }

  const port = mp_hostPort;
  mp_hostPort = null;

  if (mp_client !== null) {
    _MP_CloseConnection(mp_client);
    mp_client = null;
  }

  const channel = MP_CreateMessagePortChannel(port, {
    maxDatagram: NET_MAXMESSAGE,
  });
  const conn = new MPConnection("client", host, channel);
  mp_client = conn;
  mp_live.add(conn);

  channel.setHandlers({
    onMessage: (payload, reliable) => _MP_OnPacket(conn, payload, reliable),
    onClose: () => _MP_OnTransportClosed(conn),
  });

  const replyPayload = await new Promise((resolve) => {
    let done = false;
    const finish = (val) => {
      if (done === true) return;
      done = true;
      clearTimeout(timer);
      conn.replyResolve = null;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), mp_handshakeTimeoutMs);
    conn.replyResolve = finish;
    try {
      channel.sendReliable(NetChannel_BuildHello(false));
    } catch {
      finish(null);
    }
  });

  if (replyPayload === null) {
    _MP_CloseConnection(conn);
    Con_Printf("MessagePort: no handshake reply from worker host\n");
    return null;
  }

  const reply = NetChannel_ParseHandshakeReply(replyPayload);
  if (reply.ok === false || reply.accepted === false) {
    const reason = reply.ok === false ? reply.error : reply.reason;
    _MP_CloseConnection(conn);
    Con_Printf("Worker host refused connection: %s\n", reason);
    return null;
  }

  if (reply.versionMismatch === true) {
    Con_DPrintf(
      "Worker host protocol version %d, client %d\n",
      reply.version,
      WT_PROTOCOL_VERSION,
    );
  }

  const sock = _allocSocket(0);
  if (sock === null) {
    _MP_CloseConnection(conn);
    return null;
  }

  sock.address = host;
  sock.driver = mp_driverlevel >= 0 ?
    mp_driverlevel :
    net_port.getDriverLevel();
  NetChannel_InitSocketSequence(sock, true);

  conn.accepted = true;
  conn.connected = true;
  conn.sock = sock;
  sock.driverdata = conn;
  mp_connections.set(sock, conn);

  return sock;
}

export function MP_CheckNewConnections() {
  while (mp_pending.length > 0) {
    const sock = mp_pending.shift();
    const conn = sock.driverdata;
    if (sock.disconnected === true) continue;
    if (conn === null || conn.connected !== true) {
      sock.driverdata = null;
      if (conn !== null) {
        conn.sock = null;
        _MP_CloseConnection(conn);
      }
      _freeSocket(sock);
      continue;
    }
    mp_connections.set(sock, conn);
    return sock;
  }
  return null;
}

/** Returns 0 = none, 1 = reliable, 2 = unreliable, -1 = error/closed */
export function MP_QGetMessage(sock) {
  const conn = sock.driverdata;
  if (conn === null || conn === undefined) return -1;

  const seq = NetChannel_EnsureSequencer(conn);
  if (conn.connected !== true && seq.pendingCount === 0) {
    return -1;
  }

  for (;;) {
    const next = seq.nextPacket(sock, true);
    if (next === null) break;

    if (next.payload.length > net_message.maxsize) {
      if (next.reliable === false) {
        if (conn.oversizedLogged !== true) {
          conn.oversizedLogged = true;
          Con_Printf(
            "Dropping oversized message from %s (%d bytes)\n",
            conn.address,
            next.payload.length,
          );
        }
        continue;
      }
      _MP_ProtocolError(
        conn,
        "oversized reliable message (" + next.payload.length + " bytes)",
      );
      return -1;
    }

    SZ_Clear(net_message);
    SZ_Write(net_message, next.payload, next.payload.length);
    sock.lastMessageTime = performance.now() / 1000;
    return next.reliable === true ? 1 : 2;
  }

  return conn.connected === true ? 0 : -1;
}

function _MP_SendPacket(sock, conn, reliable, data) {
  const length = data.cursize;
  NetChannel_EnsureSequencer(conn).writePacketInto(
    sock,
    mp_sendbuf,
    mp_sendview,
    0,
    data.data,
    length,
  );
  const view = mp_sendbuf.subarray(0, WT_PACKET_HEADER_BYTES + length);
  if (reliable === true) {
    conn.channel.sendReliable(view);
  } else {
    conn.channel.sendUnreliable(view);
  }
}

function _MP_CheckSendable(conn) {
  if (conn.error !== null || conn.connected !== true) {
    conn.connected = false;
    return false;
  }
  if (conn.channel.isOpen() === false) {
    conn.connected = false;
    return false;
  }
  if (conn.channel.bufferedAmount() >= MP_HARD_BUFFERED) {
    conn.connected = false;
    conn.error = new Error("send buffer stalled");
    return false;
  }
  return true;
}

export function MP_QSendMessage(sock, data) {
  const conn = sock.driverdata;
  if (
    conn === null || conn === undefined || _MP_CheckSendable(conn) === false
  ) {
    return -1;
  }
  if (data.cursize > NET_MAXMESSAGE) {
    Con_Printf(
      "MP_QSendMessage: message too large (%d bytes)\n",
      data.cursize,
    );
    return -1;
  }
  try {
    _MP_SendPacket(sock, conn, true, data);
  } catch (error) {
    conn.connected = false;
    conn.error = error;
    return -1;
  }
  return 1;
}

export function MP_SendUnreliableMessage(sock, data) {
  const conn = sock.driverdata;
  if (
    conn === null || conn === undefined || _MP_CheckSendable(conn) === false
  ) {
    return -1;
  }
  if (data.cursize > NET_MAXMESSAGE) {
    if (conn.role === "client") {
      sock.sendSequence = (sock.sendSequence + 1) | 0;
    }
    return 1;
  }
  try {
    _MP_SendPacket(sock, conn, false, data);
  } catch {
    // Unreliable: drop silently
  }
  return 1;
}

export function MP_CanSendMessage(sock) {
  const conn = sock.driverdata;
  if (conn === null || conn === undefined) return false;
  return conn.connected === true && conn.channel.isOpen() === true &&
    conn.channel.bufferedAmount() < MP_MAX_RELIABLE_BUFFERED;
}

export function MP_CanSendUnreliableMessage(sock) {
  const conn = sock.driverdata;
  if (conn === null || conn === undefined) return false;
  if (conn.connected !== true || conn.channel.isOpen() === false) return false;
  if (conn.role === "client") return true;
  return conn.channel.isUnreliableOpen() === true &&
    conn.channel.unreliableBufferedAmount() < MP_MAX_UNRELIABLE_BUFFERED;
}

export function MP_Close(sock) {
  const conn = sock.driverdata;
  if (conn === null || conn === undefined) return;
  mp_connections.delete(sock);
  const idx = mp_pending.indexOf(sock);
  if (idx !== -1) mp_pending.splice(idx, 1);
  conn.sock = null;
  sock.driverdata = null;
  conn.sequencer.clear();
  if (mp_client === conn) mp_client = null;
  _MP_CloseConnection(conn);
}

export function MP_GetStatsForTest() {
  return {
    initialized: mp_initialized,
    listening: mp_listening,
    pending: mp_pending.length,
    connections: mp_connections.size,
    live: mp_live.size,
    hasHostPort: mp_hostPort !== null,
  };
}
