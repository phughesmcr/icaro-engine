// Origin: Icaro; WinQuake/net_main.c
// Wire framing constants/helpers and target-neutral network driver port
// (docs/archive/architecture-plan-2026-11.md step 11, P1).
// Shared by Deno server drivers (apps/room-server/*_server.ts), browser client
// drivers (src/platform/browser/net_web*.ts, rtc_lobby.ts), and core
// networking (src/net/socket.ts).

import { sysPrintf } from "../platform/sys.ts";
import type { Server, ServerStatic } from "../server/state.ts";

/** Structural shape of a Quake `sizebuf_t` buffer shared across platform and core. */
export interface SizeBufLike {
  /** If false, overflow raises an error instead of clearing the buffer. */
  allowoverflow: boolean;
  /** Set to true when an overflow occurred with `allowoverflow` enabled. */
  overflowed: boolean;
  /** Backing byte storage. */
  data: Uint8Array;
  /** Logical maximum capacity in bytes. */
  maxsize: number;
  /** Current number of bytes written. */
  cursize: number;
}

/**
 * net.h qsocket_t, as the drivers and the port see it (src/net/socket.ts's
 * NetSocket implements it).
 */
export interface QSocket {
  connecttime: number;
  lastMessageTime: number;
  disconnected: boolean;
  /** web-only: netGetMessage/netSend* saw the connection die */
  lost: boolean;
  /** web-only: why it died, as fixed text for the server's log, or "" */
  lostReason: string;
  canSend: boolean;
  driver: number;
  /** the driver's own connection state (C: void *driverdata) */
  driverdata: unknown;
  ackSequence: number;
  sendSequence: number;
  receiveSequence: number;
  unreliableReceiveSequence: number;
  /** unreliables our own queue dropped before they were read */
  unreliableSkipped: number;
  receiveMessageLength: number;
  receiveMessage: Uint8Array;
  address: string;
  maxdatagram: number;
}

/**
 * What receiving returns: -1 the connection is dead, 0 nothing is waiting,
 * 1 netMessage holds a reliable message, 2 an unreliable one.
 */
export type NetReceived = -1 | 0 | 1 | 2;

/**
 * What sending returns: -1 it failed, 0 it can't go now but the connection is
 * still good, 1 it was sent (or, if unreliable, dropped on the way out).
 */
export type NetSent = -1 | 0 | 1;

interface HandshakeReply {
  version: number;
  status: number;
  reason: string;
}

interface WTCertHash {
  algorithm: "sha-256";
  value: Uint8Array<ArrayBuffer>;
}

export type WTCertHashInput =
  | string
  | {
    algorithm?: string;
    value: Uint8Array | ArrayBuffer | string;
  };

/**
 * The tab's local server as the WebRTC lobby reads it (rtc_lobby.ts):
 * src/host/local_server.ts LocalServer
 */
interface NetServerLike {
  readonly active: boolean;
  readonly name: string;
  readonly maxClients: number;
  readonly spawnCount: number;
  readonly activeClients: number;
}

export interface NetPort {
  /** the local server (server/state.ts), or null without one */
  sv: Server | null;
  svs: ServerStatic | null;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  conDPrintf: (fmt: string, ...args: unknown[]) => void;
  szClear: (buf: SizeBufLike) => void;
  szWrite: (buf: SizeBufLike, data: ArrayLike<number>, length: number) => void;
  /** driver: the caller's index in netDrivers, which its init was given */
  newQSocket: (driver: number, pending?: number) => QSocket | null;
  freeQSocket: (sock: QSocket) => void;
  quietConnect: () => boolean;
  lobbyVerifyError: (data: Uint8Array) => unknown;
  setTransportUnreachable: (v: boolean) => void;
  webSocketFallbackAvailable: () => boolean;
  clcDisconnect: number;
  cvarSet: (name: string, val: string) => void;
  /** The tab's local server, or null before the engine registers it */
  getServer: () => NetServerLike | null;
  setKeyDestMenu: () => void;
  clearReturnOnError: () => void;
  connectionError: (msg: string, opts?: unknown) => void;
  openMainMenu: () => void;
  giveUpReconnect: (reason: string) => void;
}

