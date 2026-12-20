import {
  MAX_PENDING_BYTES_SERVER,
  MAX_PENDING_MESSAGES_CLIENT,
  MAX_PENDING_MESSAGES_SERVER,
  MAX_QUEUED_UNRELIABLE_CLIENT,
  MAX_UNRELIABLE_RUN_SERVER,
  netChannelInitSocketSequence,
  netChannelIsNewerSequence,
  netChannelParseHandshakeReply,
  type NetChannelSequencer,
  netChannelValidateClientHello,
  netClientSequencer,
  netSecretPending,
  netServerSequencer,
  type SequencedSocket,
} from "../../src/net/channel.ts";
import {
  HANDSHAKE_ACCEPT,
  HANDSHAKE_REJECT,
  NET_PACKET_HEADER_BYTES,
  NET_PACKET_MAGIC,
  netBuildHandshakeReply,
  netBuildHello,
  netDefaults,
  netInstall,
  netMessage,
  netMessageSet,
  netPort,
  netSecretsEqual,
} from "../../src/net/framing.ts";
import { ICARO_REVISION } from "../../src/net/protocol/protocol_defs.ts";
import { assert, assertEqual } from "../support/assert.ts";

function makeSocket(): SequencedSocket {
  const sock: SequencedSocket = {
    sendSequence: 99,
    receiveSequence: 99,
    unreliableReceiveSequence: 99,
    ackSequence: 99,
    unreliableSkipped: 0,
  };
  netChannelInitSocketSequence(sock);
  return sock;
}

/** A server queue with room for the tests; options override. */
function serverQueue(
  options: {
    maxPendingMessages?: number;
    maxPendingBytes?: number;
    maxUnreliableRun?: number;
  } = {},
): NetChannelSequencer {
  return netServerSequencer({
    maxPendingMessages: 1024,
    maxPendingBytes: 1 << 20,
    ...options,
  });
}

function buildPacket(
  sequencer: NetChannelSequencer,
  sock: SequencedSocket,
  payload: Uint8Array,
  length: number,
): Uint8Array {
  const packet = new Uint8Array(NET_PACKET_HEADER_BYTES + length);
  const view = new DataView(packet.buffer);
  sequencer.writePacketInto(sock, packet, view, 0, payload, length);
  return packet;
}

Deno.test("NetChannel handshake builders and validators preserve exact wire bytes", () => {
  const hello = netBuildHello(
    crypto.getRandomValues(new Uint8Array(16)),
  );
  assertEqual(hello.length, 22, "hello length: magic, revision, 16 bytes");
  assertEqual(hello[5], ICARO_REVISION, "hello revision byte");

  const valid = netChannelValidateClientHello(hello);
  assert(valid.ok, "valid Uint8Array hello accepted");
  assertEqual(valid.version, ICARO_REVISION, "validated revision");
  if (!valid.ok) throw new Error("not ok");
  assertEqual(valid.secret.length, 16, "the hello's secret comes with it");
  assertEqual(
    Array.from(valid.secret).join(),
    Array.from(hello.slice(6)).join(),
    "the secret is the bytes after the revision",
  );

  // this revision's hello is exactly 22 bytes: no longer, no shorter
  for (const length of [6, 21, 23]) {
    const sized = new Uint8Array(length);
    sized.set(hello.subarray(0, Math.min(length, hello.length)));
    const bad = netChannelValidateClientHello(sized);
    assert(!bad.ok, "a hello of " + length + " bytes is refused");
    if (!bad.ok) {
      assertEqual(
        bad.rejectReason,
        "Protocol mismatch: update your client",
        "the same reason as a hello that isn't one",
      );
    }
  }

  const abCopy = hello.slice().buffer;
  const validAb = netChannelValidateClientHello(abCopy);
  assert(validAb.ok, "valid ArrayBuffer hello accepted");

  const stale = hello.slice();
  stale[5] = ICARO_REVISION + 1;
  const badVer = netChannelValidateClientHello(stale);
  assert(!badVer.ok, "wrong revision rejected");
  if (!badVer.ok) {
    assertEqual(
      badVer.logReason,
      "revision " + (ICARO_REVISION + 1),
      "log reason",
    );
    assert(
      badVer.rejectReason.includes("newer than this server"),
      "a newer client is told so: " + badVer.rejectReason,
    );
  }

  const garbage = netChannelValidateClientHello(new Uint8Array([1, 2, 3]));
  assert(!garbage.ok, "garbage hello rejected");
  if (!garbage.ok) {
    assertEqual(garbage.logReason, "no handshake", "garbage log reason");
    assertEqual(
      garbage.rejectReason,
      "Protocol mismatch: update your client",
      "garbage reject reason",
    );
  }

  const nonBinary = netChannelValidateClientHello("ICARO");
  assert(!nonBinary.ok, "string hello rejected");
});

