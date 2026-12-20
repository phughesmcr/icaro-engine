// Origin: Icaro
// Fake network conditions on the client's own remote connection.

import {
  NET_MAXMESSAGE,
  netMessage,
  type NetReceived,
  type NetSent,
  type SizeBufLike,
} from "./framing.ts";
import { netChannelIsNewerSequence } from "./channel.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { netCounts, netDrivers, NetSocket } from "./socket.ts";
import { netState } from "./globals.ts";
import { netDiagIncoming, netDiagSent } from "./diagnostics.ts";
import { netConnectionDead } from "./transports.ts";

// Fake network conditions (Icaro; no reference in id, QuakeSpasm or Ironwail).
// They act only on the connection this client made with netConnect to another
// machine: never on loopback, never on a server's sockets, so a player hosting
// a room doesn't affect the guests. Not saved. They carry neither URL_SAFE nor
// SERVER_OK (platform/trust.ts), so no link or remote server can set them.

/** Delay in ms added to each message, each way (round trip: twice this) */
export const net_fakelag = new Cvar("net_fakelag", "0");

/** A further 0 to this many ms, random per message; order is kept */
export const net_fakejitter = new Cvar("net_fakejitter", "0");

/** Percent of unreliable messages lost, each way; reliables are never lost */
export const net_fakeloss = new Cvar("net_fakeloss", "0");

/** Seed of the jitter and loss sequences, restarted on each connection */
export const net_fakeseed = new Cvar("net_fakeseed", "1");

/** Cap on net_fakelag and net_fakejitter, in ms */
const NET_FAKE_MAX_MS = 2000;

const NET_FAKE_SLOTS = 1024;

const NET_FAKE_BYTES = 1 << 20;

/**
 * One direction's delayed messages: a FIFO of slots over a ring of bytes,
 * allocated once, so queueing a message allocates nothing.
 */
class NetFakeQueue {
  readonly data = new Uint8Array(NET_FAKE_BYTES);
  readonly offset = new Int32Array(NET_FAKE_SLOTS);
  readonly length = new Int32Array(NET_FAKE_SLOTS);
  readonly reliable = new Uint8Array(NET_FAKE_SLOTS);
  readonly release = new Float64Array(NET_FAKE_SLOTS);
  /** Incoming: the socket's ackSequence as the driver read it */
  readonly ack = new Int32Array(NET_FAKE_SLOTS);
  head = 0;
  count = 0;
  lastRelease = 0;
  lossState = 0;
  jitterState = 0;

  reset(lossSeed: number, jitterSeed: number): void {
    this.head = 0;
    this.count = 0;
    this.lastRelease = 0;
    this.lossState = lossSeed >>> 0;
    this.jitterState = jitterSeed >>> 0;
  }

  /** Where a message of len bytes would go, or -1 if there is no room */
  fit(len: number): number {
    // an empty message still takes a byte, so that no two share an offset
    const size = Math.max(len, 1);
    if (this.count === 0) return size <= NET_FAKE_BYTES ? 0 : -1;
    if (this.count === NET_FAKE_SLOTS) return -1;

    const first = this.offset[this.head];
    const last = (this.head + this.count - 1) % NET_FAKE_SLOTS;
    const end = this.offset[last] + Math.max(this.length[last], 1);
    if (this.offset[last] < first) { // wrapped
      return end + size <= first ? end : -1;
    }
    if (end + size <= NET_FAKE_BYTES) return end;
    return size <= first ? 0 : -1;
  }

  /** Copies a message in and returns its slot; the caller has checked fit() */
  push(
    src: Uint8Array,
    len: number,
    reliable: number,
    release: number,
  ): number {
    const at = this.fit(len);
    const slot = (this.head + this.count) % NET_FAKE_SLOTS;
    for (let i = 0; i < len; i++) this.data[at + i] = src[i];
    this.offset[slot] = at;
    this.length[slot] = len;
    this.reliable[slot] = reliable;
    // jitter never reorders: no transport here delivers out of order
    this.lastRelease = Math.max(release, this.lastRelease);
    this.release[slot] = this.lastRelease;
    this.count++;
    return slot;
  }

  due(time: number): boolean {
    return this.count > 0 && this.release[this.head] <= time;
  }

  /** Copies the oldest message into buf, removes it and returns its slot */
  shift(buf: SizeBufLike): number {
    const slot = this.head;
    const at = this.offset[slot];
    const len = this.length[slot];
    for (let i = 0; i < len; i++) buf.data[i] = this.data[at + i];
    buf.cursize = len;
    this.head = (slot + 1) % NET_FAKE_SLOTS;
    this.count--;
    return slot;
  }
}

