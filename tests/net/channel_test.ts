import {
  MAX_PENDING_BYTES_SERVER,
  MAX_PENDING_MESSAGES_CLIENT,
  MAX_PENDING_MESSAGES_SERVER,
  netChannelBuildHandshakeReply,
  netChannelBuildHello,
  netChannelEnsureSequencer,
  netChannelInitSocketSequence,
  netChannelIsNewerSequence,
  netChannelParseHandshakeReply,
  NetChannelSequencer,
  netChannelValidateClientHello,
  type SequencedSocket,
} from "../../src/net/channel.ts";
import {
  HANDSHAKE_ACCEPT,
  HANDSHAKE_REJECT,
  NET_HANDSHAKE_VERSION,
  NET_PACKET_HEADER_BYTES,
  NET_PACKET_MAGIC,
  netDefaults,
  netInstall,
  netPort,
} from "../../src/net/framing.ts";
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
  const hello = netChannelBuildHello();
  assertEqual(hello.length, 6, "hello length");
  assertEqual(hello[5], NET_HANDSHAKE_VERSION, "hello version byte");

  const valid = netChannelValidateClientHello(hello);
  assert(valid.ok, "valid Uint8Array hello accepted");
  assertEqual(valid.version, NET_HANDSHAKE_VERSION, "validated version");

  const abCopy = hello.slice().buffer;
  const validAb = netChannelValidateClientHello(abCopy);
  assert(validAb.ok, "valid ArrayBuffer hello accepted");

  const stale = hello.slice();
  stale[5] = NET_HANDSHAKE_VERSION + 1;
  const badVer = netChannelValidateClientHello(stale);
  assert(!badVer.ok, "wrong version rejected");
  if (!badVer.ok) {
    assertEqual(
      badVer.logReason,
      "protocol version " + (NET_HANDSHAKE_VERSION + 1),
      "log reason",
    );
    assert(
      badVer.rejectReason.includes("not supported"),
      "reject reason mentions version",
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
  const accept = netChannelBuildHandshakeReply(HANDSHAKE_ACCEPT);
  assertEqual(accept[6], HANDSHAKE_ACCEPT, "accept status byte");

  const parsedAccept = netChannelParseHandshakeReply(accept);
  assert(parsedAccept.ok, "accept parsed");
  if (parsedAccept.ok) {
    assertEqual(parsedAccept.accepted, true, "accepted flag");
    assertEqual(parsedAccept.versionMismatch, false, "matching version");
  }

  const reject = netChannelBuildHandshakeReply(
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

  const emptyReject = netChannelBuildHandshakeReply(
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
  const clientSeq = new NetChannelSequencer({
    maxPendingMessages: MAX_PENDING_MESSAGES_CLIENT,
  });
  const serverSeq = new NetChannelSequencer({
    maxPendingMessages: MAX_PENDING_MESSAGES_SERVER,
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
  const seq = new NetChannelSequencer({ maxUnreliableRun: 3 });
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
  const seq = new NetChannelSequencer({
    maxUnreliableRun: 0,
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
  const seq = new NetChannelSequencer({
    maxPendingMessages: 4,
    maxUnreliableRun: 0,
    maxQueuedUnreliable: 3,
  });
  for (let byte = 0; byte < 100; byte++) {
    assert(seq.push(false, new Uint8Array([byte])), "push " + byte);
  }
  assertEqual(seq.pendingCount, 3, "capped");
  assert(seq.push(true, new Uint8Array([100])), "a reliable still fits");
  assertEqual(seq.shift()!.data[0], 97, "the newest three, oldest first");
});

Deno.test("NetChannel_Sequencer enforces maxPendingMessages cap and wraps plain fixtures", () => {
  const seq = new NetChannelSequencer({ maxPendingMessages: 2 });
  assert(seq.push(true, new Uint8Array([1])), "1st fits");
  assert(seq.push(true, new Uint8Array([2])), "2nd fits");
  assert(!seq.push(true, new Uint8Array([3])), "3rd overflows cap");

  // Consecutive unreliable still coalesces at capacity when tail is unreliable
  const seq2 = new NetChannelSequencer({ maxPendingMessages: 2 });
  assert(seq2.push(true, new Uint8Array([1])), "reliable");
  assert(seq2.push(false, new Uint8Array([2])), "unreliable");
  assert(
    seq2.push(false, new Uint8Array([3])),
    "coalesced unreliable fits at cap",
  );
  assertEqual(seq2.pendingCount, 2, "count unchanged");

  // NetChannel_EnsureSequencer wraps plain driverdata.pendingMessages in place
  const fixture: {
    pendingMessages: Array<{ reliable: boolean; data: Uint8Array }>;
    sequencer?: NetChannelSequencer;
  } = {
    pendingMessages: [{ reliable: true, data: new Uint8Array([9]) }],
  };
  const ensured = netChannelEnsureSequencer(fixture);
  assertEqual(ensured.pendingCount, 1, "sees pre-populated messages");
});

Deno.test("a sequencer's maxPendingBytes caps the bytes it queues, whatever the count", () => {
  const seq = new NetChannelSequencer({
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
  const run = new NetChannelSequencer({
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
  const queued = new NetChannelSequencer({
    maxPendingBytes: 100,
    maxUnreliableRun: 0,
    maxQueuedUnreliable: 2,
  });
  assert(queued.push(true, new Uint8Array(10)), "reliable");
  assert(queued.push(false, new Uint8Array(1)), "a");
  assert(queued.push(false, new Uint8Array(2)), "b");
  assert(queued.push(false, new Uint8Array(4)), "c drops a");
  assertEqual(queued.pendingBytes, 16, "10 + 2 + 4");
  assert(!queued.push(false, new Uint8Array(95)), "over");
  assertEqual(queued.pendingBytes, 16, "unchanged");

  // shift with maxUnreliableRun 1 drops all but the newest of a run
  const wrapped = new NetChannelSequencer({
    maxPendingBytes: 100,
    queue: [
      { reliable: false, data: new Uint8Array(1) },
      { reliable: false, data: new Uint8Array(2) },
    ],
  });
  assertEqual(wrapped.pendingBytes, 3, "a queue it wraps is counted");
  assertEqual(wrapped.shift()!.data.length, 2, "the newest of the run");
  assertEqual(wrapped.pendingBytes, 0, "every one shifted is given back");
});

Deno.test("a server queue is capped at MAX_PENDING_BYTES_SERVER, 1 KiB reliables and moves aside", () => {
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
  // sv and svs default to null: keep the ones installed
  const port = {
    ...netDefaults,
    sv: saved.sv,
    svs: saved.svs,
    openMainMenu: () => {},
  };
  netInstall(port);
  assertEqual(netPort.openMainMenu, port.openMainMenu, "a given member");
  assertEqual(netPort.szWrite, netDefaults.szWrite, "a default member");
  netInstall(saved);
});

Deno.test("NetChannel_Sequencer.nextPacket reuses its result object", () => {
  const sock = {
    sendSequence: 0,
    receiveSequence: 0,
    unreliableReceiveSequence: 0,
    ackSequence: 0,
    unreliableSkipped: 0,
  };
  const tx = new NetChannelSequencer();
  const rx = new NetChannelSequencer();
  const txSock = { ...sock };
  rx.push(true, buildPacket(tx, txSock, new Uint8Array([1]), 1));
  rx.push(true, buildPacket(tx, txSock, new Uint8Array([2]), 1));
  const a = rx.nextPacket(sock);
  assert(a !== null && a.payload[0] === 1, "first payload");
  const b = rx.nextPacket(sock);
  assert(b !== null && b.payload[0] === 2, "second payload");
  assert(a === b, "same result object");
});
