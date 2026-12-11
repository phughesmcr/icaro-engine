// Origin: Icaro
// Narrow transport channel interface, shared ICARO handshake framing/validation,
// and shared sequencing + bounded receive queue for WebRTC, WebSocket,
// and WebTransport network drivers (platform layer, target-neutral).

import {
  WT_HANDSHAKE_ACCEPT,
  WT_HANDSHAKE_REJECT,
  WT_PACKET_HEADER_BYTES,
  WT_PACKET_MAGIC,
  WT_PROTOCOL_VERSION,
  wtBuildHandshakeReplyFrame,
  wtBuildHelloFrame,
  wtParseHandshakeReply,
  wtParseHello,
} from "./net_framing.ts";

/** Narrow byte-packet channel implemented by browser/server/worker transports. */
export interface PacketChannel {
  sendReliable(data: Uint8Array): void;
  sendUnreliable(data: Uint8Array): void;
  close(): void;
  bufferedAmount(): number;
  maxDatagram: number;
}

/** Queued inbound packet awaiting delivery to qGetMessage. */
export interface PendingPacket {
  reliable: boolean;
  data: Uint8Array;
}

/** Minimal socket fields updated by transport sequencing. */
export interface SequencedSocket {
  sendSequence: number;
  receiveSequence: number;
  unreliableReceiveSequence: number;
  ackSequence: number;
  /** nextPacket's copy of the sequencer's unreliableDropped, for showdrop */
  unreliableSkipped: number;
}

/**
 * Told of each packet parseIncoming discards as stale or duplicated, so that
 * showpackets and showdrop can print it as QW's Netchan_Process does.
 * net_diag.ts is in core, which this layer can't import.
 */
export type StalePacketHandler = (
  sock: SequencedSocket,
  sequence: number,
  reliable: boolean,
  size: number,
) => void;

let staleHandler: StalePacketHandler | null = null;

/** Sets the handler netInit gives the stale packets to */
export function netChannelSetStaleHandler(handler: StalePacketHandler): void {
  staleHandler = handler;
}

/** Server-side validation result for a client ICARO hello payload. */
export type HelloValidation =
  | { ok: true; version: number }
  | { ok: false; version: number; logReason: string; rejectReason: string };

/** Client-side parsed result for a server ICARO handshake reply payload. */
export type HandshakeReplyCheck =
  | {
    ok: true;
    accepted: boolean;
    version: number;
    versionMismatch: boolean;
    reason: string;
  }
  | { ok: false; error: string };

/**
 * Default inbound queue caps. A server's run of consecutive unreliables counts
 * for at most SequencerOptions.maxUnreliableRun of them, and a client queues at
 * most SequencerOptions.maxQueuedUnreliable.
 */
export const MAX_PENDING_MESSAGES_CLIENT = 4096;
export const MAX_PENDING_MESSAGES_SERVER = 1024;
export const MAX_PENDING_MESSAGES_WT_SERVER = 256;
/**
 * Consecutive client moves a server queues between two reads, about 0.4 s at
 * 72 a second. svReadClientMessage reads as many in one frame.
 */
export const MAX_UNRELIABLE_RUN_SERVER = 32;
/**
 * Server updates a client queues between two reads, the newest: 0.4 s of a
 * 60 Hz server, so a client drawing at 3 frames a second or more still parses
 * every snapshot, with its sounds and temp entities. clReadFromServer parses
 * all that are queued, so this is also the most snapshots one frame parses.
 * Past it (a stall, a hidden tab) the oldest are dropped, with their events.
 */
export const MAX_QUEUED_UNRELIABLE_CLIENT = 24;

/** Signed 32-bit wrap-safe sequence comparison (sequence > current). */
export function netChannelIsNewerSequence(
  sequence: number,
  current: number,
): boolean {
  return ((sequence - current) | 0) > 0;
}

/** Initializes sequence counters on a newly accepted/connected qsocket. */
export function netChannelInitSocketSequence(sock: SequencedSocket): void {
  sock.sendSequence = 0;
  sock.receiveSequence = -1;
  sock.unreliableReceiveSequence = -1;
  sock.ackSequence = -1;
  sock.unreliableSkipped = 0;
}

