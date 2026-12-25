// Entity scale (QuakeSpasm's U_SCALE and B_SCALE): the ENTSCALE_* encoding,
// field defaults, and PROTOCOL_ICARO's fields that carry it and the think
// moment, particle effects and pusher stop (PE_SCALE and the rest, PF_EXTEND,
// B_SCALE in protocol.ts), written by the server and read
// back by the real client parser. The 666/999 U_SCALE and B_SCALE reads are in
// protocol_icaro_test.ts.

import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { newServer, serverState } from "../support/server_state.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { msgState } from "../../src/net/msg_read.ts";
import type { SizeBufLike } from "../../src/net/framing.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import type { PacketEntities } from "../../src/net/protocol/packet_entities.ts";

// Bootstrap the client renderer graph in its established safe import order.
await import("../../src/render/world_surfaces.ts");

const sizebuf = await import("../../src/net/sizebuf.ts");
const msgIo = await import("../../src/net/msg_write.ts");
const net_framing = await import("../../src/net/framing.ts");
const { MAX_MSGLEN, EntityState } = await import(
  "../../src/games/quake/constants.ts"
);
const {
  entScaleDecode,
  ENTSCALE_DEFAULT,
  entScaleEncode,
  PROTOCOL_ICARO,
  svc_packetentities,
  svc_serversequence,
  svc_time,
  svc_version,
} = await import("../../src/games/shared/protocol.ts");
const client = await import("../../src/client/session.ts");
const { cl, cls, clStaticEntities } = client;
const { SIGNONS } = await import(
  "../../src/host/client_port.ts"
);
const engine_defs = await import("../../src/sim/entity_types.ts");
const { clParseServerMessage, clSetProtocol } = await import(
  "../../src/client/net/parse/message.ts"
);
const { clGetEntityFrame } = await import(
  "../../src/client/predict/prediction.ts"
);
const { colormodEncode } = await import("../../src/sim/limits.ts");
const { clEntityScale, clPlayerColormodOf } = await import(
  "../../src/client/net/parse/entity_ext.ts"
);
const { clResetPrediction } = await import(
  "../../src/client/predict/prediction.ts"
);
const { edClearEdict, edFree, prExtfields } = await import(
  "../../src/vm/edict.ts"
);
const { prAllocEdicts } = await import("../../src/vm/progs_init.ts");
const { prSetStringsData } = await import("../../src/vm/progs_strings.ts");
const { Client, sv, svs } = await import("../../src/server/state.ts");
const { svSnapshotBaseAge } = await import("../../src/server/entity_delta.ts");
const {
  svEntColormod,
  svEntScale,
  svWriteEntitiesToClient,
  svWritePlayersToClient,
} = await import("../../src/server/entity_send.ts");
const { svNotePusherThink } = await import("../../src/server/pusher_stop.ts");
const { pfMakestatic } = await import(
  "../../src/server/builtins/server_builtins.ts"
);
const { OFS_PARM0 } = await import("../../src/vm/opcodes.ts");
const { clPusherStopTime, clEntityLerpFinish } = await import(
  "../../src/client/net/parse/entity_ext.ts"
);
const { clEntityEmitEffect, clEntityTrailEffect } = await import(
  "../../src/client/slots.ts"
);

/** Puts a message's bytes in the buffer */
type Write = (msg: SizeBufLike) => void;

/** Has the client read what `write` puts in a message */
type Feed = (write: Write) => void;

function makeMsg(size: number) {
  const msg = new sizebuf.SizeBuf();
  sizebuf.szAlloc(msg, size);
  return msg;
}

function copyInto(dst: SizeBufLike, src: SizeBufLike) {
  sizebuf.szWrite(dst, src.data.subarray(0, src.cursize), src.cursize);
}

// An edict field offset for "scale" inside prAllocEdicts(n, 105)
const SCALE_OFS = 100;

function withScaleField<T>(ofs: number, fn: () => T): T {
  const saved = prExtfields.scale;
  try {
    prExtfields.scale = ofs;
    return fn();
  } finally {
    prExtfields.scale = saved;
  }
}

// .traileffectnum and .emiteffectnum, after "scale"
function withEffectFields<T>(fn: () => T): T {
  const saved = [prExtfields.traileffectnum, prExtfields.emiteffectnum];
  try {
    prExtfields.traileffectnum = SCALE_OFS + 1;
    prExtfields.emiteffectnum = SCALE_OFS + 2;
    return fn();
  } finally {
    [prExtfields.traileffectnum, prExtfields.emiteffectnum] = saved;
  }
}

