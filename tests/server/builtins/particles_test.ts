import { assert, assertEqual, assertNear } from "../../support/assert.ts";
import type { SizeBufLike } from "../../../src/net/framing.ts";

await import("../../../src/render/world_surfaces.ts");
const { clParseServerMessage } = await import(
  "../../../src/client/net/parse/message.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const net_framing = await import("../../../src/net/framing.ts");
const { msgState } = await import("../../../src/net/msg_read.ts");
const common = await import("../../../src/net/sizebuf.ts");
const { TC_InitClMain } = await import("../../support/client_bind.ts");
await import("../../support/client_calls.ts");
await TC_InitClMain();
const {
  particles,
  pscriptFindParticleType,
  pscriptEnsureConfigs,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
  r_particledesc,
} = await import("../../../src/fx/particle_script.ts");
const { comAddVirtualFile } = await import("../../../src/fs/game_files.ts");
const { qcvm } = await import("../../../src/vm/progs.ts");
const { prSetStringsData } = await import("../../../src/vm/progs_strings.ts");
const { OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_PARM3, OFS_RETURN } = await import(
  "../../../src/vm/opcodes.ts"
);
const { Client, sv, svs } = await import("../../../src/server/state.ts");
const { ss_active, ss_loading } = await import(
  "../../../src/sim/edict_constants.ts"
);
const { serverState } = await import("../../support/server_state.ts");
const {
  pfParticleeffectnum,
  pfPointparticles,
  pfTrailparticles,
  svEmitEffect,
  svParseEffectKey,
  svTrailEffect,
  svSendParticlePrecaches,
} = await import("../../../src/server/builtins/particles.ts");
const { svLoadExtended, svSaveExtended } = await import(
  "../../../src/server/precache.ts"
);
const { prAllocEdicts } = await import("../../../src/vm/progs_init.ts");
const { prExtfields } = await import("../../../src/vm/edict.ts");
const { MAX_PARTICLETYPES } = await import(
  "../../../src/sim/limits.ts"
);
const { svcdp_precache } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);

const { SizeBuf, szAlloc, szClear, szWrite } = common;

