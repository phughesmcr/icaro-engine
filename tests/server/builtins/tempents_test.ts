// The te_* builtins: what each sends, the client reads whole.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { clParseTEnt } = await import(
  "../../../src/games/shared/temp_entities.ts"
);
const client = await import("../../../src/client/session.ts");
const msg = await import("../../../src/net/msg_read.ts");
const { msgState } = msg;
const { SizeBuf, szAlloc, szClear } = await import(
  "../../../src/net/sizebuf.ts"
);
const { makeBrushModel } = await import("../../support/brush_model.ts");
const { svc_temp_entity } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const { qcvm } = await import("../../../src/vm/progs.ts");
const { OFS_PARM0 } = await import("../../../src/vm/opcodes.ts");
const { sv, svs } = await import("../../../src/server/state.ts");
const { serverState } = await import("../../support/server_state.ts");
const { makeClient } = await import("../../support/sv_client_fixtures.ts");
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

// the temp entity each builtin names
const CODES: Record<string, number> = {
  te_spike: 0,
  te_superspike: 1,
  te_gunshot: 2,
  te_explosion: 3,
  te_tarexplosion: 4,
  te_lightning1: 5,
  te_lightning2: 6,
  te_wizspike: 7,
  te_knightspike: 8,
  te_lightning3: 9,
  te_lavasplash: 10,
  te_teleport: 11,
  te_explosion2: 12,
  te_beam: 13,
  te_spark: 51,
  te_bloodshower: 52,
  te_explosionrgb: 53,
  te_particlecube: 54,
  te_particlerain: 55,
  te_particlesnow: 56,
  te_smallflash: 72,
  te_customflash: 73,
  // sent as the plain effects
  te_gunshotquad: 2,
  te_spikequad: 0,
  te_superspikequad: 1,
  te_explosionquad: 3,
  te_plasmaburn: 4,
};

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
    sv.worldmodel = null;
    sv.edicts = prAllocEdicts(1, 105);
    sv.numEdicts = sv.maxEdicts = 1;
    // one player, whose datagram the PVS sends go to
    const player = makeClient({ active: true, edict: sv.edicts[0] });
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
      assertEqual(sv.datagram.data[1], CODES[name], `${name} code`);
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
    assertEqual(checked, Object.keys(CODES).length, "every te_ row");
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

Deno.test("the te_ builtins clamp, skip no particles, and send boxes by their middle", () => {
  const globals = new ArrayBuffer(64 * 4);
  const saved = {
    f: qcvm.prGlobalsFloat,
    i: qcvm.prGlobalsInt,
    sv: serverState.sv,
    datagram: sv.datagram,
    worldmodel: sv.worldmodel,
    clients: svs.clients,
    maxclients: svs.maxclients,
  };
  const buf = () => {
    const sb = new SizeBuf();
    szAlloc(sb, 128);
    return sb;
  };
  // x > 0 is leaf 1 and x < 0 leaf 2, each seeing only itself
  const worldmodel = makeBrushModel({
    root: {
      plane: { normal: [1, 0, 0] },
      children: [{ contents: -1, visofs: 0 }, { contents: -1, visofs: 1 }],
    },
    visdata: new Uint8Array([0b01, 0b10]),
  });
  const at = (x: number) => {
    const edict = prAllocEdicts(1, 105)[0];
    edict.v.origin[0] = x;
    return makeClient({ active: true, edict, datagram: buf() });
  };
  const [front, back] = [at(5), at(-5)];
  const call = (name: string, ...parms: (number | number[])[]) => {
    qcvm.prGlobalsFloat.fill(0);
    parms.forEach((p, n) => qcvm.prGlobalsFloat.set([p].flat(), 4 + n * 3));
    szClear(front.datagram);
    szClear(back.datagram);
    const row = prExtbuiltins.find(([n]) => n === name);
    assertExists(row, name);
    row[1]();
    const b = front.datagram;
    return Array.from(b.data.subarray(0, b.cursize));
  };

  try {
    qcvm.prGlobalsFloat = new Float32Array(globals);
    qcvm.prGlobalsInt = new Int32Array(globals);
    serverState.sv = sv;
    sv.worldmodel = worldmodel;
    sv.datagram = buf();
    svs.clients = [front, back];
    svs.maxclients = 2;

    // coords are 4 bytes each: the radius follows the origin
    const flash = (radius: number) =>
      call("te_customflash", [5, 0, 0], radius, 1, [1, 1, 1])[14];
    assertEqual(flash(8), 1, "the least radius");
    assertEqual(flash(200), 24, "radius / 8 - 1");
    assertEqual(flash(1e10), 255, "a huge radius");
    const spark = call("te_spark", [5, 0, 0], [1e10, -1e10, 0], 1e10);
    assertEqual(spark.slice(-4).join(), "127,128,0,255", "a huge spark");

    const mins = [-5, 0, 0];
    const maxs = [15, 0, 0];
    assertEqual(
      call("te_particlecube", mins, maxs, 0, 0.5).length,
      0,
      "no particles",
    );
    for (const name of ["te_particlecube", "te_bloodshower"]) {
      const sent = call(name, mins, maxs, 0, 1e10);
      assert(sent.length > 0, `${name} heard from the middle`);
      assertEqual(back.datagram.cursize, 0, `${name} not from the corner`);
    }
  } finally {
    qcvm.prGlobalsFloat = saved.f;
    qcvm.prGlobalsInt = saved.i;
    serverState.sv = saved.sv;
    sv.datagram = saved.datagram;
    sv.worldmodel = saved.worldmodel;
    svs.clients = saved.clients;
    svs.maxclients = saved.maxclients;
  }
});
