// entity_send.ts: which entities and players a client is sent.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { PE_UPDATE_MASK } from "../../src/net/protocol/protocol_defs.ts";
import {
  msgBeginReading,
  msgReadAngle16,
  msgReadByte,
  msgReadFloat,
  msgReadShort,
  msgState,
} from "../../src/net/msg_read.ts";
import { MAX_ENT_LEAFS, prEdictToProg } from "../../src/vm/edict_mem.ts";
import {
  CM_ANGLE1,
  CM_ANGLE2,
  CM_ANGLE3,
  CM_BUTTONS,
  CM_FORWARD,
  CM_IMPULSE,
  CM_SIDE,
  CM_UP,
} from "../../src/net/protocol/protocol_defs.ts";
import {
  PF_COMMAND,
  PF_DEAD,
  PF_EXTEND,
  PF_EXTEND2,
  PF_FRAME,
  PF_MSEC,
  PF_ORIGIN1,
  PF_VELOCITY1,
  PF_VELOCITY3,
  svc_playerinfo,
} from "../../src/games/shared/protocol.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { prExtfields } from "../../src/vm/edict.ts";
import {
  MAX_PLAYERINFO_BYTES,
  MIN_PACKETENTITIES_BYTES,
} from "../../src/server/entity_delta.ts";
import {
  svWriteEntitiesToClient,
  svWritePlayersToClient,
} from "../../src/server/entity_send.ts";
import { serverState } from "../support/server_state.ts";
import {
  makeMsg,
  snapshotFields,
  withSavedServer,
  withStrings,
} from "../support/sv_client_fixtures.ts";
await import("../support/server_calls.ts");

// Reads the svc_playerinfo svWritePlayersToClient wrote at the start of msg,
// as the client does, up to its velocity: a full update (no base), each
// field the default where its bit is clear (revision 21)
function readPlayerinfo(msg) {
  const oldNetMessage = msgState.netMessage;
  msgState.netMessage = msg;
  msgBeginReading();
  try {
    const info = { svc: msgReadByte(), slot: msgReadByte() };
    info.flags = msgReadShort() & 0xFFFF;
    if ((info.flags & PF_EXTEND) !== 0) info.flags |= msgReadByte() << 16;
    if ((info.flags & PF_EXTEND2) !== 0) info.flags |= msgReadByte() << 24;
    info.origin = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      if ((info.flags & (PF_ORIGIN1 << i)) !== 0) {
        info.origin[i] = msgReadFloat();
      }
    }
    info.frame = (info.flags & PF_FRAME) !== 0 ? msgReadShort() : 0;
    const angles = [0, 0, 0];
    info.cmd = { angles, forwardmove: 0, sidemove: 0, upmove: 0, buttons: 0 };
    if ((info.flags & PF_COMMAND) !== 0) {
      const bits = msgReadByte();
      if ((bits & CM_ANGLE1) !== 0) angles[0] = msgReadAngle16();
      if ((bits & CM_ANGLE2) !== 0) angles[1] = msgReadAngle16();
      if ((bits & CM_ANGLE3) !== 0) angles[2] = msgReadAngle16();
      if ((bits & CM_FORWARD) !== 0) info.cmd.forwardmove = msgReadShort();
      if ((bits & CM_SIDE) !== 0) info.cmd.sidemove = msgReadShort();
      if ((bits & CM_UP) !== 0) info.cmd.upmove = msgReadShort();
      if ((bits & CM_BUTTONS) !== 0) info.cmd.buttons = msgReadByte();
      if ((bits & CM_IMPULSE) !== 0) msgReadByte();
    }
    info.msec = (info.flags & PF_MSEC) !== 0 ? msgReadByte() : 0;
    info.velocity = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      if ((info.flags & (PF_VELOCITY1 << i)) !== 0) {
        info.velocity[i] = msgReadShort();
      }
    }
    assertEqual(msgState.msgBadRead, false, "the message ends cleanly");
    return info;
  } finally {
    msgState.netMessage = oldNetMessage;
  }
}