function setEffects(ed: Edict, trail: number, emit: number) {
  ed._fieldAccessor.setFloat(SCALE_OFS + 1, trail);
  ed._fieldAccessor.setFloat(SCALE_OFS + 2, emit);
}

// Runs fn with the client set up for PROTOCOL_ICARO, and its state
// restored after. fn calls feed(write) for each message the client reads
// (svc_version, then whatever `write` puts in), so a sequence of datagrams
// reaches one client, which keeps the frames the deltas are from.
function withClient(fn: (feed: Feed) => void) {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    protocol: cl.protocol,
    signon: cls.signon,
    numStatics: cl.numStatics,
  };
  const feed: Feed = (write) => {
    msgState.netMessage = net_framing.netMessage;
    sizebuf.szClear(net_framing.netMessage);
    msgIo.msgWriteByte(net_framing.netMessage, svc_version);
    msgIo.msgWriteLong(net_framing.netMessage, PROTOCOL_ICARO);
    write(net_framing.netMessage);
    clParseServerMessage();
    assertEqual(
      msgState.msgReadCount,
      net_framing.netMessage.cursize,
      "client read the whole message",
    );
  };
  try {
    net_framing.netMessage.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
    net_framing.netMessage.maxsize = net_framing.NET_MAXMESSAGE;
    clSetProtocol(PROTOCOL_ICARO, 0);
    clResetPrediction();
    fn(feed);
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
    clSetProtocol(PROTOCOL_ICARO, 0);
    cl.protocol = saved.protocol;
    cls.signon = saved.signon;
    cl.numStatics = saved.numStatics;
    clResetPrediction();
  }
}

// One message, checked after it
function clientParse(write: Write, check: () => void) {
  withClient((feed) => {
    feed(write);
    check();
  });
}

// An empty full svc_packetentities for sequence `seq`
function writeEmptyPacket(m: SizeBufLike, seq: number) {
  msgIo.msgWriteByte(m, svc_serversequence);
  msgIo.msgWriteLong(m, seq);
  msgIo.msgWriteByte(m, 0); // no base
  msgIo.msgWriteByte(m, svc_packetentities);
  msgIo.msgWriteShort(m, 0);
}

Deno.test("entScaleEncode matches QuakeSpasm's macro, 0 meaning 1", () => {
  const cases = [
    [0, 16],
    [1, 16],
    [2, 32],
    [0.5, 8],
    [1.5, 24],
    [15.9375, 255],
    // C stores (a)*16 in an unsigned char with no clamp; x86 keeps the
    // low 8 bits
    [16, 0],
    [20, 64],
    [-1, 240],
  ];
  for (const [value, byte] of cases) {
    assertEqual(entScaleEncode(value), byte, `entScaleEncode(${value})`);
  }
  assertEqual(entScaleDecode(ENTSCALE_DEFAULT), 1, "default decodes to 1");
  assertEqual(entScaleDecode(8), 0.5, "8 decodes to 0.5");
  assertEqual(entScaleDecode(255), 15.9375, "largest scale");
});

Deno.test("entities and entity states default to ENTSCALE_DEFAULT", () => {
  assertEqual(
    new engine_defs.Entity().scale,
    ENTSCALE_DEFAULT,
    "client entity",
  );
  assertEqual(
    new engine_defs.Entity().scale,
    ENTSCALE_DEFAULT,
    "render entity",
  );
  const s = new EntityState();
  assertEqual(s.scale, ENTSCALE_DEFAULT, "entity state");
  s.scale = 40;
  const t = new EntityState();
  t.copyFrom(s);
  assertEqual(t.scale, 40, "copyFrom copies scale");
});

Deno.test("SV_EntScale reads the scale field only when the progs has one", () => {
  const ed = prAllocEdicts(2, 105)[1];
  ed._fieldAccessor.setFloat(SCALE_OFS, 2);
  withScaleField(-1, () => {
    assertEqual(svEntScale(ed), ENTSCALE_DEFAULT, "no scale field");
  });
  withScaleField(SCALE_OFS, () => {
    assertEqual(svEntScale(ed), 32, "scale 2");
    ed._fieldAccessor.setFloat(SCALE_OFS, 0);
    assertEqual(svEntScale(ed), ENTSCALE_DEFAULT, "scale 0 means 1");
  });
});

