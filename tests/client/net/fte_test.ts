// fte.ts: replacement deltas and their stats, from bytes laid out as
// Quakespasm-Spiked writes them (sv_main.c SVFTE_WriteEntitiesToClient,
// MSGFTE_WriteEntityUpdate, SVFTE_WriteStats).

import { assert, assertEqual } from "../../support/assert.ts";
import { makeModel } from "../../support/render_fakes.ts";
import type { SizeBufLike } from "../../../src/net/framing.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { clParseServerMessage, clSetProtocol } = await import(
  "../../../src/client/net/parse/message.ts"
);
const { clFte, fteReset } = await import(
  "../../../src/client/net/fte.ts"
);
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");
const net_framing = await import("../../../src/net/framing.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const msgIo = await import("../../../src/net/msg_write.ts");
const { msgState } = await import("../../../src/net/msg_read.ts");
const { TC_InitClMain } = await import("../../support/client_bind.ts");
await TC_InitClMain();
const defs = await import("../../../src/net/protocol/protocol_defs.ts");
const engine = await import("../../../src/sim/limits.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../src/wire/server.ts"
);
const { clrGiveUp } = await import(
  "../../../src/client/net/reconnect.ts"
);
const { mClearReturnOnError, mConnectionError, mOpenMainMenu } = await import(
  "../../../src/ui/menu/join.ts"
);
wireServerPorts({
  ...noClientPorts,
  clearReturnOnError: mClearReturnOnError,
  connectionError: mConnectionError,
  openMainMenu: mOpenMainMenu,
  giveUpReconnect: clrGiveUp,
});

const { cl, cls, clEntities } = client;
const {
  msgWriteByte,
  msgWriteShort,
  msgWriteLong,
  msgWriteFloat,
  msgWriteCoord16,
} = msgIo;

const model = makeModel({ name: "test" });

/** A signed-on client of a protocol 666 stream with QSS's extensions */
function connect() {
  fteReset();
  cl.numEntities = 1;
  const pext2 = defs.PEXT2_REPLACEMENTDELTAS | defs.PEXT2_PREDINFO |
    defs.PEXT2_NEWSIZEENCODING;
  clFte.pext2 = pext2;
  assert(clSetProtocol(666, 0, pext2), "no FTE reader for 666");
  cl.maxclients = 1;
  cl.scores = [new client.Scoreboard()];
  cl.viewentity = 1;
  cl.modelPrecache.splice(0, Infinity, null, model);
  cl.mtime[0] = cl.mtime[1] = 0;
  cls.signon = client_host.SIGNONS;
}

function parse(write: (m: SizeBufLike) => void) {
  msgState.netMessage = net_framing.netMessage; // hostInit does this
  net_framing.netMessage.data = new Uint8Array(1024);
  net_framing.netMessage.maxsize = 1024;
  sizebuf.szClear(net_framing.netMessage);
  write(net_framing.netMessage);
  clParseServerMessage();
}

/** The delta's flag bytes, each naming whether the next follows */
function writeBits(m: SizeBufLike, bits: number) {
  if (bits >>> 24) bits |= defs.UF_EXTEND3;
  if (bits >>> 16) bits |= defs.UF_EXTEND2;
  if (bits >>> 8) bits |= defs.UF_EXTEND1;
  msgWriteByte(m, bits & 0xff);
  if (bits & defs.UF_EXTEND1) msgWriteByte(m, (bits >>> 8) & 0xff);
  if (bits & defs.UF_EXTEND2) msgWriteByte(m, (bits >>> 16) & 0xff);
  if (bits & defs.UF_EXTEND3) msgWriteByte(m, (bits >>> 24) & 0xff);
}

function writeEntityNum(m: SizeBufLike, num: number, remove = 0) {
  if (num >= 0x4000) {
    msgWriteShort(m, remove | 0x4000 | (num & 0x3fff));
    msgWriteByte(m, num >> 14);
  } else {
    msgWriteShort(m, remove | num);
  }
}

/** One svcfte_updateentities: `entities` writes the deltas and removals */
function writeFrame(m: SizeBufLike, time: number, entities: () => void) {
  msgWriteByte(m, defs.svcfte_updateentities);
  msgWriteShort(m, 0); // move sequence
  msgWriteFloat(m, time);
  entities();
  msgWriteShort(m, 0);
}

/** A delta of an entity's model and x origin */
function writeSpawn(m: SizeBufLike, num: number, x: number) {
  writeEntityNum(m, num);
  writeBits(m, defs.UF_RESET | defs.UF_MODEL | defs.UF_ORIGINXY);
  msgWriteCoord16(m, x);
  msgWriteCoord16(m, 0);
  msgWriteByte(m, 1);
}

function writeMove(m: SizeBufLike, num: number, x: number) {
  writeEntityNum(m, num);
  writeBits(m, defs.UF_ORIGINXY);
  msgWriteCoord16(m, x);
  msgWriteCoord16(m, 0);
}

Deno.test("replacement deltas keep entities until the stream removes them", () => {
  connect();
  const far = 0x4001; // needs the third number byte
  clFte.requestResend = true;

  parse((m) =>
    writeFrame(m, 1, () => {
      writeEntityNum(m, 0, 0x8000); // the world: forget everything
      writeSpawn(m, 2, 16);
      writeSpawn(m, far, 32);
    })
  );
  assertEqual(clFte.requestResend, false, "removing the world resets");
  assert(clEntities[2].model === model, "entity 2 not linked");
  assertEqual(clEntities[far].msgOrigins[0][0], 32, "entity past 0x3fff");

  parse((m) => writeFrame(m, 2, () => writeMove(m, 2, 24)));
  assertEqual(clEntities[2].msgOrigins[0][0], 24, "new origin");
  assertEqual(clEntities[2].msgOrigins[1][0], 16, "lerps from the last");
  assertEqual(clEntities[far].msgtime, 2, "unsent entity stays current");
  assert(clEntities[far].model === model, "unsent entity dropped");

  // a second packet of the same time must not collapse the lerp
  parse((m) => writeFrame(m, 2, () => writeMove(m, 2, 28)));
  assertEqual(clEntities[2].msgOrigins[1][0], 16, "fragment moved the lerp");

  parse((m) => writeFrame(m, 3, () => writeEntityNum(m, far, 0x8000)));
  assertEqual(clEntities[far].model, null, "removed entity still drawn");
  assertEqual(clEntities[2].msgtime, 3, "entity 2 stays");
});

Deno.test("an FTE delta's UF_COLORMOD tints the entity, and 32 32 32 is no tint", () => {
  connect();
  const tint = (
    m: SizeBufLike,
    num: number,
    r: number,
    g: number,
    b: number,
  ) => {
    writeEntityNum(m, num);
    writeBits(m, defs.UF_COLORMOD);
    msgWriteByte(m, r);
    msgWriteByte(m, g);
    msgWriteByte(m, b);
  };
  parse((m) =>
    writeFrame(m, 1, () => {
      writeEntityNum(m, 0, 0x8000);
      writeSpawn(m, 2, 16);
      writeSpawn(m, 3, 16);
    })
  );
  assertEqual(clEntities[2].colormod, 0, "untinted at first");
  parse((m) =>
    writeFrame(m, 2, () => {
      tint(m, 2, 64, 32, 16);
      tint(m, 3, 32, 32, 32);
    })
  );
  assertEqual(clEntities[2].colormod, 64 | (32 << 8) | (16 << 16), "tinted");
  assertEqual(clEntities[3].colormod, 0, "Quakespasm-Spiked's neutral");
});

Deno.test("an FTE delta's UF_TAGINFO attaches the entity, and 0 detaches it", () => {
  connect();
  const tag = (
    m: SizeBufLike,
    num: number,
    parent: number,
    index: number,
  ) => {
    writeEntityNum(m, num);
    writeBits(m, defs.UF_TAGINFO);
    msgWriteShort(m, parent);
    msgWriteByte(m, index);
  };
  parse((m) =>
    writeFrame(m, 1, () => {
      writeEntityNum(m, 0, 0x8000);
      writeSpawn(m, 2, 16);
      writeSpawn(m, 3, 16);
    })
  );
  assertEqual(clEntities[3].tagEntity, 0, "free at first");
  parse((m) => writeFrame(m, 2, () => tag(m, 3, 2, 7)));
  assertEqual(clEntities[3].tagEntity, 2, "attached to 2");
  assertEqual(clEntities[3].tagIndex, 7);
  parse((m) => writeFrame(m, 3, () => tag(m, 3, 0, 0)));
  assertEqual(clEntities[3].tagEntity, 0, "detached");
});

Deno.test("FTE stats give the view and status bar what svc_clientdata did", () => {
  connect();
  const stat = (m: SizeBufLike, svc: number, index: number) => {
    msgWriteByte(m, svc);
    msgWriteByte(m, index);
  };
  parse((m) => {
    stat(m, defs.svcfte_updatestatfloat, engine.STAT_VIEWHEIGHT);
    msgWriteFloat(m, 18.5);
    stat(m, defs.svcdp_updatestatbyte, engine.STAT_HEALTH);
    msgWriteByte(m, 75);
    stat(m, 3, engine.STAT_ITEMS); // svc_updatestat
    msgWriteLong(m, 0x1101);
    writeFrame(m, 1, () => {
      writeEntityNum(m, 1);
      writeBits(m, defs.UF_RESET | defs.UF_PREDINFO);
      msgWriteByte(m, defs.UFP_VELOCITYXY);
      msgWriteShort(m, 800);
      msgWriteShort(m, -80);
    });
  });
  assertEqual(cl.viewheight, 18.5, "viewheight");
  assertEqual(cl.stats[engine.STAT_HEALTH], 75, "health");
  assertEqual(cl.items, 0x1101, "items");
  assertEqual(cl.mvelocity[0][0], 100, "velocity x");
  assertEqual(cl.mvelocity[0][1], -10, "velocity y");
});
