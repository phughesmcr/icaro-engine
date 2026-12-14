// datagram.ts: a client's datagram size and rate.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { Client, sv } from "../../src/server/state.ts";
import {
  svClientDatagramSize,
  svRateCanPacket,
  svRateCharge,
} from "../../src/server/datagram.ts";
import {
  DATAGRAM_MTU,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
} from "../../src/games/quake/constants.ts";
import { NetSocket } from "../../src/net/socket.ts";
await import("../support/server_calls.ts");

/** Snapshots of `size` bytes a client takes from a 20 Hz server */
function paced(rate, size, seconds) {
  const client = new Client();
  client.netconnection = { driver: 1 };
  client.rate = rate;
  let bytes = 0;
  let last = 100;
  let longest = 0;
  for (let tick = 0; tick < seconds * 20; tick++) {
    const now = 100 + tick / 20;
    if (svRateCanPacket(client, now) === false) continue;
    svRateCharge(client, size, now);
    bytes += size + 10; // the transport's header is charged too
    longest = Math.max(longest, now - last);
    last = now;
  }
  return { rate: bytes / seconds, longest };
}

// SV_ClientDatagramSize: FitzQuake/QuakeSpasm give the local client
// MAX_DATAGRAM and network clients DATAGRAM_MTU; here a network client gets
// its driver's datagram limit (sock.maxdatagram), clamped.
// after sv_main.ts: TDZ
Deno.test("the loopback client gets MAX_DATAGRAM, more than id's 1024", () => {
  const sock = new NetSocket();
  sock.address = "LOCAL"; // loopback.ts's server-side socket
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM, "local limit");
  if (!(MAX_DATAGRAM > MAX_DATAGRAM_ID)) {
    throw new Error("MAX_DATAGRAM must exceed id's 1024");
  }
  // a sock.maxdatagram on the loopback socket doesn't shrink it
  sock.maxdatagram = 1150;
  assertEqual(
    svClientDatagramSize(sock),
    MAX_DATAGRAM,
    "local limit ignores maxdatagram",
  );
});

Deno.test("a WebTransport client gets its datagram limit, capped at DATAGRAM_MTU", () => {
  const sock = new NetSocket();
  sock.address = "10.0.0.1:40001";

  // a typical maxDatagramSize less the 9-byte transport header
  sock.maxdatagram = 1150;
  assertEqual(svClientDatagramSize(sock), 1150, "path limit");

  sock.maxdatagram = 1404; // localhost after path MTU discovery
  assertEqual(
    svClientDatagramSize(sock),
    DATAGRAM_MTU,
    "capped at DATAGRAM_MTU",
  );

  sock.maxdatagram = 65527;
  assertEqual(
    svClientDatagramSize(sock),
    DATAGRAM_MTU,
    "a huge value is capped",
  );

  sock.maxdatagram = 1150.7;
  assertEqual(svClientDatagramSize(sock), 1150, "whole bytes");

  // below id's 1024 the floor keeps room for the fixed prefix; the driver
  // sends the rare larger message on its reliable fallback
  sock.maxdatagram = 300;
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM_ID, "floor");
});

Deno.test("an unknown datagram limit falls back to id's MAX_DATAGRAM", () => {
  const sock = new NetSocket();
  sock.address = "10.0.0.1:40001";
  assertEqual(sock.maxdatagram, 0, "a new qsocket_t has no limit");
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM_ID, "zero");

  for (const v of [-1, NaN, Infinity, undefined, null, "1200"]) {
    sock.maxdatagram = v;
    assertEqual(
      svClientDatagramSize(sock),
      MAX_DATAGRAM_ID,
      "maxdatagram " + String(v),
    );
  }

  // a driver that never sets the field (as the fakes in sv_signon_test.ts)
  assertEqual(
    svClientDatagramSize({ driver: 0, disconnected: false }),
    MAX_DATAGRAM_ID,
    "no field",
  );
});

Deno.test("a client's rate holds its bytes down without long gaps (QW Netchan_CanPacket)", () => {
  const low = paced(2000, 190, 100);
  assert(low.rate <= 2020 && low.rate > 1800, "bytes a second " + low.rate);
  assert(low.longest < 0.151, "longest gap " + low.longest);

  const free = paced(100000, 1390, 10);
  assertEqual(free.rate, 28000, "the default holds back nothing");
});

Deno.test("loopback has no budget, and a paused server owes nothing", () => {
  const client = new Client();
  client.rate = 500;
  client.netconnection = { driver: 0 };
  svRateCharge(client, 5000, 100);
  assertEqual(client.cleartime, 0, "loopback");

  client.netconnection = { driver: 1 };
  svRateCharge(client, 5000, 100);
  assertEqual(client.cleartime, 110.02, "owed");
  const paused = sv.paused;
  sv.paused = true;
  try {
    svRateCharge(client, 5000, 101);
  } finally {
    sv.paused = paused;
  }
  assertEqual(client.cleartime, 101, "paused");
});