// Save and restore the server state SV_Write*ToClient reads
function withServer(fn: () => void) {
  const saved = Object.assign({}, sv);
  const oldProgsSV = serverState.sv;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldStrings = qcvm.prStringsData;
  try {
    // offset 0 is a one-letter string, so v.model = 0 names a model
    prSetStringsData(new Uint8Array([0x61, 0]));
    fn();
  } finally {
    Object.assign(sv, saved);
    serverState.sv = oldProgsSV;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    prSetStringsData(oldStrings);
  }
}

// The progs fields the entity values are read from: scale, and the two effects
function withFields<T>(fn: () => T): T {
  return withEffectFields(() => withScaleField(SCALE_OFS, fn));
}

// A server with a player (edict 1, entity 1) and edicts 2 to 7 with
// the given scale field values, all visible, and a client of it: `send(seq)`
// writes a datagram of sequence seq as a delta from the sequence the client
// has acknowledged (`client.deltaSequence`, -1 for a full update)
function makeWorld(
  scales: number[],
  playerScale: number,
  setup?: (edicts: Edict[]) => void,
) {
  const edicts = prAllocEdicts(8, 105);
  serverState.sv = newServer({ maxEdicts: 8, numEdicts: 8, edicts });
  sv.numEdicts = 8;
  sv.time = 1;
  sv.modelPrecache = ["", "maps/x.bsp", "progs/a.mdl", "progs/player.mdl"];
  svs.maxclients = 1;
  const c = new Client();
  c.active = true;
  c.spawned = true;
  c.edict = edicts[1];
  svs.clients = [c];
  edicts[1].v.modelindex = 3;
  edicts[1].v.health = 100;
  // the standard box, which PF_SIZE leaves out
  edicts[1].v.mins.set([-16, -16, -24]);
  edicts[1].v.maxs.set([16, 16, 32]);
  edicts[1]._fieldAccessor.setFloat(SCALE_OFS, playerScale);
  for (let i = 0; i < scales.length; i++) {
    const ed = edicts[2 + i];
    ed.v.modelindex = 2;
    ed.v.model = 0;
    ed.numLeafs = 1;
    ed.leafnums[0] = 0;
    ed._fieldAccessor.setFloat(SCALE_OFS, scales[i]);
  }
  setup?.(edicts);
  const pvs = new Uint8Array([1]);
  const send = (seq: number) => {
    c.outgoingSequence = seq;
    const msg = makeMsg(MAX_MSGLEN);
    const age = svSnapshotBaseAge(c);
    svWritePlayersToClient(c, edicts[1], pvs, msg);
    const players = msg.cursize;
    svWriteEntitiesToClient(c, edicts[1], pvs, msg);
    return Object.assign(msg, { age, players });
  };
  return { edicts, client: c, send };
}

// What the client reads as a datagram of sequence `seq` made of `msg`
const datagram = (
  seq: number,
  msg: SizeBufLike & { age: number },
): Write =>
(m) => {
  cls.signon = SIGNONS;
  cl.maxclients = 1;
  // the datagram's time, as svc_time gives it
  msgIo.msgWriteByte(m, svc_time);
  msgIo.msgWriteFloat(m, sv.time);
  msgIo.msgWriteByte(m, svc_serversequence);
  msgIo.msgWriteLong(m, seq);
  msgIo.msgWriteByte(m, msg.age);
  copyInto(m, msg);
};