Deno.test("SV_WritePlayersToClient keeps sending the body of a client that left or has not spawned, as a dead player", () => {
  withSavedServer(() =>
    withStrings(() => {
      const edicts = prAllocEdicts(5, 105);
      sv.modelPrecache = ["", "progs/player.mdl"];
      sv.time = 1;
      svs.maxclients = 2;
      const clientOf = (i, active, spawned) => ({
        ...snapshotFields(),
        csqc: {},
        pmove: {},
        teleport: {},
        active,
        spawned,
        edict: edicts[i],
        localtime: 0,
        hold: {},
        // stale: the last move the client made before it left
        move: {
          age: 0,
          last: {
            forwardmove: 400,
            sidemove: 0,
            upmove: 0,
            angles: [9, 8, 7],
          },
        },
      });
      const body = edicts[2];
      body.v.modelindex = 1;
      body.v.model = 0; // a non-empty name (withStrings)
      body.v.health = 100; // id's ClientDisconnect leaves it alive
      body.v.button2 = 1;
      body.v.origin[0] = 100;
      body.v.origin[1] = -50;
      body.v.origin[2] = 24.5;
      body.v.angles[0] = 30;
      body.v.angles[1] = 90;
      body.v.angles[2] = 10;
      body.numLeafs = 1;
      body.leafnums[0] = 0;

      const write = () => {
        const msg = makeMsg(1024);
        // the viewer is a third edict, so only the slots are written
        svWritePlayersToClient(
          svs.clients[0],
          edicts[3],
          new Uint8Array([1]),
          msg,
        );
        return msg;
      };

      // left (neither), and joined but not yet spawned (active only)
      for (const [active, spawned] of [[false, false], [true, false]]) {
        const label = "active " + active + ", spawned " + spawned + ": ";
        svs.clients = [clientOf(1, false, false), clientOf(2, active, spawned)];

        const msg = write();
        const info = readPlayerinfo(msg);
        assertEqual(info.svc, svc_playerinfo, label + "a player is sent");
        assertEqual(info.slot, 1, label + "the slot of the body");
        assert((info.flags & PF_DEAD) !== 0, label + "dead: not moved");
        assertEqual(
          info.origin.join(),
          "100,-50,24.5",
          label + "at the edict's origin",
        );
        assertEqual(info.msec, 0, label + "not aged to the tick");
        assertEqual(info.cmd.forwardmove, 0, label + "not the last move");
        assertEqual(info.cmd.buttons, 0, label + "no held jump");
        // the corpse's yaw, not the leaver's last view angles
        assertEqual(info.cmd.angles[0], 0, label + "pitch 0");
        assertEqual(Math.round(info.cmd.angles[1]), 90, label + "yaw");
        assertEqual(info.cmd.angles[2], 0, label + "roll 0");

        body.free = true; // the progs removed it
        assertEqual(write().cursize, 0, label + "a freed edict");
        body.free = false;

        body.v.modelindex = 0; // nothing to draw: not sent
        assertEqual(write().cursize, 0, label + "a slot without a model");
        body.v.modelindex = 1;
      }
    })
  );
});

Deno.test("SV_WritePlayersToClient sends a held player as a live, silent client, not as a dead one", () => {
  withSavedServer(() =>
    withStrings(() => {
      const edicts = prAllocEdicts(5, 105);
      sv.modelPrecache = ["", "progs/player.mdl"];
      sv.time = 1;
      svs.maxclients = 2;
      const clientOf = (i, fields) => ({
        ...snapshotFields(),
        csqc: {},
        pmove: {},
        teleport: {},
        active: false,
        spawned: false,
        edict: edicts[i],
        localtime: 0,
        hold: {},
        move: {
          age: 0,
          last: {
            forwardmove: 400,
            sidemove: 0,
            upmove: 0,
            angles: [9, 8, 7],
          },
        },
        ...fields,
      });
      const body = edicts[2];
      body.v.modelindex = 1;
      body.v.model = 0;
      body.v.health = 100;
      body.v.origin[0] = 100;
      body.numLeafs = 1;
      body.leafnums[0] = 0;
      const write = () => {
        const msg = makeMsg(1024);
        svWritePlayersToClient(
          svs.clients[0],
          edicts[3],
          new Uint8Array([1]),
          msg,
        );
        return msg;
      };

      // its connection is gone; its player is still in the level
      svs.clients = [
        clientOf(1, {}),
        clientOf(2, { spawned: true, hold: { held: true, inLevel: true } }),
      ];
      let info = readPlayerinfo(write());
      assertEqual(info.slot, 1, "sent");
      assertEqual(
        info.flags & PF_DEAD,
        0,
        "alive: prediction collides with it",
      );
      assertEqual(info.cmd.forwardmove, 0, "no stale command");

      body.v.health = 0; // killed while away
      info = readPlayerinfo(write());
      assert((info.flags & PF_DEAD) !== 0, "dead once it is");

      // held between its spawn and its begin: its body is solid too
      body.v.health = 100;
      svs.clients[1] = clientOf(2, {
        hold: { held: true, inLevel: true },
        spawned: false,
      });
      info = readPlayerinfo(write());
      assertEqual(info.flags & PF_DEAD, 0, "alive though not yet begun");

      // held for a level it isn't in yet (signing on): not its body
      body.v.health = 100;
      svs.clients[1] = clientOf(2, { hold: { held: true, inLevel: false } });
      info = readPlayerinfo(write());
      assert((info.flags & PF_DEAD) !== 0, "a body left from before");
    })
  );
});

