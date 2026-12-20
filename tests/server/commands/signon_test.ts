// prespawn, spawn and begin from a client whose level changed while it was
// signing on, in a server-only realm (support/server_realm.ts).

import { assert, assertEquals } from "@std/assert";
import { changeLevel, serverRealm, step } from "../../support/server_realm.ts";
import { serverPeer } from "../../support/net_driver.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { svExecuteUserCommand } from "../../../src/server/client_messages.ts";
import { Client, DropHold, sv, svs } from "../../../src/server/state.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { NET_LOST_TIMEOUT } from "../../../src/net/framing.ts";
import {
  netFreeQSocket,
  netNewQSocket,
  netSecretRefused,
} from "../../../src/net/socket_pool.ts";
import { svShutdownServer } from "../../../src/server/host.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import {
  netCheckNewConnections,
  netForgetRefused,
} from "../../../src/net/driver.ts";
import { OFS_PARM0 } from "../../../src/vm/opcodes.ts";
import { netState } from "../../../src/net/globals.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import { cvarSet } from "../../../src/console/cvar.ts";
import { svHoldsPlace, svStartSignon } from "../../../src/server/signon.ts";
import { svDropClient } from "../../../src/server/client_drop.ts";
import { SOLID_NOT } from "../../../src/sim/limits.ts";
import {
  clc_delta,
  clc_move,
  clc_stringcmd,
  svc_disconnect,
  svc_print,
  svc_setpause,
  svc_signonnum,
} from "../../../src/games/shared/protocol.ts";

await serverRealm({ argv: ["-listen", "4"], map: GD_BASE_MAPS.hub });
const peer = await serverPeer("late signon");

const REPLIES = ["", "prespawn", "spawn", "begin"];

function send(reply: string): void {
  const text = new TextEncoder().encode(reply);
  peer.queue.push(new Uint8Array([clc_stringcmd, ...text, 0]));
}

