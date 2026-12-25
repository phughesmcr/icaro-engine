// PROTOCOL_ICARO (1015, protocol.ts): the wider fields the 2021 rerelease
// maps need, written by the server and read back by the real client parser.
// - coords are float32, so maps past +-4096 survive;
// - model indexes are shorts (MAX_MODELS 4096) in packet entities,
//   baselines, statics, clientdata and playerinfo;
// - sound indexes and entity numbers use Ironwail's SND_LARGE* flags;
// - packet entity numbers are 15 bits (MAX_EDICTS 32000);
// - entity alpha rides on packet entities, baselines, statics, playerinfo
//   (PF_ALPHA) and clientdata (SU_ICARO_WEAPONALPHA);
// - frames above 255: PE_FRAME2, short baseline, static and playerinfo
//   frames, and a short weapon frame;
// - playerinfo and clientdata are deltas from the acknowledged snapshot
//   (revision 21).
// NetQuake 15 (the shareware attract demos) must still parse, and so must
// FitzQuake 666 and RMQ 999 (Ironwail's demos), which the client only reads.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { fakeNetDriver } from "../../support/fake_net_driver.ts";
import { TD_Mount } from "../../support/test_data.ts";
import { newServer, serverState } from "../../support/server_state.ts";
import { zeroedGlobals } from "../../support/vm_words.ts";
import type { SizeBufLike } from "../../../src/net/framing.ts";
import type { Renderer } from "../../../src/platform/ports/view_port.ts";
import { progsDeps, qcvm } from "../../../src/vm/progs.ts";
import {
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  msgState,
} from "../../../src/net/msg_read.ts";
import { Client, svUser } from "../../../src/server/state.ts";
import { EntityState } from "../../../src/sim/entity_types.ts";
import { Edict } from "../../../src/vm/edict_mem.ts";

// Bootstrap the client renderer graph in its established safe import order.
await import("../../../src/render/world_surfaces.ts");

const print = await import("../../../src/console/print.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const msgIo = await import("../../../src/net/msg_write.ts");
const msgModule = await import("../../../src/net/msg_read.ts");
const net = await import("../../../src/net/socket.ts");
const net_framing = await import("../../../src/net/framing.ts");
const net_loop = await import("../../../src/net/loopback.ts");
const pak = await import("../../../src/fs/game_files.ts");
const {
  MAX_EDICTS,
  MAX_MODELS,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SHELLS,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
  PacketEntities,
} = await import("../../../src/games/quake/constants.ts");
const {
  PROTOCOL_VERSION,
  PROTOCOL_ICARO,
  PROTOCOL_FITZQUAKE,
  PROTOCOL_RMQ,
  PS_BOX,
  svc_icaro_baseline,
  svc_icaro_static,
  svc_icaro_ext,
  svc_playerinfo,
  svc_packetentities,
  svc_deltapacketentities,
  svc_print,
  clc_delta,
  clc_icaro_ext,
  ICARO_EXT_PACKET,
  clc_nop,
  PRFL_SHORTANGLE,
  PRFL_FLOATANGLE,
  PRFL_24BITCOORD,
  PRFL_FLOATCOORD,
  PRFL_INT32COORD,
  B_LARGEMODEL,
  B_LARGEFRAME,
  B_ALPHA,
  B_SCALE,
  U_MOREBITS,
  U_ORIGIN1,
  U_ANGLE2,
  U_FRAME,
  U_MODEL,
  U_LONGENTITY,
  U_EXTEND1,
  U_ALPHA,
  U_FRAME2,
  U_MODEL2,
  U_LERPFINISH,
  U_SCALE,
  svc_spawnbaseline2,
  svc_spawnstatic2,
  svc_spawnstaticsound2,
  SU_ARMOR,
  SU_WEAPON2,
  SU_ARMOR2,
  SU_AMMO2,
  SU_SHELLS2,
  SU_NAILS2,
  SU_ROCKETS2,
  SU_CELLS2,
  svc_version,
  svc_spawnbaseline,
  svc_spawnstatic,
  svc_spawnstaticsound,
  svc_chokecount,
  svc_moveack,
  svc_serversequence,
  svc_sound,
  svc_clientdata,
  SND_LARGEENTITY,
  SND_LARGESOUND,
  SU_WEAPON,
  SU_ITEMS,
  SU_WEAPONFRAME,
  SU_EXTEND1,
  SU_HEALTH,
  SU_ICARO_WEAPONALPHA,
  PF_ALPHA,
  PF_EXTEND,
  PF_EXTEND2,
  ENTALPHA_DEFAULT,
  ENTALPHA_ZERO,
  ENTALPHA_ONE,
  entAlphaEncode,
  entAlphaDecode,
  entAlphaToSave,
  ENTSCALE_DEFAULT,
} = await import("../../../src/games/shared/protocol.ts");
const { cl, cls, clEntities, clStaticEntities, Scoreboard } = await import(
  "../../../src/client/session.ts"
);
const { SIGNONS } = await import("../../../src/host/client_port.ts");
const { clParseServerMessage, clSetProtocol } = await import(
  "../../../src/client/net/parse/message.ts"
);
const { LERP_FINISH } = await import("../../../src/sim/limits.ts");
const { fogGetState, fogUpdate } = await import(
  "../../../src/render/frontend/fog.ts"
);
const { clState } = await import("../../../src/client/client_state.ts");
const { vInit } = await import("../../../src/client/view/view.ts");
const { CSHIFT_BONUS } = await import("../../../src/client/session.ts");
const { cvarFindVar } = await import("../../../src/console/cvar.ts");
const {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
  clResetPrediction,
} = await import("../../../src/client/predict/prediction.ts");
const { cl_shownet } = await import("../../../src/client/cvars.ts");
const { prSetStringsData } = await import("../../../src/vm/progs_strings.ts");
const { prAllocEdicts } = await import("../../../src/vm/progs_init.ts");
const { edAlloc, edFree } = await import("../../../src/vm/edict.ts");
const { sv, svs } = await import("../../../src/server/state.ts");
const { SV_DELTA_MAX_BYTES, svWriteDeltaFromNull } = await import(
  "../../../src/server/entity_delta.ts"
);
const { FL_JUMPRELEASED } = await import("../../../src/sim/edict_constants.ts");
const { svEmitPacketEntities } = await import(
  "../../../src/server/entity_delta.ts"
);
const { svWritePlayersToClient } = await import(
  "../../../src/server/entity_send.ts"
);
const { svWriteClientdataToMessage } = await import(
  "../../../src/server/client_data.ts"
);
await import("../../../src/vm/edict.ts");
const { svStartSound } = await import("../../../src/server/messages.ts");
await import("../../../src/server/physics.ts");
const { svReadClientMessage } = await import(
  "../../../src/server/client_messages.ts"
);
const { SV_TestState } = await import("../../support/sv_test_state.ts");
const sprintf_ns = await import("../../../src/console/sprintf.ts");
await import("../../support/server_calls.ts");
await import("../../support/client_calls.ts");

const printed: string[] = [];
print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

/** Writes part of a message */
type Write = (m: SizeBufLike) => void;

/** A new client with these fields set */
const makeClient = (fields: Partial<Client> = {}): Client =>
  Object.assign(new Client(), fields);

function makeMsg(size: number) {
  const msg = new sizebuf.SizeBuf();
  sizebuf.szAlloc(msg, size);
  return msg;
}

// Run the client parser over one message: svc_version `protocol`, then
// whatever `write` puts in, starting from that protocol's reader (Icaro's, if
// the client can't read it). `flags` are the PRFL_* flags
// svc_serverinfo would have set (svc_version keeps them). Restores the
// client state it touches.
function clientParse(
  protocol: number,
  write: Write,
  check: () => void,
  flags = 0,
): void {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    protocol: cl.protocol,
    signon: cls.signon,
    numEntities: cl.numEntities,
    entities: clEntities.length,
    numStatics: cl.numStatics,
    maxclients: cl.maxclients,
    scores: cl.scores,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
    net_framing.netMessage.maxsize = net_framing.NET_MAXMESSAGE;
    sizebuf.szClear(net_framing.netMessage);
    if (clSetProtocol(protocol, flags) === false) {
      clSetProtocol(PROTOCOL_ICARO, flags);
    }
    msgIo.msgWriteByte(net_framing.netMessage, svc_version);
    msgIo.msgWriteLong(net_framing.netMessage, protocol);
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
    cl.numEntities = saved.numEntities;
    clEntities.length = saved.entities;
    cl.numStatics = saved.numStatics;
    cl.maxclients = saved.maxclients;
    cl.scores = saved.scores;
    clResetPrediction();
  }
}

function copyInto(dst: SizeBufLike, src: SizeBufLike): void {
  sizebuf.szWrite(dst, src.data.subarray(0, src.cursize), src.cursize);
}

// The flags of the svc_playerinfo at the start of msg, with their extra bytes
function playerFlags(msg: SizeBufLike): number {
  let flags = msg.data[2] | (msg.data[3] << 8);
  if ((flags & PF_EXTEND) !== 0) flags |= msg.data[4] << 16;
  if ((flags & PF_EXTEND2) !== 0) flags |= msg.data[5] << 24;
  return flags;
}

Deno.test("MSG_WriteCoord sends a float32 that reads back past +-4096", () => {
  const cases = [
    0,
    4095.875,
    -4096,
    4096.125,
    5000.5,
    -12000.25,
    32767.875,
    -30000,
    100000,
  ];
  const msg = makeMsg(256);
  for (const f of cases) msgIo.msgWriteCoord(msg, f);
  assertEqual(msg.cursize, cases.length * 4, "four bytes per coord");

  const saved = msgState.netMessage;
  try {
    msgState.netMessage = msg;
    msgModule.msgBeginReading();
    for (const f of cases) {
      assertEqual(msgModule.msgReadCoord(), f, `coord ${f}`);
    }

    // NetQuake 15: shorts
    sizebuf.szClear(msg);
    msgIo.msgWriteCoord16(msg, -4096);
    msgIo.msgWriteCoord16(msg, 4095.875);
    msgState.msgCoordMode = MSG_COORD_16;
    msgState.msgAngleMode = MSG_ANGLE_8;
    msgModule.msgBeginReading();
    assertEqual(msgModule.msgReadCoord(), -4096, "short coord");
    assertEqual(msgModule.msgReadCoord(), 4095.875, "short coord");
    assertEqual(msgState.msgReadCount, 4, "two bytes per short coord");
  } finally {
    msgState.msgCoordMode = MSG_COORD_FLOAT;
    msgState.msgAngleMode = MSG_ANGLE_16;
    msgState.netMessage = saved;
  }
});

