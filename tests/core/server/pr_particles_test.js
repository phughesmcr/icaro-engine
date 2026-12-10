import { assert, assertEqual, assertNear } from "../../support/assert.js";

await import("../../../src/render/gl_rsurf.ts");
const { CL_ParseServerMessage } = await import(
  "../../../src/core/client/cl_parse.ts"
);
const { cl } = await import("../../../src/core/client/client.ts");
const net = await import("../../../src/core/net/net.ts");
const { msg_state } = await import("../../../src/core/common/msg_state.ts");
const common = await import("../../../src/core/common/common.ts");
const { TC_InitClMain } = await import("../../support/client_bind.js");
await TC_InitClMain();
const {
  particles,
  PScript_FindParticleType,
  PScript_EnsureConfigs,
  PScript_ParseParticleEffectFile,
  PScript_RunEffect,
  r_particledesc,
} = await import("../../../src/core/client/part_script.ts");
const { COM_AddVirtualFile } = await import("../../../src/core/pak/pak.ts");
const { qcvm } = await import("../../../src/core/progs/progs_state.ts");
const { PR_SetStringsData } = await import("../../../src/core/progs/progs.ts");
const { OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_PARM3, OFS_RETURN } = await import(
  "../../../src/core/progs/pr_comp.ts"
);
const { client_t, ss_active, ss_loading, sv, svs } = await import(
  "../../../src/core/server/server.ts"
);
const { server_context } = await import(
  "../../../src/core/host/server_context.ts"
);
const {
  PF_particleeffectnum,
  PF_pointparticles,
  PF_trailparticles,
  SV_EmitEffect,
  SV_ParseEffectKey,
  SV_TrailEffect,
  SV_LoadParticlePrecaches,
  SV_SaveParticlePrecaches,
  SV_SendParticlePrecaches,
} = await import("../../../src/core/server/pr_particles.ts");
const { PR_AllocEdicts, pr_extfields } = await import(
  "../../../src/core/progs/pr_edict.ts"
);
const { MAX_PARTICLETYPES } = await import(
  "../../../src/core/common/engine_defs.ts"
);
const { svcdp_precache } = await import(
  "../../../src/core/common/protocol_defs.ts"
);

const { sizebuf_t, SZ_Alloc, SZ_Clear, SZ_Write } = common;

const buffer = (size) => {
  const sb = new sizebuf_t();
  SZ_Alloc(sb, size);
  return sb;
};

// QC strings and parameters for calling builtins
const NAMES = [
  "spark.puff",
  "effectinfo.txt",
  "TE_PUFF",
  "weather.te_rain",
  "late.te_drop",
  "spark.thread",
];
const strings = "\0" + NAMES.join("\0") + "\0";
PR_SetStringsData(new TextEncoder().encode(strings));
const globals = new ArrayBuffer(64 * 4);
qcvm.pr_globals_float = new Float32Array(globals);
qcvm.pr_globals_int = new Int32Array(globals);
server_context.sv = sv;
sv.datagram = buffer(1024);

/** A new level's table, with nothing sent */
function level(state) {
  sv.state = state;
  sv.particle_precache = new Array(MAX_PARTICLETYPES).fill(null);
  SZ_Clear(sv.datagram);
}

function effectnum(name) {
  qcvm.pr_globals_int[OFS_PARM0] = strings.indexOf(name);
  PF_particleeffectnum();
  return qcvm.pr_globals_float[OFS_RETURN];
}

function pointparticles(effect, org, vel, count) {
  const f = qcvm.pr_globals_float;
  f[OFS_PARM0] = effect;
  f.set(org, OFS_PARM1);
  f.set(vel ?? [0, 0, 0], OFS_PARM2);
  f[OFS_PARM3] = count ?? 1;
  qcvm.pr_argc = vel === undefined ? 2 : 4;
  PF_pointparticles();
}

/** The client reads what the server wrote */
function parse(message) {
  net.net_message.data = new Uint8Array(1024);
  net.net_message.maxsize = 1024;
  SZ_Clear(net.net_message);
  SZ_Write(net.net_message, message.data, message.cursize);
  msg_state.net_message = net.net_message;
  CL_ParseServerMessage();
}