/** A message without the hub's sky, a command at either end (sky.qc) */
function withoutSky(msg: Uint8Array): Uint8Array {
  const text = String.fromCharCode(...msg)
    .replace(/^(?:\tfog [\d. ]+\n\0)+|(?:\tfog [\d. ]+\n\0)+$/g, "");
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/**
 * The svc_signonnums in what the server has sent since the last call; each
 * ends its message. 1 comes with the serverinfo.
 */
function signonnums(): number[] {
  const nums: number[] = [];
  for (const sent of peer.reliable.splice(0) as Uint8Array[]) {
    // the frags of players already in the room (svc_updatefrags) follow it
    let raw = sent;
    while (raw.length >= 4 && raw[raw.length - 4] === 14) {
      raw = raw.subarray(0, raw.length - 4);
    }
    const msg = withoutSky(raw);
    if (msg.length < 2 || msg[msg.length - 2] !== svc_signonnum) continue;
    const num = msg[msg.length - 1];
    nums.push(num);
    assertEquals(msg[0] === svc_print && msg[1] === 2, num === 1);
  }
  return nums;
}

/** Runs frames, answering each svc_signonnum below until; returns them all */
function signOn(until = 4): number[] {
  const all: number[] = [];
  for (let i = 0; i < 20; i++) {
    step(1);
    for (const num of signonnums()) {
      all.push(num);
      if (num < until) send(REPLIES[num]);
    }
  }
  return all;
}

/** Connects a client and signs it on until svc_signonnum num is unanswered */
function connectUpTo(num: number): void {
  peer.queue.length = 0;
  peer.reliable.length = 0;
  peer.connect(false);
  peer.client.spawned = false;
  assertEquals(signOn(num), [1, 2, 3].slice(0, num));
}

for (const num of [1, 2, 3]) {
  Deno.test(`a ${REPLIES[num]} for the level before doesn't count for the new one`, () => {
    connectUpTo(num);
    changeLevel(GD_BASE_MAPS.next);
    send(REPLIES[num]);
    assertEquals(signOn(), [1, 2, 3], "the whole signon, once, in order");
    assert(peer.client.spawned, "then the client is in the game");
  });
}

Deno.test("spawn before prespawn, and begin before spawn, are ignored", () => {
  connectUpTo(1);
  send("begin");
  send("spawn");
  step(2);
  assertEquals(signonnums(), [], "no svc_signonnum 3 for a spawn out of order");
  assert(!peer.client.spawned, "begin out of order didn't put it in the game");

  // in order, they work
  send("prespawn");
  assertEquals(signOn(), [2, 3], "the rest of the signon");
  assert(peer.client.spawned, "then the client is in the game");
});

Deno.test("begin right after prespawn is ignored", () => {
  connectUpTo(2);
  send("begin");
  step(2);
  assert(!peer.client.spawned, "begin skipped spawn's ClientConnect");
  send("spawn");
  step(2);
  assertEquals(signonnums(), [3]);
  send("begin");
  step(1);
  assert(peer.client.spawned, "begin after spawn");
});

Deno.test("a repeated prespawn or spawn is ignored and doesn't spawn the player again", () => {
  connectUpTo(3);
  send("prespawn");
  send("spawn");
  step(2);
  assertEquals(signonnums(), [], "no second signon");
  assertEquals(peer.client.signon.stage, 2, "the stage wasn't rewound");
  send("begin");
  step(1);
  assert(peer.client.spawned, "begin after the first spawn");

  // the next level starts it over: the stage is 0 again
  changeLevel(GD_BASE_MAPS.next);
  peer.reliable.length = 0;
  assertEquals(signOn(), [1, 2, 3], "the whole signon, once, in order");
  assert(peer.client.spawned, "then the client is in the game");
});

Deno.test("the serverinfo waits for the answer over several level changes", () => {
  connectUpTo(3);
  changeLevel(GD_BASE_MAPS.next);
  assertEquals(signOn(), [], "nothing until the begin of the first level");
  changeLevel(GD_BASE_MAPS.hub);
  assertEquals(signOn(), []);
  send("begin");
  assertEquals(signOn(), [1, 2, 3], "one signon, for the last level");
  assert(peer.client.spawned);
});

Deno.test("a client the server owes svc_signonnum 2 gets the new serverinfo at once", () => {
  connectUpTo(1);
  svExecuteUserCommand(peer.client, "prespawn", false); // read, not answered yet
  changeLevel(GD_BASE_MAPS.next);
  assertEquals(signOn(), [1, 2, 3]);
  assert(peer.client.spawned);
});

Deno.test("an svc_signonnum that wasn't sent before the level changed never is", () => {
  connectUpTo(1);
  peer.connect(false); // its serverinfo is written, and goes out next frame
  const before = sv.name;
  changeLevel(
    before === GD_BASE_MAPS.next ? GD_BASE_MAPS.hub : GD_BASE_MAPS.next,
  );
  const { data, cursize } = peer.client.message;
  const text = new TextDecoder().decode(data.subarray(0, cursize));
  assert(text.includes(`maps/${sv.name}.bsp`));
  assert(!text.includes(`maps/${before}.bsp`));
  assertEquals(signOn(), [1, 2, 3]);
  assert(peer.client.spawned);
});

Deno.test("a client in the game gets the new level's serverinfo at once", () => {
  assert(peer.client.spawned);
  signonnums();
  changeLevel(GD_BASE_MAPS.hub);
  step(1);
  assertEquals(signonnums(), [1]);
  send("prespawn");
  assertEquals(signOn(), [2, 3]);
  assert(peer.client.spawned);
});

/** Whether what the server sent since the last call tells the client of a pause */
function toldOfPause(): boolean {
  let told = false;
  for (const sent of peer.reliable.splice(0) as Uint8Array[]) {
    for (let i = 0; i + 1 < sent.length; i++) {
      if (sent[i] === svc_setpause && sent[i + 1] === 1) told = true;
    }
  }
  return told;
}

Deno.test("a player who joins a paused room is told it is paused", () => {
  sv.paused = true;
  try {
    connectUpTo(2);
    toldOfPause();
    send("spawn");
    step(1);
    assert(toldOfPause(), "the pause");
  } finally {
    sv.paused = false;
  }
  send("begin");
  step(1);
  assert(peer.client.spawned);
});

Deno.test("a player who joins a room that isn't paused isn't told it is", () => {
  connectUpTo(2);
  toldOfPause();
  send("spawn");
  step(1);
  assert(!toldOfPause());
});

Deno.test("a player lost between spawn and begin leaves no solid body", () => {
  connectUpTo(2);
  send("spawn");
  step(1);
  const { client } = peer;
  assert(
    !client.spawned && client.edict!.v.solid !== SOLID_NOT,
    "in the level",
  );
  svDropClient(client, true);
  assertEquals(client.edict!.v.solid, SOLID_NOT);
});

Deno.test("a player who hasn't spawned in the new level gets no ClientDisconnect there", () => {
  connectUpTo(2);
  send("spawn");
  step(1);
  const { client } = peer;
  changeLevel(GD_BASE_MAPS.next);
  assert(!client.knowntoqc, "not known to QuakeC in the new level");
  const edict = client.edict!;
  edict.v.solid = 7; // what the new level left; ClientDisconnect would clear it
  svDropClient(client, true);
  assertEquals(edict.v.solid, 7, "ClientDisconnect didn't run");
});

Deno.test("a player lost before spawn gets no ClientDisconnect", () => {
  connectUpTo(1);
  const { client } = peer;
  client.edict!.v.solid = 7;
  svDropClient(client, true);
  assertEquals(client.edict!.v.solid, 7);
});

Deno.test("a player who is signing on again to the level it is in gets a ClientDisconnect", () => {
  connectUpTo(3);
  send("begin");
  step(1);
  const { client } = peer;
  assert(client.spawned);
  svStartSignon(client, true);
  svDropClient(client, true);
  assertEquals(client.edict!.v.solid, SOLID_NOT);
});

/** One clc_move of one move (revision 19), then a clc_delta for snapshot seq */
function moveWithDelta(sequence: number, seq: number): Uint8Array {
  const bytes = [clc_move, 0, 0, 0, 0, 1, sequence & 0xff, sequence >> 8];
  bytes.push(...new Uint8Array(new Float32Array([0]).buffer)); // msec
  bytes.push(...new Array(6).fill(0)); // angles
  bytes.push(...new Array(6).fill(0)); // movement
  bytes.push(0, 0); // buttons, impulse
  bytes.push(...new Uint8Array(new Float32Array([-1]).buffer)); // view time
  bytes.push(0, 0, clc_delta, seq & 0xff); // turns seen, crossings
  return Uint8Array.from(bytes);
}

Deno.test("a last move of the level before, with a clc_delta, leaves no delta base for the new one", () => {
  peer.queue.length = 0;
  peer.reliable.length = 0;
  peer.connect(false);
  peer.client.spawned = false;
  signOn();
  step(5);
  const old = peer.client.outgoingSequence - 1; // a snapshot of this level
  assert(peer.client.spawned, "in the game");

  // it arrives after the serverinfo, before the answers
  changeLevel(GD_BASE_MAPS.next);
  peer.queue.push(moveWithDelta(1, old));
  step(1);
  assertEquals(peer.client.deltaSequence, -1, "not before the begin");
  signOn();
  assert(peer.client.spawned, "in the new level");
  assertEquals(peer.client.deltaSequence, -1, "nor after it");

  // or after the begin, the move having been the slower of the two lanes
  peer.queue.push(moveWithDelta(2, old));
  step(1);
  assertEquals(peer.client.deltaSequence, -1, "a snapshot of the old level");

  // a snapshot of the new one is a base
  peer.queue.push(moveWithDelta(3, peer.client.outgoingSequence - 1));
  step(1);
  assert(peer.client.deltaSequence !== -1, "a new snapshot is a base");
});

// A held place (sv_holdtime): a guest whose connection is lost keeps its
// player in the level, and the one that sends the same hello secret gets it back

const SECRET_A = new Uint8Array(16).fill(0xa1);
const SECRET_B = new Uint8Array(16).fill(0xb2);
const HELD_SENTINEL = 7;

/** A guest in slot 0, spawned, with some frags and items; the others free */
function joinAs(secret: Uint8Array): void {
  const { client } = peer;
  if (client.hold.held) svDropClient(client, true);
  for (let i = 1; i < 4; i++) {
    svs.clients[i].active = false;
    svs.clients[i].hold.held = false;
    svs.clients[i].hold.secret = null;
  }
  peer.queue.length = 0;
  peer.waiting.length = 0;
  peer.reliable.length = 0;
  peer.connect(true, secret);
  // the harness's sockets and count, as the server holds them
  netState.netActiveConnections = svs.clients.filter((c: Client) => c.active)
    .length;
  for (const sock of [...netState.netActiveSockets]) {
    if (!svs.clients.some((c: Client) => c.netconnection === sock)) {
      netFreeQSocket(sock);
    }
  }
  client.edict!.v.frags = 7;
  client.edict!.v.items = 0x4321;
}

/** The connection dies and the server notices, as a timeout does */
function lose(): void {
  peer.lose();
  step(1);
}

/** The guest's connection comes in, and the server takes it */
function comeBack(secret: Uint8Array | null): void {
  peer.arrive(secret);
  step(1);
}

Deno.test("a guest whose connection is lost keeps its place and its body, and ClientDisconnect waits", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  assert(edict.v.solid !== SOLID_NOT, "in the level");
  lose();
  assert(peer.client.hold.held, "held");
  assert(!peer.client.active, "not an active client");
  assertEquals(peer.client.netconnection, null, "its socket is closed");
  assert(edict.v.solid !== SOLID_NOT, "the body stays, solid");
  assertEquals(edict.v.frags, 7);
});