const buffer = (size: number) => {
  const sb = new SizeBuf();
  szAlloc(sb, size);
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
prSetStringsData(new TextEncoder().encode(strings));
const globals = new ArrayBuffer(64 * 4);
qcvm.prGlobalsFloat = new Float32Array(globals);
qcvm.prGlobalsInt = new Int32Array(globals);
serverState.sv = sv;
sv.datagram = buffer(1024);

/** A new level's table, with nothing sent */
function level(state: number) {
  sv.state = state;
  sv.particlePrecache = new Array(MAX_PARTICLETYPES).fill(null);
  szClear(sv.datagram);
}

function effectnum(name: string) {
  qcvm.prGlobalsInt[OFS_PARM0] = strings.indexOf(name);
  pfParticleeffectnum();
  return qcvm.prGlobalsFloat[OFS_RETURN];
}

function pointparticles(
  effect: number,
  org: number[],
  vel?: number[],
  count?: number,
) {
  const f = qcvm.prGlobalsFloat;
  f[OFS_PARM0] = effect;
  f.set(org, OFS_PARM1);
  f.set(vel ?? [0, 0, 0], OFS_PARM2);
  f[OFS_PARM3] = count ?? 1;
  qcvm.prArgc = vel === undefined ? 2 : 4;
  pfPointparticles();
}

/** The client reads what the server wrote */
function parse(message: SizeBufLike) {
  net_framing.netMessage.data = new Uint8Array(1024);
  net_framing.netMessage.maxsize = 1024;
  szClear(net_framing.netMessage);
  szWrite(net_framing.netMessage, message.data, message.cursize);
  msgState.netMessage = net_framing.netMessage;
  clParseServerMessage();
}

const PUFF = `r_part puff
{
  count 1
  die 5
  veladd 1
}`;

Deno.test("an effect the server numbers and sends is drawn by the client", () => {
  // load for this r_particledesc first, which drops the types
  pscriptRunEffect(null, "none", new Float32Array(3), null, 1, 0);
  pscriptParseParticleEffectFile("spark", PUFF);
  level(ss_loading);
  const puff = effectnum("spark.puff");
  assertEqual(puff, 1, "the first number");
  assertEqual(effectnum("spark.puff"), 1, "and the same again");
  sv.state = ss_active;

  const joiner = new Client();
  joiner.message = buffer(1024);
  assert(svSendParticlePrecaches(joiner), "all fit");
  parse(joiner.message);
  assertEqual(cl.particlePrecache[puff], "spark.puff", "named");

  // numbered with the client already in the game
  const clients = svs.clients;
  svs.clients = [joiner];
  szClear(joiner.message);
  try {
    assertEqual(effectnum("weather.te_rain"), 2, "a late one is numbered");
  } finally {
    svs.clients = clients;
  }
  assert(svSendParticlePrecaches(joiner), "and sent");
  assertEqual(joiner.message.data[0], svcdp_precache, "as a precache");
  parse(joiner.message);
  assertEqual(cl.particlePrecache[2], "weather.te_rain", "named too");

  pointparticles(puff, [1, 2, 3], [10, 0, 0], 4);
  // by number, not constant: DarkPlaces' 61 is the point with velocity
  assertEqual(sv.datagram.data[0], 61, "svcdp_pointparticles");
  particles.count = 0;
  parse(sv.datagram);
  assertEqual(particles.count, 4, "count");
  assertNear(particles.org[0], 1, 0.2, "origin");
  assertNear(particles.vel[0], 10, 0.2, "velocity");

  szClear(sv.datagram);
  pointparticles(puff, [1, 2, 3]);
  assertEqual(sv.datagram.cursize < 16, true, "the short form");
  assertEqual(sv.datagram.data[0], 62, "svcdp_pointparticles1");
  particles.count = 0;
  parse(sv.datagram);
  assertEqual(particles.count, 1, "one, standing still");
  assertEqual(particles.vel[0], 0, "no velocity");

  szClear(sv.datagram);
  pointparticles(0, [1, 2, 3]);
  pointparticles(puff, [1, 2, 3], [0, 0, 0], 0);
  assertEqual(sv.datagram.cursize, 0, "no effect, no count");
});

Deno.test("a signing-on client gets the names over as many messages as they take", () => {
  level(ss_loading);
  effectnum("spark.puff");
  effectnum("TE_PUFF");
  const joiner = new Client();
  joiner.message = buffer(256);
  joiner.message.maxsize = 24;
  assert(!svSendParticlePrecaches(joiner), "one fits");
  assertEqual(joiner.particleidx, 2, "resumes at the second");
  szClear(joiner.message);
  assert(svSendParticlePrecaches(joiner), "then the rest");
  assert(joiner.message.cursize > 0, "the second name");
});

Deno.test("a dotted effect name loads the config it names", async () => {
  comAddVirtualFile(
    "particles/late.cfg",
    new TextEncoder().encode("r_part te_drop\n{\n count 1\n}\n"),
  );
  level(ss_loading);
  effectnum("late.te_drop");
  const joiner = new Client();
  joiner.message = buffer(1024);
  svSendParticlePrecaches(joiner);
  parse(joiner.message);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert(pscriptFindParticleType("late.te_drop") !== null, "loaded");

  const reload = async (desc: string) => {
    r_particledesc.string = desc;
    pscriptEnsureConfigs(null);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return pscriptFindParticleType("late.te_drop") !== null;
  };
  const was = r_particledesc.string;
  try {
    pscriptEnsureConfigs(null);
    assert(await reload("classic other"), "this level's precache reloads it");
    cl.particlePrecache.length = 0; // a level that doesn't name it
    assert(!await reload("classic"), "else r_particledesc drops it");
  } finally {
    r_particledesc.string = was;
  }
});

Deno.test("an effectinfo name numbers the whole file", () => {
  comAddVirtualFile(
    "effectinfo.txt",
    new TextEncoder().encode(
      "/* effect TE_OFF */\neffect TE_PUFF\ncount 1\neffect TE_PUFF\n",
    ),
  );
  level(ss_loading);
  const own = effectnum("effectinfo.txt");
  const puff = sv.particlePrecache.indexOf("TE_PUFF");
  assertEqual(sv.particlePrecache[1], "TE_GUNSHOT", "engine events first");
  assert(puff > 1 && puff < own, "then the file's, then the one asked for");
  assert(!sv.particlePrecache.includes("TE_OFF"), "not a commented one");
});

Deno.test("savegames keep the effect numbers", () => {
  level(ss_loading);
  const lines = ["}"];
  svSaveExtended(lines);
  assertEqual(
    lines.some((l) => l.startsWith("sv.particle_")),
    false,
    "nothing to keep",
  );
  effectnum("spark.puff");
  effectnum("TE_PUFF");
  svSaveExtended(lines);
  level(ss_loading);
  svLoadExtended(lines);
  assertEqual(sv.particlePrecache[2], "TE_PUFF", "restored by number");
  assertEqual(sv.particlePrecache[3], null, "no more");
  level(ss_loading);
  svLoadExtended(["}"]);
  assertEqual(sv.particlePrecache[1], null, "a save without them");
});

Deno.test("trailparticles draws along the line, in either argument order", () => {
  pscriptRunEffect(null, "none", new Float32Array(3), null, 1, 0);
  pscriptParseParticleEffectFile(
    "spark",
    "r_part thread\n{\n step 10\n die 5\n}\n",
  );
  level(ss_active);
  const thread = effectnum("spark.thread");
  const joiner = new Client();
  joiner.message = buffer(1024);
  svSendParticlePrecaches(joiner);
  parse(joiner.message);

  const { edicts, numEdicts, maxEdicts } = sv;
  Object.assign(sv, { edicts: [{ index: 0 }], numEdicts: 1, maxEdicts: 1 });
  try {
    const f = qcvm.prGlobalsFloat;
    for (const entityFirst of [false, true]) {
      szClear(sv.datagram);
      // the entity is world, whose number reads the same as an int or a float
      f[entityFirst ? OFS_PARM0 : OFS_PARM1] = 0;
      f[entityFirst ? OFS_PARM1 : OFS_PARM0] = thread;
      f.set([0, 0, 0], OFS_PARM2);
      f.set([100, 0, 0], OFS_PARM3);
      pfTrailparticles();
      assertEqual(sv.datagram.data[0], 60, "svcdp_trailparticles");
      particles.count = 0;
      cl.time += 1;
      parse(sv.datagram);
      assert(particles.count >= 10, "one every 10 units");
      assertNear(
        particles.org[3 * (particles.count - 1)],
        95,
        15,
        "to the end",
      );
    }
  } finally {
    Object.assign(sv, { edicts, numEdicts, maxEdicts });
  }
});

Deno.test("a map's effect keys name effects and a save's give numbers", () => {
  const ed = prAllocEdicts(2, 8)[1];
  const saved = [prExtfields.traileffectnum, prExtfields.emiteffectnum];
  try {
    prExtfields.traileffectnum = prExtfields.emiteffectnum = -1;
    level(ss_loading);
    assert(svParseEffectKey(ed, "traileffect", "spark.puff"), "taken");
    assert(svParseEffectKey(ed, "emiteffect", "TE_PUFF"), "taken");
    assertEqual(sv.particlePrecache[1], "spark.puff", "precached");
    assertEqual([svTrailEffect(ed), svEmitEffect(ed)].join(), "1,2");
    assert(!svParseEffectKey(ed, "message", "hi"), "another key");

    svParseEffectKey(ed, "emiteffectnum", "6");
    assertEqual(svEmitEffect(ed), 6, "by number");
    svParseEffectKey(ed, "emiteffectnum", String(MAX_PARTICLETYPES));
    assertEqual(svEmitEffect(ed), 0, "out of range");

    // the progs' own field holds it when there is one
    prExtfields.traileffectnum = 3;
    svParseEffectKey(ed, "traileffectnum", "4");
    assertEqual(ed._fieldAccessor.getFloat(3), 4, "in the field");
    assertEqual(svTrailEffect(ed), 4, "read back");

    // names mean nothing once the level runs
    sv.state = ss_active;
    assert(!svParseEffectKey(ed, "traileffect", "spark.puff"), "not loading");
  } finally {
    [prExtfields.traileffectnum, prExtfields.emiteffectnum] = saved;
  }
});