// NetQuake's, Fitz's and RMQ's angle: a byte (msgWriteAngle is Icaro's 16 bits)
const byteAngle = (m: SizeBufLike, a: number) =>
  msgIo.msgWriteByte(m, Math.round(a * 256 / 360) & 255);

Deno.test("svc_version switches the client from NetQuake 15 to PROTOCOL_ICARO", () => {
  clientParse(PROTOCOL_VERSION, (m) => {
    // an id baseline: byte model, short coords, no alpha
    msgIo.msgWriteByte(m, svc_spawnbaseline);
    msgIo.msgWriteShort(m, 7);
    msgIo.msgWriteByte(m, 200); // model
    msgIo.msgWriteByte(m, 3); // frame
    msgIo.msgWriteByte(m, 0); // colormap
    msgIo.msgWriteByte(m, 1); // skin
    for (let i = 0; i < 3; i++) {
      msgIo.msgWriteCoord16(m, -4000 + i);
      byteAngle(m, 90);
    }

    // and back to PROTOCOL_ICARO in the same message
    msgIo.msgWriteByte(m, svc_version);
    msgIo.msgWriteLong(m, PROTOCOL_ICARO);
    msgIo.msgWriteByte(m, svc_spawnbaseline2);
    msgIo.msgWriteShort(m, 9999);
    msgIo.msgWriteByte(m, B_LARGEMODEL | B_LARGEFRAME | B_ALPHA);
    msgIo.msgWriteShort(m, 3000); // model
    msgIo.msgWriteShort(m, 300); // frame: a short (B_LARGEFRAME)
    msgIo.msgWriteByte(m, 0);
    msgIo.msgWriteByte(m, 2);
    for (let i = 0; i < 3; i++) {
      msgIo.msgWriteCoord(m, 5000.5 * (i - 1));
      msgIo.msgWriteAngle(m, 180);
    }
    msgIo.msgWriteByte(m, entAlphaEncode(0.5));
  }, () => {
    assertEqual(
      cl.protocol,
      PROTOCOL_ICARO,
      "protocol after the second svc_version",
    );
    const b7 = clEntities[7].baseline;
    assertEqual(b7.modelindex, 200, "NQ baseline model");
    assertEqual(b7.frame, 3, "NQ baseline frame");
    assertEqual(b7.origin[2], -3998, "NQ baseline coord");
    assertEqual(b7.alpha, ENTALPHA_DEFAULT, "NQ baseline alpha");
    const b = clEntities[9999].baseline;
    assertEqual(b.modelindex, 3000, "baseline model");
    assertEqual(b.frame, 300, "baseline frame");
    assertEqual(b.skin, 2, "baseline skin after the short frame");
    assertEqual(b.origin[0], -5000.5, "baseline coord");
    assertEqual(b.origin[2], 5000.5, "baseline coord");
    assertEqual(b.alpha, 128, "baseline alpha");
    assertEqual(cl.numEntities, 10000, "cl.num_entities");
  });
});

// The PROTOCOL_RMQ flags table checks the modes each known protocol sets
Deno.test("an unknown protocol is a Host_Error, and CL_SetProtocol keeps the reader", () => {
  let error: unknown = null;
  try {
    clientParse(1234, () => {}, () => {});
  } catch (e) {
    error = e;
  }
  if (!(error instanceof Error) || !error.message.includes("protocol 1234")) {
    throw new Error("expected a Host_Error for protocol 1234, got " + error);
  }

  const savedProtocol = cl.protocol;
  try {
    assertEqual(clSetProtocol(PROTOCOL_VERSION, 0), true, "15");
    assertEqual(clSetProtocol(1234, 0), false, "unknown protocol");
    assertEqual(cl.protocol, PROTOCOL_VERSION, "cl.protocol unchanged");
    assertEqual(
      msgState.msgCoordMode,
      MSG_COORD_16,
      "modes unchanged",
    );
  } finally {
    clSetProtocol(PROTOCOL_ICARO, 0);
    cl.protocol = savedProtocol;
  }
});

/** Throws unless parsing `write` under `protocol` is a hostError with `text` */
function expectParseError(
  protocol: number,
  write: Write,
  text: string,
  what: string,
): void {
  let error: unknown = null;
  try {
    clientParse(protocol, write, () => {});
  } catch (e) {
    error = e;
  }
  if (!(error instanceof Error) || !error.message.includes(text)) {
    throw new Error(`${what}: expected "${text}", got ${error}`);
  }
}

Deno.test("Icaro's own svcs are illegible under protocol 15", () => {
  for (const svc of [96, 97, 98, 99, 127, 47, 48, 49]) {
    expectParseError(
      PROTOCOL_VERSION,
      (m) => {
        msgIo.msgWriteByte(m, svc);
        msgIo.msgWriteLong(m, 0);
      },
      "Illegible",
      `svc ${svc} under 15`,
    );
  }

  // and svc_serversequence still parses under PROTOCOL_ICARO
  clientParse(PROTOCOL_ICARO, (m) => {
    msgIo.msgWriteByte(m, svc_serversequence);
    msgIo.msgWriteLong(m, 1234);
    msgIo.msgWriteByte(m, 0); // the age of its base
  }, () => {});
});

Deno.test("Icaro's svcs are 96 to 99 and 127; 47 to 49 are illegible", () => {
  assertEqual(svc_playerinfo, 96, "svc_playerinfo");
  assertEqual(svc_packetentities, 97, "svc_packetentities");
  assertEqual(svc_deltapacketentities, 98, "svc_deltapacketentities");
  assertEqual(svc_serversequence, 99, "svc_serversequence");
  assertEqual(svc_icaro_ext, 127, "svc_icaro_ext");

  // 47 to 49 are the 2021 rerelease's
  for (const svc of [47, 48, 49]) {
    expectParseError(
      PROTOCOL_ICARO,
      (m) => {
        msgIo.msgWriteByte(m, svc);
        msgIo.msgWriteLong(m, 0);
      },
      "Illegible",
      `svc ${svc} under PROTOCOL_ICARO`,
    );
  }
});

Deno.test("svc_version under PROTOCOL_ICARO must name 1015", () => {
  expectParseError(
    PROTOCOL_ICARO,
    (m) => {
      msgIo.msgWriteByte(m, svc_version);
      msgIo.msgWriteLong(m, PROTOCOL_VERSION);
    },
    "protocol 15 instead of 1015",
    "svc_version 15",
  );

  clientParse(PROTOCOL_ICARO, (m) => {
    msgIo.msgWriteByte(m, svc_version);
    msgIo.msgWriteLong(m, PROTOCOL_ICARO);
    msgIo.msgWriteByte(m, svc_serversequence);
    msgIo.msgWriteLong(m, 77);
    msgIo.msgWriteByte(m, 0); // the age of its base
  }, () => {
    assertEqual(clGetServerSequence(), 77, "sequence");
  });
});

Deno.test("svc_icaro_ext is skipped by its length, mid-message", () => {
  for (
    const [id, length] of [[0, 0], [0x0001, 3], [0x8000, 300], [0xffff, 40000]]
  ) {
    printed.length = 0;
    clientParse(PROTOCOL_ICARO, (m) => {
      msgIo.msgWriteByte(m, svc_icaro_ext);
      msgIo.msgWriteShort(m, id);
      msgIo.msgWriteShort(m, length);
      for (let i = 0; i < length; i++) {
        // bytes that would misparse as svcs if the reader didn't skip them
        msgIo.msgWriteByte(m, i % 2 === 0 ? svc_print : 255);
      }
      msgIo.msgWriteByte(m, svc_print);
      msgIo.msgWriteString(m, "after\n");
    }, () => {
      assertEqual(printed.join(""), "after\n", `ext ${id}: next svc read`);
    });
  }
});

/**
 * Runs svReadClientMessage over one client message holding what `write`
 * puts in, queued on a loopback socket (loopback.ts) as a local client's
 * would be. Returns [its result, the client].
 */
function serverRead(write: Write): [ok: boolean, client: Client] {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    driver: net.netDrivers[0],
  };
  const sock = Object.assign(new net.NetSocket(), {
    receiveMessage: new Uint8Array(net_loop.LOOP_QUEUE_BYTES),
  });
  const sender = Object.assign(new net.NetSocket(), { driverdata: sock });
  const outgoing = {
    data: new Uint8Array(net_framing.NET_MAXMESSAGE),
    maxsize: net_framing.NET_MAXMESSAGE,
    cursize: 0,
    allowoverflow: false,
    overflowed: false,
  };
  write(outgoing);
  net_loop.loopSendMessage(sender, outgoing);
  const client = makeClient({
    active: true,
    netconnection: sock,
    outgoingSequence: 64, // past the frames clc_delta acknowledges
  });
  const restoreServer = SV_TestState({});
  try {
    // netInit sets this; these tests don't run it
    net.netDrivers[0] = fakeNetDriver({
      qGetMessage: net_loop.loopGetMessage,
    });
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
    net_framing.netMessage.maxsize = net_framing.NET_MAXMESSAGE;
    sizebuf.szClear(net_framing.netMessage);
    return [svReadClientMessage(client), client];
  } finally {
    net.netDrivers[0] = saved.driver;
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
    restoreServer();
  }
}

Deno.test("clc_icaro_ext is skipped by its length, and clc_delta is 96", () => {
  assertEqual(clc_delta, 96, "clc_delta");
  assertEqual(clc_icaro_ext, 127, "clc_icaro_ext");
  for (const length of [0, 9, 40000]) {
    const [ok, client] = serverRead((m) => {
      msgIo.msgWriteByte(m, clc_icaro_ext);
      msgIo.msgWriteShort(m, 0x8001);
      msgIo.msgWriteShort(m, length);
      for (let i = 0; i < length; i++) {
        msgIo.msgWriteByte(m, i % 2 === 0 ? clc_delta : 200);
      }
      msgIo.msgWriteByte(m, clc_delta);
      msgIo.msgWriteByte(m, 37);
      msgIo.msgWriteByte(m, clc_nop);
    });
    assertEqual(ok, true, `ext of ${length} bytes accepted`);
    assertEqual(client.deltaSequence, 37, `clc_delta after ${length} bytes`);
  }
});

Deno.test("an ICARO_EXT_PACKET is read to its end, whatever its length, with no progs hook", () => {
  for (const length of [0, 5, 1023, 1024, 4000]) {
    const [ok, client] = serverRead((m) => {
      msgIo.msgWriteByte(m, clc_icaro_ext);
      msgIo.msgWriteShort(m, ICARO_EXT_PACKET);
      msgIo.msgWriteShort(m, length);
      for (let i = 0; i < length; i++) {
        msgIo.msgWriteByte(m, i % 2 === 0 ? clc_delta : 200);
      }
      msgIo.msgWriteByte(m, clc_delta);
      msgIo.msgWriteByte(m, 41);
      msgIo.msgWriteByte(m, clc_nop);
    });
    assertEqual(ok, true, `a packet of ${length} bytes accepted`);
    assertEqual(client.deltaSequence, 41, `clc_delta after ${length} bytes`);
  }
});