Deno.test("SV_WritePlayersToClient sends no command from a client that left, once its slot is reused", () => {
  withSavedServer(() =>
    withStrings(() => {
      const edicts = prAllocEdicts(5, 105);
      sv.modelPrecache = ["", "progs/player.mdl"];
      sv.time = 1;
      svs.maxclients = 2;
      const body = edicts[2];
      body.v.modelindex = 1;
      body.v.model = 0;
      body.v.health = 100;
      body.numLeafs = 1;
      body.leafnums[0] = 0;

      // the slot's first client moved, then left
      const slot = Object.assign(new Client(), {
        active: true,
        spawned: true,
        edict: body,
      });
      slot.move.last.angles.set([9, 8, 7]);
      slot.move.last.forwardmove = 400;
      slot.move.last.buttons = 3;
      slot.move.last.impulse = 5;

      // svConnectClient clears the slot the way signon.ts does, and the new
      // client has not sent a move yet
      Object.assign(slot, new Client());
      slot.active = true;
      slot.spawned = true;
      slot.edict = body;
      assertEqual(slot.move.last.angles.join(), "0,0,0", "angles cleared");
      assertEqual(slot.move.last.buttons, 0, "buttons cleared");
      assertEqual(slot.move.last.impulse, 0, "impulse cleared");

      svs.clients = [
        Object.assign(new Client(), { edict: edicts[1] }),
        slot,
      ];
      const msg = makeMsg(1024);
      svWritePlayersToClient(
        svs.clients[0],
        edicts[3],
        new Uint8Array([1]),
        msg,
      );
      const info = readPlayerinfo(msg);
      assertEqual(info.slot, 1, "sent");
      assertEqual(info.cmd.forwardmove, 0, "no stale movement");
      assertEqual(info.cmd.buttons, 0, "no stale buttons");
      assertEqual(info.cmd.angles.join(), "0,0,0", "no stale angles");
    })
  );
});

Deno.test("SV_WritePlayersToClient sends a player's origin as floats, not rounded to an eighth", () => {
  withSavedServer(() =>
    withStrings(() => {
      const edicts = prAllocEdicts(5, 105);
      sv.modelPrecache = ["", "progs/player.mdl"];
      sv.time = 1;
      svs.maxclients = 2;
      svs.clients = [
        {
          move: {},
          ...snapshotFields(),
          csqc: {},
          pmove: {},
          teleport: {},
          active: false,
          spawned: false,
          edict: edicts[1],
          localtime: 0,
          hold: {},
        },
        {
          ...snapshotFields(),
          csqc: {},
          pmove: {},
          teleport: {},
          active: true,
          spawned: true,
          edict: edicts[2],
          localtime: 0,
          hold: {},
          move: {
            age: 0,
            last: {
              forwardmove: 0,
              sidemove: 0,
              upmove: 0,
              angles: [0, 0, 0],
            },
          },
        },
      ];
      const body = edicts[2];
      body.v.modelindex = 1;
      body.v.model = 0;
      body.v.health = 100;
      // not on a multiple of 1/8, nor a whole velocity
      body.v.origin[0] = 100.0625;
      body.v.origin[1] = -50.3;
      body.v.origin[2] = 24.01;
      body.v.velocity[0] = 319.6;
      body.v.velocity[2] = -12.25;
      body.numLeafs = 1;
      body.leafnums[0] = 0;
      const msg = makeMsg(1024);
      svWritePlayersToClient(
        svs.clients[0],
        edicts[3],
        new Uint8Array([1]),
        msg,
      );
      const info = readPlayerinfo(msg);
      assertEqual(
        info.origin.join(),
        [100.0625, -50.3, 24.01].map(Math.fround).join(),
        "the origin, to the float",
      );
      assertEqual(
        info.velocity.join(),
        "319,0,-12",
        "the velocity, in whole units",
      );
      assert(
        (info.flags & (PF_VELOCITY1 | PF_VELOCITY3)) ===
          (PF_VELOCITY1 | PF_VELOCITY3),
        "only the axes that move are sent",
      );
    })
  );
});

