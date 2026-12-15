// Entity scale (QuakeSpasm's U_SCALE and B_SCALE): the ENTSCALE_* encoding,
// field defaults, and the PROTOCOL_ICARO extension that carries it
// (ICAP_OPT_ENTSCALE, ICARO_EXT_ENTSCALE and ICARO_EXT_STATICSCALE in
// protocol.ts), written by the server and read back by the real client
// parser. The 666/999 U_SCALE and B_SCALE reads are in protocol_icaro_test.ts.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { serverState } from "../support/server_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import { msgState } from "../../src/net/msg_state.ts";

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
  ICAP_OPT_ENTSCALE,
  ICAP_OPT_LERPFINISH,
  ICARO_EXT_ENTSCALE,
  ICARO_BASELINE_BITS,
  ICARO_EXT_STATICSCALE,
  PROTOCOL_ICARO,
  svc_icaro_ext,
  svc_packetentities,
  svc_serversequence,
  svc_spawnstatic2,
  svc_updatestat,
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
const { clEntityScale } = await import(
  "../../src/client/net/parse/entity_ext.ts"
);
const { clIcaro } = await import("../../src/client/net/parse/state.ts");
const { clGetEntityFrame, clResetPrediction } = await import(
  "../../src/client/predict/prediction.ts"
);
const { prAllocEdicts, prExtfields } = await import(
  "../../src/vm/edict.ts"
);
const { prSetStringsData } = await import("../../src/vm/progs.ts");
const { Client, sv, svs } = await import("../../src/server/state.ts");
const {
  svEntScale,
  svNotePusherThink,
  svWriteEntitiesToClient,
  svWritePlayersToClient,
  svWriteStaticEffects,
  svWriteStaticScale,
} = await import("../../src/server/entity_send.ts");
const { svSendServerinfo } = await import("../../src/server/signon.ts");
const { ICAP_OPT_ENTEFFECTS, ICAP_OPT_PUSHSTOP } = await import(
  "../../src/net/protocol/protocol_defs.ts"
);
const { clPusherStopTime } = await import(
  "../../src/client/net/parse/entity_ext.ts"
);
const { clEntityEmitEffect, clEntityTrailEffect } = await import(
  "../../src/client/slots.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");

function makeMsg(size) {
  const msg = new sizebuf.SizeBuf();
  sizebuf.szAlloc(msg, size);
  return msg;
}

function copyInto(dst, src) {
  sizebuf.szWrite(dst, src.data.subarray(0, src.cursize), src.cursize);
}

// An edict field offset for "scale" inside prAllocEdicts(n, 105)
const SCALE_OFS = 100;

function withScaleField(ofs, fn) {
  const saved = prExtfields.scale;
  try {
    prExtfields.scale = ofs;
    return fn();
  } finally {
    prExtfields.scale = saved;
  }
}

// .traileffectnum and .emiteffectnum, after "scale"
function withEffectFields(fn) {
  const saved = [prExtfields.traileffectnum, prExtfields.emiteffectnum];
  try {
    prExtfields.traileffectnum = SCALE_OFS + 1;
    prExtfields.emiteffectnum = SCALE_OFS + 2;
    return fn();
  } finally {
    [prExtfields.traileffectnum, prExtfields.emiteffectnum] = saved;
  }
}

function setEffects(ed, trail, emit) {
  ed._fieldAccessor.setFloat(SCALE_OFS + 1, trail);
  ed._fieldAccessor.setFloat(SCALE_OFS + 2, emit);
}

// Run the client parser over one PROTOCOL_ICARO message (svc_version, then
// whatever `write` puts in) with the optional capability words `optional`.
// Restores the client state it touches.
function clientParse(optional, write, check) {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    protocol: cl.protocol,
    signon: cls.signon,
    numStatics: cl.numStatics,
    optional: clIcaro.optional.slice(),
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
    net_framing.netMessage.maxsize = net_framing.NET_MAXMESSAGE;
    sizebuf.szClear(net_framing.netMessage);
    clSetProtocol(PROTOCOL_ICARO, 0);
    clIcaro.optional.length = 0;
    clIcaro.optional.push(...optional);
    msgIo.msgWriteByte(net_framing.netMessage, svc_version);
    msgIo.msgWriteLong(net_framing.netMessage, PROTOCOL_ICARO);
    write(net_framing.netMessage);
    clParseServerMessage();
    assertEqual(
      msgState.msgReadCount,
      net_framing.netMessage.cursize,
      "client read the whole message",
    );
    check();
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
    clSetProtocol(PROTOCOL_ICARO, 0);
    cl.protocol = saved.protocol;
    cls.signon = saved.signon;
    cl.numStatics = saved.numStatics;
    clIcaro.optional.length = 0;
    clIcaro.optional.push(...saved.optional);
    clResetPrediction();
  }
}