Deno.test("a clc_icaro_ext past the end of the message drops the client", () => {
  const [ok] = serverRead((m) => {
    msgIo.msgWriteByte(m, clc_icaro_ext);
    msgIo.msgWriteShort(m, 1);
    msgIo.msgWriteShort(m, 3);
    msgIo.msgWriteByte(m, 0);
  });
  assertEqual(ok, false, "overrun refused");
  const [ok2] = serverRead((m) => msgIo.msgWriteByte(m, clc_icaro_ext));
  assertEqual(ok2, false, "truncated header refused");
  // QW's clc_delta number is not Icaro's
  const [ok3] = serverRead((m) => {
    msgIo.msgWriteByte(m, 5);
    msgIo.msgWriteByte(m, 1);
  });
  assertEqual(ok3, false, "clc 5 refused");
});

Deno.test("an svc_icaro_ext past the end of the message is a Host_Error", () => {
  expectParseError(
    PROTOCOL_ICARO,
    (m) => {
      msgIo.msgWriteByte(m, svc_icaro_ext);
      msgIo.msgWriteShort(m, 5);
      msgIo.msgWriteShort(m, 4);
      msgIo.msgWriteByte(m, 0);
      msgIo.msgWriteByte(m, 0);
      msgIo.msgWriteByte(m, 0);
    },
    "overruns",
    "short payload",
  );
  expectParseError(
    PROTOCOL_ICARO,
    (m) => {
      msgIo.msgWriteByte(m, svc_icaro_ext);
      msgIo.msgWriteByte(m, 5); // half an id
    },
    "overruns",
    "truncated header",
  );
});

Deno.test("a fast update reads short coords under 15; under PROTOCOL_ICARO only QuakeC's camera is read", () => {
  const U_ORIGIN1 = 1 << 1, U_ORIGIN3 = 1 << 3;
  clientParse(
    PROTOCOL_VERSION,
    (m) => {
      cls.signon = SIGNONS; // past the signon clParseUpdate completes
      msgIo.msgWriteByte(m, 128 | U_ORIGIN1 | U_ORIGIN3);
      msgIo.msgWriteByte(m, 20); // entity
      msgIo.msgWriteCoord16(m, -1234.5);
      msgIo.msgWriteCoord16(m, 2047.875);
    },
    () => {
      const org = clEntities[20].msgOrigins[0];
      assertEqual(org[0], -1234.5, "origin x");
      assertEqual(org[1], clEntities[20].baseline.origin[1], "origin y");
      assertEqual(org[2], 2047.875, "origin z");
    },
  );

  // what Hipnotic's ending writes for the player, then for its trigger:
  // SVC_UPDATEENTITY + 15, 64, the entity and its origin
  const camera = (m: SizeBufLike, num: number) => {
    msgIo.msgWriteByte(m, 128 + 15);
    msgIo.msgWriteByte(m, 64);
    msgIo.msgWriteShort(m, num);
    msgIo.msgWriteCoord(m, 5000.25);
    msgIo.msgWriteCoord(m, -300.5);
    msgIo.msgWriteCoord(m, 12);
  };
  clientParse(PROTOCOL_ICARO, (m) => {
    camera(m, 1);
    camera(m, 300);
  }, () => {
    for (const num of [1, 300]) {
      assertEqual(
        clEntities[num].origin.join(),
        "5000.25,-300.5,12",
        `entity ${num}`,
      );
    }
  });
  for (const num of [-1, MAX_EDICTS]) {
    expectParseError(
      PROTOCOL_ICARO,
      (m) => camera(m, num),
      "invalid number",
      `entity ${num}`,
    );
  }
  expectParseError(
    PROTOCOL_ICARO,
    (m) => {
      camera(m, 1);
      m.cursize -= 2;
    },
    "Bad server message",
    "a camera cut short",
  );

  // any other is as illegible as a corrupt stream: with another first byte,
  // and with the camera's first byte and other high bits
  for (const [first, second] of [[128 | U_ORIGIN1, 20], [128 + 15, 65]]) {
    expectParseError(
      PROTOCOL_ICARO,
      (m) => {
        msgIo.msgWriteByte(m, first);
        msgIo.msgWriteByte(m, second);
        msgIo.msgWriteCoord(m, 1);
      },
      "Illegible",
      `the fast update ${first} ${second}`,
    );
  }
});

// FitzQuake 666 and RMQ 999: hand-built messages in Ironwail's layouts
// (cl_parse.c, protocol.h). RMQ's coordinates and angles follow the PRFL_*
// flags svc_serverinfo carries; 666 has none.

/** int32 sixteenths (PRFL_INT32COORD) */
function writeCoordInt32(m: SizeBufLike, f: number): void {
  msgIo.msgWriteLong(m, Math.round(f * 16));
}

/** 16.8 fixed point (PRFL_24BITCOORD) */
function writeCoord24(m: SizeBufLike, whole: number, frac255: number): void {
  msgIo.msgWriteShort(m, whole);
  msgIo.msgWriteByte(m, frac255);
}

/** short angles (PRFL_SHORTANGLE) */
function writeAngleShort(m: SizeBufLike, a: number): void {
  msgIo.msgWriteShort(m, Math.round(a * 65536 / 360));
}

Deno.test("PROTOCOL_RMQ's flags pick Ironwail's coordinate and angle modes", () => {
  const savedProtocol = cl.protocol;
  const cases = [
    [PROTOCOL_FITZQUAKE, 0, MSG_COORD_16, MSG_ANGLE_8],
    [PROTOCOL_RMQ, 0, MSG_COORD_16, MSG_ANGLE_8],
    // demo3's flags
    [
      PROTOCOL_RMQ,
      PRFL_SHORTANGLE | PRFL_INT32COORD,
      MSG_COORD_INT32_16,
      MSG_ANGLE_16,
    ],
    [PROTOCOL_RMQ, PRFL_24BITCOORD, MSG_COORD_24, MSG_ANGLE_8],
    // float > int32 > 24-bit; float > short
    [
      PROTOCOL_RMQ,
      PRFL_FLOATCOORD | PRFL_INT32COORD | PRFL_24BITCOORD | PRFL_FLOATANGLE |
      PRFL_SHORTANGLE,
      MSG_COORD_FLOAT,
      MSG_ANGLE_FLOAT,
    ],
    [PROTOCOL_RMQ, PRFL_INT32COORD | PRFL_24BITCOORD, MSG_COORD_INT32_16, 0],
    [PROTOCOL_VERSION, 0, MSG_COORD_16, MSG_ANGLE_8],
    [PROTOCOL_ICARO, 0, MSG_COORD_FLOAT, MSG_ANGLE_16],
  ];
  try {
    for (const [protocol, flags, coordmode, anglemode] of cases) {
      assertEqual(clSetProtocol(protocol, flags), true, `${protocol} read`);
      assertEqual(
        msgState.msgCoordMode,
        coordmode,
        `${protocol}/${flags} coords`,
      );
      assertEqual(
        msgState.msgAngleMode,
        anglemode,
        `${protocol}/${flags} angles`,
      );
    }
  } finally {
    clSetProtocol(PROTOCOL_ICARO, 0);
    cl.protocol = savedProtocol;
  }
});

Deno.test("PROTOCOL_RMQ reads 24-bit, float and short-angle baselines", () => {
  // id's svc_spawnbaseline layout, with the flags' coordinates and angles
  type WriteAxis = (m: SizeBufLike, i: number) => void;
  const write = (
    m: SizeBufLike,
    num: number,
    coord: WriteAxis,
    angle: WriteAxis,
  ) => {
    msgIo.msgWriteByte(m, svc_spawnbaseline);
    msgIo.msgWriteShort(m, num);
    msgIo.msgWriteByte(m, 5); // model
    msgIo.msgWriteByte(m, 6); // frame
    msgIo.msgWriteByte(m, 0); // colormap
    msgIo.msgWriteByte(m, 2); // skin
    for (let i = 0; i < 3; i++) {
      coord(m, i);
      angle(m, i);
    }
  };
  clientParse(PROTOCOL_RMQ, (m) => {
    write(m, 40, (m, i) => writeCoord24(m, -9000 + i, 51), (m, i) => {
      byteAngle(m, i * 90);
    });
  }, () => {
    const b = clEntities[40].baseline;
    assertEqual(b.origin[0], Math.fround(-9000 + 51 / 255), "24-bit coord");
    assertEqual(b.origin[2], Math.fround(-8998 + 51 / 255), "24-bit coord");
    assertEqual(b.angles[1], 90, "byte angle");
    assertEqual(b.skin, 2, "skin");
  }, PRFL_24BITCOORD);
  clientParse(PROTOCOL_RMQ, (m) => {
    write(m, 41, (m, i) => msgIo.msgWriteFloat(m, 40000.5 * (i - 1)), (m) => {
      msgIo.msgWriteFloat(m, 12.25);
    });
  }, () => {
    const b = clEntities[41].baseline;
    assertEqual(b.origin[0], -40000.5, "float coord");
    assertEqual(b.origin[2], 40000.5, "float coord");
    assertEqual(b.angles[2], 12.25, "float angle");
  }, PRFL_FLOATCOORD | PRFL_FLOATANGLE);
});

