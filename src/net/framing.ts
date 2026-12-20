// Origin: Icaro; WinQuake/net_main.c
// Wire framing constants/helpers and target-neutral network driver port.
// Shared by Deno server drivers (apps/room-server/*_server.ts), browser client
// drivers (src/platform/browser/net/), and core networking (src/net/socket.ts).

import { sysPrintf } from "../platform/sys.ts";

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
  /**
   * Server side: the 16 bytes of the client's hello (HELLO_SECRET_BYTES), which
   * name its place in the room, or null for a connection that sent none (the
   * local client). Kept per socket and per client only: never logged, shown or
   * saved.
   */
  resumeSecret: Uint8Array | null;
  /** web-only: a full room let it in for a returning guest (netResumeQueued) */
  resumeAdmitted: boolean;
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
  ) => QSocket | null | Promise<QSocket | null>;
  /** @see WinQuake/net.h net_driver_t.CheckNewConnections */
  checkNewConnections: () => QSocket | null;
  /** @see WinQuake/net.h net_driver_t.QGetMessage */
  qGetMessage: (sock: QSocket) => NetReceived;
  /** @see WinQuake/net.h net_driver_t.QSendMessage */
  qSendMessage: (sock: QSocket, data: SizeBufLike) => NetSent;
  /** @see WinQuake/net.h net_driver_t.SendUnreliableMessage */
  sendUnreliableMessage: (sock: QSocket, data: SizeBufLike) => NetSent;
  /** @see WinQuake/net.h net_driver_t.CanSendMessage */
  canSendMessage: (sock: QSocket) => boolean;
  /** @see WinQuake/net.h net_driver_t.CanSendUnreliableMessage */
  canSendUnreliableMessage: (sock: QSocket) => boolean;
  /** @see WinQuake/net.h net_driver_t.Close */
  close: (sock: QSocket) => void;
  /**
   * Web addition: whether this driver has given up on sock's connection. A send
   * that returns -1 flags the socket lost only if this says so (a message too
   * large fails without it). A driver without it is dead once its driverdata
   * is null (netConnectionDead).
   */
  isDead?: (sock: QSocket) => boolean;
  /**
   * Web addition: keeps this peer's browser out until forgetRefused, where the
   * driver can know it again
   */
  refuse?: (sock: QSocket) => void;
  forgetRefused?: () => void;
  /** @see WinQuake/net.h net_driver_t.Shutdown */
  shutdown: () => void;
}

interface HandshakeReply {
  /** the sender's ICARO_REVISION */
  version: number;
  status: number;
  reason: string;
}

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

/**
 * The step a join failed at: reaching the lobby, the lobby's own refusal, its
 * robot check, the host not answering, the direct connection, the game data
 */
export type JoinStep =
  | "lobby"
  | "refused"
  | "check"
  | "host"
  | "direct"
  | "data";

/**
 * A join that failed, for the screen that offers what to do next: ended, the
 * room is gone; away, its host may be back; failed, at `step`
 */
export interface JoinFailure {
  /** the address that was joined, to connect to again */
  host: string;
  kind: "ended" | "away" | "failed";
  step?: JoinStep;
}

/**
 * What the platform's network drivers call up into the engine. Core reads the
 * local server from netState (globals.ts), not from here.
 */
export interface NetPort {
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  conDPrintf: (fmt: string, ...args: unknown[]) => void;
  /** driver: the caller's index in netDrivers, which its init was given */
  newQSocket: (
    driver: number,
    pending?: number,
    secret?: Uint8Array | null,
  ) => QSocket | null;
  /** whether a kick keeps this hello secret out (netRefuseSecret) */
  secretRefused: (secret: Uint8Array | null) => boolean;
  freeQSocket: (sock: QSocket) => void;
  quietConnect: () => boolean;
  cvarSet: (name: string, val: string) => void;
  /** The tab's local server, or null before the engine registers it */
  getServer: () => NetServerLike | null;
  setKeyDestMenu: () => void;
  clearReturnOnError: () => void;
  connectionError: (msg: string, failure?: JoinFailure) => void;
  openMainMenu: () => void;
  giveUpReconnect: (reason: string) => void;
}