Deno.test("SV_WriteEntitiesToClient sends an entity in MAX_ENT_LEAFS leafs even if none is visible", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(8, 105);
    serverState.sv = { maxEdicts: 8, numEdicts: 8, edicts };
    sv.numEdicts = 8;
    sv.modelPrecache = ["", "maps/x.bsp", "progs/a.mdl"];
    svs.maxclients = 1;

    const client = new Client();
    const pvs = new Uint8Array([1]); // only leaf 0 visible
    for (const e of [2, 3]) {
      edicts[e].v.modelindex = 2;
      edicts[e].v.model = 0;
    }

    return withStrings(() => {
      for (const [e, count] of [[2, MAX_ENT_LEAFS], [3, MAX_ENT_LEAFS - 1]]) {
        edicts[e].numLeafs = count;
        for (let i = 0; i < count; i++) {
          edicts[e].leafnums[i] = 8 + i; // none of them visible
        }
      }

      svWriteEntitiesToClient(client, edicts[1], pvs, makeMsg(1024));
      const pack = client.frames[0].entities;
      assert(
        pack.numEntities === 1,
        `expected 1 entity, got ${pack.numEntities}`,
      );
      assert(
        pack.number[0] === 2,
        `sent entity ${pack.number[0]}, expected the 16-leaf one`,
      );
    });
  });
});

Deno.test("SV_WritePlayersToClient sends a player in MAX_ENT_LEAFS leafs even if none is visible", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(4, 105);
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 2;
    svs.clients = [];
    for (let i = 0; i < 2; i++) {
      edicts[i + 1].v.modelindex = 1;
      svs.clients.push({
        ...snapshotFields(),
        csqc: {},
        pmove: {},
        teleport: {},
        active: true,
        spawned: true,
        edict: edicts[i + 1],
        localtime: 0,
        hold: {},
        move: {
          last: { forwardmove: 0, sidemove: 0, upmove: 0, angles: [0, 0, 0] },
        },
      });
    }

    const pvs = new Uint8Array([1]); // only leaf 0 visible
    const other = edicts[2];

    for (
      const [count, expectSent] of [[MAX_ENT_LEAFS, true], [
        MAX_ENT_LEAFS - 1,
        false,
      ]]
    ) {
      other.numLeafs = count;
      for (let i = 0; i < count; i++) {
        other.leafnums[i] = 8 + i;
      }

      // the viewer is skipped by the PVS test, so only `other` can be sent
      const msg = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, msg);
      const before = msg.cursize;

      svs.clients[1].active = false;
      const alone = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, alone);
      svs.clients[1].active = true;

      assert(
        (before > alone.cursize) === expectSent,
        `${count} leafs: sent ${before} bytes, ${alone.cursize} without the other player`,
      );
    }
  });
});

