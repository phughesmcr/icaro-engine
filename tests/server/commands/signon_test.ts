// prespawn, spawn and begin from a client whose level changed while it was
// signing on, in a server-only realm (support/server_realm.ts).

import { assert, assertEquals } from "@std/assert";
import { changeLevel, serverRealm, step } from "../../support/server_realm.ts";
import { serverPeer } from "../../support/net_driver.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { svExecuteUserCommand } from "../../../src/server/player.ts";
import { sv } from "../../../src/server/state.ts";
import { svStartSignon } from "../../../src/server/signon.ts";
import { svDropClient } from "../../../src/server/client_drop.ts";
import { SOLID_NOT } from "../../../src/sim/limits.ts";
import {
  clc_stringcmd,
  svc_print,
  svc_setpause,
  svc_signonnum,
} from "../../../src/games/shared/protocol.ts";

await serverRealm({ map: GD_BASE_MAPS.hub });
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
    const msg = withoutSky(sent);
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
  sv.paused = 1;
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
