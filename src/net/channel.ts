// Origin: Icaro
// Narrow transport channel interface, shared ICARO handshake framing/validation,
// and shared sequencing + bounded receive queue for the WebRTC and
// WebSocket network drivers (platform layer, target-neutral).

import {
  HANDSHAKE_REJECT,
  ICARO_REVISION,
  NET_PACKET_HEADER_BYTES,
  NET_PACKET_MAGIC,
  netParseHandshakeReply,
  netParseHello,
  netParseHelloSecret,
  netSecretsEqual,
} from "./framing.ts";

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
 * diagnostics.ts is in core, which this layer can't import.
 */
type StalePacketHandler = (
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
type HelloValidation =
  | { ok: true; version: number; secret: Uint8Array }
  | { ok: false; version: number; logReason: string; rejectReason: string };

/** Client-side parsed result for a server ICARO handshake reply payload. */
type HandshakeReplyCheck =
  | {
    ok: true;
    accepted: boolean;
    version: number;
    versionMismatch: boolean;
    reason: string;
  }
  | { ok: false; error: string };

/**
 * Default inbound queue caps. A server queues at most MAX_UNRELIABLE_RUN_SERVER
 * consecutive unreliables, and a client at most MAX_QUEUED_UNRELIABLE_CLIENT.
 */
export const MAX_PENDING_MESSAGES_CLIENT = 4096;
export const MAX_PENDING_MESSAGES_SERVER = 1024;
/**
 * Not in C. Bytes a server queues from one client, headers included, 512 KiB
 * (the count cap alone allowed 1024 messages of 64,009 bytes, about 64 MB). An
 * Icaro client's biggest message is cls.message, 1024 bytes (szAlloc in
 * clInit) plus the 9-byte header, and a move is under 128 plus the header
 * (_sendmoveBuf), so a message over 1033 bytes isn't from one. One frame of
 * svReadClientMessage reads at most 10 reliable and 32 unreliable messages
 * (about 15 KB), so this is over 30 frames of that. A client sending a full
 * 1033 bytes of reliable data every frame at 144 Hz is 149 KB a second, and
 * this holds 3.5 s of that, so a server stalled that long drops it. A client
 * past it is dropped as one past the count cap is.
 */
export const MAX_PENDING_BYTES_SERVER = 512 * 1024;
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

/**
 * Says which side of a refused connection is older. `theirs` is the other
 * side's ICARO_REVISION, `who` names it ("The server", "The host").
 */
export function netRevisionMismatch(theirs: number, who: string): string {
  return theirs < ICARO_REVISION ?
    who + " is older than this client (revision " + theirs + ", this is " +
    ICARO_REVISION + "). It needs to be updated or reloaded." :
    who + " is newer than this client (revision " + theirs + ", this is " +
    ICARO_REVISION + "). Reload the page to update this client.";
}

/**
 * Whether one of the sockets waiting to be accepted came with secret: a second
 * hello with it, in the same frame, is refused, so that one place has one
 * claimant (svCheckForNewClients takes them in order). A socket that is lost
 * or disconnected, or that the driver's `isLive` says has lost its transport,
 * doesn't count: a quick retry is let in. Constant time in the secret, which
 * is never logged.
 */
export function netSecretPending<
  S extends {
    resumeSecret: Uint8Array | null;
    lost?: boolean;
    disconnected?: boolean;
  },
>(
  waiting: readonly S[],
  secret: Uint8Array | null,
  isLive?: (sock: S) => boolean,
): boolean {
  if (secret === null) return false;
  let found = false;
  for (const sock of waiting) {
    if (sock.lost === true || sock.disconnected === true) continue;
    if (isLive !== undefined && isLive(sock) === false) continue;
    if (netSecretsEqual(sock.resumeSecret, secret)) found = true;
  }
  return found;
}

/** Validates an incoming client hello (Uint8Array, ArrayBuffer, or invalid input). */
export function netChannelValidateClientHello(raw: unknown): HelloValidation {
  let bytes: Uint8Array | null = null;
  if (raw instanceof Uint8Array) {
    bytes = raw;
  } else if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  }
  let version = bytes !== null ? netParseHello(bytes) : -1;
  if (version === ICARO_REVISION && bytes !== null) {
    const secret = netParseHelloSecret(bytes);
    if (secret !== null) return { ok: true, version, secret };
    version = -1; // this revision's hello is exactly HELLO_BYTES long
  }
  return {
    ok: false,
    version,
    logReason: version < 0 ? "no handshake" : "revision " + version,
    rejectReason: version < 0 ?
      "Protocol mismatch: update your client" :
      version < ICARO_REVISION ?
      "Your client is older than this server (revision " + version +
      ", the server is " + ICARO_REVISION + "). Reload the page to update it." :
      "Your client is newer than this server (revision " + version +
      ", the server is " + ICARO_REVISION +
      "). The server or the room's host needs to be updated.",
  };
}