// An ICARO_EXT_ENTSCALE message from [entnum, scale] pairs
function writeEntScale(m, pairs) {
  msgIo.msgWriteByte(m, svc_icaro_ext);
  msgIo.msgWriteShort(m, ICARO_EXT_ENTSCALE);
  msgIo.msgWriteShort(m, pairs.length * 3);
  for (const [num, scale] of pairs) {
    msgIo.msgWriteShort(m, num);
    msgIo.msgWriteByte(m, scale);
  }
}

// An empty full svc_packetentities for sequence `seq`
function writeEmptyPacket(m, seq) {
  msgIo.msgWriteByte(m, svc_serversequence);
  msgIo.msgWriteLong(m, seq);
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

// docs/design/protocol-design.md, "The hello": the optional word list
Deno.test("the hello sets ICAP_OPT_ENTSCALE only for a progs with scale", () => {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    edicts: sv.edicts,
    models: sv.modelPrecache,
    sounds: sv.soundPrecache,
    game: serverState.game,
  };
  // the optional word count, and the word if there is one
  const hello = () => {
    const c = new Client();
    c.message.data = c.msgbuf;
    c.message.maxsize = MAX_MSGLEN;
    svs.clients = [c];
    svSendServerinfo(c);
    const m = c.message.data;
    const game = m.indexOf(0x71, m.indexOf(0, 1)); // "quake"
    const o = m.indexOf(0, game) + 2; // past the string and required count
    return [
      m[o],
      new DataView(m.buffer).getInt32(o + 1, true),
    ];
  };
  try {
    serverState.game = quakeGame; // the hello's "quake" profile
    svs.maxclients = 4;
    sv.edicts = [{ v: { message: -1, sounds: 0 } }];
    sv.modelPrecache = [null, "maps/x.bsp"];
    sv.soundPrecache = [null];
    withScaleField(-1, () => {
      const [n, word] = hello();
      assertEqual(n, 1, "one optional word");
      assertEqual(
        word,
        ICAP_OPT_LERPFINISH | ICAP_OPT_ENTEFFECTS | ICAP_OPT_PUSHSTOP,
        "no ICAP_OPT_ENTSCALE",
      );
    });
    withScaleField(SCALE_OFS, () => {
      const [n, word] = hello();
      assertEqual(n, 1, "one optional word");
      assertEqual(
        word,
        ICAP_OPT_ENTSCALE | ICAP_OPT_LERPFINISH | ICAP_OPT_ENTEFFECTS |
          ICAP_OPT_PUSHSTOP,
        "ICAP_OPT_ENTSCALE",
      );
    });
  } finally {
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    sv.edicts = saved.edicts;
    sv.modelPrecache = saved.models;
    sv.soundPrecache = saved.sounds;
    serverState.game = saved.game;
  }
});

// Save and restore the server state SV_Write*ToClient reads
function withServer(fn) {
  const saved = Object.assign({}, sv);
  const oldProgsSV = serverState.sv;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldStrings = qcvm.prStringsData;
  try {
    // offset 0 is a one-letter string, so v.model = 0 names a model
    prSetStringsData(new Uint8Array([0x61, 0]));
    return fn();
  } finally {
    Object.assign(sv, saved);
    serverState.sv = oldProgsSV;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    prSetStringsData(oldStrings);
  }
}

// One server datagram's entities: a player (edict 1) and edicts 2-4 with
// the given scale field values, all visible
function writeEntities(scales, playerScale, setup) {
  const edicts = prAllocEdicts(8, 105);
  serverState.sv = { maxEdicts: 8, numEdicts: 8, edicts };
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
  const msg = makeMsg(MAX_MSGLEN);
  svWritePlayersToClient(c, edicts[1], pvs, msg);
  svWriteEntitiesToClient(c, edicts[1], pvs, msg);
  return msg;
}