Deno.test("scale, think moment and effects reach the client with an entity and a player", () => {
  withServer(() => {
    const msg = withFields(() =>
      makeWorld([2, 0, 0.5], 1.5, (edicts) => {
        setEffects(edicts[1], 6, 7);
        setEffects(edicts[2], 3, 4);
        setEffects(edicts[4], 5, 0);
        // a 0.2 s think the client can't assume, and a 0.1 s one
        edicts[2].v.nextthink = 1.2;
        edicts[2].sendinterval = true;
        edicts[3].v.nextthink = 1.1;
        edicts[3].sendinterval = false;
        edicts[1].v.nextthink = 1.25;
        edicts[1].sendinterval = true;
      }).send(5)
    );
    clientParse(datagram(5, msg), () => {
      const effects = () =>
        [1, 2, 3, 4].map((e) =>
          `${clEntityTrailEffect(e)}/${clEntityEmitEffect(e)}`
        ).join(" ");
      assertEqual(effects(), "6/7 3/4 0/0 5/0", "trail and emit by entity");
      assertEqual(clEntityScale(1), 24, "player scale 1.5");
      assertEqual(clEntityScale(2), 32, "scale 2");
      assertEqual(clEntityScale(3), ENTSCALE_DEFAULT, "scale 0 means 1");
      assertEqual(clEntityScale(4), 8, "scale 0.5");
      // a moment within a millisecond of the think
      const near = (e: number, time: number) => {
        const got = clEntityLerpFinish(e);
        if (Math.abs(got - time) > 0.0011) {
          throw new Error(`entity ${e} finishes at ${got}, not ${time}`);
        }
      };
      near(2, 1.2);
      near(1, 1.25);
      assertEqual(clEntityLerpFinish(3), 0, "a 0.1 s think is not sent");
      assertEqual(clEntityLerpFinish(4), 0, "nor one with no think");
    });

    // a datagram that has none of them: every entity is back to the default
    clientParse((m) => {
      cls.signon = SIGNONS;
      writeEmptyPacket(m, 6);
    }, () => {
      for (let e = 2; e <= 4; e++) {
        assertEqual(clEntityScale(e), ENTSCALE_DEFAULT, `entity ${e} reset`);
        assertEqual(clEntityTrailEffect(e), 0, `entity ${e} trail`);
        assertEqual(clEntityEmitEffect(e), 0, `entity ${e} emit`);
        assertEqual(clEntityLerpFinish(e), 0, `entity ${e} think`);
      }
    });
  });
});

// .colormod: three floats at COLORMOD_OFS, below "scale"
const COLORMOD_OFS = 90;

function withColormodField<T>(ofs: number, fn: () => T): T {
  const saved = prExtfields.colormod;
  try {
    prExtfields.colormod = ofs;
    return fn();
  } finally {
    prExtfields.colormod = saved;
  }
}

function setColormod(ed: Edict, r: number, g: number, b: number) {
  for (const [k, v] of [r, g, b].entries()) {
    ed._fieldAccessor.setFloat(COLORMOD_OFS + k, v);
  }
}

Deno.test("colormod reaches the client with an entity, a player and a static, and costs nothing untinted", () => {
  withServer(() =>
    withColormodField(COLORMOD_OFS, () => {
      const untinted = makeWorld([0, 0, 0], 0).send(5).cursize;
      const world = makeWorld([0, 0, 0], 0, (edicts) => {
        setColormod(edicts[1], 2, 1, 0.5);
        setColormod(edicts[2], 1, 0.5, 0);
        setColormod(edicts[3], 1, 1, 1); // neutral
      });
      const msg = world.send(5);
      // the player: the two extension bytes of its flags and three bytes; one
      // entity: three bytes; 1 1 1 and 0 0 0 carry none
      assertEqual(msg.cursize - untinted, 5 + 3, "three bytes a tinted entity");
      withClient((feed) => {
        feed(datagram(5, msg));
        const packet = clGetEntityFrame(5).packetEntities;
        const got = new Map<number, number>();
        for (let i = 0; i < packet.numEntities; i++) {
          got.set(packet.number[i], packet.colormod[i]);
        }
        assertEqual(got.get(2), colormodEncode(1, 0.5, 0), "entity 2");
        assertEqual(got.get(3), 0, "1 1 1 is no tint");
        assertEqual(got.get(4), 0, "0 0 0 is no tint");
        assertEqual(
          clPlayerColormodOf(1),
          colormodEncode(2, 1, 0.5),
          "the player's",
        );
        // acknowledged, and nothing changed: nothing is sent again
        world.client.deltaSequence = 5;
        const same = world.send(6);
        assertEqual(same.cursize - same.players, 2 + 2, "nothing resent");
        // tinted back to nothing: the client is told
        setColormod(world.edicts[2], 0, 0, 0);
        setColormod(world.edicts[1], 0, 0, 0);
        feed(datagram(6, same));
        feed(datagram(7, world.send(7)));
        const back = clGetEntityFrame(7).packetEntities;
        const colormods: number[] = [];
        for (let i = 0; i < back.numEntities; i++) {
          colormods.push(back.colormod[i]);
        }
        assertEqual(colormods.every((c) => c === 0), true, "untinted again");
        assertEqual(clPlayerColormodOf(1), 0, "the player too");
      });
    })
  );
});

