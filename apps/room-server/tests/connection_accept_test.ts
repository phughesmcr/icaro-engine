import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { makeSocket } from "../../../tests/support/make_socket.ts";
import { required } from "../../../tests/support/required.ts";
import type { SessionReservation } from "../connection_accept.ts";
import { ROOM_MAX_PLAYERS } from "../../../src/platform/player_limits.ts";

// connection_accept.ts: the sockets waiting for svCheckForNewClients

const { ServerAccept } = await import("../connection_accept.ts");

type Accept = InstanceType<typeof ServerAccept>;

Deno.test("a second socket for a secret already waiting is refused", () => {
  const accept = new ServerAccept(() => {});
  accept.allocator = () => makeSocket();
  const secret = new Uint8Array(16).fill(7);
  const first = required(accept.newSocket(secret), "the first is allocated");
  first.resumeSecret = secret;
  accept.pending.push(first);

  assertEqual(accept.newSocket(secret), null, "same secret, same frame");
  assert(
    accept.newSocket(new Uint8Array(16).fill(8)) !== null,
    "another secret is not held back",
  );
  assert(accept.newSocket(null) !== null, "no secret is not held back");
  // one whose transport has died doesn't keep the place from a quick retry
  first.lost = true;
  assert(accept.newSocket(secret) !== null, "a dead one is skipped");
  first.lost = false;
  first.disconnected = true;
  assert(accept.newSocket(secret) !== null, "a closed one is skipped");
  first.disconnected = false;
  first.driverdata = { dead: true };
  assert(accept.newSocket(secret) !== null, "a dead connection is skipped");
  first.driverdata = null;
  accept.pending.length = 0;
  assert(
    accept.newSocket(secret) !== null,
    "once accepted, a return is let in",
  );
});

const quiet = () => {};

/** A reservation, and how often it was evicted. */
interface Held {
  slot: SessionReservation;
  evicted: number;
}

/** A reservation that records whether it was evicted; null: refused. */
function hold(accept: Accept, ip: string): Held | null {
  const slot = accept.reserve(ip);
  if (slot === null) return null;
  const held: Held = { slot, evicted: 0 };
  // an evicted socket that closes at once, as a browser's does
  slot.onEvict = () => {
    held.evicted++;
    slot.socketClosed();
  };
  return held;
}

/** hold() for a client that must be let in. */
function admit(accept: Accept, ip: string): Held {
  return required(hold(accept, ip), ip + " is admitted");
}

Deno.test("a newcomer evicts the oldest handshake when all are taken", () => {
  const accept = new ServerAccept(quiet);
  const held: Held[] = [];
  for (let i = 0; i < ROOM_MAX_PLAYERS; i++) {
    held.push(admit(accept, "10.0.0." + i));
  }
  const newcomer = hold(accept, "198.51.100.7");
  assert(newcomer !== null, "admitted");
  assertEqual(
    held.map((h) => h.evicted).join(""),
    "1" + "0".repeat(ROOM_MAX_PLAYERS - 1),
    "one",
  );
  assertEqual(accept.stats().handshaking, ROOM_MAX_PLAYERS, "handshaking");
  assertEqual(accept.stats().sessionsByIp, ROOM_MAX_PLAYERS, "sessions");
  // What closing the evicted connection does afterwards frees nothing twice
  held[0].slot.endHandshake();
  held[0].slot.release();
  assertEqual(
    accept.stats().handshaking,
    ROOM_MAX_PLAYERS,
    "handshaking, released again",
  );
  assertEqual(
    accept.stats().sessionsByIp,
    ROOM_MAX_PLAYERS,
    "sessions, released again",
  );
});

Deno.test("one address evicts its own oldest handshake past half its cap", () => {
  const accept = new ServerAccept(quiet);
  const other = admit(accept, "10.0.0.1");
  const held: (Held | null)[] = [];
  for (let i = 0; i < 40; i++) held.push(hold(accept, "203.0.113.5"));
  assert(held.every((h) => h !== null), "the newest is always admitted");
  assertEqual(held.filter((h) => h?.evicted === 0).length, 4, "4 unfinished");
  assertEqual(other.evicted, 0, "another address is left alone");
  assertEqual(accept.stats().handshaking, 5, "handshaking");
});

