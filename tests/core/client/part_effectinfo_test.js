import { assertEqual, assertNear } from "../../support/assert.js";
import {
  PScript_ImportEffectInfo,
  PScript_ParseParticleFont,
} from "../../../src/core/client/part_effectinfo.ts";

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
effect lamp
type decal
lightradius 200
lightradiusfade 400
effect other
type alphastatic
count 1
time 2 3
`;

Deno.test("effectinfo blocks of one name make a chain, as QSS imports them", () => {
  const font = PScript_ParseParticleFont("5 0.5 0.25 0.75 0.5\nnot a line\n");
  const effects = PScript_ImportEffectInfo("effectinfo", EFFECTS, font);
  assertEqual(effects.map((t) => t.name).join(), "te_gunshot,lamp,other");

  const decal = effects[0];
  const spark = decal.next;
  const blood = spark.next;
  assertEqual(blood.next, null);
  assertEqual(decal.decal, true);
  assertEqual(decal.blend, "invmod");
  assertEqual(decal.die, 20, "a decal with no time lasts 20 seconds");

  assertEqual(spark.scaleFactor, 1, "no growing with distance");
  assertEqual(blood.scaleFactor, 1, "no growing with distance");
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

  assertEqual(effects[1].lightTime, 0.5, "an undrawn block still lights");
  assertEqual(effects[2].blend, "alpha");
  assertEqual(effects[2].die, 2);
  assertEqual(effects[2].randDie, 1);
});
