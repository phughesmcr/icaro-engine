// Players with no connection, for a server realm (server_realm.ts) whose test
// needs several who walk: each is spawned as hostSpawnF does, and its moves run
// as a client's that arrive in time do (svRunCmd, so by pmove). svPhysics runs
// the rest of the frame, so no message is sent; what the game sends a
// player for certain is kept as text in `heard`, and the sounds it plays in `guestDatagrams`.

import { prEdictToProg } from "../../src/vm/edict_mem.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { edNewString } from "../../src/vm/edict_text.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import { Client, sv, svs, svUser } from "../../src/server/state.ts";
import { svLinkEdict } from "../../src/sim/world.ts";
import { svPhysics } from "../../src/server/physics.ts";
import { svRunCmd } from "../../src/server/client_move.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { svc_sound } from "../../src/net/protocol/protocol_defs.ts";

/** What each player's keyboard and mouse are doing, and what it was told */
export const guests = Array.from(
  { length: 16 },
  () => ({ forward: 0, yaw: 0, pitch: 0, buttons: 0, heard: "" }),
);

/** The bytes of every datagram since a test emptied it */
export const guestDatagrams: number[] = [];

/** How often an edict has played a sound at full volume, in guestDatagrams */
export function guestSoundCount(
  edict: number,
  channel: number,
  name: string,
): number {
  const entity = (edict << 3) | channel;
  const sound = [
    svc_sound,
    0,
    entity & 255,
    entity >> 8,
    sv.soundPrecache.indexOf(name),
  ];
  return guestDatagrams.filter((_, i) =>
    sound.every((byte, j) => guestDatagrams[i + j] === byte)
  ).length;
}

export function guestEdict(i: number) {
  return svs.clients[i].edict!;
}

/** Runs a QuakeC function with player i as self */
export function guestRunQc(i: number, func: number): void {
  const globals = qcvm.prGlobalStruct!;
  globals.time = sv.time;
  globals.self = prEdictToProg(guestEdict(i));
  prExecuteProgram(func);
}

/** Puts player i in the game at a spawn point */
export function guestJoin(i: number): void {
  const client = svs.clients[i];
  Object.assign(client, new Client());
  client.active = true;
  client.spawned = true;
  client.name = "guest" + i;
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  client.message.allowoverflow = true;
  client.move.runs = true;
  client.move.cmdTime = -Infinity; // never ahead of the server's move clock
  const ent = client.edict = sv.edicts![i + 1];
  ent.clearFields();
  ent.v.colormap = i + 1;
  ent.v.netname = edNewString(client.name);
  const globals = qcvm.prGlobalStruct!;
  guestRunQc(i, globals.ClientConnect);
  guestRunQc(i, globals.PutClientInServer);
  client.message.cursize = 0; // as hostSpawnF, before it sends the level
  Object.assign(guests[i], {
    forward: 0,
    yaw: ent.v.angles[1],
    pitch: 0,
    buttons: 0,
    heard: "",
  });
  discardMessages();
}

function discardMessages(): void {
  for (let i = 0; i < svs.maxclients; i++) {
    const { message } = svs.clients[i];
    if (message.cursize > 0) {
      guests[i].heard += new TextDecoder("latin1").decode(
        message.data.subarray(0, message.cursize),
      );
    }
    message.cursize = 0;
  }
  guestDatagrams.push(
    ...sv.datagram.data.subarray(0, sv.datagram.cursize),
  );
  sv.datagram.cursize = 0;
  const all = new TextDecoder("latin1").decode(
    sv.reliableDatagram.data.subarray(0, sv.reliableDatagram.cursize),
  );
  for (const [i, client] of svs.clients.entries()) {
    if (client.active) guests[i].heard += all;
  }
  sv.reliableDatagram.cursize = 0;
}

/** n server frames, in which every player moves as its guest entry says */
export function guestFrames(n: number): void {
  for (let f = 0; f < n; f++) {
    for (let i = 0; i < svs.maxclients; i++) {
      const client = svs.clients[i];
      if (client.active === false) continue;
      const { v } = svUser.svPlayer = client.edict!;
      if (v.fixangle !== 0) {
        // the client turns its view as svc_setangle says
        guests[i].yaw = v.angles[1];
        v.fixangle = 0;
      }
      svRunCmd(client, {
        sequence: 0,
        msec: hostTiming.hostFrametime * 1000,
        angles: Float32Array.of(guests[i].pitch, guests[i].yaw, 0),
        forwardmove: guests[i].forward,
        sidemove: 0,
        upmove: 0,
        buttons: guests[i].buttons,
        impulse: 0,
        viewtime: 0,
        teleports: 0,
        predicted: 0,
      });
    }
    svPhysics();
    discardMessages();
  }
}

/** Puts player i at a point, standing still */
export function guestPlace(i: number, x: number, y: number, z: number): void {
  const ent = guestEdict(i);
  ent.v.origin.set([x, y, z]);
  ent.v.velocity.fill(0);
  svLinkEdict(sv.world, ent, false);
}
