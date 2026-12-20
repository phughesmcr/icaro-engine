// The accept path of the game server's driver, websocket_server.ts (web-only, no
// C counterpart; it stands where net_dgrm.c's _Datagram_CheckNewConnections
// and Datagram_GetMessage do): session limits while a client handshakes,
// handing its socket to the engine, checkNewConnections and qGetMessage.

import { sysPrintf } from "../../src/platform/sys.ts";
import { joinLog } from "../../src/platform/join_log.ts";
import {
  ICARO_REVISION,
  netMessage,
  type NetReceived,
  type QSocket,
} from "../../src/net/framing.ts";
import {
  type NetChannelSequencer,
  netSecretPending,
} from "../../src/net/channel.ts";
import { createSessionSlots } from "../../src/platform/session_slots.ts";

/** The part of a driver's connection the accept path reads and writes. */
export interface ServerConnection {
  address: string;
  /** The transport is gone: a pending socket of it claims no place. */
  dead?: boolean;
  /** Game-facing state: false once the connection is dead or closing. */
  connected: boolean;
  sock: QSocket | null;
  sequencer: NetChannelSequencer;
  pendingAcceptTimer: ReturnType<typeof setTimeout> | null;
  oversizedInboundLogged: boolean;
}

/**
 * netNewQSocket for a driver (game_server.ts injects it, with the driver's
 * index in netDrivers): given the sockets the driver has handed out but the
 * server hasn't accepted, so it never hands out more than there are free client
 * slots (NET-1).
 */
export type SocketAllocator = (
  pendingConnections: number,
  secret: Uint8Array | null,
) => QSocket | null;

/** netFreeQSocket for a driver (game_server.ts injects it). */
export type SocketFreer = (sock: QSocket) => void;

/**
 * The connection is dead: the next qGetMessage returns -1. reason is fixed
 * text for svDropClient's log line; the first one given stays.
 */
export function connectionLost(conn: ServerConnection, reason: string): void {
  conn.connected = false;
  if (conn.sock !== null && conn.sock.lostReason === "") {
    conn.sock.lostReason = reason;
  }
}

/** Logs a refused first message: netChannelValidateClientHello's version. */
export function joinLogBadHello(address: string, version: number): void {
  if (version < 0) {
    joinLog("Join refused", address, "the first message isn't a handshake");
  } else {
    joinLog(
      "Join refused",
      address,
      "wrong revision",
      "client " + version + ", server " + ICARO_REVISION,
    );
  }
}

/** A session's limit slots, from ServerAccept.reserve. */
export interface SessionReservation {
  /** The handshake has finished (either way); its slot is free again. */
  endHandshake(): void;
  /** The session has closed: frees both slots. Later calls do nothing. */
  release(): void;
}

/** sock's connection (C: void *driverdata), null once it has closed */
function _connOf<C extends ServerConnection>(sock: QSocket): C | null {
  return sock.driverdata as C | null;
}

/** A pending socket whose transport has died claims no place. */
function _pendingLive(sock: QSocket): boolean {
  return _connOf(sock)?.dead !== true;
}

/**
 * One driver's accept state: its socket allocator, the sockets handed out
 * and not yet accepted, and its session limits.
 */
export class ServerAccept<C extends ServerConnection> {
  allocator: SocketAllocator | null = null;
  freer: SocketFreer | null = null;
  /** Sockets handed out for sessions svCheckForNewClients hasn't accepted. */
  readonly pending: QSocket[] = [];
  /** Sessions still handshaking, all clients; open sessions per client IP. */
  maxHandshaking = 16;
  maxPerIp = 8;

  private readonly handshakes = createSessionSlots(
    () => this.maxHandshaking,
    () => Infinity,
  );
  private readonly sessions = createSessionSlots(
    () => Infinity,
    () => this.maxPerIp,
  );

  /** closeConnection closes a connection the accept path gives up on */
  constructor(
    private readonly closeConnection: (conn: C) => void,
  ) {}

  /** The driver's connection behind sock, or null. */
  conn(sock: QSocket): C | null {
    return _connOf<C>(sock);
  }

  /**
   * Whether sock's connection is gone (NetDriver.isDead): closed, or its
   * transport dead, or no longer connected.
   */
  isDead(sock: QSocket): boolean {
    const conn = this.conn(sock);
    return conn === null || conn.connected === false || conn.dead === true;
  }