Deno.test("a guest who returns in time gets its own player back, frags and items", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  lose();
  comeBack(SECRET_A);
  assert(peer.client.active && !peer.client.hold.held, "back in the slot");
  assert(
    peer.client.hold.rejoining,
    "signing on to the level its player is in",
  );
  assertEquals(signOn(), [1, 2, 3]);
  assert(peer.client.spawned, "in the game");
  assert(peer.client.edict === edict, "its own edict");
  assertEquals(edict.v.frags, 7, "frags");
  assertEquals(edict.v.items, 0x4321, "items");
  assert(edict.v.solid !== SOLID_NOT, "the body never went");
});

Deno.test("a guest who returns after the hold ran out is a new player", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  lose();
  hostTiming.realtime += 500;
  step(1);
  assert(!peer.client.hold.held, "the hold ended");
  assertEquals(
    edict.v.solid,
    SOLID_NOT,
    "with the normal drop, ClientDisconnect",
  );
  comeBack(SECRET_A);
  assert(!peer.client.hold.rejoining, "a new join");
  assertEquals(signOn(), [1, 2, 3]);
  assertEquals(edict.v.frags, 0, "no frags");
  assert(edict.v.items !== 0x4321, "no items");
});

Deno.test("a closed connection is held for sv_holdtime_closed, a silent one for sv_holdtime", () => {
  // the transport closed: 20 s
  joinAs(SECRET_A);
  lose();
  hostTiming.realtime += 19;
  step(1);
  assert(peer.client.hold.held, "held at 19 s");
  hostTiming.realtime += 2;
  step(1);
  assert(!peer.client.hold.held, "dropped after 20 s");

  // gone silent (net_messagetimeout): 120 s
  joinAs(SECRET_A);
  peer.client.netconnection!.lostReason = NET_LOST_TIMEOUT;
  lose();
  hostTiming.realtime += 21;
  step(1);
  assert(peer.client.hold.held, "still held at 21 s");
  hostTiming.realtime += 90;
  step(1);
  assert(
    peer.client.hold.held,
    "still held at 111 s",
  );
  hostTiming.realtime += 15;
  step(1);
  assert(!peer.client.hold.held, "dropped after 120 s");

  // 0 in sv_holdtime_closed holds a closed one for nothing
  joinAs(SECRET_A);
  cvarSet("sv_holdtime_closed", "0");
  try {
    lose();
  } finally {
    cvarSet("sv_holdtime_closed", "20");
  }
  assert(!peer.client.hold.held, "not held");
});