Deno.test("svc_spawnbaseline2 reads FitzQuake's B_* fields under PROTOCOL_RMQ", () => {
  clientParse(PROTOCOL_RMQ, (m) => {
    msgIo.msgWriteByte(m, svc_spawnbaseline2);
    msgIo.msgWriteShort(m, 300);
    msgIo.msgWriteByte(m, B_LARGEMODEL | B_LARGEFRAME | B_ALPHA | B_SCALE);
    msgIo.msgWriteShort(m, 700); // model
    msgIo.msgWriteShort(m, 400); // frame
    msgIo.msgWriteByte(m, 0); // colormap
    msgIo.msgWriteByte(m, 3); // skin
    for (let i = 0; i < 3; i++) {
      writeCoordInt32(m, -5000.5 + i * 10000);
      writeAngleShort(m, -90 + i * 90);
    }
    msgIo.msgWriteByte(m, entAlphaEncode(0.5));
    msgIo.msgWriteByte(m, 32); // scale 2.0

    // with no B_* bits: id's byte model and frame, no alpha
    msgIo.msgWriteByte(m, svc_spawnbaseline2);
    msgIo.msgWriteShort(m, 301);
    msgIo.msgWriteByte(m, 0);
    msgIo.msgWriteByte(m, 9); // model
    msgIo.msgWriteByte(m, 8); // frame
    msgIo.msgWriteByte(m, 0);
    msgIo.msgWriteByte(m, 1);
    for (let i = 0; i < 3; i++) {
      writeCoordInt32(m, 1.0625);
      writeAngleShort(m, 45);
    }
  }, () => {
    const b = clEntities[300].baseline;
    assertEqual(b.modelindex, 700, "B_LARGEMODEL");
    assertEqual(b.frame, 400, "B_LARGEFRAME");
    assertEqual(b.skin, 3, "skin");
    assertEqual(b.origin[0], -5000.5, "int32 sixteenths");
    assertEqual(b.origin[2], 15000 - 0.5, "int32 sixteenths");
    assertEqual(b.angles[0], -90, "short angle");
    assertEqual(b.angles[2], 90, "short angle");
    assertEqual(b.alpha, entAlphaEncode(0.5), "B_ALPHA");
    const b2 = clEntities[301].baseline;
    assertEqual(b2.modelindex, 9, "byte model");
    assertEqual(b2.frame, 8, "byte frame");
    assertEqual(b2.origin[1], 1.0625, "int32 sixteenths");
    assertEqual(b2.angles[1], 45, "short angle");
    assertEqual(b2.alpha, ENTALPHA_DEFAULT, "no B_ALPHA");
    assertEqual(b.scale, 32, "B_SCALE");
    assertEqual(b2.scale, ENTSCALE_DEFAULT, "no B_SCALE");
  }, PRFL_SHORTANGLE | PRFL_INT32COORD);
});

Deno.test("svc_spawnstatic2 and svc_spawnstaticsound2 under PROTOCOL_FITZQUAKE", () => {
  clientParse(PROTOCOL_FITZQUAKE, (m) => {
    msgIo.msgWriteByte(m, svc_spawnstatic2);
    msgIo.msgWriteByte(m, B_LARGEFRAME | B_ALPHA | B_SCALE);
    msgIo.msgWriteByte(m, 4); // model: a byte without B_LARGEMODEL
    msgIo.msgWriteShort(m, 513); // frame
    msgIo.msgWriteByte(m, 0);
    msgIo.msgWriteByte(m, 1);
    for (let i = 0; i < 3; i++) {
      msgIo.msgWriteCoord16(m, -4000.5);
      byteAngle(m, 90);
    }
    msgIo.msgWriteByte(m, entAlphaEncode(0.25));
    msgIo.msgWriteByte(m, 8); // scale 0.5

    // a short sound index, short coords
    msgIo.msgWriteByte(m, svc_spawnstaticsound2);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord16(m, 100);
    msgIo.msgWriteShort(m, 300);
    msgIo.msgWriteByte(m, 255);
    msgIo.msgWriteByte(m, 64);

    // and id's spawnstaticsound: a byte
    msgIo.msgWriteByte(m, svc_spawnstaticsound);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord16(m, 100);
    msgIo.msgWriteByte(m, 3);
    msgIo.msgWriteByte(m, 255);
    msgIo.msgWriteByte(m, 64);
  }, () => {
    const ent = clStaticEntities[cl.numStatics - 1];
    assertEqual(ent.baseline.modelindex, 4, "static model");
    assertEqual(ent.frame, 513, "static frame");
    assertEqual(ent.skinnum, 1, "static skin after the short frame");
    assertEqual(ent.origin[1], -4000.5, "static origin");
    assertEqual(ent.angles[1], 90, "static angle");
    assertEqual(ent.alpha, entAlphaEncode(0.25), "static alpha");
    assertEqual(ent.scale, 8, "static B_SCALE");
  });
});

Deno.test("Fitz clientdata reads the SU_*2 high bytes after the active weapon", () => {
  const STATS = [
    STAT_WEAPON,
    STAT_ARMOR,
    STAT_AMMO,
    STAT_SHELLS,
    STAT_NAILS,
    STAT_ROCKETS,
    STAT_CELLS,
  ];
  const saved = STATS.map((s) => cl.stats[s]);
  try {
    clientParse(PROTOCOL_FITZQUAKE, (m) => {
      msgIo.msgWriteByte(m, svc_clientdata);
      msgIo.msgWriteShort(m, SU_ITEMS | SU_ARMOR | SU_WEAPON | SU_EXTEND1);
      msgIo.msgWriteByte(
        m,
        (SU_WEAPON2 | SU_ARMOR2 | SU_AMMO2 | SU_SHELLS2 | SU_NAILS2 |
          SU_ROCKETS2 | SU_CELLS2) >> 16,
      );
      msgIo.msgWriteLong(m, 1); // items
      msgIo.msgWriteByte(m, 10); // armor
      msgIo.msgWriteByte(m, 11); // weapon model
      msgIo.msgWriteShort(m, 100); // health
      msgIo.msgWriteByte(m, 12); // ammo
      for (let i = 0; i < 4; i++) msgIo.msgWriteByte(m, 13 + i);
      msgIo.msgWriteByte(m, 0); // active weapon
      for (let i = 0; i < 7; i++) msgIo.msgWriteByte(m, 1 + i); // *2
    }, () => {
      const expect = [11, 10, 12, 13, 14, 15, 16];
      for (let i = 0; i < STATS.length; i++) {
        assertEqual(
          cl.stats[STATS[i]],
          ((1 + i) << 8) | expect[i],
          `stat ${STATS[i]} high byte`,
        );
      }
    });
  } finally {
    STATS.forEach((s, i) => cl.stats[s] = saved[i]);
  }
});

Deno.test("a Fitz fast update reads U_EXTEND1, alpha, frame2, model2 and lerpfinish", () => {
  const savedMtime = [cl.mtime[0], cl.mtime[1]];
  const write = (m: SizeBufLike, model2: number, lerp: boolean) => {
    msgIo.msgWriteByte(m, 128 | U_MOREBITS | U_ORIGIN1 | U_ANGLE2 | U_FRAME);
    msgIo.msgWriteByte(m, (U_EXTEND1 | U_LONGENTITY | U_MODEL) >> 8);
    msgIo.msgWriteByte(
      m,
      (U_ALPHA | U_SCALE | U_FRAME2 | U_MODEL2 | (lerp ? U_LERPFINISH : 0)) >>
        16,
    );
    msgIo.msgWriteShort(m, 3000); // entity
    msgIo.msgWriteByte(m, 0x34); // model
    msgIo.msgWriteByte(m, 0x10); // frame
    writeCoordInt32(m, 6000.25);
    writeAngleShort(m, 270 - 360);
    msgIo.msgWriteByte(m, 77); // alpha
    msgIo.msgWriteByte(m, 40); // scale 2.5
    msgIo.msgWriteByte(m, 0x01); // frame2
    msgIo.msgWriteByte(m, model2);
    if (lerp) msgIo.msgWriteByte(m, 51);
  };
  try {
    clientParse(PROTOCOL_RMQ, (m) => {
      cls.signon = SIGNONS;
      cl.mtime[0] = 10;
      write(m, 0x02, true);
    }, () => {
      const ent = clEntities[3000];
      assertEqual(ent.msgOrigins[0][0], 6000.25, "int32 coord");
      assertEqual(ent.msgAngles[0][1], -90, "short angle");
      assertEqual(ent.frame, 0x110, "U_FRAME2");
      assertEqual(ent.model, cl.modelPrecache[0x234], "U_MODEL2");
      assertEqual(ent.alpha, 77, "U_ALPHA");
      assertEqual(ent.scale, 40, "U_SCALE");
      assertEqual(ent.lerpfinish, 10 + 51 / 255, "U_LERPFINISH");
      assertEqual((ent.lerpflags & LERP_FINISH) !== 0, true, "LERP_FINISH");
    }, PRFL_SHORTANGLE | PRFL_INT32COORD);

    clientParse(PROTOCOL_RMQ, (m) => {
      cls.signon = SIGNONS;
      write(m, 0x02, false);
    }, () => {
      const ent = clEntities[3000];
      assertEqual((ent.lerpflags & LERP_FINISH) !== 0, false, "cleared");
    }, PRFL_SHORTANGLE | PRFL_INT32COORD);

    // U_MODEL2 can't name a model past MAX_MODELS
    let error: unknown = null;
    try {
      clientParse(
        PROTOCOL_RMQ,
        (m) => {
          cls.signon = SIGNONS;
          write(m, 0xFF, false);
        },
        () => {},
        PRFL_SHORTANGLE | PRFL_INT32COORD,
      );
    } catch (e) {
      error = e;
    }
    if (!(error instanceof Error) || !error.message.includes("bad modnum")) {
      throw new Error("expected bad modnum, got " + error);
    }
  } finally {
    cl.mtime[0] = savedMtime[0];
    cl.mtime[1] = savedMtime[1];
  }
});

Deno.test("svc_fog, svc_bf and svc_skybox under FitzQuake's and Icaro's protocols", () => {
  if (cvarFindVar("gl_cshiftpercent_damage") === null) {
    vInit(); // registers "bf"
  }
  const bonus = cl.cshifts[CSHIFT_BONUS];
  const savedPercent = bonus.percent;
  const savedRenderer = clState.clRenderer;
  const savedAngles = [cl.viewangles[0], cl.viewangles[1], cl.viewangles[2]];
  const boxes: string[] = [];
  try {
    // svc_skybox asks for nothing else of the renderer
    clState.clRenderer = {
      session: {
        loadSkyBox: (name: string): void => {
          boxes.push(name);
        },
      },
    } as Renderer;
    for (const protocol of [PROTOCOL_FITZQUAKE, PROTOCOL_ICARO]) {
      bonus.percent = 0;
      boxes.length = 0;
      // Mods write these by hand with WriteByte: 37, 40 and 41, with
      // coordinates and angles (whose width follows the protocol) around them
      clientParse(protocol, (m) => {
        msgIo.msgWriteByte(m, 10); // svc_setangle
        for (const a of [45, 90, 135]) {
          if (protocol === PROTOCOL_ICARO) msgIo.msgWriteAngle(m, a);
          else byteAngle(m, a);
        }
        msgIo.msgWriteByte(m, 41); // svc_fog
        msgIo.msgWriteByte(m, 51); // density
        msgIo.msgWriteByte(m, 255);
        msgIo.msgWriteByte(m, 0);
        msgIo.msgWriteByte(m, 102);
        msgIo.msgWriteShort(m, 250); // time, hundredths
        msgIo.msgWriteByte(m, 40); // svc_bf
        msgIo.msgWriteByte(m, 37); // svc_skybox
        msgIo.msgWriteString(m, "night");
        msgIo.msgWriteByte(m, svc_spawnstaticsound);
        for (let i = 0; i < 3; i++) {
          if (protocol === PROTOCOL_ICARO) msgIo.msgWriteCoord(m, 100 + i);
          else msgIo.msgWriteCoord16(m, 100 + i);
        }
        msgIo.msgWriteByte(m, 1);
        msgIo.msgWriteByte(m, 255);
        msgIo.msgWriteByte(m, 64);
        msgIo.msgWriteByte(m, 10); // svc_setangle again, after them all
        for (const a of [90, 135, 45]) {
          if (protocol === PROTOCOL_ICARO) msgIo.msgWriteAngle(m, a);
          else byteAngle(m, a);
        }
      }, () => {
        const fog = fogGetState();
        assertEqual(fog.density, 51 / 255, "fog density");
        assertEqual(fog.red, 1, "fog red");
        assertEqual(fog.green, 0, "fog green");
        assertEqual(fog.blue, 102 / 255, "fog blue");
        assertEqual(fog.fadeTime, 2.5, "fog time");
        assertEqual(bonus.percent, 50, "bf");
        assertEqual(boxes.join(), "night", "skybox");
        assertEqual(Math.round(cl.viewangles[0]), 90, "the angles after");
        assertEqual(Math.round(cl.viewangles[2]), 45, "the angles after");
      });
    }
  } finally {
    bonus.percent = savedPercent;
    fogUpdate(0, 0.3, 0.3, 0.3, 0);
    clState.clRenderer = savedRenderer;
    for (let i = 0; i < 3; i++) cl.viewangles[i] = savedAngles[i];
  }
});