  /**
   * Take a handshake slot and one of ip's session slots, or log why not and
   * return null. The log line has no address: a refused WebSocket's appears
   * nowhere else in the log.
   */
  reserve(ip: string): SessionReservation | null {
    if (this.handshakes.total() >= this.maxHandshaking) {
      joinLog(
        "Join refused",
        "",
        "too many connections still handshaking",
        this.handshakes.total() + " open",
      );
      return null;
    }
    const session = this.sessions.reserve(ip);
    if (session === null) {
      joinLog(
        "Join refused",
        "",
        "too many connections from one address",
        this.sessions.countFor(ip) + " open",
      );
      return null;
    }
    const handshake = this.handshakes.reserve(ip)!;
    return {
      endHandshake: handshake,
      release: () => {
        handshake();
        session();
      },
    };
  }

  /** A socket from the engine for a new session, or null when full. */
  newSocket(secret: Uint8Array | null = null): QSocket | null {
    if (
      this.allocator === null ||
      netSecretPending(this.pending, secret, _pendingLive)
    ) {
      return null; // or a second claim on a place already waiting
    }
    return this.allocator(this.pending.length, secret);
  }

  /** Give sock back to the engine. */
  free(sock: QSocket): void {
    if (this.freer !== null) this.freer(sock);
    else sock.disconnected = true;
  }

  /**
   * Queue sock (whose driverdata is conn) for checkNewConnections. If the
   * server hasn't accepted it in timeoutMs, it is freed and conn closed.
   */
  handOut(sock: QSocket, conn: C, timeoutMs: number): void {
    this.pending.push(sock);
    conn.pendingAcceptTimer = setTimeout(() => {
      conn.pendingAcceptTimer = null;
      const idx = this.pending.indexOf(sock);
      if (idx === -1 || sock.driverdata !== conn) return;
      joinLog(
        "Join dropped",
        conn.address,
        "the server never took the connection",
      );
      this.pending.splice(idx, 1);
      sock.driverdata = null;
      conn.sock = null;
      this.free(sock);
      this.closeConnection(conn);
    }, timeoutMs);
  }

  /** The next handed-out socket whose connection is still alive, or null. */
  checkNewConnections(): QSocket | null {
    while (this.pending.length > 0) {
      const sock = this.pending.shift()!;
      if (sock.disconnected) continue; // already freed
      const conn = this.conn(sock);
      if (conn === null || !conn.connected) {
        // Died before the server took it: free the socket here
        joinLog(
          "Join dropped",
          sock.address,
          "closed before the server took the connection",
        );
        sock.driverdata = null;
        if (conn !== null) {
          conn.sock = null;
          this.closeConnection(conn);
        }
        this.free(sock);
        continue;
      }
      if (conn.pendingAcceptTimer !== null) {
        clearTimeout(conn.pendingAcceptTimer);
        conn.pendingAcceptTimer = null;
      }
      return sock;
    }
    return null;
  }

  /**
   * The next message into netMessage: 0 = none, 1 = reliable,
   * 2 = unreliable, -1 = dead. An oversized unreliable message is dropped
   * (the next update supersedes it); an oversized reliable one can't be
   * resynchronised, so the client is dropped.
   */
  getMessage(sock: QSocket): NetReceived {
    const conn = this.conn(sock);
    if (conn === null) return -1;

    const seq = conn.sequencer;
    if (!conn.connected && seq.pendingCount === 0) return -1;

    for (;;) {
      const next = seq.nextPacket(sock);
      if (next === null) break;

      if (next.payload.length > netMessage.maxsize) {
        if (!next.reliable) {
          if (!conn.oversizedInboundLogged) {
            conn.oversizedInboundLogged = true;
            sysPrintf(
              "Dropping oversized message (%d bytes) from %s\n",
              next.payload.length,
              conn.address,
            );
          }
          continue;
        }
        sysPrintf(
          "Oversized reliable message (%d bytes) from %s, disconnecting\n",
          next.payload.length,
          conn.address,
        );
        connectionLost(conn, "oversized message");
        seq.clear();
        return -1;
      }

      netMessage.data.set(next.payload, 0);
      netMessage.cursize = next.payload.length;
      sock.lastMessageTime = performance.now() / 1000;
      return next.reliable ? 1 : 2;
    }

    return conn.connected ? 0 : -1;
  }

  /** For tests: sessions handshaking, open, and handed out. */
  stats(): { handshaking: number; sessionsByIp: number; pending: number } {
    return {
      handshaking: this.handshakes.total(),
      sessionsByIp: this.sessions.total(),
      pending: this.pending.length,
    };
  }
}
