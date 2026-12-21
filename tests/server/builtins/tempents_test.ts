// The te_* builtins: what each sends, the client reads whole.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { clParseTEnt } = await import(
  "../../../src/games/shared/temp_entities.ts"
);
const client = await import("../../../src/client/session.ts");
const msg = await import("../../../src/net/msg_read.ts");
const { msgState } = msg;
const { SizeBuf, szAlloc } = await import("../../../src/net/sizebuf.ts");
const { svc_temp_entity } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const { qcvm } = await import("../../../src/vm/progs.ts");
const { OFS_PARM0 } = await import("../../../src/vm/opcodes.ts");
const { sv, svs } = await import("../../../src/server/state.ts");
const { serverState } = await import("../../support/server_state.ts");
const { prExtbuiltins } = await import(
  "../../../src/server/builtins/server_builtins.ts"
);
const { prAllocEdicts } = await import("../../../src/vm/progs_init.ts");
await import("../../support/model_bind.ts");
await import("../../support/server_calls.ts");

// these show particles, or set an effect on an entity
const NOT_TEMP_ENTITIES = new Set([
  "te_blood",
  "te_bloodqw",
  "te_lightningblood",
  "te_muzzleflash",
]);

Deno.test("the client reads each te_ builtin's temp entity whole", () => {
  const globals = new ArrayBuffer(64 * 4);
  const saved = {
    f: qcvm.prGlobalsFloat,
    i: qcvm.prGlobalsInt,
    sv: serverState.sv,
    datagram: sv.datagram,
    message: msgState.netMessage,
    worldmodel: sv.worldmodel,
    clients: svs.clients,
    maxclients: svs.maxclients,
    edicts: sv.edicts,
    numEdicts: sv.numEdicts,
    maxEdicts: sv.maxEdicts,
    dlights: client.clDlights.map((dl) => dl.die),
  };
  try {
    qcvm.prGlobalsFloat = new Float32Array(globals);
    qcvm.prGlobalsInt = new Int32Array(globals);
    serverState.sv = sv;
    sv.protocolflags = 0;
    sv.worldmodel = null;
    sv.edicts = prAllocEdicts(1, 105);
    sv.numEdicts = sv.maxEdicts = 1;
    // one player, whose datagram the PVS sends go to
    const player = { active: true, edict: { v: {} } };
    svs.clients = [player];
    svs.maxclients = 1;
    let checked = 0;
    for (const [name, builtin] of prExtbuiltins) {
      if (!name.startsWith("te_") || NOT_TEMP_ENTITIES.has(name)) continue;
      sv.datagram = new SizeBuf();
      szAlloc(sv.datagram, 128);
      player.datagram = sv.datagram;
      for (let p = 0; p < 7; p++) {
        qcvm.prGlobalsFloat.set([5, 1, 1], OFS_PARM0 + p * 3);
      }
      // the beams' first parameter is an entity: the world
      if (/^te_(lightning\d|beam)$/.test(name)) {
        qcvm.prGlobalsInt[OFS_PARM0] = 0;
      }
      qcvm.prArgc = 7;
      builtin();

      msgState.netMessage = sv.datagram;
      msg.msgBeginReading();
      assertEqual(msg.msgReadByte(), svc_temp_entity, name);
      checked++;
      // the parser loads a beam's model, which Icaro's base lacks: its type,
      // entity and two points instead
      if (/^te_(lightning\d|beam)$/.test(name)) {
        assertEqual(sv.datagram.cursize, 2 + 2 + 24, `${name} length`);
        continue;
      }
      clParseTEnt();
      assertEqual(msgState.msgReadCount, sv.datagram.cursize, `${name} length`);
      assertEqual(msgState.msgBadRead, false, `${name} badread`);
    }
    assert(checked > 20, "the te_ rows were found");
  } finally {
    qcvm.prGlobalsFloat = saved.f;
    qcvm.prGlobalsInt = saved.i;
    serverState.sv = saved.sv;
    sv.datagram = saved.datagram;
    msgState.netMessage = saved.message;
    sv.worldmodel = saved.worldmodel;
    svs.clients = saved.clients;
    svs.maxclients = saved.maxclients;
    sv.edicts = saved.edicts;
    sv.numEdicts = saved.numEdicts;
    sv.maxEdicts = saved.maxEdicts;
    client.clDlights.forEach((dl, i) => dl.die = saved.dlights[i]);
  }
});