Deno.test("sv_holdtime 0 holds nothing", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  cvarSet("sv_holdtime", "0");
  cvarSet("sv_holdtime_closed", "0");
  try {
    lose();
  } finally {
    cvarSet("sv_holdtime", "120");
    cvarSet("sv_holdtime_closed", "20");
  }
  assert(!peer.client.hold.held);
  assertEquals(edict.v.solid, SOLID_NOT, "dropped at once");
});

Deno.test("another client can't take a held place: not by name, with no secret or another", () => {
  joinAs(SECRET_A);
  const heldName = peer.client.name;
  lose();
  for (const secret of [null, SECRET_B, new Uint8Array(16)]) {
    const other = peer.arrive(secret);
    step(1);
    assert(peer.client.hold.held, "still held");
    assert(peer.client.netconnection === null, "no connection in it");
    const taken = svs.clients.findIndex((c: Client) =>
      c.netconnection === other
    );
    assert(taken > 0, "the newcomer got another slot");
    // and says the held player's name, which proves nothing
    svs.clients[taken].name = heldName;
    svExecuteUserCommand(svs.clients[taken], "name " + heldName, false);
    assert(peer.client.hold.held, "still held after the name");
    svDropClient(svs.clients[taken], true);
  }
});

Deno.test("svHoldsPlace names a held or connected client's secret, and no other", () => {
  joinAs(SECRET_A);
  assert(svHoldsPlace(SECRET_A.slice()), "connected");
  lose();
  assert(svHoldsPlace(SECRET_A.slice()), "held");
  assert(!svHoldsPlace(SECRET_B), "another secret");
  assert(!svHoldsPlace(null), "no secret");
});