/**
 * QuakeSpasm's 64000 (id: 8192), one MAX_MSGLEN reliable message. Not
 * Ironwail's 65535: the WebTransport stream frames a message with its 9-byte
 * packet header behind a 16-bit length (WT_MAX_FRAME_PAYLOAD), so a message
 * can be at most 65526 bytes.
 */
export const NET_MAXMESSAGE = 64000;

/**
 * Shared incoming network message buffer (sizebuf_t layout, allocated by
 * netInit via szAlloc). Owned here so target-specific drivers write into it
 * without importing src/net/socket.ts.
 * @see WinQuake/net_main.c net_message
 */
export const netMessage: SizeBufLike = {
  allowoverflow: false,
  overflowed: false,
  data: new Uint8Array(0),
  maxsize: 0,
  cursize: 0,
};

// WebTransport wire protocol (shared by webtransport.ts and
// apps/room-server/webtransport_server.ts)
//
// Reliable stream frames: [length:u16le][payload]
// Game packets:           [magic:u8][sequence:u32le][ack:u32le][quake payload]
//
// Connect handshake: the first reliable frame in each direction.
//   client -> server: "ICARO" [version:u8]
//   server -> client: "ICARO" [version:u8] [status:u8] [reason: utf-8]

export const WT_PACKET_MAGIC = 0x71;
export const WT_PACKET_HEADER_BYTES = 9; // [magic:u8][sequence:u32][acknowledged:u32]

// Largest reliable frame payload either side accepts: one full game message
// plus the sequencing header.
export const WT_MAX_FRAME_PAYLOAD = NET_MAXMESSAGE + WT_PACKET_HEADER_BYTES;

// A bump turns a stale client away here, before the svc_serverinfo hello: 2
// came with PROTOCOL_ICARO revision 1 (the versioned hello), 3 with revision 2
// (remote players' jump button). Revision 3 did not bump it.
export const WT_PROTOCOL_VERSION = 3;
export const WT_HANDSHAKE_ACCEPT = 0;
export const WT_HANDSHAKE_REJECT = 1;
const WT_HANDSHAKE_MAGIC = [0x49, 0x43, 0x41, 0x52, 0x4f] as const; // "ICARO"
const WT_HANDSHAKE_MAGIC_BYTES = 5;
const WT_HANDSHAKE_MAX_REASON = 200;

function _wtFrameBytes(payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(2 + payload.length);
  frame[0] = payload.length & 0xff;
  frame[1] = (payload.length >> 8) & 0xff;
  frame.set(payload, 2);
  return frame;
}

function _wtHasHandshakeMagic(
  payload: Uint8Array | null | undefined,
): payload is Uint8Array {
  if (payload == null || payload.length < WT_HANDSHAKE_MAGIC_BYTES + 1) {
    return false;
  }

  for (let i = 0; i < WT_HANDSHAKE_MAGIC_BYTES; i++) {
    if (payload[i] !== WT_HANDSHAKE_MAGIC[i]) {
      return false;
    }
  }

  return true;
}

/** Client hello, already framed for the reliable stream. */
export function wtBuildHelloFrame(): Uint8Array<ArrayBuffer> {
  const payload = new Uint8Array(WT_HANDSHAKE_MAGIC_BYTES + 1);
  payload.set(WT_HANDSHAKE_MAGIC, 0);
  payload[WT_HANDSHAKE_MAGIC_BYTES] = WT_PROTOCOL_VERSION;
  return _wtFrameBytes(payload);
}

/**
 * Parse a client hello payload (the frame body, without the length prefix).
 * Returns the client's protocol version, or -1 if it is not a hello.
 */
export function wtParseHello(
  payload: Uint8Array | null | undefined,
): number {
  if (_wtHasHandshakeMagic(payload) === false) {
    return -1;
  }

  return payload[WT_HANDSHAKE_MAGIC_BYTES];
}

/**
 * Server reply to a hello, already framed for the reliable stream.
 * status is WT_HANDSHAKE_ACCEPT or WT_HANDSHAKE_REJECT; reason is shown to
 * the player on reject.
 */