/** The sockets netConnect made to another machine */
const netFakeClients = new WeakSet<NetSocket>();

// The queues are made the first time the fake cvars are used
let netFakeIn: NetFakeQueue | null = null;

let netFakeOut: NetFakeQueue | null = null;

let netFakeScratch: SizeBufLike | null = null;

/** The socket whose messages the queues hold */
let netFakeSock: NetSocket | null = null;

let netFakeSeeded = 0;

/** The driver failed to send a queued message */
let netFakeSendFailed = false;

function netFakeReset(): void {
  netFakeSock = null;
  netFakeSendFailed = false;
}

export function netFakeAdopt(sock: NetSocket | null): void {
  if (sock === null || sock.driver === 0) return;
  netFakeClients.add(sock);
}

function netFakeForget(sock: NetSocket): void {
  if (netFakeSock === sock) netFakeReset();
  netFakeClients.delete(sock);
}

/**
 * Whether sock's messages go through the delay queues: it is this client's
 * remote connection, and a fake cvar is set or messages are still queued.
 */
function netFaked(sock: NetSocket): boolean {
  if (sock.driver === 0 || netFakeClients.has(sock) === false) return false;

  const active = net_fakelag.value > 0 || net_fakejitter.value > 0 ||
    net_fakeloss.value > 0;
  const queued = netFakeSock === sock &&
    ((netFakeIn !== null && netFakeIn.count > 0) ||
      (netFakeOut !== null && netFakeOut.count > 0) ||
      netFakeSendFailed === true);
  if (active === false && queued === false) return false;

  const seed = net_fakeseed.value | 0;
  if (netFakeSock !== sock || netFakeSeeded !== seed) {
    if (netFakeIn === null || netFakeOut === null) {
      netFakeIn = new NetFakeQueue();
      netFakeOut = new NetFakeQueue();
      netFakeScratch = {
        allowoverflow: false,
        overflowed: false,
        data: new Uint8Array(NET_MAXMESSAGE),
        maxsize: NET_MAXMESSAGE,
        cursize: 0,
      };
    }
    if (netFakeSock !== sock) {
      netFakeReset();
      netFakeSock = sock;
      netFakeIn.reset(0, 0);
      netFakeOut.reset(0, 0);
    }
    // four streams, so one setting or direction doesn't shift another's
    netFakeSeeded = seed;
    netFakeIn.lossState = (seed ^ 0x1f123bb5) >>> 0;
    netFakeIn.jitterState = (seed ^ 0x5a827999) >>> 0;
    netFakeOut.lossState = (seed ^ 0x6ed9eba1) >>> 0;
    netFakeOut.jitterState = (seed ^ 0x8f1bbcdc) >>> 0;
  }
  return true;
}