// .tag_entity (an entity) and .tag_index (a float), past colormod's
const TAG_ENTITY_OFS = 96;
const TAG_INDEX_OFS = 97;

function withTagFields<T>(entity: number, index: number, fn: () => T): T {
  const saved = [prExtfields.tag_entity, prExtfields.tag_index];
  try {
    prExtfields.tag_entity = entity;
    prExtfields.tag_index = index;
    return fn();
  } finally {
    [prExtfields.tag_entity, prExtfields.tag_index] = saved;
  }
}

function attach(child: Edict, parent: number, index = 0) {
  child._fieldAccessor.setInt32(TAG_ENTITY_OFS, parent);
  child._fieldAccessor.setFloat(TAG_INDEX_OFS, index);
}

const numbersIn = (packet: PacketEntities) => {
  const out = new Map<number, number>();
  for (let i = 0; i < packet.numEntities; i++) out.set(packet.number[i], i);
  return out;
};

Deno.test("an attachment reaches the client, is sent once, and the entity is in the PVS of its parent", () => {
  withServer(() =>
    withTagFields(TAG_ENTITY_OFS, TAG_INDEX_OFS, () => {
      const world = makeWorld([0, 0, 0], 0, (edicts) => {
        // entity 3 is far from where the client sees: its parent, 2, is not
        edicts[3].leafnums[0] = 9;
        // a loop: 4 and 5 hold each other, and 4 is also in view
        edicts[5].leafnums[0] = 9;
      });
      assertEqual(
        numbersIn(
          (world.send(5),
            clGetEntityFrame(5),
            world.client.frames[5 & 31].entities),
        ).has(3),
        false,
        "out of the PVS and attached to nothing",
      );
      attach(world.edicts[3], 2, 4);
      attach(world.edicts[4], 5);
      attach(world.edicts[5], 4);
      const msg = world.send(6);
      const sent = numbersIn(world.client.frames[6 & 31].entities);
      assertEqual(sent.has(3), true, "in its parent's PVS");
      // 4 and 5 hold each other: the climb ends after ten steps, in one of them
      assertEqual(sent.has(4), true, "a loop doesn't hang the server");
      withClient((feed) => {
        feed(datagram(6, msg));
        const packet = clGetEntityFrame(6).packetEntities;
        const at = numbersIn(packet);
        const child = at.get(3), parent = at.get(2);
        assertExists(child);
        assertExists(parent);
        assertEqual(packet.tagEntity[child], 2);
        assertEqual(packet.tagIndex[child], 4);
        assertEqual(packet.tagEntity[parent], 0);
        world.client.deltaSequence = 6;
        const same = world.send(7);
        assertEqual(same.cursize - same.players, 2 + 2, "nothing resent");
        // detached: the client is told
        attach(world.edicts[3], 0, 0);
        feed(datagram(7, same));
        feed(datagram(8, world.send(8)));
        const back = clGetEntityFrame(8).packetEntities;
        assertEqual(numbersIn(back).has(3), false, "detached: out of the PVS");
      });
    })
  );
});

Deno.test("a progs without tag_entity sends no attachment", () => {
  withServer(() =>
    withTagFields(-1, -1, () => {
      const world = makeWorld([0, 0, 0], 0);
      const before = world.send(5).cursize;
      attach(world.edicts[2], 3, 1);
      assertEqual(world.send(5).cursize, before);
    })
  );
});

Deno.test("a progs without colormod sends no tint", () => {
  withServer(() => {
    withColormodField(-1, () => {
      const ed = prAllocEdicts(2, 105)[1];
      setColormod(ed, 2, 2, 2);
      assertEqual(svEntColormod(ed), 0);
    });
  });
});

Deno.test("a static carries its colormod", () => {
  withServer(() => {
    const signon = makeMsg(1024);
    const edicts = prAllocEdicts(5, 105);
    serverState.sv = newServer({
      maxEdicts: 5,
      numEdicts: 5,
      edicts,
      signon,
    });
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    const globals = qcvm.prGlobalsInt;
    qcvm.prGlobalsInt = new Int32Array(64);
    withColormodField(COLORMOD_OFS, () => {
      edicts[1].v.modelindex = 2;
      setColormod(edicts[1], 0.5, 1, 2);
      qcvm.prGlobalsInt[OFS_PARM0] = 1;
      pfMakestatic();
    });
    qcvm.prGlobalsInt = globals;
    clientParse((m) => copyInto(m, signon), () => {
      const ent = clStaticEntities[cl.numStatics - 1];
      assertEqual(ent.colormod, colormodEncode(0.5, 1, 2), "the static's tint");
    });
  });
});