export function wtBuildHandshakeReplyFrame(
  status: number,
  reason = "",
): Uint8Array<ArrayBuffer> {
  let reasonBytes = new TextEncoder().encode(reason);
  if (reasonBytes.length > WT_HANDSHAKE_MAX_REASON) {
    reasonBytes = reasonBytes.subarray(0, WT_HANDSHAKE_MAX_REASON);
  }

  const payload = new Uint8Array(
    WT_HANDSHAKE_MAGIC_BYTES + 2 + reasonBytes.length,
  );
  payload.set(WT_HANDSHAKE_MAGIC, 0);
  payload[WT_HANDSHAKE_MAGIC_BYTES] = WT_PROTOCOL_VERSION;
  payload[WT_HANDSHAKE_MAGIC_BYTES + 1] = status;
  payload.set(reasonBytes, WT_HANDSHAKE_MAGIC_BYTES + 2);
  return _wtFrameBytes(payload);
}

/** Parse a server handshake reply payload (the frame body). */
export function wtParseHandshakeReply(
  payload: Uint8Array | null | undefined,
): HandshakeReply | null {
  if (
    _wtHasHandshakeMagic(payload) === false ||
    payload.length < WT_HANDSHAKE_MAGIC_BYTES + 2
  ) {
    return null;
  }

  return {
    version: payload[WT_HANDSHAKE_MAGIC_BYTES],
    status: payload[WT_HANDSHAKE_MAGIC_BYTES + 1],
    reason: new TextDecoder().decode(
      payload.subarray(WT_HANDSHAKE_MAGIC_BYTES + 2),
    ),
  };
}

// WebSocket wire protocol (shared by websocket.ts and
// apps/room-server/websocket_server.ts)
export const WS_CHANNEL_RELIABLE = 0;
export const WS_CHANNEL_UNRELIABLE = 1;
export const WS_CHANNEL_BYTES = 1;

// Largest message either side accepts: the channel byte plus one reliable
// frame payload.
export const WS_MAX_MESSAGE_BYTES = WS_CHANNEL_BYTES + WT_MAX_FRAME_PAYLOAD;

/**
 * What each member of netPort does until netInstall gives it a provider. A
 * realm with no provider for a member passes the one here.
 */
export const netDefaults: Readonly<NetPort> = Object.freeze({
  sv: null,
  svs: null,
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  conDPrintf: (_fmt: string, ..._args: unknown[]) => {},
  szClear: (buf: SizeBufLike | null | undefined) => {
    if (buf !== null && buf !== undefined) buf.cursize = 0;
  },
  szWrite: (
    buf: SizeBufLike | null | undefined,
    data: ArrayLike<number>,
    length: number,
  ) => {
    if (buf === null || buf === undefined || buf.data === null) return;
    const n = Math.min(length, buf.maxsize - buf.cursize);
    if (n <= 0) return;
    if (data instanceof Uint8Array) {
      buf.data.set(data.subarray(0, n), buf.cursize);
    } else {
      for (let i = 0; i < n; i++) buf.data[buf.cursize + i] = data[i];
    }
    buf.cursize += n;
  },
  newQSocket: (_driver: number, _pending = 0) => null,
  freeQSocket: (_sock: QSocket) => {},
  quietConnect: () => false,
  lobbyVerifyError: (_data: Uint8Array) => null,
  setTransportUnreachable: (_v: boolean) => {},
  webSocketFallbackAvailable: () => false,
  clcDisconnect: 2,
  cvarSet: (_name: string, _val: string) => {},
  getServer: () => null,
  setKeyDestMenu: () => {},
  clearReturnOnError: () => {},
  connectionError: (_msg: string, _opts?: unknown) => {},
  openMainMenu: () => {},
  giveUpReconnect: (_reason: string) => {},
});

/**
 * Target-neutral runtime bridge for network drivers (P1). src/wire/server.ts
 * fills it (netInstall), so browser and Deno drivers never import core or
 * game modules directly.
 */
export const netPort: NetPort = { ...netDefaults };

const WT_CERT_HASH_BYTES = 32;
const WT_MAX_TRUSTED_CERT_HASHES = 16;
const WT_HEX_64 = /^[0-9a-fA-F]{64}$/;
const WT_HEX_COLON = /^[0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){31}$/;
const WT_BASE64_32 = /^[A-Za-z0-9+/]{43}=?$/;
const WT_BASE64URL_32 = /^[A-Za-z0-9_-]{43}=?$/;