/**
 * QuakeSpasm's 64000 (id: 8192), one MAX_MSGLEN reliable message. Ironwail
 * has 65535.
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

/**
 * Replaces netMessage with the first `length` bytes of `bytes`: how a driver
 * hands up what it received. netMessage doesn't allow overflow, so a message
 * that doesn't fit, or a bad length, returns false and leaves netMessage as it
 * was: never a truncated message, and never an error, since the bytes come from
 * a peer. The caller ends that connection.
 * @see WinQuake/common.c SZ_Clear, SZ_Write
 */
export function netMessageSet(bytes: Uint8Array, length: number): boolean {
  const data = netMessage.data;
  const limit = netMessage.maxsize < data.byteLength ?
    netMessage.maxsize :
    data.byteLength;
  if (length < 0 || length > bytes.length || length > limit) return false;
  data.set(length === bytes.length ? bytes : bytes.subarray(0, length));
  netMessage.cursize = length;
  return true;
}

// Wire protocol of the WebSocket and WebRTC transports
//
// Game packets: [magic:u8][sequence:u32le][ack:u32le][quake payload]
//
// Connect handshake: the first reliable message in each direction.
//   client -> server: "ICARO" [revision:u8] [secret:16 bytes], 22 bytes in all
//   server -> client: "ICARO" [revision:u8] [status:u8] [reason: utf-8]
//
// The revision byte is ICARO_REVISION (below), the same number
// svc_serverinfo carries, so a build of another revision is refused here,
// before any game data. The field is a byte, as it was when it was a separate
// version: a build from before revision 16 reads the byte at the same place and
// refuses a number it doesn't know with its own reply, and the status stays at
// offset 6 for it to read.

export const NET_PACKET_MAGIC = 0x71;
export const NET_PACKET_HEADER_BYTES = 9; // [magic:u8][sequence:u32][acknowledged:u32]

// Largest reliable frame payload either side accepts: one full game message
// plus the sequencing header.
export const NET_MAX_PACKET_BYTES = NET_MAXMESSAGE + NET_PACKET_HEADER_BYTES;

/**
 * Icaro's wire revision (docs/design/protocol-design.md, "Versioning rules"):
 * the one number a client and a server compare, in this handshake and in
 * svc_serverinfo. It is declared here, in the platform layer, because the
 * handshake is; protocol_defs.ts re-exports it with the history of each bump.
 */
export const ICARO_REVISION = 19;

export const HANDSHAKE_ACCEPT = 0;
export const HANDSHAKE_REJECT = 1;
const HANDSHAKE_MAGIC = [0x49, 0x43, 0x41, 0x52, 0x4f] as const; // "ICARO"
const HANDSHAKE_MAGIC_BYTES = 5;
const HANDSHAKE_MAX_REASON = 200;

function _hasHandshakeMagic(
  payload: Uint8Array | null | undefined,
): payload is Uint8Array {
  if (payload == null || payload.length < HANDSHAKE_MAGIC_BYTES + 1) {
    return false;
  }

  for (let i = 0; i < HANDSHAKE_MAGIC_BYTES; i++) {
    if (payload[i] !== HANDSHAKE_MAGIC[i]) {
      return false;
    }
  }

  return true;
}

/** QSocket.lostReason of a connection that went silent (net_messagetimeout) */
export const NET_LOST_TIMEOUT =
  "timed out, nothing came for net_messagetimeout";

/** Bytes of the secret a hello carries, right after the revision. */
export const HELLO_SECRET_BYTES = 16;

/**
 * The refusal a joiner gets when `kick` removed it (netRefuseSecret on a
 * WebSocket room server, the host's refused peers on WebRTC): the client
 * stops retrying on it.
 */
export const NET_REMOVED_REASON = "The host removed you";

/**
 * True if a and b are the same bytes, in time that doesn't depend on where
 * they differ. Hello secrets are compared only with this.
 */