/** Builds a client hello, length-prefixed for streams or bare for message transports. */
export function netChannelBuildHello(framed = false): Uint8Array<ArrayBuffer> {
  const frame = wtBuildHelloFrame();
  return framed ? frame : frame.subarray(2);
}

/** Builds a server handshake reply, length-prefixed or bare. */
export function netChannelBuildHandshakeReply(
  status: number,
  reason = "",
  framed = false,
): Uint8Array<ArrayBuffer> {
  const frame = wtBuildHandshakeReplyFrame(status, reason);
  return framed ? frame : frame.subarray(2);
}

/** Builds an accept reply frame or bare payload. */
export function netChannelBuildAcceptReply(
  framed = false,
): Uint8Array<ArrayBuffer> {
  return netChannelBuildHandshakeReply(WT_HANDSHAKE_ACCEPT, "", framed);
}

/** Builds a reject reply frame or bare payload. */
export function netChannelBuildRejectReply(
  reason: string,
  framed = false,
): Uint8Array<ArrayBuffer> {
  return netChannelBuildHandshakeReply(WT_HANDSHAKE_REJECT, reason, framed);
}

/** Validates an incoming client hello (Uint8Array, ArrayBuffer, or invalid input). */
export function netChannelValidateClientHello(raw: unknown): HelloValidation {
  let bytes: Uint8Array | null = null;
  if (raw instanceof Uint8Array) {
    bytes = raw;
  } else if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  }
  const version = bytes !== null ? wtParseHello(bytes) : -1;
  if (version === WT_PROTOCOL_VERSION) {
    return { ok: true, version };
  }
  return {
    ok: false,
    version,
    logReason: version < 0 ? "no handshake" : "protocol version " + version,
    rejectReason: version < 0 ?
      "Protocol mismatch: update your client" :
      "Protocol version " + version + " not supported (server uses " +
      WT_PROTOCOL_VERSION + ")",
  };
}

/** Parses and validates a server handshake reply payload on the client. */
export function netChannelParseHandshakeReply(
  payload: Uint8Array | null | undefined,
  invalidMessage = "invalid handshake reply",
): HandshakeReplyCheck {
  const reply = wtParseHandshakeReply(payload);
  if (reply === null) {
    return { ok: false, error: invalidMessage };
  }
  const accepted = reply.status !== WT_HANDSHAKE_REJECT;
  const reason = reply.reason.length > 0 ? reply.reason : "Connection refused";
  return {
    ok: true,
    accepted,
    version: reply.version,
    versionMismatch: reply.version !== WT_PROTOCOL_VERSION,
    reason,
  };
}

/** Prefixes a packet with a 16-bit little-endian length for stream transports. */
export function netChannelFramePacket(packet: Uint8Array): Uint8Array {
  const frame = new Uint8Array(2 + packet.length);
  frame[0] = packet.length & 0xff;
  frame[1] = (packet.length >> 8) & 0xff;
  frame.set(packet, 2);
  return frame;
}

export interface SequencerOptions {
  /** Cap on queued messages (0 disables hard overflow rejection; streams pause instead). */
  maxPendingMessages?: number;
  /**
   * Consecutive unreliables to keep, 0 for no limit. 1 (the default) keeps
   * only the newest. A server keeps more, so that every move, with its impulse
   * and buttons, reaches svReadClientMessage. Past it the new one replaces
   * the last.
   */
  maxUnreliableRun?: number;
  /**
   * Unreliables queued at once, 0 (the default) for no limit. A client keeps
   * every server update up to this many (MAX_QUEUED_UNRELIABLE_CLIENT), so the
   * events in each reach clParseServerMessage. Past it the oldest queued one
   * is dropped. Reliables are never dropped, and keep their order.
   */
  maxQueuedUnreliable?: number;
  /** Existing pending queue array to wrap (preserves external references in tests). */
  queue?: PendingPacket[];
}

export interface NextSequencedPacket {
  reliable: boolean;
  payload: Uint8Array;
}

/**
 * Shared sequencing, ack tracking, and bounded receive queue for a single
 * connection across reliable and unreliable lanes.
 */
