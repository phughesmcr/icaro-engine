// temp_entities.ts: beams and temporary entities.

import { assertThrows } from "@std/assert";
import type { SizeBuf } from "../../../src/net/sizebuf.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { TD_MountBase } from "../../support/test_data.ts";
import { clState } from "../../../src/client/client_state.ts";
import { makeHull } from "../../support/hull.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { clParseTEnt, clTEntSRand, clTEntRand, clUpdateTEnts } = await import(
  "../../../src/games/shared/temp_entities.ts"
);
const client = await import("../../../src/client/session.ts");
const { clParticles } = await import("../../../src/client/frame.ts");

const { cl } = client;
const msgIo = await import("../../../src/net/msg_write.ts");
const sizebuf = await import("../../../src/net/sizebuf.ts");
const msg = await import("../../../src/net/msg_read.ts");
const { msgState } = await import("../../../src/net/msg_read.ts");
const te = await import("../../../src/games/shared/protocol.ts");
const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../../src/sim/model/bspfile.ts"
);
await import("../../support/model_bind.ts");
const { makeModel } = await import("../../support/render_fakes.ts");

/** Writes part of a message */
type Write = (m: SizeBuf) => void;

Deno.test("beam roll is fixed for a given cl.time", () => {
  clTEntSRand(1234);
  const a = [clTEntRand(), clTEntRand(), clTEntRand()];
  clTEntSRand(1234);
  const b = [clTEntRand(), clTEntRand(), clTEntRand()];
  assertEqual(a.join(","), b.join(","), "same seed, same rolls");
  clTEntSRand(1235);
  assertEqual(
    clTEntRand() !== a[0],
    true,
    "next millisecond rolls differently",
  );
  for (const r of a) {
    assertEqual(r >= 0 && Number.isInteger(r), true, "non-negative integer");
  }
});

Deno.test("CL_UpdateTEnts rolls a beam the same way while cl.time stands still", () => {
  const b = client.clBeams[0];
  const saved = {
    model: b.model,
    entity: b.entity,
    endtime: b.endtime,
    time: cl.time,
    viewentity: cl.viewentity,
  };
  try {
    b.model = makeModel({ name: "progs/bolt.mdl" });
    b.entity = 1;
    cl.viewentity = 2;
    cl.time = 10.5;
    b.endtime = cl.time + 1;
    b.start.set([0, 0, 0]);
    b.end.set([0, 0, 100]);

    const rolls = () => {
      clState.clNumvisedicts = 0;
      clUpdateTEnts();
      return [0, 1, 2, 3].map((i) => client.clTempEntities[i].angles[2]).join(
        ",",
      );
    };

    const first = rolls();
    assertEqual(rolls(), first, "same cl.time, same rolls");
    cl.time += 0.05;
    assertEqual(rolls() !== first, true, "time moves on, the bolt flickers");
  } finally {
    b.model = saved.model;
    b.entity = saved.entity;
    b.endtime = saved.endtime;
    cl.time = saved.time;
    cl.viewentity = saved.viewentity;
    clState.clNumvisedicts = 0;
  }
});

Deno.test("CL_UpdateTEnts starts the local player's beam at the origin it is given", () => {
  const b = client.clBeams[0];
  const saved = {
    model: b.model,
    entity: b.entity,
    endtime: b.endtime,
    time: cl.time,
    viewentity: cl.viewentity,
    origin: Array.from(client.clEntities[1].origin),
  };
  try {
    b.model = makeModel({ name: "progs/bolt.mdl" });
    b.entity = 1;
    cl.viewentity = 1;
    cl.time = 10.5;
    b.endtime = cl.time + 1;
    b.end.set([0, 0, 100]);
    client.clEntities[1].origin.set([1, 2, 3]);

    clState.clNumvisedicts = 0;
    clUpdateTEnts();
    assertEqual(Array.from(b.start).join(), "1,2,3", "the view entity's");
    clUpdateTEnts([4, 5, 6]);
    assertEqual(Array.from(b.start).join(), "4,5,6", "the one given");
    b.entity = 2; // someone else's beam keeps its own start
    clUpdateTEnts([7, 8, 9]);
    assertEqual(Array.from(b.start).join(), "4,5,6");
  } finally {
    b.model = saved.model;
    b.entity = saved.entity;
    b.endtime = saved.endtime;
    cl.time = saved.time;
    cl.viewentity = saved.viewentity;
    client.clEntities[1].origin.set(saved.origin);
    clState.clNumvisedicts = 0;
  }
});