Deno.test("a progs without scale sends no scale", () => {
  withServer(() => {
    const noScale = withScaleField(
      -1,
      () => makeWorld([2, 0, 0.5], 1.5).send(5),
    );
    const scale = withScaleField(
      SCALE_OFS,
      () => makeWorld([2, 0, 0.5], 1.5).send(5),
    );
    assert(scale.cursize > noScale.cursize, "only a progs with the field pays");
    clientParse(datagram(5, noScale), () => {
      for (let e = 1; e <= 4; e++) {
        assertEqual(clEntityScale(e), ENTSCALE_DEFAULT, `entity ${e}`);
      }
    });
  });
});

Deno.test("an unchanged value is not sent again, and a lost snapshot loses nothing", () => {
  withServer(() => {
    withScaleField(SCALE_OFS, () => {
      const world = makeWorld([2, 0, 0.5], 0);
      const edicts = world.edicts;
      withClient((feed) => {
        const parse = (seq: number, msg: ReturnType<typeof world.send>) =>
          feed(datagram(seq, msg));
        parse(5, world.send(5));
        assertEqual(clEntityScale(2), 32, "full update");
        assertEqual(clEntityScale(4), 8, "full update");

        // acknowledged: the same values cost nothing, only the header and the
        // end of the list
        world.client.deltaSequence = 5;
        const same = world.send(6);
        assertEqual(same.cursize - same.players, 2 + 2, "nothing resent");
        parse(6, same);
        assertEqual(clEntityScale(2), 32, "still 2");

        // 7 is lost, and 8 is a delta from 5 still, with the change 7 had
        edicts[2]._fieldAccessor.setFloat(SCALE_OFS, 3);
        world.send(7);
        edicts[4]._fieldAccessor.setFloat(SCALE_OFS, 0.25);
        parse(8, world.send(8));
        assertEqual(clEntityScale(2), 48, "the change, from an old base");
        assertEqual(clEntityScale(4), 4, "another");
        assertEqual(clEntityScale(3), ENTSCALE_DEFAULT, "a third, untouched");

        // back to what the base (5) had: not sent, the client reads it from
        // the base
        edicts[2]._fieldAccessor.setFloat(SCALE_OFS, 2);
        parse(9, world.send(9));
        assertEqual(clEntityScale(2), 32, "back to the base's value");
        assertEqual(clEntityScale(4), 4, "kept");
      });
    });
  });
});

Deno.test("a pusher's stop is sent once while it holds, again when it moves, and starts over with a reused edict", () => {
  withServer(() => {
    const MOVETYPE_PUSH = 7;
    const dt = 1 / 72; // not a whole number of milliseconds
    const world = makeWorld([0, 0, 0, 0], 0, (edicts) => {
      // a lift 250 ms from the top
      edicts[2].v.movetype = MOVETYPE_PUSH;
      edicts[2].v.velocity.set([0, 0, 100]);
      edicts[2].v.ltime = 5;
      edicts[2].v.nextthink = 5.25;
    });
    const lift = world.edicts[2];
    const stopLeft = () => {
      const stop = clPusherStopTime(2);
      return stop === Infinity ? "on" : stop < 0 ? "-" : stop;
    };
    // the stop is where the server's sv.time + nextthink - ltime puts it, to
    // the 2 ms its hysteresis keeps and the millisecond of a moment
    const assertStop = (want: number, label: string) => {
      const got = stopLeft();
      if (typeof got !== "number" || Math.abs(got - want) > 0.0031) {
        throw new Error(`${label}: stop ${got}, expected ${want}`);
      }
    };
    withClient((feed) => {
      let seq = 5;
      const send = () => {
        const msg = world.send(seq);
        feed(datagram(seq, msg));
        world.client.deltaSequence = seq;
        seq++;
        return msg.cursize - msg.players;
      };
      sv.time = 1;
      send();
      assertStop(1.25, "a lift 250 ms from the top");

      // frames later, ltime and sv.time both moved: the moment is the same,
      // so nothing is sent
      let sent = 0;
      for (let i = 0; i < 12; i++) {
        sv.time += dt;
        lift.v.ltime = Math.fround(lift.v.ltime + dt);
        sent += send();
      }
      assertEqual(sent, 12 * 4, "header and end of the list only");
      assertStop(1.25, "the same stop, 12 frames on");

      // blocked for a frame: sv.time moves and ltime doesn't, so the stop moves
      sv.time += dt;
      assert(send() > 4, "the new moment is sent");
      assertStop(1.25 + dt, "a blocked lift's stop is a frame later");

      // it stops: still
      lift.v.velocity.set([0, 0, 0]);
      lift.v.nextthink = 0;
      send();
      assertEqual(clPusherStopTime(2) >= 0, true, "known");
      assertEqual(clPusherStopTime(2), cl.mtime[0], "still: stopped now");

      // freed, and the number reused by a brush that was never moved by
      // velocity
      edFree(lift);
      edClearEdict(lift);
      lift.v.movetype = MOVETYPE_PUSH;
      lift.v.modelindex = 2;
      lift.v.model = 0;
      lift.numLeafs = 1;
      lift.leafnums[0] = 0;
      send();
      assertEqual(stopLeft(), "-", "extrapolated: never seen moving");
    });
  });
});