Deno.test("NetChannel handshake reply builders and parser handle accept, reject, and invalid", () => {
  const accept = netBuildHandshakeReply(HANDSHAKE_ACCEPT);
  assertEqual(accept[6], HANDSHAKE_ACCEPT, "accept status byte");

  const parsedAccept = netChannelParseHandshakeReply(accept);
  assert(parsedAccept.ok, "accept parsed");
  if (parsedAccept.ok) {
    assertEqual(parsedAccept.accepted, true, "accepted flag");
    assertEqual(parsedAccept.versionMismatch, false, "matching version");
  }

  const reject = netBuildHandshakeReply(
    HANDSHAKE_REJECT,
    "Server is full",
  );
  assertEqual(reject[6], HANDSHAKE_REJECT, "reject status byte");
  const parsedReject = netChannelParseHandshakeReply(reject);
  assert(parsedReject.ok, "reject parsed");
  if (parsedReject.ok) {
    assertEqual(parsedReject.accepted, false, "rejected flag");
    assertEqual(parsedReject.reason, "Server is full", "reject reason");
  }

  const emptyReject = netBuildHandshakeReply(
    HANDSHAKE_REJECT,
    "",
  );
  const parsedEmptyReject = netChannelParseHandshakeReply(emptyReject);
  assert(parsedEmptyReject.ok, "empty reject parsed");
  if (parsedEmptyReject.ok) {
    assertEqual(
      parsedEmptyReject.reason,
      "Connection refused",
      "default reject reason",
    );
  }

  const invalid = netChannelParseHandshakeReply(
    new Uint8Array([0, 1, 2]),
    "custom invalid",
  );
  assert(!invalid.ok, "invalid reply rejected");
  if (!invalid.ok) {
    assertEqual(invalid.error, "custom invalid", "custom invalid message");
  }
});

// What a build from before revision 16 puts on the wire, written out: its
// hello was "ICARO" and the version byte 3, and its reply "ICARO", 3, a
// status byte and a reason.
const OLD_BUILD_VERSION = 3;
const ASCII_ICARO = [0x49, 0x43, 0x41, 0x52, 0x4f];

Deno.test("NetChannel: a build from before revision 16 and one from after it refuse each other at once, saying which is older", () => {
  assert(ICARO_REVISION <= 255, "the handshake names the revision in one byte");

  // old client, new server: the new server refuses its hello
  const oldHello = new Uint8Array([...ASCII_ICARO, OLD_BUILD_VERSION]);
  const refused = netChannelValidateClientHello(oldHello);
  assert(!refused.ok, "an old hello is refused");
  if (!refused.ok) {
    assert(
      refused.rejectReason.includes("older than this server"),
      "the old client hears it is older: " + refused.rejectReason,
    );
    // and the reply is laid out as the old client reads it: its version
    // byte, then the status at offset 6, where REJECT is anything it doesn't
    // read as "accepted"; the text starts at 7
    const reply = netBuildHandshakeReply(
      HANDSHAKE_REJECT,
      refused.rejectReason,
    );
    assertEqual(reply[5], ICARO_REVISION, "revision at the old version byte");
    assertEqual(
      reply[6],
      HANDSHAKE_REJECT,
      "status where the old one reads it",
    );
    assertEqual(
      new TextDecoder().decode(reply.subarray(7)),
      refused.rejectReason,
      "reason where the old one reads it",
    );
  }

  // new client, old server: the old server's refusal of our hello, byte for
  // byte (it names the number it was given and its own)
  const text = "Protocol version " + ICARO_REVISION +
    " not supported (server uses " +
    OLD_BUILD_VERSION + ")";
  const oldReply = new Uint8Array([
    ...ASCII_ICARO,
    OLD_BUILD_VERSION,
    HANDSHAKE_REJECT,
    ...new TextEncoder().encode(text),
  ]);
  const heard = netChannelParseHandshakeReply(oldReply);
  assert(heard.ok, "an old reply is read");
  if (heard.ok) {
    assertEqual(heard.accepted, false, "refused");
    assertEqual(heard.versionMismatch, true, "by revision");
    assert(
      heard.reason.includes("The server is older than this client"),
      "the new client says which side is older: " + heard.reason,
    );
  }
  const host = netChannelParseHandshakeReply(oldReply, "", "The host");
  assert(
    host.ok && host.reason.startsWith("The host is older"),
    "and names the host in a room",
  );

  // an old server that accepted anyway is still refused
  const oldAccept = new Uint8Array([
    ...ASCII_ICARO,
    OLD_BUILD_VERSION,
    HANDSHAKE_ACCEPT,
  ]);
  const accepted = netChannelParseHandshakeReply(oldAccept);
  assert(accepted.ok && accepted.accepted === false, "not taken as accepted");

  // a newer server's refusal
  const newer = netChannelParseHandshakeReply(
    new Uint8Array([
      ...ASCII_ICARO,
      ICARO_REVISION + 1,
      HANDSHAKE_REJECT,
      ...new TextEncoder().encode("whatever it says"),
    ]),
  );
  assert(newer.ok && newer.reason.includes("newer than this client"), "newer");
});