Deno.test("the temp entities of Nehahra, FTE and DarkPlaces are read whole", () => {
  const c = (n: number): Write => (m) => {
    for (let i = 0; i < n; i++) msgIo.msgWriteCoord(m, 8);
  };
  const b = (n: number): Write => (m) => {
    for (let i = 0; i < n; i++) msgIo.msgWriteByte(m, 1);
  };
  const short: Write = (m) => msgIo.msgWriteShort(m, 1);
  const name: Write = (m) => msgIo.msgWriteString(m, "progs/none.mdl");
  const layouts: [type: number, ...fields: Write[]][] = [
    [te.TENEH_LIGHTNING4, name, short, c(6)],
    [te.TEFTE_GUNSHOT_COUNT, b(1), c(3)],
    [te.TEDP_PARTICLERAIN, c(9), short, b(1)],
    [te.TEDP_PARTICLESNOW, c(9), short, b(1)],
    [te.TEDP_BLOOD, c(3), b(4)],
    [te.TEDP_SPARK, c(3), b(4)],
    [te.TEDP_SMALLFLASH, c(3)],
    [te.TEDP_PLASMABURN, c(3)],
    [te.TEDP_BLOODSHOWER, c(7), short],
    [te.TEDP_EXPLOSIONRGB, c(3), b(3)],
    [te.TEDP_PARTICLECUBE, c(9), short, b(2), c(1)],
    [te.TEDP_FLAMEJET, c(6), b(1)],
    [te.TEDP_CUSTOMFLASH, c(3), b(5)],
  ];
  const saved = msgState.netMessage;
  const dlights = client.clDlights.map((dl) => dl.die);
  try {
    const sb = new sizebuf.SizeBuf();
    sizebuf.szAlloc(sb, 256);
    msgState.netMessage = sb;
    for (const [type, ...fields] of layouts) {
      sizebuf.szClear(sb);
      msgIo.msgWriteByte(sb, type);
      for (const field of fields) field(sb);
      msg.msgBeginReading();
      clParseTEnt();
      assertEqual(msgState.msgReadCount, sb.cursize, `type ${type}`);
      assertEqual(msgState.msgBadRead, false, `type ${type} badread`);
    }
  } finally {
    msgState.netMessage = saved;
    client.clDlights.forEach((dl, i) => dl.die = dlights[i]);
  }
});

// Quakespasm-Spiked cl_tent.c: the count comes before the origin
Deno.test("FTE's counted gunshot reads its count, then its origin", () => {
  const saved = msgState.netMessage;
  const run = clParticles.runParticleEffect;
  const calls: string[] = [];
  try {
    clParticles.runParticleEffect = (org, _dir, color, count) =>
      calls.push([...org, color, count].join());
    const sb = new sizebuf.SizeBuf();
    sizebuf.szAlloc(sb, 32);
    msgState.netMessage = sb;
    msgIo.msgWriteByte(sb, te.TEFTE_GUNSHOT_COUNT);
    msgIo.msgWriteByte(sb, 3);
    for (const v of [8, 16, 24]) msgIo.msgWriteCoord(sb, v);
    msg.msgBeginReading();
    clParseTEnt();
    assertEqual(calls.join(";"), "8,16,24,0,60", "origin, color, count");
  } finally {
    clParticles.runParticleEffect = run;
    msgState.netMessage = saved;
  }
});

Deno.test("a loaded effect of a temp entity's name draws it", async () => {
  const script = await import("../../../src/fx/particle_script.ts");
  const desc = script.r_particledesc.string;
  const saved = msgState.netMessage;
  const sb = new sizebuf.SizeBuf();
  sizebuf.szAlloc(sb, 64);
  const spawned = (type: number) => {
    sizebuf.szClear(sb);
    msgIo.msgWriteByte(sb, type);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(sb, 8);
    msg.msgBeginReading();
    const before = script.particles.count;
    clParseTEnt();
    return script.particles.count - before;
  };
  try {
    msgState.netMessage = sb;
    script.pscriptClearParticles();
    script.r_particledesc.string = "classic";
    // the first temp entity settles what is loaded
    assertEqual(spawned(te.TE_GUNSHOT), 0, "id's");
    script.pscriptAddEffectInfo(
      "effectinfo",
      "effect TE_GUNSHOT\ntype spark\ncountabsolute 3\n",
      null,
    );
    assertEqual(spawned(te.TE_GUNSHOT), 3);
    assertEqual(spawned(te.TE_SPIKE), 0, "no effect of that name");
  } finally {
    msgState.netMessage = saved;
    script.r_particledesc.string = desc;
    script.pscriptClearParticles();
  }
});