Deno.test("a pusher's stop is right across the wrap of a moment, 65.536 s", () => {
  withServer(() => {
    const world = makeWorld([0, 0, 0, 0], 0, (edicts) => {
      edicts[2].v.movetype = 7; // MOVETYPE_PUSH
      edicts[2].v.velocity.set([0, 0, 100]);
      edicts[2].v.ltime = 5;
      edicts[2].v.nextthink = 5.25;
    });
    sv.time = 65.4; // the moment, 65650 ms, is 114 on the wire
    withClient((feed) => {
      feed(datagram(5, world.send(5)));
      assert(
        Math.abs(clPusherStopTime(2) - 65.65) < 0.0011,
        "the stop is " + clPusherStopTime(2),
      );
    });
  });
});

Deno.test("a think moment at or before the datagram reads 1/255 s after it, and a late one is cut to a second", () => {
  withServer(() => {
    withFields(() => {
      const world = makeWorld([0, 0, 0, 0], 0, (edicts) => {
        for (const e of [2, 3, 4]) edicts[e].sendinterval = true;
        edicts[2].v.nextthink = 0.5; // before the datagram's time, 1
        edicts[3].v.nextthink = 1; // at it
        edicts[4].v.nextthink = 6; // far on
      });
      withClient((feed) => {
        feed(datagram(5, world.send(5)));
        for (const e of [2, 3]) {
          assert(
            Math.abs(clEntityLerpFinish(e) - (cl.mtime[0] + 1 / 255)) < 1e-9,
            `entity ${e}: ${clEntityLerpFinish(e)}`,
          );
        }
        assert(
          Math.abs(clEntityLerpFinish(4) - (cl.mtime[0] + 1)) < 1e-9,
          `entity 4: ${clEntityLerpFinish(4)}`,
        );
      });
    });
  });
});

Deno.test("a pusher that keeps moving through its think is uncapped, and a datagram that overflows keeps the base", () => {
  withServer(() => {
    const MOVETYPE_PUSH = 7;
    const world = makeWorld([0, 0, 0, 0], 0, (edicts) => {
      edicts[3].v.movetype = MOVETYPE_PUSH;
      edicts[3].v.velocity.set([0, 0, 40]);
      edicts[3].v.ltime = 5;
      edicts[3].v.nextthink = 5.05;
      svNotePusherThink(edicts[3], true);
    });
    try {
      withClient((feed) => {
        feed(datagram(5, world.send(5)));
        assertEqual(clPusherStopTime(3), Infinity, "uncapped");

        // it stops, but the datagram has room for the header only: the
        // entity is deferred, and the client keeps what it has
        world.client.deltaSequence = 5;
        world.edicts[3].v.velocity.set([0, 0, 0]);
        world.edicts[3].v.nextthink = 0;
        world.client.outgoingSequence = 6;
        const small = makeMsg(5);
        small.maxsize = 5;
        const pvs = new Uint8Array([1]);
        const log = console.log;
        console.log = () => {};
        try {
          svWriteEntitiesToClient(world.client, world.edicts[1], pvs, small);
        } finally {
          console.log = log;
        }
        const kept = world.client.frames[6 & 63].entities;
        let pushStop = -1;
        for (let i = 0; i < kept.numEntities; i++) {
          if (kept.number[i] === 3) pushStop = kept.pushStop[i];
        }
        assertEqual(
          pushStop,
          2,
          "the deferred entity keeps the stop the client has (uncapped)",
        );
      });
    } finally {
      svNotePusherThink(world.edicts[3], false);
    }
  });
});

