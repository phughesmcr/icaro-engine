import { assert, assertEqual, assertNear } from "../../support/assert.js";
import {
  PScript_ImportEffectInfo,
  PScript_ParseParticleFont,
} from "../../../src/core/client/part_effectinfo.ts";
import {
  particles,
  PScript_AddEffectInfo,
  PScript_ClearParticles,
  PScript_RunEffect,
  PScript_UpdateParticles,
  r_particledesc,
} from "../../../src/core/client/part_script.ts";

const EFFECTS = `/* a block comment
effect NOT_ONE */
effect TE_GUNSHOT
type decal
countabsolute 1
effect TE_GUNSHOT
type spark
count 3 // a line comment
color 0x804000 0xff4000
alpha 256 256 512
tex 5 7
size 1 3
stretchfactor 2
bounce -1
effect TE_GUNSHOT
type blood
count 2
size 4 4
sizeincrease 8
alpha 128 256 64
rotate 0 90 -90 90
underwater
effect other
type alphastatic
count 1
time 2 3
`;

Deno.test("effectinfo blocks of one name make a chain, as QSS imports them", () => {
  const font = PScript_ParseParticleFont("5 0.5 0.25 0.75 0.5\nnot a line\n");
  const effects = PScript_ImportEffectInfo("effectinfo", EFFECTS, font);
  assertEqual(effects.map((t) => t.name).join(), "te_gunshot,other");

  const decal = effects[0];
  const spark = decal.next;
  const blood = spark.next;
  assertEqual(blood.next, null);
  assertEqual(decal.invisible, true, "clipped decals are not drawn");

  assertEqual(spark.spark, true);
  assertEqual(spark.blend, "add");
  assertEqual(spark.count, 3);
  assertEqual(
    [spark.s1, spark.t1, spark.s2, spark.t2].join(),
    "0.5,0.5,0.75,0.25",
  );
  assertEqual(spark.texCount, 2);
  assertNear(spark.rgb[0], 0x80 / 255, 1e-5);
  assertNear(spark.rgbRand[0], (0xff - 0x80) / 255, 1e-5);
  assertNear(spark.stretch, 0.08, 1e-5);
  assertEqual(spark.scale, 2, "size, doubled as FinishParticleType does");
  assertEqual(spark.scaleRand, 4);
  assertEqual(spark.clipType, "effectinfo.te_gunshot");
  assertEqual(spark.alphaChange, -2);
  assertEqual(spark.die, 0.5, "gone when faded out");

  assertEqual(blood.blend, "invmod");
  assertEqual(blood.gravity, 800);
  assertEqual(blood.scale, 16);
  assertEqual(blood.scaleDelta, 32);
  assertEqual(blood.alpha, 0.5);
  assertEqual(blood.alphaRand, 0.5);
  assertEqual(blood.underwaterOnly, true);
  assertNear(blood.spinStart, Math.PI / 4, 1e-5);
  assertNear(blood.spin, -Math.PI / 2, 1e-5);
  assertNear(blood.spinRand, Math.PI, 1e-5);

  assertEqual(effects[1].blend, "alpha");
  assertEqual(effects[1].die, 2);
  assertEqual(effects[1].randDie, 1);
});

Deno.test("a loaded effect spawns its whole chain, else the caller draws id's", () => {
  PScript_ClearParticles();
  const desc = r_particledesc.string;
  r_particledesc.string = "classic";
  try {
    const org = new Float32Array([1, 2, 3]);
    assertEqual(PScript_RunEffect(null, "te_gunshot", org, null, 1, 10), false);
    PScript_AddEffectInfo("effectinfo", EFFECTS, null);
    assertEqual(PScript_RunEffect(null, "te_gunshot", org, null, 1, 10), true);
    // 3 sparks and 2 blood; the decal draws nothing
    assertEqual(particles.count, 5);
    assertEqual(particles.type[0].spark, true);

    const blood = particles.type[3];
    assertEqual(blood.blend, "invmod");
    const scale = particles.scale[3], angle = particles.angle[3];
    PScript_UpdateParticles(null, 0.1, 10.1);
    assert(particles.scale[3] > scale, "sizeincrease");
    assertNear(particles.angle[3], angle + particles.spin[3] * 0.1, 1e-5);
  } finally {
    r_particledesc.string = desc;
    PScript_ClearParticles();
  }
});
