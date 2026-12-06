// The accept path both game-server drivers share (web-only, no C
// counterpart; it stands where net_dgrm.c's _Datagram_CheckNewConnections
// and Datagram_GetMessage do): session limits while a client handshakes,
// handing its socket to the engine, CheckNewConnections and QGetMessage.
// The write paths stay in each driver: WebTransport's reliable queue and
// datagram lane and WebSocket's bufferedAmount and ack-lag gate are different
// transports.

import { Sys_Printf } from "../src/platform/sys.ts";
import { net_message, type QSocket } from "../src/platform/net_framing.ts";
import {
  NetChannel_EnsureSequencer,
  type NetChannel_Sequencer,
  type PendingPacket,
} from "../src/platform/net_channel.ts";
import { createSessionSlots } from "./session_slots.ts";

/** The part of a driver's connection the accept path reads and writes. */
export interface ServerConnection {
  address: string;
  /** Game-facing state: false once the connection is dead or closing. */
  connected: boolean;
  sock: QSocket | null;
  sequencer?: NetChannel_Sequencer;
  pendingMessages?: PendingPacket[];
  pendingAcceptTimer: ReturnType<typeof setTimeout> | null;
  oversizedInboundLogged: boolean;
}

/**
 * NET_NewQSocket for a driver (game_server.ts injects it): given the sockets
 * the drivers have handed out but the server hasn't accepted, so it never
 * hands out more than there are free client slots (NET-1).
 */
export type SocketAllocator = (pendingConnections: number) => QSocket | null;

/** NET_FreeQSocket for a driver (game_server.ts injects it). */
export type SocketFreer = (sock: QSocket) => void;

/** A session's limit slots, from ServerAccept.reserve. */
export interface SessionReservation {
  /** The handshake has finished (either way); its slot is free again. */
  endHandshake(): void;
  /** The session has closed: frees both slots. Later calls do nothing. */
  release(): void;
}

/**
 * One driver's accept state: its socket allocator, the sockets handed out
 * and not yet accepted, and its session limits.
 */
export class ServerAccept<C extends ServerConnection> {
  allocator: SocketAllocator | null = null;
  freer: SocketFreer | null = null;
  /** Sockets handed out for sessions SV_CheckForNewClients hasn't accepted. */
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

  /**
   * closeConnection closes a connection the accept path gives up on;
   * onAfterShift (optional) runs after each inbound message is taken from a
   * connection's queue, to resume a paused reader.
   */
  constructor(
    private readonly closeConnection: (conn: C) => void,
    private readonly onAfterShift?: (conn: C) => void,
  ) {}

  /** The driver's connection behind sock, or null. */
  conn(sock: QSocket): C | null {
    return sock.driverdata as C | null;
  }

  /**
   * Take a handshake slot and one of ip's session slots, or log why not and
   * return null.
   */
  reserve(ip: string, address: string): SessionReservation | null {
    if (this.handshakes.total() >= this.maxHandshaking) {
      Sys_Printf(
        "Rejecting %s: %d sessions already handshaking\n",
        address,
        this.handshakes.total(),
      );
      return null;
    }
    const session = this.sessions.reserve(ip);
    if (session === null) {
      Sys_Printf(
        "Rejecting %s: %d sessions already open from %s\n",
        address,
        this.sessions.countFor(ip),
        ip,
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
  newSocket(driverLevel: number): QSocket | null {
    if (this.allocator === null) return null;
    const sock = this.allocator(this.pending.length);
    if (sock !== null) sock.driver = driverLevel;
    return sock;
  }

  /** Give sock back to the engine. */
  free(sock: QSocket): void {
    if (this.freer !== null) this.freer(sock);
    else sock.disconnected = true;
  }

  /**
   * Queue sock (whose driverdata is conn) for CheckNewConnections. If the
   * server hasn't accepted it in timeoutMs, it is freed and conn closed.
   */
  handOut(sock: QSocket, conn: C, timeoutMs: number): void {
    this.pending.push(sock);
    conn.pendingAcceptTimer = setTimeout(() => {
      conn.pendingAcceptTimer = null;
      const idx = this.pending.indexOf(sock);
      if (idx === -1 || sock.driverdata !== conn) return;
      Sys_Printf("Connection %s was never accepted, closing\n", conn.address);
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
        Sys_Printf("Skipped disconnected socket in pending queue\n");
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
   * The next message into net_message: 0 = none, 1 = reliable,
   * 2 = unreliable, -1 = dead. An oversized unreliable message is dropped
   * (the next update supersedes it); an oversized reliable one can't be
   * resynchronised, so the client is dropped.
   */
  getMessage(sock: QSocket): number {
    const conn = this.conn(sock);
    if (conn === null) return -1;

    const seq = NetChannel_EnsureSequencer(conn);
    if (!conn.connected && seq.pendingCount === 0) return -1;

    for (;;) {
      const next = seq.nextPacket(sock, false, this.onAfterShift, conn);
      if (next === null) break;

      if (next.payload.length > net_message.maxsize) {
        if (!next.reliable) {
          if (!conn.oversizedInboundLogged) {
            conn.oversizedInboundLogged = true;
            Sys_Printf(
              "Dropping oversized message (%d bytes) from %s\n",
              next.payload.length,
              conn.address,
            );
          }
          continue;
        }
        Sys_Printf(
          "Oversized reliable message (%d bytes) from %s, disconnecting\n",
          next.payload.length,
          conn.address,
        );
        conn.connected = false;
        seq.clear();
        return -1;
      }

      net_message.data.set(next.payload, 0);
      net_message.cursize = next.payload.length;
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
