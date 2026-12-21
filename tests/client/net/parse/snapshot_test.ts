// parse/snapshot.ts: revision 21's players and client data as deltas from the
// snapshot the client acknowledged, read from what the server writes
// (docs/wiki/net.md, "Snapshot deltas").
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../../support/assert.ts";
import { withServerBytes } from "../../../support/server_messages.ts";
import {
  makeMsg,
  withSavedServer,
  withStrings,
} from "../../../support/sv_client_fixtures.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const { clParseServerMessage } = await import(
  "../../../../src/client/net/parse/message.ts"
);
const { cl, cls } = await import("../../../../src/client/session.ts");
const { TC_InitClMain } = await import("../../../support/client_bind.ts");
await TC_InitClMain();
await import("../../../support/client_calls.ts");
await import("../../../support/server_calls.ts");
await import("../../../support/model_bind.ts");
const { SIGNONS } = await import("../../../../src/host/client_port.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const {
  PE_UPDATE_BACKUP,
  PROTOCOL_ICARO,
  svc_deltapacketentities,
  svc_packetentities,
  svc_serversequence,
  svc_time,
} = await import("../../../../src/net/protocol/protocol_defs.ts");
const { STAT_HEALTH, STAT_SHELLS } = await import(
  "../../../../src/sim/limits.ts"
);
const {
  clGetPredictedPlayer,
  clGetValidSequence,
  clResetPrediction,
} = await import("../../../../src/client/predict/prediction.ts");
const { clState } = await import("../../../../src/client/client_state.ts");
const { Client, sv, svs, svUser } = await import(
  "../../../../src/server/state.ts"
);
const { prAllocEdicts } = await import("../../../../src/vm/progs_init.ts");
const { svResetPlayerModel, svWritePlayersToClient } = await import(
  "../../../../src/server/entity_send.ts"
);
const {
  MAX_PLAYERINFO_BYTES,
  MIN_PACKETENTITIES_BYTES,
  svSnapshotBaseAge,
} = await import(
  "../../../../src/server/entity_delta.ts"
);
const { svWriteClientdataToMessage } = await import(
  "../../../../src/server/client_data.ts"
);
const { QUAKE_CLIENTDATA_FIELDS } = await import(
  "../../../../src/net/protocol/snapshot_state.ts"
);

const PLAYERS = 3;
const PVS = new Uint8Array([1]);

/**
 * A server of three players, the first of them the client under test, and
 * that client: send() writes a datagram as svSendClientDatagram does (its
 * svc_serversequence, client data, players and an empty packet entities),
 * deliver() has the client parse it, and ack() is clc_delta.
 */