Deno.test("ICARO_EXT_ENTSCALE carries entity and player scale before the packet entities", () => {
  withServer(() => {
    const msg = withScaleField(
      SCALE_OFS,
      () => writeEntities([2, 0, 0.5], 1.5),
    );
    const ext = msg.data.indexOf(svc_icaro_ext);
    const pe = msg.data.indexOf(svc_packetentities, ext);
    if (ext < 0 || pe < 0) {
      throw new Error(`escape at ${ext}, packet entities at ${pe}`);
    }

    clientParse([ICAP_OPT_ENTSCALE], (m) => {
      cls.signon = SIGNONS;
      cl.maxclients = 1;
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, 5);
      copyInto(m, msg);
    }, () => {
      assertEqual(
        clGetEntityFrame(5).packetEntities.numEntities,
        3,
        "packet entities parsed after the escape",
      );
      assertEqual(clEntityScale(1), 24, "player scale 1.5");
      assertEqual(clEntityScale(2), 32, "scale 2");
      assertEqual(clEntityScale(3), ENTSCALE_DEFAULT, "scale 0");
      assertEqual(clEntityScale(4), 8, "scale 0.5");
    });

    // the next datagram has no escape: every entity is back to the default
    clientParse([ICAP_OPT_ENTSCALE], (m) => {
      cls.signon = SIGNONS;
      writeEmptyPacket(m, 6);
    }, () => {
      for (let e = 1; e <= 4; e++) {
        assertEqual(clEntityScale(e), ENTSCALE_DEFAULT, `entity ${e} reset`);
      }
    });
  });
});

Deno.test("a progs without scale sends no escape", () => {
  withServer(() => {
    const msg = withScaleField(-1, () => writeEntities([2, 0, 0.5], 1.5));
    assertEqual(
      msg.data.subarray(0, msg.cursize).indexOf(svc_icaro_ext),
      -1,
      "no svc_icaro_ext",
    );
  });
});

Deno.test("ICARO_EXT_ENTSCALE is skipped without ICAP_OPT_ENTSCALE", () => {
  clientParse([], (m) => {
    cls.signon = SIGNONS;
    writeEntScale(m, [[2, 32]]);
    writeEmptyPacket(m, 7);
  }, () => {
    assertEqual(clEntityScale(2), ENTSCALE_DEFAULT, "ignored");
  });

  // a later datagram's list replaces the whole state
  clientParse([ICAP_OPT_ENTSCALE], (m) => {
    cls.signon = SIGNONS;
    writeEntScale(m, [[2, 32], [3, 48]]);
    writeEmptyPacket(m, 8);
    writeEntScale(m, [[3, 8]]);
    writeEmptyPacket(m, 9);
  }, () => {
    assertEqual(clEntityScale(2), ENTSCALE_DEFAULT, "dropped from the list");
    assertEqual(clEntityScale(3), 8, "replaced");
  });
});

Deno.test("ICARO_EXT_STATICSCALE follows a makestatic and scales that static", () => {
  withServer(() => {
    const signon = makeMsg(1024);
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    const ed = prAllocEdicts(2, 105)[1];
    withScaleField(SCALE_OFS, () => {
      ed._fieldAccessor.setFloat(SCALE_OFS, 1);
      svWriteStaticScale(ed);
      assertEqual(sv.signon.cursize, 0, "nothing for the default scale");
      ed._fieldAccessor.setFloat(SCALE_OFS, 3);
      svWriteStaticScale(ed);
    });
    const ext = sv.signon;
    assertEqual(ext.cursize, 6, "header and one byte");
    assertEqual(ext.data[0], svc_icaro_ext, "svc_icaro_ext");
    assertEqual(ext.data[1] | (ext.data[2] << 8), ICARO_EXT_STATICSCALE, "id");
    assertEqual(ext.data[5], 48, "scale 3");

    // pfMakestatic's layout, then the escape
    const spawnstatic = (m) => {
      msgIo.msgWriteByte(m, svc_spawnstatic2);
      msgIo.msgWriteByte(m, ICARO_BASELINE_BITS);
      msgIo.msgWriteShort(m, 2);
      msgIo.msgWriteShort(m, 0);
      msgIo.msgWriteByte(m, 0);
      msgIo.msgWriteByte(m, 0);
      for (let i = 0; i < 3; i++) {
        msgIo.msgWriteCoord(m, 64);
        msgIo.msgWriteAngle(m, 0);
      }
      msgIo.msgWriteByte(m, 0);
    };
    clientParse([ICAP_OPT_ENTSCALE], (m) => {
      spawnstatic(m);
      copyInto(m, ext);
      spawnstatic(m);
    }, () => {
      const a = clStaticEntities[cl.numStatics - 2];
      const b = clStaticEntities[cl.numStatics - 1];
      assertEqual(a.scale, 48, "scaled static");
      assertEqual(a.baseline.scale, 48, "scaled static baseline");
      assertEqual(b.scale, ENTSCALE_DEFAULT, "the next static");
    });
    clientParse([], (m) => {
      spawnstatic(m);
      copyInto(m, ext);
    }, () => {
      const a = clStaticEntities[cl.numStatics - 1];
      assertEqual(a.scale, ENTSCALE_DEFAULT, "skipped without the cap");
    });
  });
});