/** Parses and validates a server handshake reply payload on the client. */
export function netChannelParseHandshakeReply(
  payload: Uint8Array | null | undefined,
  invalidMessage = "invalid handshake reply",
  who = "The server",
): HandshakeReplyCheck {
  const reply = netParseHandshakeReply(payload);
  if (reply === null) {
    return { ok: false, error: invalidMessage };
  }
  const accepted = reply.status !== HANDSHAKE_REJECT;
  const versionMismatch = reply.version !== ICARO_REVISION;
  // A server of another revision may refuse in words of its own, from before
  // this one; say which side is older either way
  const reason = versionMismatch ?
    netRevisionMismatch(reply.version, who) :
    reply.reason.length > 0 ?
    reply.reason :
    "Connection refused";
  return {
    ok: true,
    accepted: accepted && versionMismatch === false,
    version: reply.version,
    versionMismatch,
    reason,
  };
}

// push's answer from an unreliable rule
const UNRELIABLE_QUEUED = 0; // not replaced: queue it as usual
const UNRELIABLE_REPLACED = 1; // replaced a queued one; done
const UNRELIABLE_REFUSED = 2; // a server's replacement would pass maxPendingBytes

/** What both queue policies cap. */
interface SequencerCaps {
  /** Cap on queued messages: a push past it is refused (required, >0). */
  maxPendingMessages: number;
}

/** netServerSequencer's options. */
interface ServerSequencerOptions extends SequencerCaps {
  /**
   * Cap on the total bytes of the queued messages, headers included. Like
   * maxPendingMessages, a push past it is refused.
   */
  maxPendingBytes: number;
  /**
   * Consecutive unreliables to keep, MAX_UNRELIABLE_RUN_SERVER by default. A
   * server keeps a run of moves, so that every move, with its impulse and
   * buttons, reaches svReadClientMessage. Past it the new one replaces the
   * last of the run.
   */
  maxUnreliableRun?: number;
}

/** netClientSequencer's options. */
interface ClientSequencerOptions extends SequencerCaps {
  /**
   * Unreliables queued at once, MAX_QUEUED_UNRELIABLE_CLIENT by default. A
   * client keeps every server update up to this many, so the events in each
   * reach clParseServerMessage. Past it the oldest queued one is dropped.
   * Reliables are never dropped, and keep their order.
   */
  maxQueuedUnreliable?: number;
}

interface NextSequencedPacket {
  reliable: boolean;
  payload: Uint8Array;
}

/**
 * Shared sequencing, ack tracking, and bounded receive queue for a single
 * connection across reliable and unreliable lanes. Build one with
 * netServerSequencer or netClientSequencer: each owns one rule for the
 * unreliables a stalled reader leaves in the queue.
 */
export class NetChannelSequencer {
  readonly pendingMessages: PendingPacket[] = [];
  readonly maxPendingMessages: number;
  /** 0 for none: a client has no byte cap */
  readonly maxPendingBytes: number;
  /** Which unreliable rule applies: a client's oldest-dropped or a server's run */
  readonly isClient: boolean;
  /** A server's run of unreliables, or a client's count of them */
  readonly maxUnreliable: number;
  /** Unreliables dropped or replaced before they were read */
  unreliableDropped = 0;
  /** Bytes of the queued messages: every path that changes the queue keeps it */
  pendingBytes = 0;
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

  /** Use netServerSequencer or netClientSequencer. */
  constructor(
    isClient: boolean,
    maxPendingMessages: number,
    maxPendingBytes: number,
    maxUnreliable: number,
  ) {
    this.isClient = isClient;
    this.maxPendingMessages = maxPendingMessages;
    this.maxPendingBytes = maxPendingBytes;
    this.maxUnreliable = maxUnreliable;
  }

  get pendingCount(): number {
    return this.pendingMessages.length;
  }

  /**
   * Queues an inbound packet. A client past maxUnreliable queued unreliables
   * drops the oldest one; a server past maxUnreliable consecutive ones has the
   * new one replace the last; so a stalled reader never grows the queue without
   * bound. Returns false if the queue is at maxPendingMessages, or would pass
   * maxPendingBytes.
   */
  push(reliable: boolean, data: Uint8Array): boolean {
    const queue = this.pendingMessages;
    if (!reliable) {
      const done = this.isClient ?
        this.replaceOldest(data) :
        this.replaceLast(data);
      if (done !== UNRELIABLE_QUEUED) return done === UNRELIABLE_REPLACED;
    }
    if (queue.length >= this.maxPendingMessages) return false;
    if (
      this.maxPendingBytes > 0 &&
      this.pendingBytes + data.length > this.maxPendingBytes
    ) {
      return false;
    }
    queue.push({ reliable, data });
    this.pendingBytes += data.length;
    return true;
  }

