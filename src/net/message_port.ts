// Origin: Icaro; WinQuake/net_loop.c
/**
 * The local connection over a MessagePort: the loopback driver's job
 * (loopback.ts, netDrivers[0]) when the server runs in a Worker and the
 * client on the page. The page makes a
 * "client" driver, the Worker a "server" driver, one on each end of the same
 * port, and each takes loopback's slot, so `connect local` and every
 * `driver === 0` check work as with loopback.
 *
 * As loopback: no handshake, no timeout, no loss. A reliable message may go
 * once the last one has been read (canSendMessage); an unreliable one only
 * while the peer holds less than loopback's unreliable limit unread (send
 * returns 0). Close tells the peer, which reads what was queued and then
 * nothing (0), and whose sends fail (-1).
 *
 * Deviations, since the peer is in another thread: what the peer has read is
 * known only when it says so, so the limits free up a little later than
 * loopback's; and at most MSGPORT_UNREAD_MESSAGES may be unread at once, so
 * that many small messages don't each take a fresh buffer.
 *
 * Messages travel in ArrayBuffers that are transferred, not copied, and the
 * reader sends them back once read, so after the first few messages no
 * buffer is allocated (Golden Rule #4). postMessage still allocates its
 * envelope and the receiver a view of each buffer; no Web API avoids that
 * without SharedArrayBuffer, which needs cross-origin isolation.
 *
 * Each connection has an id, so a message for one that has closed is
 * dropped rather than read by the next. Other messages on the port (the
 * host's control traffic) go to onControl, in order with the game's: a
 * `map` posted before a connect is read first.
 *
 * Nothing here touches a browser global at import time.
 *
 * @module
 */

import {
  NET_MAXMESSAGE,
  netMessageSet,
  netPort,
  type NetReceived,
  type NetSent,
  type QSocket,
  type SizeBufLike,
} from "./framing.ts";

/** What the driver needs of a MessagePort (Deno's and the browser's fit). */
interface MsgPortLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

/** The driver's own envelopes; any other message on the port is control. */
export const MSGPORT_CONNECT = 1;
export const MSGPORT_DATA = 2;
export const MSGPORT_READ = 3;
export const MSGPORT_CLOSE = 4;

/**
 * Bytes a peer may hold unread, after which unreliable sends wait: loopback's
 * (loopback.ts LOOP_UNRELIABLE_BYTES), each message counted as loopback
 * queues it, with a 4-byte header and aligned to 4.
 */
export const MSGPORT_UNRELIABLE_BYTES = NET_MAXMESSAGE + 4;

/** Messages a peer may hold unread, after which unreliable sends wait. */
export const MSGPORT_UNREAD_MESSAGES = 16;

/**
 * Spare buffers kept for reuse; more than this are left to the GC. Room for
 * every unreliable message that may be unread and a few reliable ones.
 */
const MSGPORT_POOL_MAX = MSGPORT_UNREAD_MESSAGES + 8;

/** A message's size in loopback's queue (net_loop.c IntAlign(n + 4)). */
function queuedBytes(length: number): number {
  return (length + 4 + 3) & ~3;
}

/**
 * One envelope shape for every kind, so the sender can reuse one object
 * (postMessage clones it before it returns).
 */
interface MsgPortEnvelope {
  /** MSGPORT_* */
  k: number;
  /** the connection's id */
  id: number;
  /** DATA: 1 reliable, 2 unreliable. READ: reliable messages read. */
  r: number;
  /** DATA: the message's length. READ: queuedBytes of what was read. */
  n: number;
  /** DATA: the message, in the first n bytes */
  b: ArrayBuffer | null;
  /** READ: the buffers read, handed back */
  f: ArrayBuffer[] | null;
}

/** One side's state of its current connection. */
interface MsgPortConn {
  id: number;
  sock: QSocket | null;
  /** this side closed it */
  closed: boolean;
  /** the peer closed it */
  peerClosed: boolean;
  /** received DATA envelopes, oldest at head */
  queue: MsgPortEnvelope[];
  head: number;
  /** queuedBytes sent that the peer hasn't read */
  unread: number;
  /** messages sent that the peer hasn't read */
  unreadMessages: number;
  /** read since the last READ was sent */
  readReliable: number;
  readBytes: number;
  readBuffers: ArrayBuffer[];
}