Deno.test("Nehahra's pictures are read, and dropped, under PROTOCOL_ICARO", () => {
  clientParse(PROTOCOL_ICARO, (m) => {
    msgIo.msgWriteByte(m, 35); // svcdp_showpic
    msgIo.msgWriteString(m, "slot");
    msgIo.msgWriteString(m, "gfx/pic");
    msgIo.msgWriteByte(m, 1);
    msgIo.msgWriteByte(m, 2);
    msgIo.msgWriteByte(m, 36); // svcdp_hidepic
    msgIo.msgWriteString(m, "slot");
    msgIo.msgWriteByte(m, 1); // svc_nop
  }, () => {});
});

Deno.test("svc_botchat and the rerelease's numbers are illegible under Icaro's and RMQ's protocols", () => {
  for (const protocol of [PROTOCOL_ICARO, PROTOCOL_RMQ]) {
    for (const svc of [38, 45, 47, 48, 49]) {
      let error: unknown = null;
      try {
        clientParse(protocol, (m) => msgIo.msgWriteByte(m, svc), () => {});
      } catch (e) {
        error = e;
      }
      if (!(error instanceof Error) || !error.message.includes("Illegible")) {
        throw new Error(`svc ${svc} under ${protocol}: got ${error}`);
      }
    }
  }
});

Deno.test("protocol 15 reads FitzQuake's svcs and Nehahra's pictures", () => {
  clientParse(PROTOCOL_VERSION, (m) => {
    msgIo.msgWriteByte(m, 35); // svcdp_showpic
    msgIo.msgWriteString(m, "slot");
    msgIo.msgWriteString(m, "gfx/pic");
    msgIo.msgWriteByte(m, 1);
    msgIo.msgWriteByte(m, 2);
    msgIo.msgWriteByte(m, 36); // svcdp_hidepic
    msgIo.msgWriteString(m, "slot");
    msgIo.msgWriteByte(m, 41); // svc_fog
    for (const v of [20, 80, 80, 80]) msgIo.msgWriteByte(m, v);
    msgIo.msgWriteShort(m, 100);
    msgIo.msgWriteByte(m, 1); // svc_nop
  }, () => {});
});

// The numbers are written out, not by constant, so that a wrong constant
// shows: DarkPlaces' 60 is the trail, 61 the point with velocity and count,
// 62 the point without
Deno.test("DP's precache and particle svcs are read under every protocol", () => {
  for (
    const protocol of [
      PROTOCOL_VERSION,
      PROTOCOL_FITZQUAKE,
      PROTOCOL_RMQ,
      PROTOCOL_ICARO,
    ]
  ) {
    clientParse(protocol, (m) => {
      // 16-bit eighths, but under PROTOCOL_ICARO's float32 (8 either way)
      const coords = (n: number) => {
        for (let i = 0; i < n; i++) {
          if (protocol === PROTOCOL_ICARO) msgIo.msgWriteCoord(m, 8);
          else msgIo.msgWriteShort(m, 64);
        }
      };
      msgIo.msgWriteByte(m, 54); // svcdp_precache, a particle
      msgIo.msgWriteShort(m, 0x4001);
      msgIo.msgWriteString(m, "effectinfo.TE_SPARK");
      msgIo.msgWriteByte(m, 60); // trail: entity, effect, start, end
      msgIo.msgWriteShort(m, 1);
      msgIo.msgWriteShort(m, 1);
      coords(6);
      msgIo.msgWriteByte(m, 61); // point: effect, origin, velocity, count
      msgIo.msgWriteShort(m, 1);
      coords(6);
      msgIo.msgWriteShort(m, 10);
      msgIo.msgWriteByte(m, 62); // point1: effect, origin
      msgIo.msgWriteShort(m, 1);
      coords(3);
      msgIo.msgWriteByte(m, 1); // svc_nop
    }, () => {});
  }
});

/** An entity with every field of a baseline delta set */
function fullState() {
  const state = new EntityState();
  state.modelindex = MAX_MODELS - 1;
  state.frame = 777; // past a byte: PE_FRAME2
  state.colormap = 3;
  state.skin = 1;
  state.effects = 8;
  state.alpha = entAlphaEncode(0.25);
  state.scale = 40;
  state.lerpFinish = 100;
  state.trailEffect = 7;
  state.emitEffect = 9;
  state.pushStop = 2;
  state.solid = PS_BOX;
  for (let i = 0; i < 3; i++) {
    state.origin[i] = -6000;
    state.angles[i] = 90;
    state.mins[i] = -16;
    state.maxs[i] = 16;
  }
  return state;
}

Deno.test("svc_icaro_baseline and svc_icaro_static are deltas from nothing", () => {
  const signon = makeMsg(256);
  svWriteDeltaFromNull(fullState(), signon);
  assertEqual(signon.cursize, SV_DELTA_MAX_BYTES, "every field at once");

  clientParse(
    PROTOCOL_ICARO,
    (m) => {
      // every field, then an empty one over it
      msgIo.msgWriteByte(m, svc_icaro_baseline);
      msgIo.msgWriteShort(m, 9999);
      svWriteDeltaFromNull(fullState(), m);
      msgIo.msgWriteByte(m, svc_icaro_baseline);
      msgIo.msgWriteShort(m, 9998);
      svWriteDeltaFromNull(fullState(), m);
      msgIo.msgWriteByte(m, svc_icaro_baseline);
      msgIo.msgWriteShort(m, 9998);
      svWriteDeltaFromNull(new EntityState(), m);
      msgIo.msgWriteByte(m, svc_icaro_static);
      svWriteDeltaFromNull(fullState(), m);
    },
    () => {
      const full = clEntities[9999].baseline;
      for (
        const key of [
          "modelindex",
          "frame",
          "colormap",
          "skin",
          "effects",
          "solid",
          "alpha",
          "scale",
          "lerpFinish",
          "trailEffect",
          "emitEffect",
          "pushStop",
        ] as const
      ) {
        assertEqual(full[key], fullState()[key], "baseline " + key);
        assertEqual(
          clEntities[9998].baseline[key],
          new EntityState()[key],
          "cleared " + key,
        );
      }
      assertEqual(full.origin[2], -6000, "baseline origin");
      assertEqual(full.angles[1], 90, "baseline angle");
      assertEqual(full.maxs[2], 16, "baseline box");
    },
  );
});

// pfMakestatic's and pfAmbientsound's messages
Deno.test("Icaro's statics read short indexes, frames and alpha", () => {
  clientParse(
    PROTOCOL_ICARO,
    (m) => {
      msgIo.msgWriteByte(m, svc_icaro_static);
      svWriteDeltaFromNull(fullState(), m);

      msgIo.msgWriteByte(m, svc_spawnstaticsound2);
      for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(m, 7000);
      msgIo.msgWriteShort(m, 1500);
      msgIo.msgWriteByte(m, 255);
      msgIo.msgWriteByte(m, 64);
    },
    () => {
      const ent = clStaticEntities[cl.numStatics - 1];
      assertEqual(ent.baseline.modelindex, MAX_MODELS - 1, "static model");
      assertEqual(ent.frame, 777, "static frame");
      assertEqual(ent.skinnum, 1, "static skin after the short frame");
      assertEqual(ent.origin[1], -6000, "static origin");
      assertEqual(ent.alpha, entAlphaEncode(0.25), "static alpha");
      assertEqual(ent.scale, 40, "static scale");
      assertEqual(ent.effects, 8, "static effects");
      assertEqual(ent.emiteffectnum, 9, "static emit effect");
    },
  );
});

// QuakeC writes these three with WriteByte and friends, in id's layout, with
// the stream's coordinates
Deno.test("QuakeC's static, sound and baseline in id's layout parse under PROTOCOL_ICARO", () => {
  const entity: Write = (m) => {
    msgIo.msgWriteByte(m, 9); // model
    msgIo.msgWriteByte(m, 2); // frame
    msgIo.msgWriteByte(m, 0); // colormap
    msgIo.msgWriteByte(m, 1); // skin
    for (let i = 0; i < 3; i++) {
      msgIo.msgWriteCoord(m, 5000);
      msgIo.msgWriteAngle(m, 0);
    }
  };
  clientParse(PROTOCOL_ICARO, (m) => {
    msgIo.msgWriteByte(m, svc_spawnbaseline);
    msgIo.msgWriteShort(m, 30);
    entity(m);
    msgIo.msgWriteByte(m, svc_spawnstatic);
    entity(m);
    msgIo.msgWriteByte(m, svc_spawnstaticsound);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(m, 5000);
    msgIo.msgWriteByte(m, 3);
    msgIo.msgWriteByte(m, 255);
    msgIo.msgWriteByte(m, 64);
    // read only if the three above took their own bytes and no more
    msgIo.msgWriteByte(m, svc_serversequence);
    msgIo.msgWriteLong(m, 777);
    msgIo.msgWriteByte(m, 0); // the age of its base
  }, () => {
    assertEqual(clEntities[30].baseline.modelindex, 9, "baseline model");
    const ent = clStaticEntities[cl.numStatics - 1];
    assertEqual(ent.baseline.modelindex, 9, "static model");
    assertEqual(ent.frame, 2, "static frame");
    assertEqual(ent.origin[0], 5000, "static origin");
    assertEqual(clGetServerSequence(), 777, "sequence");
  });
});

// packet entities

const NUMBERS = [1023, 1024, 8191, 9999, MAX_EDICTS - 1];