function withGame(fn) {
  withSavedServer(() =>
    withStrings(() => {
      const edicts = prAllocEdicts(PLAYERS + 2, 105);
      sv.modelPrecache = ["", "progs/player.mdl"];
      sv.time = 1;
      svs.maxclients = PLAYERS;
      svs.clients = [];
      for (let i = 0; i < PLAYERS; i++) {
        const c = new Client();
        c.active = true;
        c.spawned = true;
        c.edict = edicts[i + 1];
        svs.clients.push(c);
        const e = edicts[i + 1];
        e.v.modelindex = 1;
        e.v.model = 0; // a non-empty name (withStrings)
        e.v.weaponmodel = 1; // "", the end of withStrings' "a"
        e.v.health = 100;
        e.v.view_ofs[2] = 22;
        e.v.mins[2] = -24;
        e.v.origin[0] = 100 * i;
        e.numLeafs = 1;
        e.leafnums[0] = 0;
      }
      const viewer = svs.clients[0];
      svResetPlayerModel();
      const saved = {
        signon: cls.signon,
        maxclients: cl.maxclients,
        playerentity: cl.playerentity,
        viewentity: cl.viewentity,
        playerindex: clState.clPlayerindex,
        player: svUser.svPlayer,
      };
      clResetPrediction();
      try {
        cls.signon = SIGNONS;
        cl.maxclients = PLAYERS;
        cl.playerentity = 1;
        cl.viewentity = 1;
        clState.clPlayerindex = 1; // the model list's progs/player.mdl
        svUser.svPlayer = edicts[1];

        // room: what the players may take, null for a whole datagram
        const send = (room = null) => {
          const msg = makeMsg(1400);
          const seq = viewer.outgoingSequence;
          const age = svSnapshotBaseAge(viewer);
          msgIo.msgWriteByte(msg, svc_time);
          msgIo.msgWriteFloat(msg, sv.time);
          msgIo.msgWriteByte(msg, svc_serversequence);
          msgIo.msgWriteLong(msg, seq);
          msgIo.msgWriteByte(msg, age);
          const frame = viewer.frames[seq & (PE_UPDATE_BACKUP - 1)];
          if (frame.clientdata.length !== QUAKE_CLIENTDATA_FIELDS) {
            frame.clientdata = new Int32Array(QUAKE_CLIENTDATA_FIELDS);
          }
          const from = age !== 0 ?
            viewer.frames[(seq - age) & (PE_UPDATE_BACKUP - 1)].clientdata :
            null;
          svWriteClientdataToMessage(
            edicts[1],
            msg,
            false,
            from,
            frame.clientdata,
          );
          if (room !== null) msg.maxsize = msg.cursize + room;
          svWritePlayersToClient(viewer, edicts[1], PVS, msg);
          // no entities but the players: an empty packet entities, of the
          // same base
          if (age === 0) {
            msgIo.msgWriteByte(msg, svc_packetentities);
          } else {
            msgIo.msgWriteByte(msg, svc_deltapacketentities);
            msgIo.msgWriteByte(msg, (seq - age) & 255);
          }
          msgIo.msgWriteShort(msg, 0);
          viewer.outgoingSequence++;
          sv.time += 0.05;
          return {
            seq,
            age,
            bytes: Array.from(msg.data.subarray(0, msg.cursize)),
          };
        };
        const deliver = (d) =>
          withServerBytes(
            PROTOCOL_ICARO,
            d.bytes,
            () => clParseServerMessage(),
          );
        const ack = (d) => {
          viewer.deltaSequence = d.seq & 255;
        };
        fn({ edicts, viewer, send, deliver, ack });
      } finally {
        cls.signon = saved.signon;
        cl.maxclients = saved.maxclients;
        cl.playerentity = saved.playerentity;
        cl.viewentity = saved.viewentity;
        clState.clPlayerindex = saved.playerindex;
        svUser.svPlayer = saved.player;
        clResetPrediction();
      }
    })
  );
}

/** The client's state of player `slot` matches the server's edict */
function assertPlayer(edicts, slot, label) {
  const e = edicts[slot + 1];
  const p = clGetPredictedPlayer(slot);
  assertEqual(
    Array.from(p.stateOrigin).join(),
    Array.from(e.v.origin).map(Math.fround).join(),
    `${label}: player ${slot}'s origin`,
  );
  assertEqual(
    Array.from(p.stateVelocity).join(),
    Array.from(e.v.velocity).map((v) => v | 0).join(),
    `${label}: player ${slot}'s velocity`,
  );
  assertEqual(p.frame, e.v.frame, `${label}: player ${slot}'s frame`);
  assertEqual(p.skin, e.v.skin, `${label}: player ${slot}'s skin`);
  assertEqual(p.modelindex, e.v.modelindex, `${label}: player ${slot}'s model`);
}

Deno.test("players and client data are deltas from no base and from the acknowledged one", () => {
  withGame(({ edicts, send, deliver, ack }) => {
    edicts[1].v.ammo_shells = 25;
    edicts[2].v.skin = 3;
    // no base: everything from the defaults
    const full = send();
    assertEqual(full.age, 0, "the first snapshot has no base");
    deliver(full);
    for (let i = 0; i < PLAYERS; i++) assertPlayer(edicts, i, "full");
    assertEqual(cl.stats[STAT_SHELLS], 25, "full: shells");
    assertEqual(cl.stats[STAT_HEALTH], 100, "full: health");
    ack(full);

    // nothing changed: the players' headers and the client data's bits
    const same = send();
    assertEqual(same.age, 1, "a delta from the acknowledged snapshot");
    deliver(same);
    assertEqual(clGetValidSequence(), same.seq, "the delta was taken");
    for (let i = 0; i < PLAYERS; i++) assertPlayer(edicts, i, "unchanged");
    assertEqual(cl.stats[STAT_SHELLS], 25, "unchanged: shells");
    assert(same.bytes.length < full.bytes.length, "a delta is smaller");

    // changes, two snapshots from the same base (the second unacknowledged)
    edicts[2].v.origin[1] = 64.5;
    edicts[3].v.velocity[0] = -320;
    edicts[1].v.ammo_shells = 24;
    deliver(send());
    edicts[2].v.frame = 7;
    const two = send();
    assertEqual(two.age, 3, "still from the acknowledged snapshot");
    deliver(two);
    for (let i = 0; i < PLAYERS; i++) assertPlayer(edicts, i, "changed");
    assertEqual(cl.stats[STAT_SHELLS], 24, "changed: shells");
  });
});