export class NetChannelSequencer {
  readonly pendingMessages: PendingPacket[];
  readonly maxPendingMessages: number;
  readonly maxUnreliableRun: number;
  readonly maxQueuedUnreliable: number;
  /** Unreliables dropped or replaced before they were read */
  unreliableDropped = 0;
  peerSequenced = false;
  reliableSequenceValid = false;
  unreliableSequenceValid = false;
  hasReceivedSequence = false;
  highestReceivedSequence = -1;
  // nextPacket's result, reused for every packet (Golden Rule #4)
  private readonly next: NextSequencedPacket = {
    reliable: false,
    payload: new Uint8Array(0),
  };

  constructor(options: SequencerOptions = {}) {
    this.maxPendingMessages = options.maxPendingMessages ?? 0;
    this.maxUnreliableRun = options.maxUnreliableRun ?? 1;
    this.maxQueuedUnreliable = options.maxQueuedUnreliable ?? 0;
    this.pendingMessages = options.queue ?? [];
  }

  get pendingCount(): number {
    return this.pendingMessages.length;
  }

  /**
   * Queues an inbound packet. Past maxQueuedUnreliable unreliables the oldest
   * one is dropped, and past maxUnreliableRun consecutive ones the new one
   * replaces the last, so a stalled reader never grows the queue without
   * bound. Returns false if maxPendingMessages is positive and the queue is at
   * capacity.
   */
  push(reliable: boolean, data: Uint8Array): boolean {
    const queue = this.pendingMessages;
    if (!reliable && this.maxQueuedUnreliable > 0) {
      let count = 0;
      let oldest = -1;
      for (let i = 0; i < queue.length; i++) {
        if (queue[i].reliable) continue;
        if (oldest === -1) oldest = i;
        count++;
      }
      if (count >= this.maxQueuedUnreliable) {
        // Moves the rest up and reuses the dropped entry for the new one
        const entry = queue[oldest];
        for (let i = oldest; i < queue.length - 1; i++) {
          queue[i] = queue[i + 1];
        }
        entry.data = data;
        queue[queue.length - 1] = entry;
        this.unreliableDropped++;
        return true;
      }
    }
    if (!reliable && this.maxUnreliableRun > 0) {
      let run = 0;
      for (let i = queue.length - 1; i >= 0 && !queue[i].reliable; i--) {
        if (++run === this.maxUnreliableRun) {
          queue[queue.length - 1].data = data;
          this.unreliableDropped++;
          return true;
        }
      }
    }
    if (
      this.maxPendingMessages > 0 && queue.length >= this.maxPendingMessages
    ) {
      return false;
    }
    queue.push({ reliable, data });
    return true;
  }

  /**
   * Dequeues the next packet. With maxUnreliableRun 1, an unreliable packet
   * advances past any immediately following ones, to deliver only the newest
   * before the next reliable packet.
   */
  shift(): PendingPacket | null {
    const queue = this.pendingMessages;
    if (queue.length === 0) return null;
    let msg = queue.shift()!;
    if (!msg.reliable && this.maxUnreliableRun === 1) {
      while (queue.length > 0 && !queue[0].reliable) {
        msg = queue.shift()!;
        this.unreliableDropped++;
      }
    }
    return msg;
  }

  /** Drops all queued inbound packets. */
  clear(): void {
    this.pendingMessages.length = 0;
  }

  /** Highest sequence received on either lane (shared ack across lanes). */
  ackSequence(sock: SequencedSocket): number {
    if (this.hasReceivedSequence) {
      return this.highestReceivedSequence | 0;
    }
    return sock.receiveSequence | 0;
  }