function fillPacket(
  p: InstanceType<typeof PacketEntities>,
  alpha: number[],
): void {
  p.numEntities = NUMBERS.length;
  for (let i = 0; i < NUMBERS.length; i++) {
    const s = new EntityState();
    s.number = NUMBERS[i];
    s.modelindex = 256 + i * 900;
    s.frame = 7;
    s.origin[0] = 5000.5 + i;
    s.origin[1] = -12000.25;
    s.origin[2] = 30000 - i * 0.125;
    s.angles[1] = 90;
    s.alpha = alpha[i];
    p.store(i, s);
  }
}

function withServerEdicts(fn: () => void): void {
  const oldSV = serverState.sv;
  try {
    serverState.sv = newServer({
      maxEdicts: MAX_EDICTS,
      numEdicts: MAX_EDICTS,
      edicts: prAllocEdicts(64, 105),
    });
    fn();
  } finally {
    serverState.sv = oldSV;
  }
}

Deno.test("packet entities carry 15-bit numbers, short models, wide coords and alpha", () => {
  withServerEdicts(() => {
    const first = new PacketEntities();
    fillPacket(first, [0, 128, ENTALPHA_ZERO, ENTALPHA_ONE, 2]);
    const full = makeMsg(2048);
    svEmitPacketEntities(makeClient({ deltaSequence: -1 }), first, full);
    assertEqual(first.numEntities, NUMBERS.length, "server sent every entity");

    // the next frame deltas from the first: alpha changes alone on one
    // entity, another is removed
    const second = new PacketEntities();
    fillPacket(second, [0, 200, ENTALPHA_ZERO, ENTALPHA_ONE, 2]);
    second.copy(2, second, 3);
    second.copy(3, second, 4);
    second.numEntities = 4; // 8191 is gone
    const client = makeClient({
      deltaSequence: 10,
      outgoingSequence: 11,
    });
    client.frames[10].entities = first;
    const delta = makeMsg(2048);
    svEmitPacketEntities(client, second, delta);

    clientParse(PROTOCOL_ICARO, (m) => {
      cls.signon = SIGNONS;
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, 10);
      msgIo.msgWriteByte(m, 0); // the age of its base
      copyInto(m, full);
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, 11);
      msgIo.msgWriteByte(m, 1); // the age of its base
      copyInto(m, delta);
    }, () => {
      const a = clGetEntityFrame(10).packetEntities;
      assertEqual(a.numEntities, NUMBERS.length, "full update entity count");
      for (let i = 0; i < NUMBERS.length; i++) {
        const s = a.load(i, new EntityState());
        const w = first.load(i, new EntityState());
        assertEqual(s.number, w.number, `number ${i}`);
        assertEqual(s.modelindex, w.modelindex, `model ${i}`);
        assertEqual(s.origin[0], w.origin[0], `origin x ${i}`);
        assertEqual(s.origin[1], w.origin[1], `origin y ${i}`);
        assertEqual(s.origin[2], w.origin[2], `origin z ${i}`);
        assertEqual(s.alpha, w.alpha, `alpha ${i}`);
      }

      const b = clGetEntityFrame(11).packetEntities;
      assertEqual(b.numEntities, 4, "delta entity count");
      assertEqual(
        [...Array(4).keys()].map((i) => b.number[i]).join(","),
        [1023, 1024, 9999, MAX_EDICTS - 1].join(","),
        "delta numbers",
      );
      assertEqual(b.alpha[1], 200, "alpha-only change");
      assertEqual(b.origin[3], 5001.5, "unchanged origin kept");
      assertEqual(
        b.modelindex[3],
        256 + 4 * 900,
        "unchanged model kept",
      );
      if (clEntities.length < MAX_EDICTS) {
        throw new Error(
          `cl_entities did not grow to ${MAX_EDICTS}: ${clEntities.length}`,
        );
      }
    });
  });
});

Deno.test("packet entities send frames above 255 with PE_FRAME2", () => {
  withServerEdicts(() => {
    const FIRST = [300, 7, 1000, 255, 256];
    // 300 -> 44 has the same low byte: PE_FRAME alone must clear the
    // high byte. 7 is unchanged, so 1023's frame isn't sent at all.
    const SECOND = [44, 7, 1001, 256, 4095];

    const first = new PacketEntities();
    fillPacket(first, [0, 0, 0, 0, 0]);
    for (let i = 0; i < FIRST.length; i++) first.frame[i] = FIRST[i];
    const full = makeMsg(2048);
    svEmitPacketEntities(makeClient({ deltaSequence: -1 }), first, full);

    const second = new PacketEntities();
    fillPacket(second, [0, 0, 0, 0, 0]);
    for (let i = 0; i < SECOND.length; i++) second.frame[i] = SECOND[i];
    const client = makeClient({
      deltaSequence: 20,
      outgoingSequence: 21,
    });
    client.frames[20].entities = first;
    const delta = makeMsg(2048);
    svEmitPacketEntities(client, second, delta);

    clientParse(PROTOCOL_ICARO, (m) => {
      cls.signon = SIGNONS;
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, 20);
      msgIo.msgWriteByte(m, 0); // the age of its base
      copyInto(m, full);
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, 21);
      msgIo.msgWriteByte(m, 1); // the age of its base
      copyInto(m, delta);
    }, () => {
      const a = clGetEntityFrame(20).packetEntities;
      const b = clGetEntityFrame(21).packetEntities;
      for (let i = 0; i < FIRST.length; i++) {
        assertEqual(a.frame[i], FIRST[i], `full frame ${i}`);
        assertEqual(b.frame[i], SECOND[i], `delta frame ${i}`);
        assertEqual(
          b.origin[3 * i + 1],
          -12000.25,
          `origin after the frame ${i}`,
        );
      }
    });
  });
});

Deno.test("ED_Alloc grows sv.edicts past its initial size and ED_Free resets alpha", () => {
  const oldSV = serverState.sv;
  const oldSVS = serverState.svs;
  try {
    const s = newServer({
      maxEdicts: 2000,
      numEdicts: 2,
      reservedEdicts: 2,
      edicts: prAllocEdicts(8, 105, 2000),
    });
    serverState.sv = s;
    let last = edAlloc();
    for (let i = 1; i < 1030; i++) last = edAlloc();
    assertEqual(s.numEdicts, 1032, "num_edicts after 1030 allocations");
    assertEqual(last.index, 1031, "last allocated edict number");
    assertExists(s.edicts, "the edict table");
    assertEqual(s.edicts[1031], last, "edict stored at its number");
    // C's fixed array always has the edict after the last one
    if (s.edicts.length < 1033) {
      throw new Error(
        `prNextEdict of the last edict is missing: ${s.edicts.length}`,
      );
    }

    last.alpha = 128;
    edFree(last);
    assertEqual(last.alpha, ENTALPHA_DEFAULT, "ED_Free resets alpha");

    // Ironwail's message names the cvar that raises the cap
    s.maxEdicts = s.numEdicts;
    assertEqual(edAlloc(), last, "the freed edict is reused first");
    let error: unknown = null;
    const oldHostError = progsDeps.hostError;
    progsDeps.hostError = (m) => {
      throw new Error(m);
    };
    try {
      edAlloc();
    } catch (e) {
      error = e;
    } finally {
      progsDeps.hostError = oldHostError;
    }

    if (
      !(error instanceof Error) || !error.message.includes("max_edicts is 1032")
    ) {
      throw new Error(
        'expected "no free edicts (max_edicts is 1032)", got ' + error,
      );
    }
  } finally {
    serverState.sv = oldSV;
    serverState.svs = oldSVS;
  }
});

// sounds, clientdata and playerinfo

Deno.test("svc_sound uses SND_LARGEENTITY and SND_LARGESOUND past 8191 and 255", () => {
  const oldProgsSV = serverState.sv;
  const oldPrecache = sv.soundPrecache;
  const oldNum = sv.numEdicts;
  const oldMax = sv.maxEdicts;
  const savedDatagram = {
    data: sv.datagram.data,
    maxsize: sv.datagram.maxsize,
    cursize: sv.datagram.cursize,
  };
  const savedShownet = cl_shownet.value;
  const savedClPrecache = cl.soundPrecache[1300];

  try {
    serverState.sv = sv;
    sv.numEdicts = 9001;
    sv.maxEdicts = MAX_EDICTS;
    // svStartSound's lookup stops at the first empty slot
    sv.soundPrecache = new Array(2048).fill(null);
    for (let i = 1; i < 1300; i++) sv.soundPrecache[i] = "test/s" + i + ".wav";
    sv.soundPrecache[1300] = "test/large.wav";
    sv.datagram.data = new Uint8Array(256);
    sv.datagram.maxsize = 256;
    sv.datagram.cursize = 0;

    const entity = new Edict(9000, 105);
    entity.v.origin[0] = 6000;
    svStartSound(entity, 5, "test/large.wav", 255, 1);
    assertEqual(sv.datagram.data[0], svc_sound, "svc_sound written");
    assertEqual(
      sv.datagram.data[1],
      SND_LARGEENTITY | SND_LARGESOUND,
      "field mask",
    );

    cl.soundPrecache[1300] = { name: "test/large.wav", cache: null };
    cl_shownet.value = 2; // clParseStartSoundPacket prints what it parsed
    printed.length = 0;
    clientParse(PROTOCOL_ICARO, (m) => copyInto(m, sv.datagram), () => {});
    const line = printed.find((s) => s.startsWith("svc_sound:"));
    assertEqual(
      line,
      "svc_sound: test/large.wav (num=1300 ent=9000 ch=5)\n",
      "parsed sound",
    );
  } finally {
    serverState.sv = oldProgsSV;
    sv.soundPrecache = oldPrecache;
    sv.numEdicts = oldNum;
    sv.maxEdicts = oldMax;
    sv.datagram.data = savedDatagram.data;
    sv.datagram.maxsize = savedDatagram.maxsize;
    sv.datagram.cursize = savedDatagram.cursize;
    cl_shownet.value = savedShownet;
    cl.soundPrecache[1300] = savedClPrecache;
  }
});