Deno.test("nodrawtoclient and its kin keep an entity or player from a client", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(10, 125);
    serverState.sv = { maxEdicts: 10, numEdicts: 10, edicts };
    sv.numEdicts = 10;
    sv.modelPrecache = ["", "progs/player.mdl", "progs/a.mdl"];
    svs.maxclients = 2;
    const clientOf = (i) => ({
      ...snapshotFields(),
      csqc: {},
      pmove: {},
      teleport: {},
      active: true,
      spawned: true,
      edict: edicts[i],
      localtime: 0,
      hold: {},
      move: {
        last: { forwardmove: 0, sidemove: 0, upmove: 0, angles: [0, 0, 0] },
      },
    });
    svs.clients = [clientOf(1), clientOf(2)];
    const viewer = prEdictToProg(edicts[1]);
    const other = prEdictToProg(edicts[2]);

    const fields = [
      "nodrawtoclient",
      "drawonlytoclient",
      "viewmodelforclient",
      "exteriormodeltoclient",
    ];
    const saved = { ...prExtfields };
    fields.forEach((name, i) => prExtfields[name] = 105 + i);
    prExtfields.customizeentityforclient = -1;

    // entity number: field set on it, its value, and whether the viewer gets it
    const cases = [
      [3, "nodrawtoclient", viewer, false],
      [4, "nodrawtoclient", other, true],
      [5, "drawonlytoclient", viewer, true],
      [6, "drawonlytoclient", other, false],
      [7, "viewmodelforclient", other, false],
      [8, "exteriormodeltoclient", viewer, false],
      [9, "exteriormodeltoclient", other, true],
    ];
    try {
      for (const [e, name, value] of cases) {
        edicts[e].v.modelindex = 2;
        edicts[e]._fieldAccessor.setInt32(prExtfields[name], value);
      }
      for (let e = 1; e < 10; e++) {
        edicts[e].numLeafs = 1;
        edicts[e].leafnums[0] = 0;
      }
      const pvs = new Uint8Array([1]);

      withStrings(() => {
        const client = new Client();
        svWriteEntitiesToClient(client, edicts[1], pvs, makeMsg(1024));
        const pack = client.frames[0].entities;
        const sent = [];
        for (let i = 0; i < pack.numEntities; i++) {
          sent.push(pack.number[i]);
        }
        assert(
          sent.join() === cases.filter((c) => c[3]).map((c) => c[0]).join(),
          "sent " + sent.join(),
        );
      });

      const both = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, both);
      edicts[2]._fieldAccessor.setInt32(prExtfields.nodrawtoclient, viewer);
      const hidden = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, hidden);
      assert(hidden.cursize < both.cursize, "the other player is hidden");

      edicts[1]._fieldAccessor.setInt32(prExtfields.nodrawtoclient, viewer);
      const own = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, own);
      assert(own.cursize === hidden.cursize, "a player still gets themself");
    } finally {
      Object.assign(prExtfields, saved);
    }
  });
});

Deno.test("SV_WritePlayersToClient keeps room for the player's own entry when the datagram is nearly full", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(8, 105);
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 3;
    svs.clients = [];
    for (let i = 0; i < 3; i++) {
      edicts[i + 1].v.modelindex = 1;
      svs.clients.push({
        ...snapshotFields(),
        csqc: {},
        pmove: {},
        teleport: {},
        active: true,
        spawned: true,
        edict: edicts[i + 1],
        localtime: 0,
        hold: {},
        move: {
          last: { forwardmove: 0, sidemove: 0, upmove: 0, angles: [0, 0, 0] },
        },
      });
    }
    const pvs = new Uint8Array(64).fill(255);
    for (const e of edicts) {
      e.numLeafs = 1;
      e.leafnums[0] = 0;
    }

    // how many bytes one player's entry takes here
    const probe = makeMsg(1024);
    svWritePlayersToClient(svs.clients[2], edicts[3], pvs, probe);
    const entry = probe.cursize / 3;

    // room for one entry past the least the writer asks, which two entries
    // of the other players would use up in slot order
    const msg = makeMsg(1024);
    msg.maxsize = MAX_PLAYERINFO_BYTES + MIN_PACKETENTITIES_BYTES +
      Math.ceil(entry);
    svWritePlayersToClient(svs.clients[2], edicts[3], pvs, msg);
    assert(msg.cursize > 0, "an entry was written");
    assertEqual(msg.data[0], svc_playerinfo, "a playerinfo came first");
    assertEqual(msg.data[1], 2, "the player's own entry, in the last slot");

    // the slots left out change from one snapshot to the next
    const mask = (1 << 2) | (1 << 0) | (1 << 1);
    const sent = [];
    for (let seq = 0; seq < 3; seq++) {
      const self = svs.clients[2];
      self.outgoingSequence = seq;
      const m = makeMsg(1024);
      m.maxsize = msg.maxsize;
      svWritePlayersToClient(self, edicts[3], pvs, m);
      const present = self.frames[seq & PE_UPDATE_MASK].players.present;
      assertEqual(present & 4, 4, "the own entry is always sent, seq " + seq);
      sent.push(present & mask);
    }
    assert(
      new Set(sent).size > 1,
      "the same slot is not always the one left out: " + sent,
    );
  });
});
