// The accept path of the game server's driver, websocket_server.ts (web-only, no
// C counterpart; it stands where net_dgrm.c's _Datagram_CheckNewConnections
// and Datagram_GetMessage do): session limits while a client handshakes,
// handing its socket to the engine, checkNewConnections and qGetMessage.

import { sysPrintf } from "../../src/platform/sys.ts";
import { joinLog } from "../../src/platform/join_log.ts";
import { ROOM_MAX_PLAYERS } from "../../src/platform/player_limits.ts";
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
import {
  createSessionSlots,
  ipCountKey,
} from "../../src/platform/session_slots.ts";
import { isLoopback } from "../../src/platform/deno/client_address.ts";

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
  /**
   * The socket has really closed, which can be long after release (or never).
   * Later calls do nothing.
   */
  socketClosed(): void;
  /**
   * Set by the driver to close the connection: its handshake was dropped to
   * make room, and both slots are already free.
   */
  onEvict: (() => void) | null;
}

/** A session still handshaking: whose it is and how to drop it. */
interface Handshake {
  key: string;
  evict(): void;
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
  /**
   * Sessions still handshaking, all clients; open sessions per client
   * address (ipCountKey).
   */
  maxHandshaking = ROOM_MAX_PLAYERS;
  maxPerIp = 8;
  /**
   * Sockets not yet closed, all clients. Play needs a few dozen; this is far
   * enough under the usual 1024 file descriptors to leave room for the rest.
   */
  maxSockets = 256;

  /** Unfinished handshakes: a Set iterates in insertion order, oldest first. */
  private readonly handshakes = new Set<Handshake>();
  private readonly sessions = createSessionSlots(
    () => Infinity,
    () => this.maxPerIp,
  );

  /**
   * Every socket from its upgrade until it has really closed. Deno waits for
   * the peer to answer close(), and has no way to drop one that doesn't.
   */
  private readonly sockets = createSessionSlots(
    () => this.maxSockets,
    () => Infinity,
  );

  /** Closes a connection the accept path gives up on. */
  private readonly closeConnection: (conn: C) => void;

  constructor(closeConnection: (conn: C) => void) {
    this.closeConnection = closeConnection;
  }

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
   * Unfinished handshakes one address may hold: half the sessions it may
   * open, and never more than half of all the slots. A handshake lasts about a
   * round trip, so players behind one address seldom have many at once. A
   * loopback address is a proxy that dropped the client's (client_address.ts):
   * every player shares it, so it may hold as many as it has sessions.
   */
  private handshakesPerIp(ip: string): number {
    if (isLoopback(ip)) return this.maxPerIp;
    return Math.ceil(Math.min(this.maxPerIp, this.maxHandshaking) / 2);
  }

  /**
   * Sockets one address may have not yet closed: room over its sessions for
   * ones still closing, and at most a quarter of maxSockets however high
   * -maxperip is.
   */
  private socketsPerIp(): number {
    return Math.min(4 * this.maxPerIp, 64);
  }

  /**
   * Take a handshake slot and one of ip's session slots, or log why not and
   * return null. An unfinished handshake never keeps a newcomer out of the
   * handshake slots: past ip's share its own oldest is dropped, and with all
   * of them taken the oldest of anyone's. A silent socket would otherwise
   * hold its slot until the timeout, and a few addresses reopening theirs
   * would lock the server (webrtc.ts's RTC_MAX_HANDSHAKING does the same).
   * A dropped socket still counts until it closes, so one that never does
   * can't be piled up without end. A loopback address is everyone behind a
   * proxy (handshakesPerIp), so only maxSockets bounds its sockets.
   * The refusal's log line has no address: a refused WebSocket's appears
   * nowhere else in the log.
   */
  reserve(ip: string): SessionReservation | null {
    const key = ipCountKey(ip);
    // Before anything is evicted for a newcomer that would be refused
    if (this.sockets.total() >= this.maxSockets) {
      joinLog(
        "Join refused",
        "",
        "too many sockets not yet closed",
        this.sockets.total() + " open",
      );
      return null;
    }
    if (!isLoopback(ip) && this.sockets.countFor(key) >= this.socketsPerIp()) {
      joinLog(
        "Join refused",
        "",
        "too many sockets not yet closed from one address",
        this.sockets.countFor(key) + " open",
      );
      return null;
    }
    let own = 0;
    let ownOldest: Handshake | null = null;
    for (const h of this.handshakes) {
      if (h.key !== key) continue;
      own++;
      ownOldest ??= h;
    }
    if (ownOldest !== null && own >= this.handshakesPerIp(ip)) {
      ownOldest.evict();
    } else if (
      this.sessions.countFor(key) < this.maxPerIp &&
      this.handshakes.size >= this.maxHandshaking
    ) {
      const [oldest] = this.handshakes;
      oldest.evict();
    }
    const session = this.sessions.reserve(key);
    if (session === null) {
      joinLog(
        "Join refused",
        "",
        "too many connections from one address",
        this.sessions.countFor(key) + " open",
      );
      return null;
    }
    const socketClosed = this.sockets.reserve(key)!;
    const handshake: Handshake = {
      key,
      evict: () => {
        reservation.release();
        reservation.onEvict?.();
      },
    };
    const reservation: SessionReservation = {
      endHandshake: () => {
        this.handshakes.delete(handshake);
      },
      release: () => {
        this.handshakes.delete(handshake);
        session();
      },
      socketClosed,
      onEvict: null,
    };
    this.handshakes.add(handshake);
    return reservation;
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

  /** For tests: sessions handshaking, open, and handed out; sockets. */
  stats(): {
    handshaking: number;
    sessionsByIp: number;
    pending: number;
    sockets: number;
  } {
    return {
      handshaking: this.handshakes.size,
      sessionsByIp: this.sessions.total(),
      pending: this.pending.length,
      sockets: this.sockets.total(),
    };
  }
}