function _wtDecodeCertHashString(raw: string): Uint8Array<ArrayBuffer> {
  const s = raw.trim();
  if (WT_HEX_64.test(s) || WT_HEX_COLON.test(s)) {
    const hex = s.includes(":") ? s.replaceAll(":", "") : s;
    const out = new Uint8Array(WT_CERT_HASH_BYTES);
    for (let i = 0; i < WT_CERT_HASH_BYTES; i++) {
      out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  if (WT_BASE64_32.test(s) || WT_BASE64URL_32.test(s)) {
    const normalized = s.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized.endsWith("=") ? normalized : normalized + "=";
    let bin: string;
    try {
      bin = atob(padded);
    } catch {
      throw new Error("Invalid base64 SHA-256 certificate hash");
    }
    if (bin.length !== WT_CERT_HASH_BYTES) {
      throw new Error(
        `SHA-256 certificate hash must be ${WT_CERT_HASH_BYTES} bytes`,
      );
    }
    const out = new Uint8Array(WT_CERT_HASH_BYTES);
    for (let i = 0; i < WT_CERT_HASH_BYTES; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  throw new Error(
    "Invalid SHA-256 certificate hash (expected 32-byte hex or base64)",
  );
}

/**
 * Validates and normalizes one trusted WebTransport SHA-256 certificate hash.
 */
export function wtParseCertHash(entry: WTCertHashInput): WTCertHash {
  let algorithm = "sha-256";
  let rawValue: Uint8Array | ArrayBuffer | string;

  if (typeof entry === "string") {
    rawValue = entry;
  } else if (entry !== null && typeof entry === "object") {
    if (entry.algorithm !== undefined) {
      if (
        typeof entry.algorithm !== "string" ||
        entry.algorithm.toLowerCase() !== "sha-256"
      ) {
        throw new Error(
          `Unsupported WebTransport certificate hash algorithm: ${
            String(entry.algorithm)
          }`,
        );
      }
      algorithm = "sha-256";
    }
    rawValue = entry.value;
  } else {
    throw new Error("Invalid WebTransport certificate hash entry");
  }

  let bytes: Uint8Array<ArrayBuffer>;
  if (rawValue instanceof Uint8Array) {
    if (rawValue.byteLength !== WT_CERT_HASH_BYTES) {
      throw new Error(
        `SHA-256 certificate hash must be ${WT_CERT_HASH_BYTES} bytes`,
      );
    }
    bytes = new Uint8Array(rawValue);
  } else if (rawValue instanceof ArrayBuffer) {
    if (rawValue.byteLength !== WT_CERT_HASH_BYTES) {
      throw new Error(
        `SHA-256 certificate hash must be ${WT_CERT_HASH_BYTES} bytes`,
      );
    }
    bytes = new Uint8Array(rawValue.slice(0));
  } else if (typeof rawValue === "string") {
    bytes = _wtDecodeCertHashString(rawValue);
  } else {
    throw new Error("Invalid WebTransport certificate hash value");
  }

  return { algorithm: algorithm as "sha-256", value: bytes };
}

let _wtTrustedCertHashes: WTCertHash[] = [];

/**
 * Sets trusted WebTransport serverCertificateHashes from a trusted host,
 * player, or lobby source. Never populate from untrusted URL parameters.
 * Pass null or [] to clear.
 */
export function wtSetTrustedCertHashes(
  hashes: readonly WTCertHashInput[] | null | undefined,
): void {
  if (hashes === null || hashes === undefined) {
    _wtTrustedCertHashes = [];
    return;
  }
  if (Array.isArray(hashes) === false) {
    throw new Error("WT_SetTrustedCertHashes: expected an array or null");
  }
  if (hashes.length > WT_MAX_TRUSTED_CERT_HASHES) {
    throw new Error(
      `WT_SetTrustedCertHashes: at most ${WT_MAX_TRUSTED_CERT_HASHES} hashes allowed`,
    );
  }
  const parsed: WTCertHash[] = [];
  for (let i = 0; i < hashes.length; i++) {
    parsed.push(wtParseCertHash(hashes[i]));
  }
  _wtTrustedCertHashes = parsed;
}

/**
 * Returns defensive copies of the trusted WebTransport SHA-256 cert hashes.
 */
export function wtGetTrustedCertHashes(): WTCertHash[] {
  return _wtTrustedCertHashes.map((h) => ({
    algorithm: h.algorithm,
    value: new Uint8Array(h.value),
  }));
}

/** Fills netPort: the whole port, so a missing member fails the type check. */
export function netInstall(port: NetPort): void {
  Object.assign(netPort, port);
}