// The server side (a short weapon field) is in client_data_test.ts
Deno.test("clientdata SU_WEAPON is a short under PROTOCOL_ICARO and a byte under 15", () => {
  const savedWeapon = cl.stats[STAT_WEAPON];
  const write = (m: SizeBufLike, icaro: boolean, model: number) => {
    msgIo.msgWriteByte(m, svc_clientdata);
    if (icaro) {
      // revision 21: the fields in bit order, from the defaults
      msgIo.msgWriteShort(m, SU_HEALTH | SU_ITEMS | SU_WEAPON);
      msgIo.msgWriteShort(m, 100); // health
      msgIo.msgWriteLong(m, 1); // items
      msgIo.msgWriteShort(m, model);
      return;
    }
    msgIo.msgWriteShort(m, SU_ITEMS | SU_WEAPON);
    msgIo.msgWriteLong(m, 1); // items
    msgIo.msgWriteByte(m, model);
    msgIo.msgWriteShort(m, 100); // health
    for (let i = 0; i < 6; i++) msgIo.msgWriteByte(m, 0); // ammo, 4 ammo counts, activeweapon
  };

  try {
    clientParse(
      PROTOCOL_ICARO,
      (m) => write(m, true, 3000),
      () => assertEqual(cl.stats[STAT_WEAPON], 3000, "ICARO weapon model"),
    );
    clientParse(
      PROTOCOL_VERSION,
      (m) => write(m, false, 200),
      () => assertEqual(cl.stats[STAT_WEAPON], 200, "NQ weapon model"),
    );
  } finally {
    cl.stats[STAT_WEAPON] = savedWeapon;
  }
});

Deno.test("svc_playerinfo carries a short model index and wide coords", () => {
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldPrecache = sv.modelPrecache;
  const oldTime = sv.time;
  const edicts = prAllocEdicts(3, 105);

  try {
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 1;
    const ent = edicts[1];
    ent.v.modelindex = 3001;
    ent.v.health = 100;
    ent.v.origin[0] = -7000.5;
    ent.v.origin[1] = 9000;
    svs.clients = [makeClient({ active: true, spawned: true, edict: ent })];
    const msg = makeMsg(200);
    svWritePlayersToClient(svs.clients[0], ent, new Uint8Array([1]), msg);

    clientParse(PROTOCOL_ICARO, (m) => {
      cl.maxclients = 1;
      copyInto(m, msg);
    }, () => {
      const p = clGetPredictedPlayer(0);
      assertExists(p, "player 0");
      assertEqual(p.modelindex, 3001, "player model");
      assertEqual(p.origin[0], -7000.5, "player origin x");
      assertEqual(p.origin[1], 9000, "player origin y");
    });
  } finally {
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    sv.modelPrecache = oldPrecache;
    sv.time = oldTime;
  }
});

// svWriteClientdataToMessage needs a progs: no fields, an empty string
// table, serverflags 0 (as client_data_test.ts sets up)
function withClientdataProgs(ent: Edict, fn: () => void): void {
  const saved = {
    fielddefs: qcvm.prFielddefs,
    globals: qcvm.prGlobalStruct,
    strings: qcvm.prStringsData,
    player: svUser.svPlayer,
    precache: sv.modelPrecache,
  };
  try {
    qcvm.prFielddefs = [];
    prSetStringsData(new TextEncoder().encode("\0"));
    qcvm.prGlobalStruct = zeroedGlobals();
    sv.modelPrecache = [""];
    svUser.svPlayer = ent;
    fn();
  } finally {
    qcvm.prFielddefs = saved.fielddefs;
    qcvm.prGlobalStruct = saved.globals;
    prSetStringsData(saved.strings);
    sv.modelPrecache = saved.precache;
    svUser.svPlayer = saved.player;
  }
}

Deno.test("clientdata's weapon frame is a short and SU_ICARO_WEAPONALPHA rides on SU_EXTEND1", () => {
  const ent = new Edict(1, 105);
  ent.v.view_ofs[2] = 22; // DEFAULT_VIEWHEIGHT
  const savedFrame = cl.stats[STAT_WEAPONFRAME];
  const savedAlpha = cl.viewent.alpha;

  const write = (weaponframe: number, alpha: number) => {
    ent.v.weaponframe = weaponframe;
    ent.alpha = alpha;
    const msg = makeMsg(64);
    withClientdataProgs(ent, () => svWriteClientdataToMessage(ent, msg));
    return msg;
  };

  try {
    // revision 21: a short weapon frame, and the alpha in bits 16 to 23
    const wide = write(513, 128);
    const bits = wide.data[1] | (wide.data[2] << 8);
    assertEqual(bits, SU_EXTEND1 | SU_WEAPONFRAME, "short bits");
    assertEqual(wide.data[3], SU_ICARO_WEAPONALPHA >> 16, "extend byte");
    assertEqual(wide.cursize, 7, "svc, bits, extend, frame, alpha");
    clientParse(PROTOCOL_ICARO, (m) => copyInto(m, wide), () => {
      assertEqual(cl.stats[STAT_WEAPONFRAME], 513, "weaponframe above 255");
      assertEqual(cl.viewent.alpha, 128, "view model alpha");
    });

    // an opaque view model: no extend byte, and it goes back to
    // ENTALPHA_DEFAULT
    const narrow = write(3, ENTALPHA_DEFAULT);
    assertEqual(narrow.data[2] & 0x80, 0, "no SU_EXTEND1");
    clientParse(PROTOCOL_ICARO, (m) => copyInto(m, narrow), () => {
      assertEqual(cl.stats[STAT_WEAPONFRAME], 3, "weaponframe");
      assertEqual(cl.viewent.alpha, ENTALPHA_DEFAULT, "view model alpha reset");
    });

    const alphaOnly = write(0, ENTALPHA_ONE);
    clientParse(PROTOCOL_ICARO, (m) => copyInto(m, alphaOnly), () => {
      assertEqual(cl.stats[STAT_WEAPONFRAME], 0, "no weaponframe");
      assertEqual(cl.viewent.alpha, ENTALPHA_ONE, "alpha alone");
    });
  } finally {
    cl.stats[STAT_WEAPONFRAME] = savedFrame;
    cl.viewent.alpha = savedAlpha;
  }
});

Deno.test("another player's usercmd carries the jump button while it can act", () => {
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldPrecache = sv.modelPrecache;
  const oldTime = sv.time;
  const edicts = prAllocEdicts(3, 105);

  try {
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 2;
    for (const e of [edicts[1], edicts[2]]) {
      e.v.modelindex = 1;
      e.v.health = 100;
      e.numLeafs = 1;
      e.leafnums[0] = 0; // the one leaf in the PVS below
    }
    svs.clients = [edicts[1], edicts[2]].map((edict) =>
      makeClient({ active: true, spawned: true, edict, localtime: 1 })
    );
    const { last } = svs.clients[1].move;
    last.angles[1] = 90;
    last.forwardmove = 200;

    const cases = [
      // button0, button2, flags, waterlevel, health, buttons sent
      [0, 1, FL_JUMPRELEASED, 0, 100, 2, "pressed, not yet used"],
      [1, 0, FL_JUMPRELEASED, 0, 100, 0, "attack is not sent"],
      [0, 1, 0, 0, 100, 0, "held after the jump"],
      [0, 1, 0, 2, 100, 2, "swimming"],
      [0, 1, FL_JUMPRELEASED, 0, 0, 0, "dead"],
    ] as const;
    for (const [b0, b2, flags, water, health, buttons, what] of cases) {
      Object.assign(edicts[2].v, {
        button0: b0,
        button2: b2,
        flags,
        waterlevel: water,
        health,
      });
      const msg = makeMsg(200);
      svWritePlayersToClient(
        svs.clients[0],
        edicts[1],
        new Uint8Array([3]),
        msg,
      );
      clientParse(
        PROTOCOL_ICARO,
        (m) => {
          cl.maxclients = 2;
          copyInto(m, msg);
        },
        () => {
          const p = clGetPredictedPlayer(1);
          assertExists(p, "player 1");
          assertEqual(p.cmd.buttons, buttons, what);
          assertEqual(p.cmd.forwardmove, 200, `${what}: forwardmove`);
        },
      );
    }
  } finally {
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    sv.modelPrecache = oldPrecache;
    sv.time = oldTime;
  }
});

Deno.test("svc_playerinfo carries short frames and PF_ALPHA", () => {
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldPrecache = sv.modelPrecache;
  const oldTime = sv.time;
  const edicts = prAllocEdicts(4, 105);

  try {
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 2;
    const self = edicts[1], other = edicts[2];
    for (const e of [self, other]) {
      e.v.modelindex = 1;
      e.v.health = 100;
      e.v.mins[2] = -24;
    }
    self.v.frame = 400;
    self.v.weaponframe = 600;
    self.alpha = 64;
    other.v.frame = 12;
    svs.clients = [self, other].map((edict) =>
      makeClient({ active: true, spawned: true, edict })
    );
    other.numLeafs = 1;
    other.leafnums[0] = 0;
    const msg = makeMsg(400);
    svWritePlayersToClient(svs.clients[0], self, new Uint8Array([1]), msg);
    const flags = playerFlags(msg);
    assertEqual(
      flags & PF_ALPHA,
      PF_ALPHA,
      "PF_ALPHA on the translucent player",
    );

    clientParse(PROTOCOL_ICARO, (m) => {
      cl.maxclients = 2;
      copyInto(m, msg);
    }, () => {
      const p = clGetPredictedPlayer(0);
      assertExists(p, "player 0");
      assertEqual(p.frame, 400, "player frame");
      assertEqual(p.weaponframe, 600, "player weaponframe");
      assertEqual(p.alpha, 64, "player alpha");
      const q = clGetPredictedPlayer(1);
      assertExists(q, "player 1");
      assertEqual(q.frame, 12, "other frame");
      assertEqual(q.alpha, ENTALPHA_DEFAULT, "other alpha");
    });
  } finally {
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    sv.modelPrecache = oldPrecache;
    sv.time = oldTime;
  }
});