/** mulberry32: the value in [0, 1) for a stream's state */
function netFakeRandom(state: number): number {
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Whether net_fakeloss takes the next unreliable message of a direction */
function netFakeLost(q: NetFakeQueue): boolean {
  q.lossState = (q.lossState + 0x6d2b79f5) >>> 0;
  return netFakeRandom(q.lossState) * 100 < net_fakeloss.value;
}

/**
 * Whether net_fakeloss takes the message the driver has just handed over. One
 * that survives is counted now, while the socket holds its sequence.
 */
function netFakeArrival(
  sock: NetSocket,
  q: NetFakeQueue,
  r: number,
): boolean {
  if (r === 2 && netFakeLost(q)) return true;
  netDiagIncoming(sock, r, netMessage.cursize);
  return false;
}

/** When a direction's next message is due */
function netFakeRelease(q: NetFakeQueue): number {
  q.jitterState = (q.jitterState + 0x6d2b79f5) >>> 0;
  const lag = Math.min(Math.max(net_fakelag.value, 0), NET_FAKE_MAX_MS);
  const jitter = Math.min(Math.max(net_fakejitter.value, 0), NET_FAKE_MAX_MS);
  return netState.netTime +
    (lag + jitter * netFakeRandom(q.jitterState)) / 1000;
}

/**
 * Hands the driver the queued sends that are due (all of them if all).
 * True once the driver has failed one on a dead connection.
 */
function netFakeFlush(all: boolean): boolean {
  const sock = netFakeSock;
  const q = netFakeOut;
  const buf = netFakeScratch;
  if (sock === null || q === null || buf === null) return false;
  if (sock.disconnected === true) {
    netFakeReset();
    return false;
  }

  const driver = netDrivers[sock.driver];
  while (q.count > 0 && (all === true || q.due(netState.netTime))) {
    const slot = q.shift(buf);
    const r = q.reliable[slot] === 1 ?
      driver.qSendMessage(sock, buf) :
      driver.sendUnreliableMessage(sock, buf);
    netDiagSent(sock, q.reliable[slot] === 1, buf.cursize);
    if (r === -1 && netConnectionDead(sock) === true) {
      sock.lost = true; // web-only, see netGetMessage
      netFakeSendFailed = true;
    }
  }
  return netFakeSendFailed;
}

/** netSend(Unreliable)Message through the delay queue */
function netFakeSend(
  sock: NetSocket,
  q: NetFakeQueue,
  data: SizeBufLike,
  reliable: boolean,
): NetSent {
  if (netFakeFlush(false)) return -1;

  if (reliable === false && netFakeLost(q)) {
    netCounts.fakeDroppedSent++;
    return 1; // as far as the sender knows
  }

  const len = data.cursize;
  if (len > NET_MAXMESSAGE || q.fit(len) === -1) {
    if (reliable === false) {
      netCounts.fakeDroppedSent++;
      return 1;
    }
    // never lose or reorder a reliable: send what waits, then this
    netFakeFlush(true);
    return netDrivers[sock.driver].qSendMessage(sock, data);
  }

  q.push(
    data.data,
    len,
    reliable === true ? 1 : 0,
    netFakeRelease(q),
  );
  return netFakeFlush(false) ? -1 : 1;
}

/** The driver's qGetMessage through the delay queue */
function netFakeGetMessage(sock: NetSocket, q: NetFakeQueue): NetReceived {
  netFakeFlush(false);

  const driver = netDrivers[sock.driver];
  // The driver reads the peer's ack off each packet as it takes it. Hold that
  // back with the message, or showpackets prints an ack before the packet it
  // came with.
  const ackSequence = sock.ackSequence;
  let closed = false;
  // with no room, the driver keeps what it has, under its own limits
  while (q.fit(netMessage.maxsize) !== -1) {
    const r = driver.qGetMessage(sock);
    if (r !== 1 && r !== 2) {
      closed = r === -1;
      break;
    }
    if (netFakeArrival(sock, q, r)) {
      netCounts.fakeDroppedReceived++;
      continue;
    }
    const slot = q.push(
      netMessage.data,
      netMessage.cursize,
      r === 1 ? 1 : 0,
      netFakeRelease(q),
    );
    q.ack[slot] = sock.ackSequence;
  }
  sock.ackSequence = ackSequence;

  if (q.due(netState.netTime)) {
    const slot = q.shift(netMessage);
    if (netChannelIsNewerSequence(q.ack[slot], sock.ackSequence)) {
      sock.ackSequence = q.ack[slot];
    }
    return q.reliable[slot] === 1 ? 1 : 2;
  }

  // a closed connection is reported after what it sent has arrived
  return closed === true && q.count === 0 ? -1 : 0;
}

// The link: what driver.ts calls for each operation on a socket. A socket that
// isn't faked goes straight to its driver, so the NET_* functions needn't ask.

/** NET_GetMessage's read: the driver's qGetMessage, delayed or dropped */
export function netLinkGetMessage(sock: NetSocket): NetReceived {
  const q = netFaked(sock) ? netFakeIn : null;
  if (q !== null) return netFakeGetMessage(sock, q);

  const ret = netDrivers[sock.driver].qGetMessage(sock);
  // a faked socket's were counted as the driver handed them over
  if (ret > 0) netDiagIncoming(sock, ret, netMessage.cursize);
  return ret;
}

/** NET_SendMessage (reliable) and NET_SendUnreliableMessage */
export function netLinkSend(
  sock: NetSocket,
  data: SizeBufLike,
  reliable: boolean,
): NetSent {
  const q = netFaked(sock) ? netFakeOut : null;
  if (q !== null) return netFakeSend(sock, q, data, reliable);

  const driver = netDrivers[sock.driver];
  return reliable === true ?
    driver.qSendMessage(sock, data) :
    driver.sendUnreliableMessage(sock, data);
}

/** NET_CanSendMessage: the driver's, and room in the delay queue */
export function netLinkCanSend(sock: NetSocket): boolean {
  const r = netDrivers[sock.driver].canSendMessage(sock);
  if (netFaked(sock) === false) return r;

  netFakeFlush(false);
  return r && (netFakeOut === null || netFakeOut.fit(NET_MAXMESSAGE) !== -1);
}

/** NET_Close: the delayed sends, the clc_disconnect among them, go first */
export function netLinkClose(sock: NetSocket): void {
  if (netFakeSock === sock) netFakeFlush(true);
  netFakeForget(sock);
  netDrivers[sock.driver].close(sock);
}

/** NET_Poll: the delayed sends that are due */
export function netLinkPoll(): void {
  netFakeFlush(false);
}