Deno.test("NetChannel_Sequencer handles sequence wrap, stale drops, ack tracking, and coalescing", () => {
  assert(netChannelIsNewerSequence(1, 0), "1 > 0");
  assert(!netChannelIsNewerSequence(0, 0), "0 !> 0");
  assert(netChannelIsNewerSequence(0, -1), "0 > -1");
  assert(
    netChannelIsNewerSequence(-2147483648, 2147483647),
    "32-bit wrap-around",
  );

  const clientSock = makeSocket();
  const serverSock = makeSocket();
  const clientSeq = netClientSequencer({
    maxPendingMessages: MAX_PENDING_MESSAGES_CLIENT,
  });
  // A run of 1, so the second unreliable replaces the first
  const serverSeq = serverQueue({
    maxPendingMessages: MAX_PENDING_MESSAGES_SERVER,
    maxUnreliableRun: 1,
  });

  // Client sends packet 0 (reliable) and packets 1, 2 (unreliable)
  const scratch = new Uint8Array(64);
  const view = new DataView(scratch.buffer);

  const p0Len = NET_PACKET_HEADER_BYTES + 2;
  clientSeq.writePacketInto(
    clientSock,
    scratch,
    view,
    0,
    new Uint8Array([0xaa, 0xbb]),
    2,
  );
  const pkt0 = scratch.slice(0, p0Len);
  assertEqual(pkt0[0], NET_PACKET_MAGIC, "magic byte");
  assertEqual(clientSock.sendSequence, 1, "sendSequence advanced");

  const pkt1 = buildPacket(clientSeq, clientSock, new Uint8Array([0x11]), 1);
  const pkt2 = buildPacket(clientSeq, clientSock, new Uint8Array([0x22]), 1);

  // Server receives reliable pkt0, then two unreliables (coalesced to pkt2), then reordered pkt1
  assert(serverSeq.push(true, pkt0), "push pkt0");
  assert(serverSeq.push(false, pkt1), "push pkt1");
  assert(serverSeq.push(false, pkt2), "push pkt2 coalesces over pkt1");
  assertEqual(serverSeq.pendingCount, 2, "unreliables coalesced on push");

  const first = serverSeq.nextPacket(serverSock);
  assert(first !== null && first.reliable, "first is reliable");
  assertEqual(first!.payload[0], 0xaa, "pkt0 payload[0]");
  assertEqual(serverSock.receiveSequence, 0, "reliable receiveSequence");

  const second = serverSeq.nextPacket(serverSock);
  assert(second !== null && !second.reliable, "second is unreliable");
  assertEqual(second!.payload[0], 0x22, "coalesced newest unreliable");
  assertEqual(
    serverSock.unreliableReceiveSequence,
    2,
    "unreliable receiveSequence",
  );
  assertEqual(serverSeq.ackSequence(serverSock), 2, "highest ack across lanes");

  // Reordered/stale pkt1 is dropped by parseIncoming
  assert(serverSeq.push(false, pkt1), "push stale pkt1");
  assertEqual(
    serverSeq.nextPacket(serverSock),
    null,
    "stale unreliable dropped",
  );

  // Server replies; client reads ack = 2
  const reply = buildPacket(serverSeq, serverSock, new Uint8Array([0x77]), 1);
  assert(clientSeq.push(true, reply), "client receives reply");
  const got = clientSeq.nextPacket(clientSock);
  assert(got !== null && got.payload[0] === 0x77, "client got reply payload");
  assertEqual(clientSock.ackSequence, 2, "client ack updated to 2");
});