export function netSecretsEqual(
  a: Uint8Array | null,
  b: Uint8Array | null,
): boolean {
  if (a === null || b === null || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** A revision-18 hello is always this long: magic, revision, the secret. */
export const HELLO_BYTES = HANDSHAKE_MAGIC_BYTES + 1 + HELLO_SECRET_BYTES;

/**
 * Client hello: one message, [magic][revision][secret:16]. The secret names
 * the client's place in the room it joins, so the server can hold it while
 * the connection is down (sv_holdtime). It is the client's own random bytes
 * for that room, made once and kept (src/net/resume_secret.ts).
 */
export function netBuildHello(
  secret: Uint8Array,
): Uint8Array<ArrayBuffer> {
  if (secret.length !== HELLO_SECRET_BYTES) {
    throw new Error("a hello's secret is " + HELLO_SECRET_BYTES + " bytes");
  }
  const payload = new Uint8Array(HELLO_BYTES);
  payload.set(HANDSHAKE_MAGIC, 0);
  payload[HANDSHAKE_MAGIC_BYTES] = ICARO_REVISION;
  payload.set(secret, HANDSHAKE_MAGIC_BYTES + 1);
  return payload;
}

/**
 * Parse a client hello.
 * Returns the client's ICARO_REVISION, or -1 if it is not a hello.
 */
export function netParseHello(
  payload: Uint8Array | null | undefined,
): number {
  if (_hasHandshakeMagic(payload) === false) {
    return -1;
  }

  return payload[HANDSHAKE_MAGIC_BYTES];
}

/**
 * The secret of a hello that netParseHello took as this revision's: a copy,
 * or null when its length isn't HELLO_BYTES exactly.
 */
export function netParseHelloSecret(
  payload: Uint8Array,
): Uint8Array | null {
  if (payload.length !== HELLO_BYTES) return null;
  return payload.slice(HANDSHAKE_MAGIC_BYTES + 1, HELLO_BYTES);
}

/**
 * Server reply to a hello: one message.
 * status is HANDSHAKE_ACCEPT or HANDSHAKE_REJECT; reason is shown to
 * the player on reject.
 */
export function netBuildHandshakeReply(
  status: number,
  reason = "",
): Uint8Array<ArrayBuffer> {
  let reasonBytes = new TextEncoder().encode(reason);
  if (reasonBytes.length > HANDSHAKE_MAX_REASON) {
    reasonBytes = reasonBytes.subarray(0, HANDSHAKE_MAX_REASON);
  }

  const payload = new Uint8Array(
    HANDSHAKE_MAGIC_BYTES + 2 + reasonBytes.length,
  );
  payload.set(HANDSHAKE_MAGIC, 0);
  payload[HANDSHAKE_MAGIC_BYTES] = ICARO_REVISION;
  payload[HANDSHAKE_MAGIC_BYTES + 1] = status;
  payload.set(reasonBytes, HANDSHAKE_MAGIC_BYTES + 2);
  return payload;
}

/** Parse a server handshake reply. */
export function netParseHandshakeReply(
  payload: Uint8Array | null | undefined,
): HandshakeReply | null {
  if (
    _hasHandshakeMagic(payload) === false ||
    payload.length < HANDSHAKE_MAGIC_BYTES + 2
  ) {
    return null;
  }

  return {
    version: payload[HANDSHAKE_MAGIC_BYTES],
    status: payload[HANDSHAKE_MAGIC_BYTES + 1],
    reason: new TextDecoder().decode(
      payload.subarray(HANDSHAKE_MAGIC_BYTES + 2),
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
export const WS_MAX_MESSAGE_BYTES = WS_CHANNEL_BYTES + NET_MAX_PACKET_BYTES;

/**
 * What each member of netPort does until netInstall gives it a provider. A
 * realm with no provider for a member passes the one here.
 */
export const netDefaults: Readonly<NetPort> = Object.freeze({
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  conDPrintf: (_fmt: string, ..._args: unknown[]) => {},
  newQSocket: () => null,
  secretRefused: () => false,
  freeQSocket: (_sock: QSocket) => {},
  quietConnect: () => false,
  cvarSet: (_name: string, _val: string) => {},
  getServer: () => null,
  setKeyDestMenu: () => {},
  clearReturnOnError: () => {},
  connectionError: (_msg: string, _failure?: JoinFailure) => {},
  openMainMenu: () => {},
  giveUpReconnect: (_reason: string) => {},
});

/**
 * Target-neutral runtime bridge for network drivers (P1). src/wire/host.ts
 * fills it (netInstall; wire/server.ts and wire/page.ts call it through
 * wireHostPorts), so browser and Deno drivers never import core or game
 * modules directly.
 */
export const netPort: NetPort = { ...netDefaults };

/** Fills netPort: the whole port, so a missing member fails the type check. */
export function netInstall(port: NetPort): void {
  Object.assign(netPort, port);
}