Deno.test("svc_playerinfo with every extension field set at once reads each back, and uses each bit once", async () => {
  const { prExtfields } = await import("../../../src/vm/edict.ts");
  const protocol = await import("../../../src/net/protocol/protocol_defs.ts");
  const snap = await import("../../../src/net/protocol/snapshot_state.ts");
  const { clPlayerColormodOf, clEntityScale, clEntityLerpFinish } =
    await import(
      "../../../src/client/net/parse/entity_ext.ts"
    );
  const { clEntityTrailEffect, clEntityEmitEffect } = await import(
    "../../../src/client/slots.ts"
  );
  const { colormodEncode, entScaleEncode } = await import(
    "../../../src/sim/limits.ts"
  );
  // the PF_* bits are all different, and PF_KNOWN holds each of them
  const bits = Object.entries(protocol).filter((
    entry,
  ): entry is [string, number] => {
    const [k, v] = entry;
    return k.startsWith("PF_") && k !== "PF_KNOWN" && k !== "PF_STATE" &&
      typeof v === "number" && (v & (v - 1)) === 0 && v !== 0;
  });
  let seen = 0;
  for (const [k, v] of bits) {
    assertEqual((seen & v) === 0, true, k + " shares its bit");
    seen |= v;
    assertEqual((protocol.PF_KNOWN & v) !== 0, true, k + " is in PF_KNOWN");
  }
  assertEqual(
    (protocol.PF_COLORMOD | protocol.PF_SIZE) >>> 0,
    (1 << 26) | (1 << 27),
    "revision 23's bit 26 and revision 25's bit 27",
  );
  // the player's fields do not overlap in a slot (ints, then floats)
  assertEqual(snap.PS_COLORMOD < snap.PS_MINS, true, "colormod before the box");
  assertEqual(snap.PS_MINS + 3 <= snap.PS_MAXS, true, "mins, then maxs");
  assertEqual(snap.PS_MAXS + 3 <= snap.PS_FIELDS, true, "all in a slot");

  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldPrecache = sv.modelPrecache;
  const oldTime = sv.time;
  const saved = [
    prExtfields.scale,
    prExtfields.colormod,
    prExtfields.traileffectnum,
    prExtfields.emiteffectnum,
  ];
  const edicts = prAllocEdicts(3, 105);
  try {
    prExtfields.colormod = 90; // three floats
    prExtfields.scale = 100;
    prExtfields.traileffectnum = 101;
    prExtfields.emiteffectnum = 102;
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 1;
    const ent = edicts[1];
    ent.v.modelindex = 1;
    ent.v.health = 100;
    ent.v.frame = 400;
    ent.v.weaponframe = 600;
    ent.v.nextthink = 1.5;
    ent.sendinterval = true;
    ent.alpha = 64;
    ent.v.mins.set([-16, -16, -24]);
    ent.v.maxs.set([16, 16, 12.5]);
    const fields = ent._fieldAccessor;
    fields.setFloat(90, 0.25);
    fields.setFloat(91, 0.5);
    fields.setFloat(92, 1);
    fields.setFloat(100, 2);
    fields.setFloat(101, 3);
    fields.setFloat(102, 4);
    svs.clients = [makeClient({ active: true, spawned: true, edict: ent })];
    const msg = makeMsg(300);
    svWritePlayersToClient(svs.clients[0], ent, new Uint8Array([1]), msg);
    const flags = playerFlags(msg);
    for (
      const name of [
        "PF_ALPHA",
        "PF_SCALE",
        "PF_LERPFINISH",
        "PF_TRAILEFFECT",
        "PF_EMITEFFECT",
        "PF_COLORMOD",
        "PF_SIZE",
      ] as const
    ) {
      assertEqual((flags & protocol[name]) !== 0, true, name + " is sent");
    }
    assertEqual((flags & ~protocol.PF_KNOWN) === 0, true, "only known bits");

    clientParse(PROTOCOL_ICARO, (m) => {
      cl.maxclients = 1;
      copyInto(m, msg);
    }, () => {
      const p = clGetPredictedPlayer(0);
      assertExists(p, "player 0");
      assertEqual(p.frame, 400, "frame");
      assertEqual(p.weaponframe, 600, "weaponframe");
      assertEqual(p.alpha, 64, "alpha");
      assertEqual(Array.from(p.mins).join(), "-16,-16,-24", "mins");
      assertEqual(Array.from(p.maxs).join(), "16,16,12.5", "maxs");
      assertEqual(
        clPlayerColormodOf(1),
        colormodEncode(0.25, 0.5, 1),
        "colormod",
      );
      assertEqual(clEntityScale(1), entScaleEncode(2), "scale");
      assertEqual(clEntityLerpFinish(1) > 0, true, "lerpfinish");
      assertEqual(clEntityTrailEffect(1), 3, "trail effect");
      assertEqual(clEntityEmitEffect(1), 4, "emit effect");
    });
  } finally {
    [
      prExtfields.scale,
      prExtfields.colormod,
      prExtfields.traileffectnum,
      prExtfields.emiteffectnum,
    ] = saved;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    sv.modelPrecache = oldPrecache;
    sv.time = oldTime;
  }
});

Deno.test("entAlphaEncode / DECODE / TOSAVE match Ironwail", () => {
  assertEqual(entAlphaEncode(0), ENTALPHA_DEFAULT, "encode 0");
  assertEqual(entAlphaEncode(1), ENTALPHA_ONE, "encode 1");
  assertEqual(entAlphaEncode(0.5), 128, "encode 0.5");
  assertEqual(
    entAlphaEncode(-1),
    ENTALPHA_ZERO,
    "encode -1 (a saved ENTALPHA_ZERO)",
  );
  assertEqual(entAlphaEncode(2), ENTALPHA_ONE, "encode clamps");
  assertEqual(entAlphaDecode(ENTALPHA_DEFAULT), 1, "decode default");
  assertEqual(entAlphaDecode(ENTALPHA_ZERO), 0, "decode zero");
  assertEqual(entAlphaToSave(ENTALPHA_ZERO), -1, "tosave zero");
  assertEqual(entAlphaEncode(entAlphaToSave(128)), 128, "save round trip");
});

// The data's attract demos: LibreQuake's demo1 was recorded by FitzQuake
// 0.85 under protocol 15 (its first message prints the server's banner
// before svc_serverinfo); demo3 under PROTOCOL_RMQ with PRFL_SHORTANGLE and
// PRFL_INT32COORD.

Deno.test("demo1.dem (protocol 15) parses message by message", async () => {
  await demoParses("demo1.dem", PROTOCOL_VERSION, 0);
});

Deno.test("demo3.dem (PROTOCOL_RMQ) parses message by message", async () => {
  await demoParses(
    "demo3.dem",
    PROTOCOL_RMQ,
    PRFL_SHORTANGLE | PRFL_INT32COORD,
  );
});

async function demoParses(
  name: string,
  protocol: number,
  flags: number,
): Promise<void> {
  await TD_Mount();
  const file = pak.comFindFile(name);
  assertExists(file, name);
  const data = file.data.subarray(0, file.size);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  // the cd track line
  let pos = 0;
  while (data[pos] !== 10) pos++;
  pos++;

  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    demoplayback: cls.demoplayback,
    demonum: cls.demonum,
    message: {
      data: cls.message.data,
      maxsize: cls.message.maxsize,
      cursize: cls.message.cursize,
      allowoverflow: cls.message.allowoverflow,
    },
    signon: cls.signon,
    protocol: cl.protocol,
    maxclients: cl.maxclients,
    scores: cl.scores,
    numEntities: cl.numEntities,
    numStatics: cl.numStatics,
  };

  let messages = 0;
  let ended: unknown = null;
  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(65536);
    net_framing.netMessage.maxsize = 65536;
    cls.demoplayback = true;
    cls.demonum = -1;
    sizebuf.szAlloc(cls.message, 8192);
    cls.message.allowoverflow = true;

    while (pos + 16 <= data.length) {
      const len = view.getInt32(pos, true);
      pos += 16; // length and view angles
      let msg = data.subarray(pos, pos + len);
      pos += len;

      // clParseServerInfo loads the map and builds the renderer's
      // world, which the headless shim can't. Read the serverinfo here
      // and hand the parser svc_version in its place.
      if (messages === 0) msg = replaceServerinfo(msg, protocol, flags);

      net_framing.netMessage.data.set(msg, 0);
      net_framing.netMessage.cursize = msg.length;
      try {
        clParseServerMessage();
      } catch (e) {
        ended = e;
        break;
      }

      assertEqual(
        msgState.msgReadCount,
        msg.length,
        `message ${messages} read length`,
      );
      assertEqual(cl.protocol, protocol, "protocol");
      messages++;
    }
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
    cls.demoplayback = saved.demoplayback;
    cls.demonum = saved.demonum;
    Object.assign(cls.message, saved.message);
    cls.signon = saved.signon;
    cl.maxclients = saved.maxclients;
    cl.scores = saved.scores;
    cl.numEntities = saved.numEntities;
    cl.numStatics = saved.numStatics;
    clSetProtocol(PROTOCOL_ICARO, 0);
    cl.protocol = saved.protocol;
    clResetPrediction();
  }

  // the demo ends with svc_disconnect
  if (
    !(ended instanceof Error) || !ended.message.includes("Server disconnected")
  ) {
    throw new Error(`demo stopped at message ${messages}: ${ended}`);
  }
  if (messages < 100) throw new Error(`only ${messages} messages`);
  assertEqual(pos, data.length, "every message was read");
}

// The first demo message is svc_serverinfo and the signon that follows it.
// Returns svc_version plus the rest, and sets what clParseServerInfo would
// (with PROTOCOL_RMQ's flags, which svc_version keeps).
function replaceServerinfo(
  msg: Uint8Array,
  protocol: number,
  flags: number,
): Uint8Array {
  let p = 0;
  if (msg[p] === 8) { // svc_print
    p++;
    while (msg[p] !== 0) p++;
    p++;
  }
  const head = p;
  if (msg[p++] !== 11) {
    throw new Error("the demo does not start with svc_serverinfo");
  }
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  assertEqual(view.getInt32(p, true), protocol, "demo protocol");
  p += 4;
  if (protocol === PROTOCOL_RMQ) {
    assertEqual(view.getInt32(p, true), flags, "demo protocol flags");
    p += 4;
  }
  clSetProtocol(protocol, flags);
  cl.maxclients = msg[p++];
  cl.scores = [];
  for (let i = 0; i < cl.maxclients; i++) cl.scores.push(new Scoreboard());
  p++; // gametype
  while (msg[p] !== 0) p++; // level name
  p++;
  for (let list = 0; list < 2; list++) { // model, then sound precaches
    while (msg[p] !== 0) {
      while (msg[p] !== 0) p++;
      p++;
    }
    p++;
  }

  const out = new Uint8Array(head + 5 + msg.length - p);
  out.set(msg.subarray(0, head), 0);
  out[head] = svc_version;
  new DataView(out.buffer).setInt32(head + 1, protocol, true);
  out.set(msg.subarray(p), head + 5);
  return out;
}

Deno.test("PROTOCOL_ICARO reads svc_moveack and svc_chokecount", () => {
  clientParse(
    PROTOCOL_ICARO,
    (m) => {
      msgIo.msgWriteByte(m, svc_chokecount);
      msgIo.msgWriteByte(m, 7);
      msgIo.msgWriteByte(m, svc_serversequence);
      msgIo.msgWriteLong(m, 4000);
      msgIo.msgWriteByte(m, 0); // the age of its base
      msgIo.msgWriteByte(m, svc_moveack);
      msgIo.msgWriteShort(m, 0xfffe);
    },
    () => {
      assertEqual(clGetServerSequence(), 4000, "sequence");
    },
  );
});

Deno.test("PROTOCOL_ICARO reads the particle messages", () => {
  clientParse(
    PROTOCOL_ICARO,
    (m) => {
      msgIo.msgWriteByte(m, 54); // svcdp_precache
      msgIo.msgWriteShort(m, 3 | 0x4000);
      msgIo.msgWriteString(m, "te_puff");
    },
    () => assertEqual(cl.particlePrecache[3], "te_puff", "named"),
  );
  cl.particlePrecache.length = 0;
});
