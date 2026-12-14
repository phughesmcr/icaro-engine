import {
  MAX_PENDING_MESSAGES_CLIENT,
  MAX_PENDING_MESSAGES_SERVER,
  netChannelBuildAcceptReply,
  netChannelBuildHandshakeReply,
  netChannelBuildHello,
  netChannelBuildRejectReply,
  netChannelEnsureSequencer,
  netChannelFramePacket,
  netChannelInitSocketSequence,
  netChannelIsNewerSequence,
  netChannelParseHandshakeReply,
  NetChannelSequencer,
  netChannelValidateClientHello,
  type SequencedSocket,
} from "../../src/net/channel.ts";
import {
  netDefaults,
  netInstall,
  netPort,
  WT_HANDSHAKE_ACCEPT,
  WT_HANDSHAKE_REJECT,
  WT_PACKET_HEADER_BYTES,
  WT_PACKET_MAGIC,
  WT_PROTOCOL_VERSION,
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

Deno.test("NetChannel handshake builders and validators preserve exact wire bytes", () => {
  const framedHello = netChannelBuildHello(true);
  const bareHello = netChannelBuildHello(false);
  assertEqual(framedHello.length, 8, "framed hello length");
  assertEqual(framedHello[0], 6, "framed hello len low");
  assertEqual(framedHello[1], 0, "framed hello len high");
  assertEqual(bareHello.length, 6, "bare hello length");
  assertEqual(bareHello[5], WT_PROTOCOL_VERSION, "hello version byte");

  const valid = netChannelValidateClientHello(bareHello);
  assert(valid.ok, "valid Uint8Array hello accepted");
  assertEqual(valid.version, WT_PROTOCOL_VERSION, "validated version");

  const abCopy = bareHello.slice().buffer;
  const validAb = netChannelValidateClientHello(abCopy);
  assert(validAb.ok, "valid ArrayBuffer hello accepted");

  const stale = bareHello.slice();
  stale[5] = WT_PROTOCOL_VERSION + 1;
  const badVer = netChannelValidateClientHello(stale);
  assert(!badVer.ok, "wrong version rejected");
  if (!badVer.ok) {
    assertEqual(
      badVer.logReason,
      "protocol version " + (WT_PROTOCOL_VERSION + 1),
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
  const acceptBare = netChannelBuildAcceptReply(false);
  const acceptFramed = netChannelBuildAcceptReply(true);
  assertEqual(acceptFramed.length, acceptBare.length + 2, "framed +2 bytes");
  assertEqual(acceptBare[6], WT_HANDSHAKE_ACCEPT, "accept status byte");

  const parsedAccept = netChannelParseHandshakeReply(acceptBare);
  assert(parsedAccept.ok, "accept parsed");
  if (parsedAccept.ok) {
    assertEqual(parsedAccept.accepted, true, "accepted flag");
    assertEqual(parsedAccept.versionMismatch, false, "matching version");
  }

  const rejectBare = netChannelBuildRejectReply("Server is full", false);
  assertEqual(rejectBare[6], WT_HANDSHAKE_REJECT, "reject status byte");
  const parsedReject = netChannelParseHandshakeReply(rejectBare);
  assert(parsedReject.ok, "reject parsed");
  if (parsedReject.ok) {
    assertEqual(parsedReject.accepted, false, "rejected flag");
    assertEqual(parsedReject.reason, "Server is full", "reject reason");
  }

  const emptyReject = netChannelBuildHandshakeReply(
    WT_HANDSHAKE_REJECT,
    "",
    false,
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

  const p0Len = WT_PACKET_HEADER_BYTES + 2;
  clientSeq.writePacketInto(
    clientSock,
    scratch,
    view,
    0,
    new Uint8Array([0xaa, 0xbb]),
    2,
  );
  const pkt0 = scratch.slice(0, p0Len);
  assertEqual(pkt0[0], WT_PACKET_MAGIC, "magic byte");
  assertEqual(clientSock.sendSequence, 1, "sendSequence advanced");

  const pkt1 = clientSeq.buildPacket(
    clientSock,
    new Uint8Array([0x11]),
    1,
  );
  const pkt2 = clientSeq.buildPacket(
    clientSock,
    new Uint8Array([0x22]),
    1,
  );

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
  const reply = serverSeq.buildPacket(serverSock, new Uint8Array([0x77]), 1);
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

  // NetChannel_FramePacket prefixes the 16-bit length
  const framed = netChannelFramePacket(new Uint8Array([10, 20, 30]));
  assertEqual(framed.length, 5, "framed length");
  assertEqual(framed[0], 3, "frame len low");
  assertEqual(framed[1], 0, "frame len high");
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
  rx.push(true, tx.buildPacket(txSock, new Uint8Array([1]), 1));
  rx.push(true, tx.buildPacket(txSock, new Uint8Array([2]), 1));
  const a = rx.nextPacket(sock);
  assert(a !== null && a.payload[0] === 1, "first payload");
  const b = rx.nextPacket(sock);
  assert(b !== null && b.payload[0] === 2, "second payload");
  assert(a === b, "same result object");
});