Deno.test("a client the server hasn't noticed is gone takes its place back at once", () => {
  joinAs(SECRET_A);
  const old = peer.client.netconnection;
  const edict = peer.client.edict!;
  peer.reliable.length = 0;
  comeBack(SECRET_A); // the old connection is still open
  assert(
    peer.reliable.some((m: Uint8Array) => m[m.length - 1] === svc_disconnect),
    "the old connection is told to leave, so its client doesn't retry",
  );
  assert(old!.disconnected, "the old connection is closed");
  assert(peer.client.active && peer.client.hold.rejoining);
  assert(peer.client.edict === edict, "its player");
  assertEquals(edict.v.frags, 7);
});

Deno.test("a level change while held keeps the place, with no ClientDisconnect in the new level", () => {
  joinAs(SECRET_A);
  lose();
  changeLevel(GD_BASE_MAPS.next);
  assert(peer.client.hold.held, "still held");
  assert(!peer.client.hold.inLevel, "its player isn't in the new level");
  const parms = peer.client.spawnParms.slice();
  const edict = peer.client.edict!;
  edict.v.solid = HELD_SENTINEL; // what the new level left
  hostTiming.realtime += 500;
  step(1);
  assertEquals(edict.v.solid, HELD_SENTINEL, "no ClientDisconnect");
  assert(!peer.client.hold.held);
  // held again, then back in the new level with its parms
  joinAs(SECRET_A);
  lose();
  changeLevel(GD_BASE_MAPS.hub);
  const kept = peer.client.spawnParms.slice();
  comeBack(SECRET_A);
  assert(!peer.client.hold.rejoining, "joins the level");
  assertEquals(signOn(), [1, 2, 3]);
  assertEquals(
    Array.from(peer.client.spawnParms).join(),
    Array.from(kept).join(),
    "its parms",
  );
  assert(parms.length === kept.length);
});