interface MsgPortDriverOptions {
  /** "client" connects (the page); "server" accepts (the Worker) */
  side: "client" | "server";
  port: MsgPortLike;
  /** A message on the port that isn't the driver's */
  onControl?: (data: unknown) => void;
  /** searchForHosts, which loopback answers from the local server */
  searchForHosts?: (xmit: boolean) => void;
}

/** A NetDriver (src/net/socket.ts) over a MessagePort, plus control. */
export interface MsgPortDriver {
  name: string;
  /** "client" on the page, "server" in the Worker */
  readonly side: "client" | "server";
  initialized: boolean;
  init(level: number): boolean;
  listen(state: boolean): void;
  searchForHosts(xmit: boolean): void;
  connect(host: string | null): QSocket | null;
  checkNewConnections(): QSocket | null;
  qGetMessage(sock: QSocket): NetReceived;
  qSendMessage(sock: QSocket, data: SizeBufLike): NetSent;
  sendUnreliableMessage(sock: QSocket, data: SizeBufLike): NetSent;
  canSendMessage(sock: QSocket): boolean;
  canSendUnreliableMessage(sock: QSocket): boolean;
  close(sock: QSocket): void;
  shutdown(): void;
  /**
   * Posts a control message, in order with the game's. An object whose `k`
   * is a MSGPORT_* kind would be taken for the driver's own.
   */
  postControl(message: unknown, transfer?: Transferable[]): void;
  /** Buffers kept for reuse (for tests and net_stats) */
  readonly spareBuffers: number;
  /** Whether sock is this driver's current, open connection */
  isConnection(sock: QSocket | null): boolean;
}

function newConn(id: number): MsgPortConn {
  return {
    id,
    sock: null,
    closed: false,
    peerClosed: false,
    queue: [],
    head: 0,
    unread: 0,
    unreadMessages: 0,
    readReliable: 0,
    readBytes: 0,
    readBuffers: [],
  };
}