Deno.test("NetChannel_Sequencer keeps a run of unreliables up to maxUnreliableRun", () => {
  const seq = serverQueue({ maxUnreliableRun: 3 });
  const push = (reliable: boolean, byte: number) =>
    assert(seq.push(reliable, new Uint8Array([byte])), "push " + byte);
  for (let byte = 1; byte <= 5; byte++) push(false, byte);
  push(true, 6);
  push(false, 7);
  push(false, 8);

  const got: number[] = [];
  for (let msg = seq.shift(); msg !== null; msg = seq.shift()) {
    got.push(msg.data[0]);
  }
  // The run before the reliable is full at 3, so 4 then 5 replace its last
  assertEqual(got.join(), "1,2,5,6,7,8", "delivered");
  assertEqual(seq.unreliableDropped, 2, "the replaced ones are counted");
});

Deno.test("a client sequencer delivers every unreliable in order, the newest past its cap", () => {
  const seq = netClientSequencer({
    maxPendingMessages: 100,
    maxQueuedUnreliable: 3,
  });
  const push = (reliable: boolean, byte: number) =>
    assert(seq.push(reliable, new Uint8Array([byte])), "push " + byte);
  const drain = () => {
    const got: number[] = [];
    for (let msg = seq.shift(); msg !== null; msg = seq.shift()) {
      got.push(msg.data[0]);
    }
    return got.join();
  };

  // Under the cap nothing is coalesced, across a reliable too
  push(false, 1);
  push(false, 2);
  push(true, 3);
  assertEqual(drain(), "1,2,3", "all of them");
  assertEqual(seq.unreliableDropped, 0, "none dropped");

  // Past it the oldest unreliable goes; reliables stay, and stay in order
  push(false, 1);
  push(true, 2);
  push(false, 3);
  push(false, 4);
  push(false, 5);
  push(false, 6);
  assertEqual(seq.pendingCount, 4, "three unreliables and the reliable");
  assertEqual(drain(), "2,4,5,6", "the newest three");
  assertEqual(seq.unreliableDropped, 2, "two dropped");

  // A drop reuses the dropped entry: no allocation past the cap
  push(false, 7);
  push(false, 8);
  push(false, 9);
  const first = seq.pendingMessages[0];
  push(false, 10);
  assert(seq.pendingMessages[2] === first, "the oldest entry is reused");
  assertEqual(drain(), "8,9,10", "in order");
});

Deno.test("a client sequencer's cap keeps the queue under maxPendingMessages", () => {
  const seq = netClientSequencer({
    maxPendingMessages: 4,
    maxQueuedUnreliable: 3,
  });
  for (let byte = 0; byte < 100; byte++) {
    assert(seq.push(false, new Uint8Array([byte])), "push " + byte);
  }
  assertEqual(seq.pendingCount, 3, "capped");
  assert(seq.push(true, new Uint8Array([100])), "a reliable still fits");
  assertEqual(seq.shift()!.data[0], 97, "the newest three, oldest first");
});

Deno.test("NetChannel_Sequencer enforces maxPendingMessages cap", () => {
  const seq = serverQueue({ maxPendingMessages: 2 });
  assert(seq.push(true, new Uint8Array([1])), "1st fits");
  assert(seq.push(true, new Uint8Array([2])), "2nd fits");
  assert(!seq.push(true, new Uint8Array([3])), "3rd overflows cap");

  // Consecutive unreliable still coalesces at capacity when tail is unreliable
  const seq2 = serverQueue({ maxPendingMessages: 2, maxUnreliableRun: 1 });
  assert(seq2.push(true, new Uint8Array([1])), "reliable");
  assert(seq2.push(false, new Uint8Array([2])), "unreliable");
  assert(
    seq2.push(false, new Uint8Array([3])),
    "coalesced unreliable fits at cap",
  );
  assertEqual(seq2.pendingCount, 2, "count unchanged");
});

