// parse/effects.ts: sounds and static entities.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../../support/assert.ts";
import { MSG_COORD_INT32_8, msgState } from "../../../../src/net/msg_state.ts";
import { withSound } from "../../../support/fake_audio.ts";
import { withServerBytes } from "../../../support/server_messages.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const {
  clParseServerMessage,
} = await import("../../../../src/client/net/parse/message.ts");
const { clParseStaticSound } = await import(
  "../../../../src/client/net/parse/effects.ts"
);
const { cl } = await import("../../../../src/client/session.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const sizebuf = await import("../../../../src/net/sizebuf.ts");
const msg = await import("../../../../src/net/msg_read.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const print = await import("../../../../src/console/print.ts");
const { TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
await import("../../../support/client_calls.ts");
const client = await import("../../../../src/client/session.ts");
const { szClear } = sizebuf;
const { msgWriteByte, msgWriteLong } = msgIo;
const defs = await import("../../../../src/games/shared/protocol.ts");
const { msgWriteShort } = msgIo;
await import("../../../support/model_bind.ts");

Deno.test("a static entity past 4096 is added, not an error", () => {
  const numStatics = cl.numStatics;
  const length = client.clStaticEntities.length;
  try {
    cl.numStatics = length;
    // svc_spawnstatic: model, frame, colormap, skin, then 3 coord/angle pairs
    withServerBytes(15, [20, 0, 0, 0, 0, ...new Array(9).fill(0)], () => {
      clParseServerMessage();
      assertEqual(cl.numStatics, length + 1, "num_statics");
      assertEqual(client.clStaticEntities.length, length + 1, "grown");
    });
  } finally {
    client.clStaticEntities.length = length;
    cl.numStatics = numStatics;
  }
});

// sPrecacheSound returns null without audio output, so a line per sound would
// fill the notify area; C hands the null on to S_StartSound
Deno.test("a sound with no precached sfx is skipped without a print", () => {
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedPrecache = cl.soundPrecache[3];
  const printed = [];
  const { svc_localsound, svc_sound } = defs;
  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    cl.soundPrecache[3] = null;
    szClear(net_framing.netMessage);
    msgWriteByte(net_framing.netMessage, svc_sound);
    msgWriteByte(net_framing.netMessage, 0); // default volume and attenuation
    msgIo.msgWriteShort(net_framing.netMessage, 8); // entity 1, channel 0
    msgWriteByte(net_framing.netMessage, 3);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(net_framing.netMessage, 0);
    msgWriteByte(net_framing.netMessage, svc_localsound);
    msgWriteByte(net_framing.netMessage, 0);
    msgWriteByte(net_framing.netMessage, 3);
    withSound(() => {
      // after the sound system's own start-up lines
      print.conSetPrintFunctions((text) => printed.push(text), () => {});
      clParseServerMessage();
    });
    assertEqual(
      msgState.msgReadCount,
      net_framing.netMessage.cursize,
      "read both",
    );
    assertEqual(printed.join(""), "", "printed");
  } finally {
    print.conSetPrintFunctions(null, null);
    cl.soundPrecache[3] = savedPrecache;
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
  }
});

Deno.test("a static sound number past MAX_SOUNDS is skipped, not thrown", () => {
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedCoordMode = msgState.msgCoordMode;
  try {
    msgState.netMessage = net_framing.netMessage;
    msgState.msgCoordMode = MSG_COORD_INT32_8;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    for (const sound_num of [2048, 0xffff]) {
      szClear(net_framing.netMessage);
      for (let i = 0; i < 3; i++) msgWriteLong(net_framing.netMessage, 0);
      msgWriteShort(net_framing.netMessage, sound_num);
      msgWriteByte(net_framing.netMessage, 255);
      msgWriteByte(net_framing.netMessage, 64);
      msgWriteByte(net_framing.netMessage, 0x42);
      msg.msgBeginReading();
      withSound(() => {
        clParseStaticSound(2); // VERSION_FITZ: svc_spawnstaticsound2
      });
      assertEqual(msg.msgReadByte(), 0x42, `after sound ${sound_num}`);
    }
  } finally {
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
    msgState.msgCoordMode = savedCoordMode;
  }
});
