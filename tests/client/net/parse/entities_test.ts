// parse/entities.ts: Nehahra's alpha and packet entity deltas.

import { assertEqual } from "../../../support/assert.ts";
import { withServerBytes } from "../../../support/server_messages.ts";
import { EntityState } from "../../../../src/sim/entity_types.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const {
  clParseServerMessage,
} = await import("../../../../src/client/net/parse/message.ts");
const { clEntityNum } = await import("../../../../src/client/slots.ts");
const { cl, cls } = await import("../../../../src/client/session.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const sizebuf = await import("../../../../src/net/sizebuf.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const { TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
await import("../../../support/client_calls.ts");
const {
  PROTOCOL_ICARO,
} = await import("../../../../src/games/shared/protocol.ts");
const client_host = await import("../../../../src/host/client_port.ts");
const { szClear } = sizebuf;
const { msgWriteByte, msgWriteLong } = msgIo;
const { svc_lightstyle } = await import(
  "../../../../src/games/shared/protocol.ts"
);
const { msgWriteShort } = msgIo;
const { entAlphaEncode } = await import(
  "../../../../src/sim/limits.ts"
);
const {
  clGetEntityFrame,
  clGetValidSequence,
  clResetPrediction,
} = await import("../../../../src/client/predict/prediction.ts");
const {
  PE_REMOVE,
  svc_deltapacketentities,
  svc_packetentities,
  svc_serversequence,
} = await import("../../../../src/net/protocol/protocol_defs.ts");
await import("../../../support/model_bind.ts");

Deno.test("protocol 15 reads Nehahra's U_TRANS floats as the entity's alpha", () => {
  const signon = cls.signon;
  const floats = (
    ...values: number[]
  ) => [...new Uint8Array(Float32Array.from(values).buffer)];
  const num = 3;
  try {
    cls.signon = 0;
    // U_SIGNAL | U_MOREBITS, then U_TRANS's high byte; the lightstyle after
    // each update parses only if every float was read
    const update = (
      ...values: number[]
    ) => [0x81, 0x80, num, ...floats(...values)];
    const style = [svc_lightstyle, 1, "z".charCodeAt(0), 0];
    for (const values of [[1, 0.5], [2, 0.5, 1]]) {
      withServerBytes(15, [...update(...values), ...style], () => {
        clParseServerMessage();
        assertEqual(clEntityNum(num).alpha, entAlphaEncode(0.5), "alpha");
      });
    }
  } finally {
    cls.signon = signon;
  }
});

/**
 * Parses one datagram of packet entities, empty or with only the removal of
 * `remove`: from -1 is a full update
 */
function parsePacket(
  seq: number,
  from: number,
  remove = -1,
  age = (seq - from) & 255,
) {
  withServerBytes(PROTOCOL_ICARO, [], () => {
    const m = net_framing.netMessage;
    szClear(m);
    msgWriteByte(m, svc_serversequence);
    msgWriteLong(m, seq);
    msgWriteByte(m, from === -1 ? 0 : age); // the base's age
    if (from === -1) {
      msgWriteByte(m, svc_packetentities);
    } else {
      msgWriteByte(m, svc_deltapacketentities);
      msgWriteByte(m, from & 255);
    }
    if (remove !== -1) msgWriteShort(m, PE_REMOVE | remove);
    msgWriteShort(m, 0);
    clParseServerMessage();
  });
}

function withPacketClient(fn: () => void) {
  const saved = { signon: cls.signon };
  clResetPrediction();
  try {
    cls.signon = client_host.SIGNONS;
    fn();
  } finally {
    cls.signon = saved.signon;
    clResetPrediction();
  }
}

Deno.test("a delta from a frame that never arrived or was flushed asks for a full update", () => {
  withPacketClient(() => {
    parsePacket(5, -1);
    assertEqual(clGetValidSequence(), 5, "full update");

    // frame 7 never arrived: its slot holds entities from some other frame
    const stale = clGetEntityFrame(7).packetEntities;
    const other = new EntityState();
    other.number = 42;
    stale.store(0, other);
    stale.numEntities = 1;
    parsePacket(8, 7);
    assertEqual(clGetValidSequence(), 0, "no delta from a missing frame");
    assertEqual(clGetEntityFrame(8).invalid, true, "frame 8 flushed");

    // a full update that removes an entity arrives but is flushed (QW's
    // "U_REMOVE on full update"), and no delta may use it
    parsePacket(9, -1, 3);
    assertEqual(clGetEntityFrame(9).invalid, true, "frame 9 flushed");
    parsePacket(10, 9);
    assertEqual(clGetValidSequence(), 0, "no delta from a flushed frame");
    assertEqual(clGetEntityFrame(10).invalid, true, "frame 10 flushed");

    // the full update the next clc_move asks for restores it
    parsePacket(10, -1);
    assertEqual(clGetValidSequence(), 10, "full update after the flush");
    parsePacket(11, 10);
    assertEqual(clGetValidSequence(), 11, "delta from the full update");
    assertEqual(clGetEntityFrame(11).invalid, false, "frame 11 valid");
    assertEqual(
      clGetEntityFrame(11).packetEntities.numEntities,
      0,
      "no stale entity",
    );

    // a lost packet leaves its slot holding the frame 64 before it
    for (let seq = 12; seq <= 100; seq++) {
      if (seq !== 90) parsePacket(seq, seq === 91 ? 89 : seq - 1);
    }
    assertEqual(clGetValidSequence(), 100, "chain past the lost frame");
    parsePacket(101, 90);
    assertEqual(clGetValidSequence(), 0, "no delta from the lost frame 90");
  });
});

Deno.test("a delta whose from byte disagrees with svc_serversequence's age is flushed", () => {
  withPacketClient(() => {
    parsePacket(1, -1);
    parsePacket(2, 1);
    assertEqual(clGetValidSequence(), 2, "a delta from 1");
    // the age names 2, the packet entities 1: both were received
    parsePacket(3, 1, -1, 1);
    assertEqual(clGetValidSequence(), 0, "flushed");
    assertEqual(clGetEntityFrame(3).invalid, true, "frame 3 flushed");
    // and a full snapshot whose packet entities are a delta
    parsePacket(4, -1);
    parsePacket(5, 4, -1, 0);
    assertEqual(clGetValidSequence(), 0, "flushed: no base named");
  });
});

Deno.test("deltas from valid frames run on past 64 and 256 sequences", () => {
  withPacketClient(() => {
    parsePacket(1, -1);
    for (let seq = 2; seq <= 600; seq++) {
      // every third delta skips a frame, as when the newest wasn't acked yet
      parsePacket(seq, seq % 3 === 0 && seq > 2 ? seq - 2 : seq - 1);
      if (clGetValidSequence() !== seq) {
        throw new Error(`delta to ${seq} was flushed`);
      }
    }
  });
});

Deno.test("a model index past MAX_MODELS is a host error, in a packet entity or a baseline", async () => {
  const { expectHostError } = await import(
    "../../../support/server_messages.ts"
  );
  const { MAX_MODELS } = await import("../../../../src/sim/limits.ts");
  const { PE_MODEL, PE_MOREBITS, B_LARGEMODEL, svc_spawnbaseline2 } =
    await import("../../../../src/net/protocol/protocol_defs.ts");
  const bad = MAX_MODELS + 904;
  withPacketClient(() => {
    expectHostError(() => {
      withServerBytes(PROTOCOL_ICARO, [], () => {
        const m = net_framing.netMessage;
        szClear(m);
        msgWriteByte(m, svc_serversequence);
        msgWriteLong(m, 1);
        msgWriteByte(m, 0); // no base
        msgWriteByte(m, svc_packetentities);
        msgWriteShort(m, 5);
        msgWriteByte(m, PE_MOREBITS);
        msgWriteByte(m, PE_MODEL >> 8);
        msgWriteShort(m, bad);
        msgWriteShort(m, 0);
        clParseServerMessage();
      });
    }, "CL_ParseModel: bad modnum");
  });
  expectHostError(() => {
    withServerBytes(
      666,
      [svc_spawnbaseline2, 5, 0, B_LARGEMODEL, bad & 255, bad >> 8],
      () => clParseServerMessage(),
    );
  }, "CL_ParseModel: bad modnum");
});

// A model precached after loading: its svcdp_precache may arrive after the
// update that names it
Deno.test("an update naming a model the client has yet to be told of gives the entity no model", () => {
  cl.modelPrecache.length = 40; // so [40] is undefined
  // U_MOREBITS, then U_MODEL in the second byte, entity 5, model 40
  withServerBytes(15, [0x81, 0x04, 5, 40], () => clParseServerMessage());
  assertEqual(clEntityNum(5).model, null, "no model, not undefined");
});