Deno.test("particle effect fields reach the client with the entities", () => {
  withServer(() => {
    const msg = withEffectFields(() =>
      writeEntities([0, 0, 0], 0, (edicts) => {
        setEffects(edicts[1], 0, 7);
        setEffects(edicts[2], 3, 4);
        setEffects(edicts[3], 0, 0);
        setEffects(edicts[4], 5, -1);
      })
    );
    const datagram = (seq) => (m) => {
      cls.signon = SIGNONS;
      cl.maxclients = 1;
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, seq);
      copyInto(m, msg);
    };
    const effects = () =>
      [1, 2, 3, 4].map((e) =>
        `${clEntityTrailEffect(e)}/${clEntityEmitEffect(e)}`
      ).join(" ");

    clientParse([ICAP_OPT_ENTEFFECTS], datagram(5), () => {
      assertEqual(effects(), "0/7 3/4 0/0 5/0", "trail/emit by entity");
    });
    // a datagram without the message: nothing has an effect
    clientParse([ICAP_OPT_ENTEFFECTS], (m) => {
      cls.signon = SIGNONS;
      writeEmptyPacket(m, 6);
    }, () => assertEqual(effects(), "0/0 0/0 0/0 0/0", "reset"));
    // without the capability it is skipped over
    clientParse([], datagram(7), () => {
      assertEqual(effects(), "0/0 0/0 0/0 0/0", "skipped");
    });
  });
});

Deno.test("ICARO_EXT_PUSHSTOP sends each moving pusher's time to its think, and the client stops it there", () => {
  withServer(() => {
    const MOVETYPE_PUSH = 7;
    let bobber = null;
    const msg = writeEntities([0, 0, 0, 0, 0, 0], 0, (edicts) => {
      // a lift 250 ms from the top
      edicts[2].v.movetype = MOVETYPE_PUSH;
      edicts[2].v.velocity.set([0, 0, 100]);
      edicts[2].v.ltime = 5;
      edicts[2].v.nextthink = 5.25;
      // one that has stopped, with its think ahead
      edicts[3].v.movetype = MOVETYPE_PUSH;
      edicts[3].v.ltime = 5;
      edicts[3].v.nextthink = 8;
      // one with velocity and no think ahead, which SV_Physics_Pusher
      // doesn't move
      edicts[4].v.movetype = MOVETYPE_PUSH;
      edicts[4].v.velocity.set([100, 0, 0]);
      edicts[4].v.ltime = 5;
      edicts[4].v.nextthink = 4;
      // a moving entity that isn't a pusher
      edicts[5].v.velocity.set([100, 0, 0]);
      edicts[5].v.ltime = 5;
      edicts[5].v.nextthink = 6;
      // a bobber whose last think kept it moving: uncapped
      edicts[6].v.movetype = MOVETYPE_PUSH;
      edicts[6].v.velocity.set([0, 0, 40]);
      edicts[6].v.ltime = 5;
      edicts[6].v.nextthink = 5.05;
      svNotePusherThink(edicts[6], true);
      bobber = edicts[6];
      // a train that started from still at its think: its stop is kept
      edicts[7].v.movetype = MOVETYPE_PUSH;
      edicts[7].v.velocity.set([100, 0, 0]);
      edicts[7].v.ltime = 5;
      edicts[7].v.nextthink = 5.5;
      svNotePusherThink(edicts[7], false);
    });
    const datagram = (seq) => (m) => {
      cls.signon = SIGNONS;
      cl.maxclients = 1;
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, seq);
      copyInto(m, msg);
    };
    const left = () =>
      [2, 3, 4, 5, 6, 7].map((e) => {
        const stop = clPusherStopTime(e);
        if (stop === Infinity) return "on";
        return stop < 0 ? "-" : Math.round((stop - cl.mtime[0]) * 1000);
      }).join(" ");

    // only the pushers listed are known; the rest aren't told about
    clientParse([ICAP_OPT_PUSHSTOP], datagram(5), () => {
      assertEqual(left(), "250 - - - on 500", "msec to the stop, by entity");
    });
    // a datagram without the message: the known pushers don't move
    clientParse([ICAP_OPT_PUSHSTOP], datagram(5), () => {});
    clientParse([ICAP_OPT_PUSHSTOP], (m) => {
      cls.signon = SIGNONS;
      writeEmptyPacket(m, 6);
    }, () => assertEqual(left(), "0 - - - 0 0", "reset"));
    // without the capability it is skipped over, and nothing is known
    clientParse([], datagram(7), () => {
      assertEqual(left(), "- - - - - -", "skipped");
    });
    svNotePusherThink(bobber, false); // unmark it for the other tests
  });
});