Deno.test("a send that fails on a transport already closed gets the short hold", () => {
  joinAs(SECRET_A);
  peer.client.netconnection!.lostReason = "the transport closed";
  svDropClient(peer.client, true, "", DropHold.Silent); // what a failed send does
  assert(peer.client.hold.held);
  assertEquals(
    peer.client.hold.until - hostTiming.realtime,
    20,
    "sv_holdtime_closed",
  );

  // on a connection with no reason, a failed send is a silent one
  joinAs(SECRET_A);
  svDropClient(peer.client, true, "", DropHold.Silent);
  assertEquals(peer.client.hold.until - hostTiming.realtime, 120);
});

Deno.test("netActiveConnections counts a held place as gone, and ClientConnect runs once, not on a return", () => {
  // ClientConnect says "entered the game" with bprint (builtin 23)
  let entered = 0;
  const bprint = qcvm.prBuiltins[23];
  qcvm.prBuiltins[23] = () => {
    if (prGetString(qcvm.prGlobalsInt[OFS_PARM0]).includes("entered")) {
      entered++;
    }
    bprint();
  };
  try {
    activeConnectionsAcrossAHold(() => entered);
  } finally {
    qcvm.prBuiltins[23] = bprint;
  }
});

function activeConnectionsAcrossAHold(entered: () => number): void {
  joinAs(SECRET_A);
  const base = netState.netActiveConnections;
  assert(base >= 1);
  lose();
  assertEquals(netState.netActiveConnections, base - 1, "held: not active");

  comeBack(SECRET_A);
  assertEquals(netState.netActiveConnections, base, "back");
  signOnSeen();
  assertEquals(entered(), 1, "ClientConnect didn't run again");

  // taken over while the old connection is open: still one connection
  const open = netState.netActiveConnections;
  comeBack(SECRET_A);
  assertEquals(netState.netActiveConnections, open, "taken over");

  // the hold runs out
  lose();
  assertEquals(netState.netActiveConnections, open - 1);
  hostTiming.realtime += 500;
  step(1);
  assert(!peer.client.hold.held);
  assertEquals(netState.netActiveConnections, open - 1, "expired: not twice");

  // a newcomer takes the place of the one held longest
  joinAs(SECRET_A);
  const full = netState.netActiveConnections;
  lose();
  for (let i = 1; i < 4; i++) {
    svs.clients[i].hold.held = true;
    svs.clients[i].hold.since = hostTiming.realtime + 10;
    svs.clients[i].hold.until = hostTiming.realtime + 50;
  }
  comeBack(SECRET_B);
  assertEquals(netState.netActiveConnections, full, "evicted and joined");
  signOnSeen();
  assertEquals(entered(), 3, "a new player is announced once");
}

Deno.test("a new joiner takes a held place only when no other slot is free", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  lose();
  // 1 to 3 are free: the newcomer doesn't touch the held place
  const first = peer.arrive(SECRET_B);
  step(1);
  assert(peer.client.hold.held, "held while a slot is free");
  assert(svs.clients[0].netconnection !== first);
  svDropClient(
    svs.clients.find((c: Client) => c.netconnection === first)!,
    true,
  );

  // the room is otherwise full: the held place goes, with the normal drop
  // held by others, later, though their holds end sooner than this one's
  for (let i = 1; i < 4; i++) {
    svs.clients[i].hold.held = true;
    svs.clients[i].hold.since = hostTiming.realtime + 10;
    svs.clients[i].hold.until = hostTiming.realtime + 5;
  }
  const second = peer.arrive(SECRET_B);
  step(1);
  assert(svs.clients[0].netconnection === second, "the newcomer's slot");
  assert(!peer.client.hold.held);
  assertEquals(edict.v.solid, SOLID_NOT, "ClientDisconnect ran");
  assert(
    peer.client.hold.secret !== null && peer.client.hold.secret[0] === 0xb2,
    "the newcomer's secret, not the old",
  );
});

Deno.test("a kicked client's secret goes with it", () => {
  joinAs(SECRET_A);
  svDropClient(peer.client, false, "kicked");
  assertEquals(peer.client.hold.secret, null);
  assert(!peer.client.hold.held);
});