Deno.test("DarkPlaces temp entities run the effects of their TE_ names", async () => {
  const script = await import("../../../src/fx/particle_script.ts");
  const desc = script.r_particledesc.string;
  const saved = msgState.netMessage;
  const sb = new sizebuf.SizeBuf();
  sizebuf.szAlloc(sb, 64);
  const spawned = (type: number, rest: Write) => {
    script.particles.count = 0;
    sizebuf.szClear(sb);
    msgIo.msgWriteByte(sb, type);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(sb, 8);
    rest(sb);
    msg.msgBeginReading();
    clParseTEnt();
    return script.particles.count;
  };
  const bytes = (...values: number[]): Write => (m) => {
    for (const v of values) msgIo.msgWriteByte(m, v);
  };
  try {
    msgState.netMessage = sb;
    script.pscriptClearParticles();
    script.r_particledesc.string = "classic";
    // the first one settles what is loaded
    assertEqual(spawned(te.TEDP_SMALLFLASH, bytes()), 0, "no effect yet");
    script.pscriptAddEffectInfo(
      "effectinfo",
      ["BLOOD", "SPARK", "SMALLFLASH", "FLAMEJET", "PLASMABURN"].map((n, i) =>
        `effect TE_${n}\ntype spark\ncountabsolute ${i + 1}\n`
      ).join(""),
      null,
    );
    // a direction and a count of 1
    assertEqual(spawned(te.TEDP_BLOOD, bytes(0, 0, 1, 1)), 1);
    assertEqual(spawned(te.TEDP_SPARK, bytes(0, 0, 1, 1)), 2);
    assertEqual(spawned(te.TEDP_SMALLFLASH, bytes()), 3);
    const jet: Write = (m) => {
      for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(m, 0);
      msgIo.msgWriteByte(m, 1);
    };
    assertEqual(spawned(te.TEDP_FLAMEJET, jet), 4);
    assertEqual(spawned(te.TEDP_PLASMABURN, bytes()), 5);
  } finally {
    msgState.netMessage = saved;
    script.r_particledesc.string = desc;
    script.pscriptClearParticles();
  }
});

/** All that is below z 0 is solid */
function floorWorld(): Model {
  const plane = {
    normal: new Float32Array([0, 0, 1]),
    dist: 0,
    type: 2,
    signbits: 0,
  };
  return makeModel({
    name: "maps/floor.bsp",
    hulls: [makeHull({
      clipnodes: [{ planenum: 0, children: [CONTENTS_EMPTY, CONTENTS_SOLID] }],
      planes: [plane],
      firstclipnode: 0,
      lastclipnode: 0,
      clipMins: new Float32Array(3),
      clipMaxs: new Float32Array(3),
    })],
  });
}

Deno.test("a lightning beam with particle effects marks its impact and is drawn with them, not bolts", async () => {
  const script = await import("../../../src/fx/particle_script.ts");
  // a model for the beam: Icaro's base has no bolt
  await TD_MountBase();
  const desc = script.r_particledesc.string;
  const saved = {
    message: msgState.netMessage,
    world: cl.worldmodel,
    time: cl.time,
    oldtime: cl.oldtime,
    viewentity: cl.viewentity,
  };
  const sb = new sizebuf.SizeBuf();
  sizebuf.szAlloc(sb, 64);
  const lightning = () => {
    sizebuf.szClear(sb);
    // Nehahra's beam names its model
    msgIo.msgWriteByte(sb, te.TENEH_LIGHTNING4);
    msgIo.msgWriteString(sb, "progs/player.mdl");
    msgIo.msgWriteShort(sb, 1);
    for (const v of [0, 0, 64, 0, 0, -2]) msgIo.msgWriteCoord(sb, v);
    msg.msgBeginReading();
    clParseTEnt();
  };
  const names = () =>
    Array.from(
      { length: script.particles.count },
      (_, n) => script.particles.type[n]?.name,
    );
  const update = () => {
    clState.clNumvisedicts = 0;
    cl.time += 0.05;
    cl.oldtime = cl.time - 0.05;
    clUpdateTEnts();
    return clState.clNumvisedicts;
  };
  try {
    msgState.netMessage = sb;
    cl.viewentity = 2;
    cl.time = 20;
    for (const b of client.clBeams) b.model = null;
    script.pscriptClearParticles();
    script.r_particledesc.string = "classic";
    cl.worldmodel = floorWorld();
    // the first temp entity settles what is loaded
    lightning();
    script.pscriptParseParticleEffectFile(
      "fx",
      `
r_part te_lightning4_end
{
  count 2
  die 1
}
r_part te_lightning4
{
  step 16
  die 0.1
}
`,
    );
    lightning();
    assertEqual(names().join(), "te_lightning4_end,te_lightning4_end");
    assertEqual(
      Math.round(script.particles.org[2]),
      0,
      "where it meets the floor",
    );
    assertEqual(update(), 0, "no bolt models");
    assertEqual(names().includes("te_lightning4"), true, "its trail");

    script.pscriptClearParticles();
    // without a loaded effect, id's bolts
    client.clBeams[0].trailName = "te_none";
    assertEqual(update() > 0, true, "bolt models");
  } finally {
    msgState.netMessage = saved.message;
    cl.worldmodel = saved.world;
    cl.time = saved.time;
    cl.oldtime = saved.oldtime;
    cl.viewentity = saved.viewentity;
    for (const b of client.clBeams) b.model = null;
    script.r_particledesc.string = desc;
    script.pscriptClearParticles();
  }
});