Deno.test("a static carries its scale and emit effect", () => {
  withServer(() => {
    const signon = makeMsg(1024);
    const edicts = prAllocEdicts(5, 105);
    serverState.sv = newServer({
      maxEdicts: 5,
      numEdicts: 5,
      edicts,
      signon,
    });
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    const sizes: number[] = [];
    const globals = qcvm.prGlobalsInt;
    qcvm.prGlobalsInt = new Int32Array(64);
    withFields(() => {
      const cases = [[0, 0], [3, 0], [0, 9], [3, 9]];
      for (let i = 0; i < cases.length; i++) {
        const ed = edicts[1 + i];
        ed.v.modelindex = 2;
        ed._fieldAccessor.setFloat(SCALE_OFS, cases[i][0]);
        setEffects(ed, 3, cases[i][1]);
        qcvm.prGlobalsInt[OFS_PARM0] = 1 + i;
        const before = signon.cursize;
        pfMakestatic();
        sizes.push(signon.cursize - before);
      }
    });
    qcvm.prGlobalsInt = globals;
    // a plain static, then the third bits byte with a byte for a scale, a
    // short for an emit effect
    assertEqual(sizes[1] - sizes[0], 2, "scale is a byte");
    assertEqual(sizes[2] - sizes[0], 3, "an emit effect is a short");
    assertEqual(sizes[3] - sizes[0], 4, "both");

    clientParse((m) => copyInto(m, signon), () => {
      const n = cl.numStatics;
      const [plain, scaled, emitting, both] = [4, 3, 2, 1].map((k) =>
        clStaticEntities[n - k]
      );
      assertEqual(plain.scale, ENTSCALE_DEFAULT, "plain scale");
      assertEqual(plain.emiteffectnum, 0, "plain effect");
      assertEqual(scaled.scale, 48, "scaled");
      assertEqual(scaled.emiteffectnum, 0, "scaled effect");
      assertEqual(emitting.scale, ENTSCALE_DEFAULT, "emitting scale");
      assertEqual(emitting.emiteffectnum, 9, "emitting");
      assertEqual(both.scale, 48, "both scale");
      assertEqual(both.emiteffectnum, 9, "both effect");
    });
  });
});

Deno.test("a static carries its effects, and one with EF_ADDITIVE draws additively", () => {
  withServer(() => {
    const signon = makeMsg(1024);
    const edicts = prAllocEdicts(4, 105);
    serverState.sv = newServer({
      maxEdicts: 4,
      numEdicts: 4,
      edicts,
      signon,
    });
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    const globals = qcvm.prGlobalsInt;
    const saved = [qcvm.brokenEffects, qcvm.prEffectsMask] as const;
    qcvm.prGlobalsInt = new Int32Array(64);
    // a progs like Arcane Dimensions: bit 32 is its EF_ADDITIVE
    qcvm.brokenEffects = false;
    qcvm.prEffectsMask = -1 & ~16;
    const sizes: number[] = [];
    const EF_FULLBRIGHT = 512;
    const cases = [0, EF_FULLBRIGHT | 32];
    try {
      withFields(() => {
        for (let i = 0; i < cases.length; i++) {
          const ed = edicts[1 + i];
          ed.v.modelindex = 2;
          ed.v.effects = cases[i];
          qcvm.prGlobalsInt[OFS_PARM0] = 1 + i;
          const before = signon.cursize;
          pfMakestatic();
          sizes.push(signon.cursize - before);
        }
      });
    } finally {
      qcvm.prGlobalsInt = globals;
      [qcvm.brokenEffects, qcvm.prEffectsMask] = saved;
    }
    // the effects are a long in the delta, and the bits byte grows by none
    assertEqual(sizes[1] - sizes[0], 4, "effects are a long");

    clientParse((m) => copyInto(m, signon), () => {
      const n = cl.numStatics;
      const [plain, glowing] = [2, 1].map((k) => clStaticEntities[n - k]);
      assertEqual(plain.effects, 0, "plain effects");
      assertEqual(plain.additive, false, "plain is not additive");
      assertEqual(
        glowing.effects,
        EF_FULLBRIGHT | 32,
        "effects reach the client",
      );
      assertEqual(glowing.additive, true, "additive");
    });
  });
});