Deno.test("a full room lets the guest in whose secret is a connected client's, and no one else", () => {
  joinAs(SECRET_A);
  const maxclients = svs.maxclients;
  svs.maxclients = 1; // the one slot is the guest's, its connection still open
  try {
    const old = peer.client.netconnection;
    const stranger = netNewQSocket(1, 0, SECRET_B);
    assertEquals(stranger, null, "another secret is told the room is full");
    assertEquals(netNewQSocket(1, 0, null), null, "so is no secret");
    const back = netNewQSocket(1, 0, SECRET_A);
    assert(back !== null, "the guest's own secret gets a socket");
    netFreeQSocket(back!);
    netState.netResumeQueued = 0; // it never queued

    // a stranger queued while a slot was free waits in its driver, the room
    // being full now (it isn't handed to the server to be refused)
    peer.arrive(SECRET_B);
    assertEquals(netCheckNewConnections(), null, "left queued");
    netState.netResumeQueued = 0;
    peer.waiting.length = 0;

    // and the takeover runs, though no slot is free
    comeBack(SECRET_A);
    assert(old!.disconnected, "the old connection is closed");
    assert(
      peer.client.active && peer.client.hold.rejoining,
      "it has its place",
    );
    assertEquals(peer.client.edict!.v.frags, 7);
  } finally {
    svs.maxclients = maxclients;
  }
});

/** What a console command prints */
function consoleOutput(text: string): string {
  let out = "";
  conSetPrintFunctions(
    (fmt: string, ...args: unknown[]) => out += sprintf(fmt, ...args),
    () => {},
  );
  try {
    cmdExecuteString(text);
  } finally {
    conSetPrintFunctions(null, null);
  }
  return out;
}

Deno.test("status marks a held player, and kick from the console ends the hold and forgets its secret", () => {
  joinAs(SECRET_A);
  peer.client.name = "wanderer";
  lose();
  assert(peer.client.hold.held);
  const status = consoleOutput("status");
  assert(status.includes("wanderer"), "listed: " + status);
  assert(status.includes("held"), "marked as held: " + status);

  const edict = peer.client.edict!;
  const kept = peer.client.hold.secret!.slice();
  netState.netRefusedSecrets.length = 0;
  consoleOutput("kick wanderer");
  // a driver turns away a hello that carries it, before it makes a socket
  assert(netSecretRefused(kept), "its hello is refused");
  assert(!netSecretRefused(SECRET_B), "another's is not");
  netForgetRefused(); // the server ends
  assert(!netSecretRefused(kept), "forgotten when the server ends");
  assert(!peer.client.hold.held, "the hold ended");
  assertEquals(peer.client.hold.secret, null, "its secret is forgotten");
  assertEquals(edict.v.solid, SOLID_NOT, "ClientDisconnect ran");

  // by number, too
  joinAs(SECRET_B);
  lose();
  consoleOutput("kick # 1");
  assert(!peer.client.hold.held, "kicked by number");
  // and it can't come back with the secret it had
  peer.arrive(SECRET_B);
  step(1);
  assert(!peer.client.hold.rejoining, "a new player");
});

Deno.test("a guest lost while signing on to the next level is held, and takes its parms back", () => {
  joinAs(SECRET_A);
  changeLevel(GD_BASE_MAPS.next); // it is signing on again: not spawned
  assert(!peer.client.spawned, "signing on");
  const parms = Array.from(peer.client.spawnParms).join();
  const connections = netState.netActiveConnections;
  lose();
  assert(peer.client.hold.held, "held, though not spawned in this level");
  assert(!peer.client.hold.inLevel, "its body isn't in this level");
  assertEquals(netState.netActiveConnections, connections - 1);
  comeBack(SECRET_A);
  assertEquals(signOn(), [1, 2, 3]);
  assertEquals(Array.from(peer.client.spawnParms).join(), parms, "its parms");

  // the same, found by its secret while its old connection is still open
  changeLevel(GD_BASE_MAPS.hub);
  const again = Array.from(peer.client.spawnParms).join();
  comeBack(SECRET_A);
  assert(peer.client.active && !peer.client.hold.held, "took the place back");
  assertEquals(signOn(), [1, 2, 3]);
  assertEquals(Array.from(peer.client.spawnParms).join(), again, "its parms");
});

