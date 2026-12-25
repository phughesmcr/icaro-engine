// datagram.ts: a client's datagram size and rate.

import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { Client, sv, svs, svUser } from "../../src/server/state.ts";
import { svSetIdealPitch } from "../../src/server/client_think.ts";
import { edFindFieldOffset, prExtfields } from "../../src/vm/edict.ts";
import { prGetString } from "../../src/vm/progs_strings.ts";
import { qcvm } from "../../src/vm/progs.ts";
import {
  OFS_PARM5,
  OFS_PARM6,
  OFS_PARM7,
  OP_ADDRESS,
  OP_DONE,
  OP_STOREP_F,
} from "../../src/vm/opcodes.ts";
import { FL_ONGROUND } from "../../src/sim/edict_constants.ts";
import {
  svClientDatagramSize,
  svRateCanPacket,
  svRateCharge,
  svSendClientMessages,
} from "../../src/server/datagram.ts";
import {
  DATAGRAM_MTU,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
} from "../../src/games/quake/constants.ts";
import {
  MAX_NET_DRIVERS,
  netDrivers,
  NetSocket,
} from "../../src/net/socket.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";
import { statementCode } from "../support/synthetic_progs.ts";
await import("../support/server_calls.ts");

const FAKE_DRIVER = MAX_NET_DRIVERS - 1;

/** An open connection over the driver numbered `driver` */
function connection(driver: number): NetSocket {
  return Object.assign(new NetSocket(), { driver });
}

/** Snapshots of `size` bytes a client takes from a 20 Hz server */
function paced(rate: number, size: number, seconds: number) {
  const client = new Client();
  client.netconnection = connection(1);
  client.rate.bytesPerSec = rate;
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

Deno.test("a client gets its transport's datagram limit, capped at DATAGRAM_MTU", () => {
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
    // Object.assign, as some of these aren't numbers
    Object.assign(sock, { maxdatagram: v });
    assertEqual(
      svClientDatagramSize(sock),
      MAX_DATAGRAM_ID,
      "maxdatagram " + String(v),
    );
  }

  // a driver that never sets the field (as the fakes in sv_signon_test.ts)
  Reflect.deleteProperty(sock, "maxdatagram");
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM_ID, "no field");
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
  client.rate.bytesPerSec = 500;
  client.netconnection = connection(0);
  svRateCharge(client, 5000, 100);
  assertEqual(client.rate.cleartime, 0, "loopback");

  client.netconnection = connection(1);
  svRateCharge(client, 5000, 100);
  assertEqual(client.rate.cleartime, 110.02, "owed");
  const paused = sv.paused;
  sv.paused = true;
  try {
    svRateCharge(client, 5000, 101);
  } finally {
    sv.paused = paused;
  }
  assertEqual(client.rate.cleartime, 101, "paused");
});

Deno.test("a customizer that changes sv_player is seen by the next client's ideal pitch", async () => {
  const { serverRealm } = await import("../support/server_realm.ts");
  await serverRealm({ argv: ["-listen", "4"], map: "next" });
  const { edicts } = sv;
  assertExists(edicts);
  const [p1, p2] = [edicts[1], edicts[2]];
  const start = edicts.find((e) =>
    !e.free && prGetString(e.v.classname) === "info_player_start"
  );
  assertExists(start, "no info_player_start");
  for (const client of svs.clients.slice(0, 2)) {
    client.active = client.spawned = true;
    client.message.data = client.msgbuf;
    client.message.maxsize = client.msgbuf.length;
    client.netconnection = connection(FAKE_DRIVER);
  }
  netDrivers[FAKE_DRIVER] = fakeNetDriver({
    canSendMessage: () => true,
    canSendUnreliableMessage: () => true,
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
  });
  for (const ent of [p1, p2]) {
    ent.v.origin.set(start.v.origin);
    ent.v.view_ofs[2] = 22;
    ent.v.flags = FL_ONGROUND;
  }
  svUser.svPlayer = p2;
  // a way to face with level floor ahead, where the pitch comes out 0
  const level = [0, 90, 180, 270].some((yaw) => {
    p2.v.angles[1] = yaw;
    p2.v.idealpitch = 5;
    svSetIdealPitch(p2);
    return p2.v.idealpitch === 0;
  });
  assert(level, "no level floor at the start");

  // self.idealpitch = 7, as the customizer of player 2
  const [TMP, FIELD, VALUE] = [OFS_PARM5, OFS_PARM6, OFS_PARM7];
  const IDEALPITCH = 73, SELF = 28, FUNC_FIELD = edFindFieldOffset("noise3");
  qcvm.prGlobalsInt[FIELD] = IDEALPITCH;
  qcvm.prGlobalsFloat[VALUE] = 7;
  const first = qcvm.prCode.length / 4;
  qcvm.prCode = statementCode([
    { op: OP_ADDRESS, a: SELF, b: FIELD, c: TMP },
    { op: OP_STOREP_F, a: VALUE, b: TMP, c: 0 },
    { op: OP_DONE, a: 0, b: 0, c: 0 },
  ], qcvm.prCode);
  qcvm.prFunctions.push({
    ...qcvm.prFunctions[1],
    firstStatement: first,
    locals: 0,
    numparms: 0,
  });
  p2._fieldAccessor.setInt32(FUNC_FIELD, qcvm.prFunctions.length - 1);
  prExtfields.customizeentityforclient = FUNC_FIELD;

  svSendClientMessages();
  assertEqual(p2.v.idealpitch, 0);
});