Deno.test("a temp entity spawned by name takes its arguments, and an unknown name is refused", async () => {
  const { clSpawnTEnt } = await import(
    "../../../src/games/shared/temp_entities.ts"
  );
  await TD_MountBase();
  const args = {
    pos: new Float32Array([0, 0, 64]),
    dir: new Float32Array(3),
    end: new Float32Array([0, 0, 0]),
    rgb: new Float32Array(3),
    count: 1,
    entity: -7,
    colorStart: 0,
    colorLength: 0,
    radius: 0,
    life: 0,
    hasRgb: false,
    model: "progs/player.mdl",
  };
  const saved = { world: cl.worldmodel, time: cl.time };
  try {
    cl.time = 30;
    for (const b of client.clBeams) b.model = null;
    assertEqual(clSpawnTEnt("te_lightning4", args), true);
    const beam = client.clBeams.find((b) => b.model !== null);
    assertExists(beam, "a beam");
    assertEqual(beam.entity, -7, "the program's own owner, never the view's");
    assertEqual(beam.start[2], 64);
    assertEqual(clSpawnTEnt("te_nothing", args), false);
  } finally {
    for (const b of client.clBeams) b.model = null;
    cl.worldmodel = saved.world;
    cl.time = saved.time;
  }
});

Deno.test("a lightning beam's model from a stored pak is drawn from the next beam on, and again after its file is let go", async () => {
  const { clSpawnTEnt } = await import(
    "../../../src/games/shared/temp_entities.ts"
  );
  const { addStoredPak } = await import("../../support/stored_pak.ts");
  const { comRunFetched } = await import("../../../src/fs/late_files.ts");
  const { comFindFile, comFileUnfetched } = await import(
    "../../../src/fs/game_files.ts"
  );
  await TD_MountBase();
  // player.mdl's bytes under a name nothing else has, in a pak that holds no model
  const player = comFindFile("progs/player.mdl");
  assertExists(player, "player.mdl");
  const name = "progs/stored_beam.mdl";
  const damaged = "maps/__damaged_beam.bsp";
  await addStoredPak([
    [name, player.data.slice()],
    [damaged, new Uint8Array(40000).fill(9)],
  ]);
  assertEqual(comFileUnfetched(name), true, "not read at mount");
  const args = {
    pos: new Float32Array([0, 0, 64]),
    dir: new Float32Array(3),
    end: new Float32Array([0, 0, 0]),
    rgb: new Float32Array(3),
    count: 1,
    entity: -7,
    colorStart: 0,
    colorLength: 0,
    radius: 0,
    life: 0,
    hasRgb: false,
    model: name,
  };
  const drawn = () => {
    for (const b of client.clBeams) b.model = null;
    cl.time += 1;
    clSpawnTEnt("te_lightning4", args);
    return client.clBeams.some((b) => b.model !== null);
  };
  const saved = { time: cl.time };
  try {
    cl.time = 40;
    assertEqual(drawn(), false, "the first beam waits for the read");
    await new Promise((resolve) => setTimeout(resolve, 0));
    comRunFetched(); // the next frame
    assertEqual(comFileUnfetched(name), true, "the file is let go again");
    assertEqual(drawn(), true, "the next beam has it");
    assertEqual(drawn(), true, "and so does every one after");

    args.model = damaged;
    assertEqual(drawn(), false, "the first beam of a damaged model");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertThrows(comRunFetched, Error, "unsupported version number");
    assertEqual(comFileUnfetched(damaged), true, "let go all the same");
  } finally {
    for (const b of client.clBeams) b.model = null;
    cl.time = saved.time;
  }
});
