// cl_tent.ts: beams and temporary entities.
import { assertEqual } from "../../support/assert.js";
import { cl_state } from "../../../src/core/client/cl_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const { CL_ParseTEnt, CL_TEntSRand, CL_TEntRand, CL_UpdateTEnts } =
  await import(
    "../../../src/games/shared/cl_tent.ts"
  );
const client = await import("../../../src/core/client/client.ts");
const { cl_particles } = await import("../../../src/core/client/cl_frame.ts");

const { cl } = client;
const common = await import("../../../src/core/common/common.ts");
const { msg_state } = await import("../../../src/core/common/msg_state.ts");
const te = await import("../../../src/games/shared/protocol.ts");

Deno.test("beam roll is fixed for a given cl.time", () => {
  CL_TEntSRand(1234);
  const a = [CL_TEntRand(), CL_TEntRand(), CL_TEntRand()];
  CL_TEntSRand(1234);
  const b = [CL_TEntRand(), CL_TEntRand(), CL_TEntRand()];
  assertEqual(a.join(","), b.join(","), "same seed, same rolls");
  CL_TEntSRand(1235);
  assertEqual(
    CL_TEntRand() !== a[0],
    true,
    "next millisecond rolls differently",
  );
  for (const r of a) {
    assertEqual(r >= 0 && Number.isInteger(r), true, "non-negative integer");
  }
});

Deno.test("CL_UpdateTEnts rolls a beam the same way while cl.time stands still", () => {
  const b = client.cl_beams[0];
  const saved = {
    model: b.model,
    entity: b.entity,
    endtime: b.endtime,
    time: cl.time,
    viewentity: cl.viewentity,
  };
  try {
    b.model = { name: "progs/bolt.mdl" };
    b.entity = 1;
    cl.viewentity = 2;
    cl.time = 10.5;
    b.endtime = cl.time + 1;
    b.start.set([0, 0, 0]);
    b.end.set([0, 0, 100]);

    const rolls = () => {
      cl_state.cl_numvisedicts = 0;
      CL_UpdateTEnts();
      return [0, 1, 2, 3].map((i) => client.cl_temp_entities[i].angles[2]).join(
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
    cl_state.cl_numvisedicts = 0;
  }
});

Deno.test("the temp entities of Nehahra, FTE and DarkPlaces are read whole", () => {
  const c = (n) => (m) => {
    for (let i = 0; i < n; i++) common.MSG_WriteCoord(m, 8);
  };
  const b = (n) => (m) => {
    for (let i = 0; i < n; i++) common.MSG_WriteByte(m, 1);
  };
  const short = (m) => common.MSG_WriteShort(m, 1);
  const name = (m) => common.MSG_WriteString(m, "progs/none.mdl");
  const layouts = [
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
  const saved = msg_state.net_message;
  const dlights = client.cl_dlights.map((dl) => dl.die);
  try {
    const sb = new common.sizebuf_t();
    common.SZ_Alloc(sb, 256);
    msg_state.net_message = sb;
    for (const [type, ...fields] of layouts) {
      common.SZ_Clear(sb);
      common.MSG_WriteByte(sb, type);
      for (const field of fields) field(sb);
      common.MSG_BeginReading();
      CL_ParseTEnt();
      assertEqual(msg_state.msg_readcount, sb.cursize, `type ${type}`);
      assertEqual(msg_state.msg_badread, false, `type ${type} badread`);
    }
  } finally {
    msg_state.net_message = saved;
    client.cl_dlights.forEach((dl, i) => dl.die = dlights[i]);
  }
});

// Quakespasm-Spiked cl_tent.c: the count comes before the origin
Deno.test("FTE's counted gunshot reads its count, then its origin", () => {
  const saved = msg_state.net_message;
  const run = cl_particles.runParticleEffect;
  const calls = [];
  try {
    cl_particles.runParticleEffect = (org, _dir, color, count) =>
      calls.push([...org, color, count].join());
    const sb = new common.sizebuf_t();
    common.SZ_Alloc(sb, 32);
    msg_state.net_message = sb;
    common.MSG_WriteByte(sb, te.TEFTE_GUNSHOT_COUNT);
    common.MSG_WriteByte(sb, 3);
    for (const v of [8, 16, 24]) common.MSG_WriteCoord(sb, v);
    common.MSG_BeginReading();
    CL_ParseTEnt();
    assertEqual(calls.join(";"), "8,16,24,0,60", "origin, color, count");
  } finally {
    cl_particles.runParticleEffect = run;
    msg_state.net_message = saved;
  }
});

Deno.test("a loaded effect of a temp entity's name draws it", async () => {
  const script = await import("../../../src/core/client/part_script.ts");
  const desc = script.r_particledesc.string;
  const saved = msg_state.net_message;
  const sb = new common.sizebuf_t();
  common.SZ_Alloc(sb, 64);
  const spawned = (type) => {
    common.SZ_Clear(sb);
    common.MSG_WriteByte(sb, type);
    for (let i = 0; i < 3; i++) common.MSG_WriteCoord(sb, 8);
    common.MSG_BeginReading();
    const before = script.particles.count;
    CL_ParseTEnt();
    return script.particles.count - before;
  };
  try {
    msg_state.net_message = sb;
    script.PScript_ClearParticles();
    script.r_particledesc.string = "classic";
    // the first temp entity settles what is loaded
    assertEqual(spawned(te.TE_GUNSHOT), 0, "id's");
    script.PScript_AddEffectInfo(
      "effectinfo",
      "effect TE_GUNSHOT\ntype spark\ncountabsolute 3\n",
      null,
    );
    assertEqual(spawned(te.TE_GUNSHOT), 3);
    assertEqual(spawned(te.TE_SPIKE), 0, "no effect of that name");
  } finally {
    msg_state.net_message = saved;
    script.r_particledesc.string = desc;
    script.PScript_ClearParticles();
  }
});