Deno.test("players behind one address can join up to -maxperip", () => {
  const accept = new ServerAccept(quiet);
  const held: Held[] = [];
  for (let i = 0; i < 8; i++) {
    held.push(admit(accept, "203.0.113.5"));
    held[i].slot.endHandshake();
  }
  assertEqual(hold(accept, "203.0.113.5"), null, "a ninth session is refused");
  assert(held.every((h) => h.evicted === 0), "none evicted");

  accept.maxPerIp = 20;
  const venue: Held[] = [];
  for (let i = 0; i < 8; i++) venue.push(admit(accept, "203.0.113.6"));
  assert(venue.every((h) => h.evicted === 0), "a higher -maxperip, 8 at once");
});

Deno.test("an IPv6 client is counted by its /64", () => {
  const accept = new ServerAccept(quiet);
  for (let i = 0; i < 8; i++) hold(accept, "2001:db8::1");
  for (let i = 0; i < 8; i++) hold(accept, "2001:db8::2");
  assertEqual(accept.stats().handshaking, 4, "one /64, one cap");
  assert(hold(accept, "198.51.100.7") !== null, "another address gets in");
  hold(accept, "2001:db8:0:1::1");
  assertEqual(accept.stats().handshaking, 6, "the next /64 has its own");
});

Deno.test("players sharing a proxy's loopback address keep all 8 places", () => {
  const accept = new ServerAccept(quiet);
  const held: Held[] = [];
  for (let i = 0; i < 8; i++) held.push(admit(accept, "127.0.0.1"));
  assert(held.every((h) => h.evicted === 0), "8 at once");
  assert(hold(accept, "127.0.0.1") !== null, "silent ones don't keep one out");
  assertEqual(held[0].evicted, 1, "the oldest made room");
});

Deno.test("a finished handshake is never evicted", () => {
  const accept = new ServerAccept(quiet);
  const player = admit(accept, "10.0.0.1");
  player.slot.endHandshake();
  const sameAddress = admit(accept, "10.0.0.1");
  sameAddress.slot.endHandshake();
  for (let i = 0; i < 100; i++) {
    hold(accept, "10.0.1." + (i % 30));
    hold(accept, "10.0.0.1");
  }
  assertEqual(player.evicted + sameAddress.evicted, 0, "evictions");
});

/** A reservation dropped by the server whose socket stays open. */
function linger(accept: Accept, ip: string): SessionReservation | null {
  const slot = accept.reserve(ip);
  slot?.release();
  return slot;
}

/** How many of `tries` lingering sockets are let in from ip. */
function lingering(accept: Accept, ip: string, tries = 400): number {
  let taken = 0;
  for (let i = 0; i < tries; i++) {
    if (linger(accept, ip) !== null) taken++;
  }
  return taken;
}

Deno.test("sockets count against their address until they close", () => {
  const accept = new ServerAccept(quiet);
  const first = required(linger(accept, "203.0.113.5"), "the first gets in");
  assertEqual(lingering(accept, "203.0.113.5"), 31, "4 x -maxperip in all");
  assert(linger(accept, "198.51.100.7") !== null, "another address gets in");
  first.socketClosed();
  first.socketClosed();
  assertEqual(accept.stats().sockets, 32, "one freed once");
  assertEqual(lingering(accept, "203.0.113.5"), 1, "its place is free");

  accept.maxPerIp = 999;
  assertEqual(lingering(accept, "203.0.113.6"), 64, "never past 64");
});

Deno.test("sockets not yet closed are capped in total", () => {
  const accept = new ServerAccept(quiet);
  let taken = 0;
  for (let i = 0; i < 20; i++) taken += lingering(accept, "10.0.0." + i);
  assertEqual(taken, 256, "all addresses");
});

Deno.test("a proxy's loopback address is bounded by the total only", () => {
  const accept = new ServerAccept(quiet);
  assertEqual(lingering(accept, "127.0.0.1"), 256, "loopback");
});

Deno.test("a newcomer refused for its sockets evicts nobody", () => {
  const accept = new ServerAccept(quiet);
  lingering(accept, "203.0.113.5");
  const held: Held[] = [];
  for (let i = 0; i < 16; i++) held.push(admit(accept, "10.0.0." + i));
  assertEqual(hold(accept, "203.0.113.5"), null, "refused");
  assert(held.every((h) => h.evicted === 0), "none evicted");
});