Deno.test("a sequencer's maxPendingBytes caps the bytes it queues, whatever the count", () => {
  const seq = serverQueue({
    maxPendingMessages: 100,
    maxPendingBytes: 10,
    maxUnreliableRun: 2,
  });
  assertEqual(seq.pendingBytes, 0, "empty");
  assert(seq.push(true, new Uint8Array(6)), "6 fit");
  assert(!seq.push(true, new Uint8Array(5)), "11 don't");
  assertEqual(seq.pendingBytes, 6, "a refused push adds nothing");
  assert(seq.push(true, new Uint8Array(4)), "10 fit exactly");
  assertEqual(seq.pendingBytes, 10, "full");
  assertEqual(seq.shift()!.data.length, 6, "shift");
  assertEqual(seq.pendingBytes, 4, "shift gives its bytes back");
  assert(seq.push(false, new Uint8Array(6)), "room again");
  assertEqual(seq.pendingBytes, 10, "both lanes count");
  seq.clear();
  assertEqual(seq.pendingBytes, 0, "clear");
  assertEqual(seq.pendingCount, 0, "clear");
});

Deno.test("maxPendingBytes stays right when unreliables replace or are dropped", () => {
  // the run cap: the new one replaces the last
  const run = serverQueue({
    maxPendingBytes: 20,
    maxUnreliableRun: 2,
  });
  assert(run.push(false, new Uint8Array(3)), "1st");
  assert(run.push(false, new Uint8Array(4)), "2nd");
  assert(run.push(false, new Uint8Array(5)), "3rd replaces the 2nd");
  assertEqual(run.pendingBytes, 8, "3 + 5");
  assert(!run.push(false, new Uint8Array(18)), "a replacement over the cap");
  assertEqual(run.pendingBytes, 8, "refused, unchanged");
  assertEqual(run.pendingCount, 2, "refused, unchanged");

  // the queued-unreliable cap: the oldest unreliable goes, a reliable stays
  const queued = netClientSequencer({
    maxPendingMessages: 100,
    maxQueuedUnreliable: 2,
  });
  assert(queued.push(true, new Uint8Array(10)), "reliable");
  assert(queued.push(false, new Uint8Array(1)), "a");
  assert(queued.push(false, new Uint8Array(2)), "b");
  assert(queued.push(false, new Uint8Array(4)), "c drops a");
  assertEqual(queued.pendingBytes, 16, "10 + 2 + 4");
  queued.shift();
  assertEqual(queued.pendingBytes, 6, "shift gives its bytes back");
});

Deno.test("a server queue is capped at MAX_PENDING_BYTES_SERVER, over what a frame reads", () => {
  // the biggest message a client writes is cls.message (1024 bytes) and the
  // header is 9, so the cap is far above what the server reads per frame
  assert(
    MAX_PENDING_BYTES_SERVER >= 42 * (1024 + NET_PACKET_HEADER_BYTES),
    "room for the most one frame reads",
  );
  assert(
    MAX_PENDING_BYTES_SERVER < MAX_PENDING_MESSAGES_SERVER * 64009,
    "far under the old 64 MB",
  );
});

Deno.test("netInstall puts every member on netPort", () => {
  const saved = { ...netPort };
  const port = { ...netDefaults, openMainMenu: () => {} };
  netInstall(port);
  assertEqual(netPort.openMainMenu, port.openMainMenu, "a given member");
  assertEqual(netPort.quietConnect, netDefaults.quietConnect, "a default one");
  netInstall(saved);
});