const PUFF = `r_part puff
{
  count 1
  die 5
  veladd 1
}`;

Deno.test("an effect the server numbers and sends is drawn by the client", () => {
  // load for this r_particledesc first, which drops the types
  PScript_RunEffect(null, "none", [0, 0, 0], null, 1, 0);
  PScript_ParseParticleEffectFile("spark", PUFF);
  level(ss_loading);
  const puff = effectnum("spark.puff");
  assertEqual(puff, 1, "the first number");
  assertEqual(effectnum("spark.puff"), 1, "and the same again");
  sv.state = ss_active;

  const joiner = new client_t();
  joiner.message = buffer(1024);
  assert(SV_SendParticlePrecaches(joiner), "all fit");
  parse(joiner.message);
  assertEqual(cl.particle_precache[puff], "spark.puff", "named");

  // numbered with the client already in the game
  const clients = svs.clients;
  svs.clients = [joiner];
  SZ_Clear(joiner.message);
  try {
    assertEqual(effectnum("weather.te_rain"), 2, "a late one is numbered");
  } finally {
    svs.clients = clients;
  }
  assert(SV_SendParticlePrecaches(joiner), "and sent");
  assertEqual(joiner.message.data[0], svcdp_precache, "as a precache");
  parse(joiner.message);
  assertEqual(cl.particle_precache[2], "weather.te_rain", "named too");

  pointparticles(puff, [1, 2, 3], [10, 0, 0], 4);
  particles.count = 0;
  parse(sv.datagram);
  assertEqual(particles.count, 4, "count");
  assertNear(particles.org[0], 1, 0.2, "origin");
  assertNear(particles.vel[0], 10, 0.2, "velocity");

  SZ_Clear(sv.datagram);
  pointparticles(puff, [1, 2, 3]);
  assertEqual(sv.datagram.cursize < 16, true, "the short form");
  particles.count = 0;
  parse(sv.datagram);
  assertEqual(particles.count, 1, "one, standing still");
  assertEqual(particles.vel[0], 0, "no velocity");

  SZ_Clear(sv.datagram);
  pointparticles(0, [1, 2, 3]);
  pointparticles(puff, [1, 2, 3], [0, 0, 0], 0);
  assertEqual(sv.datagram.cursize, 0, "no effect, no count");
});

Deno.test("a signing-on client gets the names over as many messages as they take", () => {
  level(ss_loading);
  effectnum("spark.puff");
  effectnum("TE_PUFF");
  const joiner = new client_t();
  joiner.message = buffer(256);
  joiner.message.maxsize = 24;
  assert(!SV_SendParticlePrecaches(joiner), "one fits");
  assertEqual(joiner.particleidx, 2, "resumes at the second");
  SZ_Clear(joiner.message);
  assert(SV_SendParticlePrecaches(joiner), "then the rest");
  assert(joiner.message.cursize > 0, "the second name");
});

Deno.test("a dotted effect name loads the config it names", async () => {
  COM_AddVirtualFile(
    "particles/late.cfg",
    new TextEncoder().encode("r_part te_drop\n{\n count 1\n}\n"),
  );
  level(ss_loading);
  effectnum("late.te_drop");
  const joiner = new client_t();
  joiner.message = buffer(1024);
  SV_SendParticlePrecaches(joiner);
  parse(joiner.message);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert(PScript_FindParticleType("late.te_drop") !== null, "loaded");

  const reload = async (desc) => {
    r_particledesc.string = desc;
    PScript_EnsureConfigs(null);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return PScript_FindParticleType("late.te_drop") !== null;
  };
  const was = r_particledesc.string;
  try {
    PScript_EnsureConfigs(null);
    assert(await reload("classic other"), "this level's precache reloads it");
    cl.particle_precache.length = 0; // a level that doesn't name it
    assert(!await reload("classic"), "else r_particledesc drops it");
  } finally {
    r_particledesc.string = was;
  }
});