Deno.test("a value that changes in an unacknowledged snapshot and changes back is read from the base", () => {
  withGame(({ edicts, send, deliver, ack }) => {
    const base = send();
    deliver(base);
    ack(base);
    // the middle snapshot arrives, but the server hasn't heard its ack
    edicts[2].v.skin = 5;
    edicts[1].v.health = 40;
    deliver(send());
    assertEqual(clGetPredictedPlayer(1).skin, 5, "the middle skin");
    assertEqual(cl.stats[STAT_HEALTH], 40, "the middle health");
    // back to the base's values: no field is sent, and the base has them
    edicts[2].v.skin = 0;
    edicts[1].v.health = 100;
    deliver(send());
    assertPlayer(edicts, 1, "reverted");
    assertEqual(cl.stats[STAT_HEALTH], 100, "the base's health");
  });
});

Deno.test("a snapshot whose base the client never got is read, not applied, and a full one follows", () => {
  withGame(({ edicts, viewer, send, deliver, ack }) => {
    const first = send();
    deliver(first);
    ack(first);
    const lost = send(); // never arrives
    ack(lost); // a clc_delta as from a client that has it
    edicts[2].v.origin[0] = 999;
    edicts[1].v.health = 7;
    const refused = send();
    assertEqual(refused.age, 1, "a delta from the lost snapshot");
    deliver(refused);
    assertEqual(clGetValidSequence(), 0, "the packet entities are flushed");
    assertEqual(
      clGetPredictedPlayer(1).stateOrigin[0],
      100,
      "the player is left as it was",
    );
    assertEqual(cl.stats[STAT_HEALTH], 100, "the client data is left too");

    // clc_move asks for a full update (validsequence 0)
    viewer.deltaSequence = -1;
    const full = send();
    assertEqual(full.age, 0, "a full snapshot");
    deliver(full);
    assertEqual(clGetValidSequence(), full.seq, "taken");
    for (let i = 0; i < PLAYERS; i++) assertPlayer(edicts, i, "recovered");
    assertEqual(cl.stats[STAT_HEALTH], 7, "the client data recovered");
  });
});

Deno.test("a player who leaves the snapshot and comes back is sent from the default", () => {
  withGame(({ edicts, viewer, send, deliver, ack }) => {
    edicts[3].v.skin = 2;
    const both = send();
    deliver(both);
    ack(both);
    // out of sight: not in the snapshot, and not in its record
    edicts[3].leafnums[0] = 5;
    const gone = send();
    deliver(gone);
    ack(gone);
    assertEqual(
      viewer.frames[gone.seq & 63].players.present & 0b111,
      0b011,
      "the record holds the players sent",
    );
    // back, changed while away: from the default, not the old state
    edicts[3].leafnums[0] = 0;
    edicts[3].v.skin = 0;
    edicts[3].v.origin[2] = 40;
    const back = send();
    deliver(back);
    assertPlayer(edicts, 2, "back");
    ack(back);
    deliver(send());
    assertPlayer(edicts, 2, "after");
  });
});

Deno.test("an overflow partway through the players leaves the rest out of the base", () => {
  withGame(({ edicts, viewer, send, deliver, ack }) => {
    // room for one player: each needs room for the largest
    const short = send(MAX_PLAYERINFO_BYTES + MIN_PACKETENTITIES_BYTES);
    deliver(short);
    ack(short);
    const present = viewer.frames[short.seq & 63].players.present & 0b111;
    assertEqual(present, 0b001, "only the first player fit");
    // the next, with room, sends those left out from the default
    edicts[2].v.skin = 4;
    edicts[3].v.skin = 6;
    const next = send();
    assertEqual(next.age, 1, "from the short snapshot");
    deliver(next);
    for (let i = 0; i < PLAYERS; i++) assertPlayer(edicts, i, "after it");
  });
});