Deno.test("netMessageSet replaces netMessage, and a message that doesn't fit is refused", () => {
  const saved = { ...netMessage };
  try {
    netMessage.data = new Uint8Array(8);
    netMessage.maxsize = 8;
    netMessage.cursize = 5;
    assertEqual(netMessageSet(new Uint8Array([1, 2, 3]), 3), true, "fits");
    assertEqual(netMessage.cursize, 3, "replaces what was there");
    assertEqual(
      Array.from(netMessage.data.subarray(0, 3)).join(),
      "1,2,3",
      "bytes",
    );
    assertEqual(netMessageSet(new Uint8Array([9, 8, 7, 6]), 2), true, "prefix");
    assertEqual(
      Array.from(netMessage.data.subarray(0, 2)).join(),
      "9,8",
      "a prefix",
    );
    assertEqual(netMessage.cursize, 2, "of that length");
    assertEqual(netMessageSet(new Uint8Array(8).fill(5), 8), true, "full");
    assertEqual(netMessage.cursize, 8, "exactly full");
    assertEqual(netMessageSet(new Uint8Array(0), 0), true, "empty");
    assertEqual(netMessage.cursize, 0, "empty message");

    netMessageSet(new Uint8Array([1, 2]), 2);
    assertEqual(
      netMessageSet(new Uint8Array(9), 9),
      false,
      "one byte too many",
    );
    assertEqual(netMessage.cursize, 2, "netMessage is left as it was");
    assertEqual(netMessage.overflowed, false, "no overflow flag");
    assertEqual(netMessageSet(new Uint8Array(2), 3), false, "more than given");
    assertEqual(netMessageSet(new Uint8Array(2), -1), false, "negative");
    assertEqual(netMessage.cursize, 2, "still as it was");
    // a maxsize under the storage still binds
    netMessage.maxsize = 4;
    assertEqual(netMessageSet(new Uint8Array(5), 5), false, "maxsize");
  } finally {
    Object.assign(netMessage, saved);
  }
});

Deno.test("NetChannel_Sequencer.nextPacket reuses its result object", () => {
  const sock = {
    sendSequence: 0,
    receiveSequence: 0,
    unreliableReceiveSequence: 0,
    ackSequence: 0,
    unreliableSkipped: 0,
  };
  const tx = serverQueue();
  const rx = serverQueue();
  const txSock = { ...sock };
  rx.push(true, buildPacket(tx, txSock, new Uint8Array([1]), 1));
  rx.push(true, buildPacket(tx, txSock, new Uint8Array([2]), 1));
  const a = rx.nextPacket(sock);
  assert(a !== null && a.payload[0] === 1, "first payload");
  const b = rx.nextPacket(sock);
  assert(b !== null && b.payload[0] === 2, "second payload");
  assert(a === b, "same result object");
});

Deno.test("netSecretsEqual compares bytes, and nothing is equal to null", () => {
  const a = new Uint8Array(16).fill(3);
  assert(netSecretsEqual(a, a.slice()), "same bytes");
  const b = a.slice();
  b[15] ^= 1;
  assert(netSecretsEqual(a, b) === false, "last byte differs");
  assert(netSecretsEqual(a, a.subarray(0, 8)) === false, "length differs");
  assert(netSecretsEqual(a, null) === false, "null on the right");
  assert(netSecretsEqual(null, a) === false, "null on the left");
  assert(netSecretsEqual(null, null) === false, "null on both");
});

Deno.test("netSecretPending skips sockets that are lost, closed or not live", () => {
  const secret = new Uint8Array(16).fill(9);
  const waiting = { resumeSecret: secret.slice() };
  assert(netSecretPending([waiting], secret), "a waiting socket claims it");
  assert(
    netSecretPending([waiting], new Uint8Array(16).fill(8)) === false,
    "another secret",
  );
  assert(netSecretPending([waiting], null) === false, "no secret");
  assert(
    netSecretPending([{ resumeSecret: null }], secret) === false,
    "a socket with no secret",
  );
  assert(
    netSecretPending([{ ...waiting, lost: true }], secret) === false,
    "lost",
  );
  assert(
    netSecretPending([{ ...waiting, disconnected: true }], secret) === false,
    "disconnected",
  );
  assert(
    netSecretPending([waiting], secret, () => false) === false,
    "the driver says its transport died",
  );
  assert(netSecretPending([waiting], secret, () => true), "and when live");
});