  /**
   * Strips the 9-byte sequencing header, updates socket sequence/ack state,
   * and drops stale, reordered or headerless packets. Returns the Quake
   * payload or null.
   */
  parseIncoming(
    sock: SequencedSocket,
    packet: Uint8Array,
    reliable: boolean,
  ): Uint8Array | null {
    if (
      packet.length < WT_PACKET_HEADER_BYTES || packet[0] !== WT_PACKET_MAGIC
    ) {
      return null;
    }

    const view = new DataView(
      packet.buffer,
      packet.byteOffset,
      packet.byteLength,
    );
    const sequence = view.getUint32(1, true) | 0;
    const acknowledged = view.getUint32(5, true) | 0;

    if (
      !this.peerSequenced ||
      netChannelIsNewerSequence(acknowledged, sock.ackSequence | 0)
    ) {
      sock.ackSequence = acknowledged;
    }
    this.peerSequenced = true;

    if (reliable) {
      if (
        this.reliableSequenceValid &&
        !netChannelIsNewerSequence(sequence, sock.receiveSequence | 0)
      ) {
        this.stale(sock, sequence, reliable, packet.length);
        return null;
      }
      sock.receiveSequence = sequence;
      this.reliableSequenceValid = true;
    } else {
      if (
        this.unreliableSequenceValid &&
        !netChannelIsNewerSequence(
          sequence,
          sock.unreliableReceiveSequence | 0,
        )
      ) {
        this.stale(sock, sequence, reliable, packet.length);
        return null;
      }
      sock.unreliableReceiveSequence = sequence;
      this.unreliableSequenceValid = true;
    }

    if (
      !this.hasReceivedSequence ||
      netChannelIsNewerSequence(sequence, this.highestReceivedSequence | 0)
    ) {
      this.highestReceivedSequence = sequence;
    }
    this.hasReceivedSequence = true;

    return packet.subarray(WT_PACKET_HEADER_BYTES);
  }

  private stale(
    sock: SequencedSocket,
    sequence: number,
    reliable: boolean,
    length: number,
  ): void {
    if (staleHandler === null) return;
    staleHandler(sock, sequence, reliable, length - WT_PACKET_HEADER_BYTES);
  }

  /**
   * Drains the queue until a non-stale packet is parsed, or null when empty.
   * The result is the same object every call: read it before calling again.
   * onAfterShift(ctx) runs after each shift (for stream
   * flow-control resume); pass a module-level function and its context
   * rather than a new closure each call.
   */
  nextPacket<T>(
    sock: SequencedSocket,
    onAfterShift?: (ctx: T) => void,
    ctx?: T,
  ): NextSequencedPacket | null {
    while (this.pendingMessages.length > 0) {
      const msg = this.shift()!;
      if (onAfterShift !== undefined) onAfterShift(ctx as T);
      const payload = this.parseIncoming(
        sock,
        msg.data,
        msg.reliable,
      );
      if (payload === null) continue;
      sock.unreliableSkipped = this.unreliableDropped;
      const next = this.next;
      next.reliable = msg.reliable;
      next.payload = payload;
      return next;
    }
    return null;
  }

  /**
   * Writes [magic:1][seq:4][ack:4][payload] into a pre-allocated scratch buffer
   * at `offset` (zero allocations in hot paths) and advances sock.sendSequence.
   * Returns the sequence number written.
   */
  writePacketInto(
    sock: SequencedSocket,
    target: Uint8Array,
    targetView: DataView,
    offset: number,
    payload: Uint8Array,
    length: number,
  ): number {
    const sequence = sock.sendSequence | 0;
    const acknowledged = this.ackSequence(sock);

    target[offset] = WT_PACKET_MAGIC;
    targetView.setUint32(offset + 1, sequence >>> 0, true);
    targetView.setUint32(offset + 5, acknowledged >>> 0, true);
    target.set(payload.subarray(0, length), offset + WT_PACKET_HEADER_BYTES);

    sock.sendSequence = (sequence + 1) | 0;
    return sequence;
  }

  /**
   * Allocates an owned sequenced packet (used by async stream/datagram writers).
   */
  buildPacket(
    sock: SequencedSocket,
    payload: Uint8Array,
    length: number,
  ): Uint8Array {
    const packet = new Uint8Array(WT_PACKET_HEADER_BYTES + length);
    const view = new DataView(
      packet.buffer,
      packet.byteOffset,
      packet.byteLength,
    );
    this.writePacketInto(sock, packet, view, 0, payload, length);
    return packet;
  }
}

/**
 * Returns conn.sequencer, lazily creating one backed by conn.pendingMessages
 * for minimal synthetic test fixtures that construct plain driverdata objects.
 */
export function netChannelEnsureSequencer(
  conn: {
    sequencer?: NetChannelSequencer;
    pendingMessages?: PendingPacket[];
  },
  maxPendingMessages = 0,
): NetChannelSequencer {
  if (conn.sequencer === undefined) {
    conn.sequencer = new NetChannelSequencer({
      maxPendingMessages,
      queue: conn.pendingMessages,
    });
  }
  return conn.sequencer;
}