/** Makes one end of the local connection over port. */
export function createMsgPortDriver(
  options: MsgPortDriverOptions,
): MsgPortDriver {
  const port = options.port;
  const isClient = options.side === "client";
  let level = 0;
  let nextId = 1;
  let conn: MsgPortConn | null = null;
  /** server: a connection the client opened that hasn't been accepted */
  let pending: MsgPortConn | null = null;

  // spare buffers, each with the view the sender copies into
  const pool: Uint8Array[] = [];
  // reused by every post: postMessage clones before it returns
  const out: MsgPortEnvelope = {
    k: 0,
    id: 0,
    r: 0,
    n: 0,
    b: null,
    f: null,
  };
  const transfer: ArrayBuffer[] = [];
  const noTransfer: Transferable[] = [];

  function post(k: number, id: number): void {
    out.k = k;
    out.id = id;
    out.r = 0;
    out.n = 0;
    out.b = null;
    out.f = null;
    port.postMessage(out, noTransfer);
  }

  function keep(buffer: ArrayBuffer): void {
    if (pool.length < MSGPORT_POOL_MAX) pool.push(new Uint8Array(buffer));
  }

  function take(): Uint8Array {
    const view = pool.pop();
    return view !== undefined ? view : new Uint8Array(NET_MAXMESSAGE);
  }

  /** Hands back what has been read since the last READ. */
  function flushRead(c: MsgPortConn): void {
    if (c.readBytes === 0 && c.readBuffers.length === 0) return;
    if (c.closed === false && c.peerClosed === false) {
      out.k = MSGPORT_READ;
      out.id = c.id;
      out.r = c.readReliable;
      out.n = c.readBytes;
      out.b = null;
      out.f = c.readBuffers;
      transfer.length = 0;
      for (let i = 0; i < c.readBuffers.length; i++) {
        transfer.push(c.readBuffers[i]);
      }
      port.postMessage(out, transfer);
      out.f = null;
      transfer.length = 0;
    } else {
      // the peer is gone: the buffers stay here
      for (let i = 0; i < c.readBuffers.length; i++) keep(c.readBuffers[i]);
    }
    c.readBuffers.length = 0;
    c.readReliable = 0;
    c.readBytes = 0;
  }

  /** Drops what a closed connection still holds. */
  function release(c: MsgPortConn): void {
    for (let i = c.head; i < c.queue.length; i++) {
      const b = c.queue[i].b;
      if (b !== null) keep(b);
    }
    c.queue.length = 0;
    c.head = 0;
    for (let i = 0; i < c.readBuffers.length; i++) keep(c.readBuffers[i]);
    c.readBuffers.length = 0;
  }

  function connFor(sock: QSocket): MsgPortConn | null {
    const c = sock.driverdata as MsgPortConn | null;
    return c !== null && c === conn ? c : null;
  }

  function onMessage(event: MessageEvent): void {
    const data = event.data as MsgPortEnvelope | null;
    if (
      data === null || typeof data !== "object" || typeof data.k !== "number" ||
      data.k < MSGPORT_CONNECT || data.k > MSGPORT_CLOSE
    ) {
      if (options.onControl !== undefined) options.onControl(event.data);
      return;
    }

    switch (data.k) {
      case MSGPORT_CONNECT: {
        if (isClient) return;
        // a new connection ends the last one, as a second loopConnect
        // would
        if (conn !== null) conn.peerClosed = true;
        if (pending !== null) release(pending);
        pending = newConn(data.id);
        return;
      }
      case MSGPORT_DATA: {
        const c = conn !== null && conn.id === data.id ?
          conn :
          pending !== null && pending.id === data.id ?
          pending :
          null;
        if (c === null || c.closed === true) {
          // for a connection that is gone: keep the buffer
          if (data.b !== null) keep(data.b);
          return;
        }
        c.queue.push(data);
        return;
      }
      case MSGPORT_READ: {
        if (data.f !== null) {
          for (let i = 0; i < data.f.length; i++) keep(data.f[i]);
        }
        if (conn === null || conn.id !== data.id) return;
        conn.unread = Math.max(0, conn.unread - data.n);
        if (data.f !== null) {
          conn.unreadMessages = Math.max(
            0,
            conn.unreadMessages - data.f.length,
          );
        }
        if (data.r > 0 && conn.sock !== null) conn.sock.canSend = true;
        return;
      }
      case MSGPORT_CLOSE: {
        if (conn !== null && conn.id === data.id) {
          conn.peerClosed = true;
        } else if (pending !== null && pending.id === data.id) {
          release(pending);
          pending = null;
        }
        return;
      }
    }
  }

  function send(sock: QSocket, data: SizeBufLike, reliable: boolean): NetSent {
    const c = connFor(sock);
    if (c === null || c.closed === true || c.peerClosed === true) return -1;
    const length = data.cursize;
    const queued = queuedBytes(length);
    if (
      reliable === false &&
      (c.unread + queued > MSGPORT_UNRELIABLE_BYTES ||
        c.unreadMessages >= MSGPORT_UNREAD_MESSAGES)
    ) {
      return 0;
    }

    const view = take();
    view.set(data.data.subarray(0, length));
    out.k = MSGPORT_DATA;
    out.id = c.id;
    out.r = reliable === true ? 1 : 2;
    out.n = length;
    out.b = view.buffer as ArrayBuffer;
    out.f = null;
    transfer.length = 0;
    transfer.push(out.b);
    port.postMessage(out, transfer);
    out.b = null;
    transfer.length = 0;

    c.unread += queued;
    c.unreadMessages++;
    if (reliable === true) sock.canSend = false;
    return 1;
  }

  const driver: MsgPortDriver = {
    name: "MessagePort",
    side: options.side,
    initialized: false,

    init(driverLevel: number): boolean {
      level = driverLevel;
      port.onmessage = onMessage;
      return true;
    },

    listen(_state: boolean): void {},

    searchForHosts(xmit: boolean): void {
      if (options.searchForHosts !== undefined) options.searchForHosts(xmit);
    },

    connect(host: string | null): QSocket | null {
      if (isClient === false || host !== "local") return null;
      if (conn !== null && conn.closed === false) {
        // C's Loop_Connect reuses the pair; here the old connection ends
        post(MSGPORT_CLOSE, conn.id);
        release(conn);
        conn.closed = true;
      }
      const sock = netPort.newQSocket(level);
      if (sock === null) {
        netPort.conPrintf("Loop_Connect: no qsocket available\n");
        return null;
      }
      sock.address = "localhost";
      sock.canSend = true;
      conn = newConn(nextId++);
      conn.sock = sock;
      sock.driverdata = conn;
      post(MSGPORT_CONNECT, conn.id);
      return sock;
    },

    checkNewConnections(): QSocket | null {
      if (isClient === true || pending === null) return null;
      const sock = netPort.newQSocket(level);
      if (sock === null) {
        netPort.conPrintf("Loop_CheckNewConnections: no qsocket\n");
        return null;
      }
      if (conn !== null) release(conn);
      conn = pending;
      pending = null;
      conn.sock = sock;
      sock.address = "LOCAL";
      sock.canSend = true;
      sock.driverdata = conn;
      return sock;
    },

    qGetMessage(sock: QSocket): NetReceived {
      const c = connFor(sock);
      if (c === null || c.closed === true) return -1;
      // after the peer has gone, loopback too reads nothing rather than
      // failing (loopGetMessage): only sends fail
      if (c.head === c.queue.length) return 0;

      const env = c.queue[c.head];
      c.queue[c.head] = null as unknown as MsgPortEnvelope;
      c.head++;
      if (c.head === c.queue.length) {
        c.queue.length = 0;
        c.head = 0;
      }

      const buffer = env.b as ArrayBuffer;
      if (netMessageSet(new Uint8Array(buffer, 0, env.n), env.n) === false) {
        keep(buffer);
        netPort.conPrintf("Loop_GetMessage: message of %d bytes\n", env.n);
        return -1;
      }
      c.readBuffers.push(buffer);
      c.readBytes += queuedBytes(env.n);
      if (env.r === 1) c.readReliable++;
      // hand the buffers back once the queue is empty, and at once after a
      // reliable message, so the peer may send its next (loopGetMessage)
      if (c.queue.length === 0 || env.r === 1) flushRead(c);
      return env.r === 1 ? 1 : 2;
    },

    qSendMessage(sock: QSocket, data: SizeBufLike): NetSent {
      return send(sock, data, true);
    },

    sendUnreliableMessage(sock: QSocket, data: SizeBufLike): NetSent {
      return send(sock, data, false);
    },

    canSendMessage(sock: QSocket): boolean {
      const c = connFor(sock);
      if (c === null || c.closed === true || c.peerClosed === true) {
        return false;
      }
      return sock.canSend;
    },

    canSendUnreliableMessage(_sock: QSocket): boolean {
      return true;
    },

    close(sock: QSocket): void {
      const c = sock.driverdata as MsgPortConn | null;
      sock.driverdata = null;
      sock.canSend = true;
      if (c === null || c.closed === true) return;
      c.closed = true;
      c.sock = null;
      if (c.peerClosed === false) post(MSGPORT_CLOSE, c.id);
      release(c);
    },

    shutdown(): void {
      if (conn !== null && conn.closed === false) {
        if (conn.peerClosed === false) post(MSGPORT_CLOSE, conn.id);
        release(conn);
        conn.closed = true;
      }
      if (pending !== null) {
        release(pending);
        pending = null;
      }
      port.onmessage = null;
    },

    postControl(message: unknown, list?: Transferable[]): void {
      port.postMessage(message, list !== undefined ? list : noTransfer);
    },

    get spareBuffers(): number {
      return pool.length;
    },

    isConnection(sock: QSocket | null): boolean {
      return sock !== null && conn !== null && conn.closed === false &&
        sock.driverdata === conn;
    },
  };
  return driver;
}