  /** A client's rule: the oldest unreliable goes once maxUnreliable are queued. */
  private replaceOldest(data: Uint8Array): number {
    const queue = this.pendingMessages;
    let count = 0;
    let oldest = -1;
    for (let i = 0; i < queue.length; i++) {
      if (queue[i].reliable) continue;
      if (oldest === -1) oldest = i;
      count++;
    }
    if (count < this.maxUnreliable) return UNRELIABLE_QUEUED;
    // Moves the rest up and reuses the dropped entry for the new one
    const entry = queue[oldest];
    this.pendingBytes += data.length - entry.data.length;
    for (let i = oldest; i < queue.length - 1; i++) {
      queue[i] = queue[i + 1];
    }
    entry.data = data;
    queue[queue.length - 1] = entry;
    this.unreliableDropped++;
    return UNRELIABLE_REPLACED;
  }

  /** A server's rule: the new unreliable replaces the last of a full run. */
  private replaceLast(data: Uint8Array): number {
    const queue = this.pendingMessages;
    let run = 0;
    for (let i = queue.length - 1; i >= 0 && !queue[i].reliable; i--) {
      if (++run === this.maxUnreliable) {
        const last = queue[queue.length - 1];
        const bytes = this.pendingBytes - last.data.length + data.length;
        if (this.maxPendingBytes > 0 && bytes > this.maxPendingBytes) {
          return UNRELIABLE_REFUSED;
        }
        this.pendingBytes = bytes;
        last.data = data;
        this.unreliableDropped++;
        return UNRELIABLE_REPLACED;
      }
    }
    return UNRELIABLE_QUEUED;
  }

  /** Dequeues the next packet. */
  shift(): PendingPacket | null {
    const msg = this.pendingMessages.shift();
    if (msg === undefined) return null;
    this.pendingBytes -= msg.data.length;
    return msg;
  }

  /** Drops all queued inbound packets. */
  clear(): void {
    this.pendingMessages.length = 0;
    this.pendingBytes = 0;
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
      packet.length < NET_PACKET_HEADER_BYTES || packet[0] !== NET_PACKET_MAGIC
    ) {
      return null;
    }

    const sequence = (packet[1] | (packet[2] << 8) | (packet[3] << 16) |
      (packet[4] << 24)) | 0;
    const acknowledged = (packet[5] | (packet[6] << 8) | (packet[7] << 16) |
      (packet[8] << 24)) | 0;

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

    return packet.subarray(NET_PACKET_HEADER_BYTES);
  }

  private stale(
    sock: SequencedSocket,
    sequence: number,
    reliable: boolean,
    length: number,
  ): void {
    if (staleHandler === null) return;
    staleHandler(sock, sequence, reliable, length - NET_PACKET_HEADER_BYTES);
  }

  /**
   * Drains the queue until a non-stale packet is parsed, or null when empty.
   * The result is the same object every call: read it before calling again.
   */
  nextPacket(sock: SequencedSocket): NextSequencedPacket | null {
    while (this.pendingMessages.length > 0) {
      const msg = this.shift()!;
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

    target[offset] = NET_PACKET_MAGIC;
    targetView.setUint32(offset + 1, sequence >>> 0, true);
    targetView.setUint32(offset + 5, acknowledged >>> 0, true);
    target.set(payload.subarray(0, length), offset + NET_PACKET_HEADER_BYTES);

    sock.sendSequence = (sequence + 1) | 0;
    return sequence;
  }
}

// A cap of 0 isn't "no limit": it would refuse every push or index past the queue
function checkCaps(maxPendingMessages: number, maxUnreliable: number): void {
  if (!(maxPendingMessages >= 1) || !(maxUnreliable >= 1)) {
    throw new RangeError("sequencer caps must be at least 1");
  }
}

/**
 * A server's receive queue for one client: it keeps a run of that client's
 * moves, and refuses a client that passes either cap.
 */
export function netServerSequencer(
  options: ServerSequencerOptions,
): NetChannelSequencer {
  const run = options.maxUnreliableRun ?? MAX_UNRELIABLE_RUN_SERVER;
  checkCaps(options.maxPendingMessages, run);
  return new NetChannelSequencer(
    false,
    options.maxPendingMessages,
    options.maxPendingBytes,
    run,
  );
}

/**
 * A client's receive queue: it keeps the newest few server updates, with no
 * cap on bytes (a server's messages run to 64 KB).
 */
export function netClientSequencer(
  options: ClientSequencerOptions,
): NetChannelSequencer {
  const queued = options.maxQueuedUnreliable ?? MAX_QUEUED_UNRELIABLE_CLIENT;
  checkCaps(options.maxPendingMessages, queued);
  return new NetChannelSequencer(
    true,
    options.maxPendingMessages,
    0,
    queued,
  );
}