Deno.test("a held player runs its QuakeC and physics as a silent client does: it falls and its progs think", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  lose();
  assert(peer.client.hold.held);
  // lifted into the air while away (a mover took it)
  edict.v.origin[2] += 300;
  edict.v.frame = 99;
  const z = edict.v.origin[2];
  step(40);
  assert(edict.v.origin[2] < z, "gravity pulled it down");
  assert(edict.v.frame !== 99, "PlayerPostThink ran");
  assert(peer.client.hold.held, "and it's still held");
});

/** What the server sent while a client signs on, as one list of messages */
function signOnSeen(): Uint8Array[] {
  const seen: Uint8Array[] = [];
  for (let i = 0; i < 20; i++) {
    step(1);
    seen.push(...(peer.reliable as Uint8Array[]).map((m) => m.slice()));
    for (const num of signonnums()) {
      if (num < 4) send(REPLIES[num]);
    }
  }
  return seen;
}

Deno.test("a held player who was moving stops: its last move isn't repeated", () => {
  joinAs(SECRET_A);
  const client = peer.client;
  const edict = client.edict!;
  // strafing and running with the jump and fire buttons down when it drops
  client.cmd = { forwardmove: 400, sidemove: 400, upmove: 0 };
  edict.v.button0 = 1;
  edict.v.button2 = 1;
  edict.v.impulse = 5;
  lose();
  assert(client.hold.held);
  assertEquals(client.cmd!.forwardmove, 0, "no forward move");
  assertEquals(client.cmd!.sidemove, 0, "no side move");
  assertEquals(edict.v.button0, 0, "no fire");
  assertEquals(edict.v.button2, 0, "no jump");
  assertEquals(edict.v.impulse, 0, "no impulse");

  const x = edict.v.origin[0];
  const y = edict.v.origin[1];
  step(60);
  const moved = Math.hypot(edict.v.origin[0] - x, edict.v.origin[1] - y);
  assert(moved < 5, "it stood still, not " + moved + " units off");
});

Deno.test("a joiner queued before the room filled doesn't use up the allowance of a returning guest", () => {
  joinAs(SECRET_A);
  const maxclients = svs.maxclients;
  svs.maxclients = 1; // the guest's slot is the only one
  try {
    netState.netResumeQueued = 0;
    const joiner = peer.arrive(SECRET_B); // queued while a slot was free
    const returning = peer.arrive(SECRET_A); // the full room lets it in
    assertEquals(netCheckNewConnections(), joiner, "the joiner is first");
    assertEquals(
      netCheckNewConnections(),
      returning,
      "the returning guest is still let through",
    );
  } finally {
    svs.maxclients = maxclients;
    netState.netResumeQueued = 0;
  }
});

Deno.test("a takeover tells the old connection to leave even with a reliable message in flight", () => {
  joinAs(SECRET_A);
  peer.reliable.length = 0;
  peer.unreliable.length = 0;
  peer.setCanSend(false);
  try {
    comeBack(SECRET_A);
  } finally {
    peer.setCanSend(true);
  }
  assert(
    (peer.unreliable as Uint8Array[]).some((m) =>
      m[m.length - 1] === svc_disconnect
    ),
    "svc_disconnect went out without waiting for the reliable one",
  );
});

Deno.test("a held client gets the normal drop, ClientDisconnect included, when the server shuts down", () => {
  joinAs(SECRET_A);
  const edict = peer.client.edict!;
  lose();
  assert(peer.client.hold.held && edict.v.solid !== SOLID_NOT);
  svShutdownServer(false, () => {});
  assert(!peer.client.hold.held, "no longer held");
  assertEquals(peer.client.hold.secret, null, "the secret is gone");
  assertEquals(edict.v.solid, SOLID_NOT, "ClientDisconnect ran");
});
