// cl_fte.ts: replacement deltas and their stats, from bytes laid out as
// Quakespasm-Spiked writes them (sv_main.c SVFTE_WriteEntitiesToClient,
// MSGFTE_WriteEntityUpdate, SVFTE_WriteStats).
import { assert, assertEqual } from "../../support/assert.js";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const { CL_ParseServerMessage, CL_SetProtocol } = await import(
  "../../../src/core/client/cl_parse.ts"
);
const { cl_fte, fteReset } = await import(
  "../../../src/core/client/cl_fte.ts"
);
const client = await import("../../../src/core/client/client.ts");
const net = await import("../../../src/core/net/net.ts");
const common = await import("../../../src/core/common/common.ts");
const { msgState } = await import("../../../src/core/common/msg_state.ts");
const { TC_InitClMain } = await import("../../support/client_bind.js");
await TC_InitClMain();
const defs = await import("../../../src/core/common/protocol_defs.ts");
const engine = await import("../../../src/core/common/engine_defs.ts");

const { cl, cls, cl_entities } = client;
const {
  msgWriteByte,
  msgWriteShort,
  msgWriteLong,
  msgWriteFloat,
  msgWriteCoord16,
} = common;

const model = { name: "test", synctype: 0, flags: 0 };

/** A signed-on client of a protocol 666 stream with QSS's extensions */
function connect() {
  fteReset();
  cl.num_entities = 1;
  const pext2 = defs.PEXT2_REPLACEMENTDELTAS | defs.PEXT2_PREDINFO |
    defs.PEXT2_NEWSIZEENCODING;
  cl_fte.pext2 = pext2;
  assert(CL_SetProtocol(666, 0, 0, pext2), "no FTE reader for 666");
  cl.maxclients = 1;
  cl.scores = [new client.scoreboard_t()];
  cl.viewentity = 1;
  cl.model_precache.splice(0, Infinity, null, model);
  cl.mtime[0] = cl.mtime[1] = 0;
  cls.signon = client.SIGNONS;
}

function parse(write) {
  msgState.net_message = net.net_message; // Host_Init does this
  net.net_message.data = new Uint8Array(1024);
  net.net_message.maxsize = 1024;
  common.szClear(net.net_message);
  write(net.net_message);
  CL_ParseServerMessage();
}

/** The delta's flag bytes, each naming whether the next follows */
function writeBits(m, bits) {
  if (bits >>> 24) bits |= defs.UF_EXTEND3;
  if (bits >>> 16) bits |= defs.UF_EXTEND2;
  if (bits >>> 8) bits |= defs.UF_EXTEND1;
  msgWriteByte(m, bits & 0xff);
  if (bits & defs.UF_EXTEND1) msgWriteByte(m, (bits >>> 8) & 0xff);
  if (bits & defs.UF_EXTEND2) msgWriteByte(m, (bits >>> 16) & 0xff);
  if (bits & defs.UF_EXTEND3) msgWriteByte(m, (bits >>> 24) & 0xff);
}

function writeEntityNum(m, num, remove = 0) {
  if (num >= 0x4000) {
    msgWriteShort(m, remove | 0x4000 | (num & 0x3fff));
    msgWriteByte(m, num >> 14);
  } else {
    msgWriteShort(m, remove | num);
  }
}

/** One svcfte_updateentities: `entities` writes the deltas and removals */
function writeFrame(m, time, entities) {
  msgWriteByte(m, defs.svcfte_updateentities);
  msgWriteShort(m, 0); // move sequence
  msgWriteFloat(m, time);
  entities(m);
  msgWriteShort(m, 0);
}

/** A delta of an entity's model and x origin */
function writeSpawn(m, num, x) {
  writeEntityNum(m, num);
  writeBits(m, defs.UF_RESET | defs.UF_MODEL | defs.UF_ORIGINXY);
  msgWriteCoord16(m, x);
  msgWriteCoord16(m, 0);
  msgWriteByte(m, 1);
}

function writeMove(m, num, x) {
  writeEntityNum(m, num);
  writeBits(m, defs.UF_ORIGINXY);
  msgWriteCoord16(m, x);
  msgWriteCoord16(m, 0);
}

Deno.test("replacement deltas keep entities until the stream removes them", () => {
  connect();
  const far = 0x4001; // needs the third number byte
  cl_fte.requestResend = true;

  parse((m) =>
    writeFrame(m, 1, () => {
      writeEntityNum(m, 0, 0x8000); // the world: forget everything
      writeSpawn(m, 2, 16);
      writeSpawn(m, far, 32);
    })
  );
  assertEqual(cl_fte.requestResend, false, "removing the world resets");
  assert(cl_entities[2].model === model, "entity 2 not linked");
  assertEqual(cl_entities[far].msgOrigins[0][0], 32, "entity past 0x3fff");

  parse((m) => writeFrame(m, 2, () => writeMove(m, 2, 24)));
  assertEqual(cl_entities[2].msgOrigins[0][0], 24, "new origin");
  assertEqual(cl_entities[2].msgOrigins[1][0], 16, "lerps from the last");
  assertEqual(cl_entities[far].msgtime, 2, "unsent entity stays current");
  assert(cl_entities[far].model === model, "unsent entity dropped");

  // a second packet of the same time must not collapse the lerp
  parse((m) => writeFrame(m, 2, () => writeMove(m, 2, 28)));
  assertEqual(cl_entities[2].msgOrigins[1][0], 16, "fragment moved the lerp");

  parse((m) => writeFrame(m, 3, () => writeEntityNum(m, far, 0x8000)));
  assertEqual(cl_entities[far].model, null, "removed entity still drawn");
  assertEqual(cl_entities[2].msgtime, 3, "entity 2 stays");
});

Deno.test("FTE stats give the view and status bar what svc_clientdata did", () => {
  connect();
  const stat = (m, svc, index) => {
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