Deno.test("an effectinfo name numbers the whole file", () => {
  COM_AddVirtualFile(
    "effectinfo.txt",
    new TextEncoder().encode(
      "/* effect TE_OFF */\neffect TE_PUFF\ncount 1\neffect TE_PUFF\n",
    ),
  );
  level(ss_loading);
  const own = effectnum("effectinfo.txt");
  const puff = sv.particle_precache.indexOf("TE_PUFF");
  assertEqual(sv.particle_precache[1], "TE_GUNSHOT", "engine events first");
  assert(puff > 1 && puff < own, "then the file's, then the one asked for");
  assert(!sv.particle_precache.includes("TE_OFF"), "not a commented one");
});

Deno.test("savegames keep the effect numbers", () => {
  level(ss_loading);
  const lines = ["}"];
  SV_SaveParticlePrecaches(lines);
  assertEqual(lines.length, 1, "nothing to keep, nothing written");
  effectnum("spark.puff");
  effectnum("TE_PUFF");
  SV_SaveParticlePrecaches(lines);
  level(ss_loading);
  SV_LoadParticlePrecaches(lines);
  assertEqual(sv.particle_precache[2], "TE_PUFF", "restored by number");
  assertEqual(sv.particle_precache[3], null, "no more");
  level(ss_loading);
  SV_LoadParticlePrecaches(["}"]);
  assertEqual(sv.particle_precache[1], null, "a save without them");
});

Deno.test("trailparticles draws along the line, in either argument order", () => {
  PScript_RunEffect(null, "none", [0, 0, 0], null, 1, 0);
  PScript_ParseParticleEffectFile(
    "spark",
    "r_part thread\n{\n step 10\n die 5\n}\n",
  );
  level(ss_active);
  const thread = effectnum("spark.thread");
  const joiner = new client_t();
  joiner.message = buffer(1024);
  SV_SendParticlePrecaches(joiner);
  parse(joiner.message);

  qcvm.edict_table = {
    edicts: [{ index: 0 }],
    num_edicts: 1,
    max_edicts: 1,
  };
  const f = qcvm.pr_globals_float;
  for (const entityFirst of [false, true]) {
    SZ_Clear(sv.datagram);
    // the entity is world, whose number reads the same as an int or a float
    f[entityFirst ? OFS_PARM0 : OFS_PARM1] = 0;
    f[entityFirst ? OFS_PARM1 : OFS_PARM0] = thread;
    f.set([0, 0, 0], OFS_PARM2);
    f.set([100, 0, 0], OFS_PARM3);
    PF_trailparticles();
    particles.count = 0;
    cl.time += 1;
    parse(sv.datagram);
    assert(particles.count >= 10, "one every 10 units");
    assertNear(particles.org[3 * (particles.count - 1)], 95, 15, "to the end");
  }
});

Deno.test("a map's effect keys name effects and a save's give numbers", () => {
  const ed = PR_AllocEdicts(2, 8)[1];
  const saved = [pr_extfields.traileffectnum, pr_extfields.emiteffectnum];
  try {
    pr_extfields.traileffectnum = pr_extfields.emiteffectnum = -1;
    level(ss_loading);
    assert(SV_ParseEffectKey(ed, "traileffect", "spark.puff"), "taken");
    assert(SV_ParseEffectKey(ed, "emiteffect", "TE_PUFF"), "taken");
    assertEqual(sv.particle_precache[1], "spark.puff", "precached");
    assertEqual([SV_TrailEffect(ed), SV_EmitEffect(ed)].join(), "1,2");
    assert(!SV_ParseEffectKey(ed, "message", "hi"), "another key");

    SV_ParseEffectKey(ed, "emiteffectnum", "6");
    assertEqual(SV_EmitEffect(ed), 6, "by number");
    SV_ParseEffectKey(ed, "emiteffectnum", String(MAX_PARTICLETYPES));
    assertEqual(SV_EmitEffect(ed), 0, "out of range");

    // the progs' own field holds it when there is one
    pr_extfields.traileffectnum = 3;
    SV_ParseEffectKey(ed, "traileffectnum", "4");
    assertEqual(ed._fieldAccessor.getFloat(3), 4, "in the field");
    assertEqual(SV_TrailEffect(ed), 4, "read back");

    // names mean nothing once the level runs
    sv.state = ss_active;
    assert(!SV_ParseEffectKey(ed, "traileffect", "spark.puff"), "not loading");
  } finally {
    [pr_extfields.traileffectnum, pr_extfields.emiteffectnum] = saved;
  }
});