// the optional word of a client or server from before ICAP_OPT_ENTEFFECTS
const OLD_OPTIONAL = ICAP_OPT_ENTSCALE | ICAP_OPT_LERPFINISH;

Deno.test("without the effects capability the messages are skipped and the rest is read", () => {
  withServer(() => {
    const signon = makeMsg(1024);
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    const ed = prAllocEdicts(2, 105)[1];
    const datagram = withEffectFields(() => {
      setEffects(ed, 0, 9);
      svWriteStaticEffects(ed);
      return writeEntities([0, 0, 0], 0, (edicts) => {
        setEffects(edicts[1], 3, 4);
      });
    });
    const spawnstatic = (m) => {
      msgIo.msgWriteByte(m, svc_spawnstatic2);
      msgIo.msgWriteByte(m, ICARO_BASELINE_BITS);
      msgIo.msgWriteShort(m, 2);
      msgIo.msgWriteShort(m, 0);
      msgIo.msgWriteByte(m, 0);
      msgIo.msgWriteByte(m, 0);
      for (let i = 0; i < 3; i++) {
        msgIo.msgWriteCoord(m, 64);
        msgIo.msgWriteAngle(m, 0);
      }
      msgIo.msgWriteByte(m, 0);
    };
    const statics = cl.numStatics;
    const stat = cl.stats[31];
    try {
      clientParse([OLD_OPTIONAL], (m) => {
        cls.signon = SIGNONS;
        cl.maxclients = 1;
        spawnstatic(m);
        copyInto(m, sv.signon);
        spawnstatic(m);
        msgIo.msgWriteByte(m, svc_serversequence);
        msgIo.msgWriteLong(m, 8);
        copyInto(m, datagram);
        msgIo.msgWriteByte(m, svc_updatestat);
        msgIo.msgWriteByte(m, 31);
        msgIo.msgWriteLong(m, 1234);
      }, () => {
        assertEqual(cl.numStatics - statics, 2, "both statics");
        assertEqual(
          clStaticEntities[cl.numStatics - 2].emiteffectnum,
          0,
          "no emitter",
        );
        assertEqual(clEntityTrailEffect(1), 0, "no trail");
        assertEqual(clEntityEmitEffect(1), 0, "no effect");
        assertEqual(cl.stats[31], 1234, "the message after");
      });
    } finally {
      cl.stats[31] = stat;
    }
  });
});

Deno.test("a static entity keeps its emit effect", () => {
  withServer(() => {
    const signon = makeMsg(1024);
    sv.signon = signon;
    sv.signonBuffers = [signon];
    sv.numSignonBuffers = 1;
    const ed = prAllocEdicts(2, 105)[1];
    withEffectFields(() => {
      setEffects(ed, 3, 0);
      svWriteStaticEffects(ed);
      assertEqual(sv.signon.cursize, 0, "a static has no trail");
      setEffects(ed, 3, 9);
      svWriteStaticEffects(ed);
    });
    const spawnstatic = (m) => {
      msgIo.msgWriteByte(m, svc_spawnstatic2);
      msgIo.msgWriteByte(m, ICARO_BASELINE_BITS);
      msgIo.msgWriteShort(m, 2);
      msgIo.msgWriteShort(m, 0);
      msgIo.msgWriteByte(m, 0);
      msgIo.msgWriteByte(m, 0);
      for (let i = 0; i < 3; i++) {
        msgIo.msgWriteCoord(m, 64);
        msgIo.msgWriteAngle(m, 0);
      }
      msgIo.msgWriteByte(m, 0);
    };
    clientParse([ICAP_OPT_ENTEFFECTS], (m) => {
      spawnstatic(m);
      copyInto(m, sv.signon);
      spawnstatic(m);
    }, () => {
      const a = clStaticEntities[cl.numStatics - 2];
      const b = clStaticEntities[cl.numStatics - 1];
      assertEqual(a.emiteffectnum, 9, "emitting static");
      assertEqual(b.emiteffectnum, 0, "the next static");
    });
  });
});