// The four production configurations: the room server and a WebRTC host
// (netServerSequencer with the server caps), the browser WebSocket client and
// a WebRTC guest (netClientSequencer with the client count cap).
const PRODUCTION_SEQUENCERS: Array<{
  name: string;
  build: () => NetChannelSequencer;
  /** Bytes of the unreliable messages kept, of 200 numbered 0..199 */
  kept: (n: number) => number[];
}> = [
  {
    name: "room server",
    build: () =>
      netServerSequencer({
        maxPendingMessages: MAX_PENDING_MESSAGES_SERVER,
        maxPendingBytes: MAX_PENDING_BYTES_SERVER,
      }),
    // The run is full at 32, so each later one replaces the last
    kept: (n) => [
      ...Array.from({ length: MAX_UNRELIABLE_RUN_SERVER - 1 }, (_, i) => i),
      n - 1,
    ],
  },
  {
    name: "WebRTC host",
    build: () =>
      netServerSequencer({
        maxPendingMessages: MAX_PENDING_MESSAGES_SERVER,
        maxPendingBytes: MAX_PENDING_BYTES_SERVER,
      }),
    kept: (n) => [
      ...Array.from({ length: MAX_UNRELIABLE_RUN_SERVER - 1 }, (_, i) => i),
      n - 1,
    ],
  },
  {
    name: "browser WebSocket client",
    build: () =>
      netClientSequencer({ maxPendingMessages: MAX_PENDING_MESSAGES_CLIENT }),
    // The oldest go: the newest 24 stay
    kept: (n) =>
      Array.from(
        { length: MAX_QUEUED_UNRELIABLE_CLIENT },
        (_, i) => n - MAX_QUEUED_UNRELIABLE_CLIENT + i,
      ),
  },
  {
    name: "WebRTC guest",
    build: () =>
      netClientSequencer({ maxPendingMessages: MAX_PENDING_MESSAGES_CLIENT }),
    kept: (n) =>
      Array.from(
        { length: MAX_QUEUED_UNRELIABLE_CLIENT },
        (_, i) => n - MAX_QUEUED_UNRELIABLE_CLIENT + i,
      ),
  },
];

for (const config of PRODUCTION_SEQUENCERS) {
  Deno.test(
    "the " + config.name + " sequencer drops unreliables as it always has",
    () => {
      const seq = config.build();
      const drain = () => {
        const got: number[] = [];
        for (let msg = seq.shift(); msg !== null; msg = seq.shift()) {
          got.push(msg.data[0]);
        }
        return got;
      };

      // A stalled reader: 200 unreliables, then a reliable and 2 more
      for (let byte = 0; byte < 200; byte++) {
        assert(seq.push(false, new Uint8Array([byte])), "push " + byte);
      }
      assertEqual(drain().join(), config.kept(200).join(), "the kept ones");
      assertEqual(
        seq.unreliableDropped,
        200 - config.kept(200).length,
        "dropped",
      );

      // Reliables are never dropped and keep their order among the unreliables
      assertEqual(seq.pendingBytes, 0, "drained");
      for (let byte = 0; byte < 5; byte++) {
        seq.push(false, new Uint8Array([byte]));
      }
      seq.push(true, new Uint8Array([100]));
      seq.push(false, new Uint8Array([5]));
      assertEqual(drain().join(), "0,1,2,3,4,100,5", "under the cap, in order");
    },
  );
}

Deno.test("a server queue refuses past its bytes, a client queue has no byte cap", () => {
  const server = netServerSequencer({
    maxPendingMessages: 100,
    maxPendingBytes: 64,
  });
  assert(server.push(true, new Uint8Array(64)), "fills the cap");
  assert(!server.push(true, new Uint8Array(1)), "a reliable past it");
  assert(!server.push(false, new Uint8Array(1)), "an unreliable past it");

  const client = netClientSequencer({ maxPendingMessages: 100 });
  assert(client.push(true, new Uint8Array(64000)), "a 64 KB message");
  assert(client.push(true, new Uint8Array(64000)), "and another");
  assertEqual(client.maxPendingBytes, 0, "no byte cap");
});

Deno.test("a sequencer's caps must be at least 1", () => {
  for (
    const build of [
      () =>
        netClientSequencer({ maxPendingMessages: 8, maxQueuedUnreliable: 0 }),
      () => netClientSequencer({ maxPendingMessages: 0 }),
      () =>
        netServerSequencer({
          maxPendingMessages: 8,
          maxPendingBytes: 8,
          maxUnreliableRun: 0,
        }),
    ]
  ) {
    let threw = false;
    try {
      build();
    } catch (e) {
      threw = e instanceof RangeError;
    }
    assert(threw, "a cap of 0 is refused");
  }
});
