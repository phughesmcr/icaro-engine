import { assertEqual, assertExists, assertNear } from "../support/assert.ts";
import {
  pscriptImportEffectInfo,
  pscriptParseParticleFont,
} from "../../src/fx/effect_info.ts";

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
  const font = pscriptParseParticleFont("5 0.5 0.25 0.75 0.5\nnot a line\n");
  const effects = pscriptImportEffectInfo("effectinfo", EFFECTS, font);
  assertEqual(effects.map((t) => t.name).join(), "te_gunshot,lamp,other");

  const decal = effects[0];
  const spark = decal.next;
  assertExists(spark);
  const blood = spark.next;
  assertExists(blood);
  assertEqual(blood.next, null);
  assertEqual(decal.decal, true);
  assertEqual(decal.blend, "invmodc");
  assertEqual(decal.die, 20, "a decal with no time lasts 20 seconds");

  assertEqual(spark.scaleFactor, 1, "no growing with distance");
  assertEqual(blood.scaleFactor, 1, "no growing with distance");
  assertEqual(spark.shape, "texturedspark");
  assertEqual(spark.blend, "premul");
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

  assertEqual(blood.blend, "invmodc");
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
  assertEqual(effects[2].premul, 1);
  assertEqual(effects[2].die, 2);
  assertEqual(effects[2].randDie, 1);
});

Deno.test("effectinfo ignores what QSS ignores and keeps what it keeps", () => {
  const font = pscriptParseParticleFont("63 0.5 0 1 0.5 // a comment\n");
  assertEqual(font[63 * 4], 0.5, "a particlefont line with a comment");
  const [t] = pscriptImportEffectInfo(
    "effectinfo",
    `effect T_ROCKET
type mystery
count 2 3
size 4
type decal
orientation oriented
orientation sideways
`,
    font,
  );
  assertEqual(t.name, "tr_rocket", "the older name");
  assertEqual(t.blend, "invmodc", "type decal");
  assertEqual(t.decal, true, "a cdecal stays one if oriented or unknown");
  assertEqual(t.count, 0, "two values for count");
  const [u, v] = pscriptImportEffectInfo(
    "effectinfo",
    "effect a\ntype mystery\neffect b\ntype spark\nstretchfactor 0\n",
    font,
  );
  assertEqual(`${u.blend} ${u.premul}`, "premul 1", "an unknown type");
  assertEqual(v.stretch, 0.05, "no stretch is the old default");
});
