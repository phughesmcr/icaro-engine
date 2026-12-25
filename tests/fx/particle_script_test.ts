import {
  ParticleType,
  pscriptEnterRunList,
  runList,
} from "../../src/fx/particle_type.ts";
import { cmdExecuteString } from "../../src/console/cmd.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import {
  r_bloodstains,
  r_stains,
  stainMaps,
  wipeStains,
} from "../../src/fx/stain.ts";
import { addFakePack, makeWav, withSound } from "../support/fake_audio.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../support/assert.ts";
import {
  particles,
  pscriptAddEffectInfo,
  pscriptClearParticles,
  pscriptEmit,
  pscriptFindParticleType,
  pscriptInit,
  pscriptModelEffects,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
  pscriptRunParticle,
  pscriptRunParticleWeather,
  pscriptSetParticleLimit,
  pscriptTrail,
  pscriptUpdateParticles,
  r_bouncysparks,
  r_part_beams,
  r_part_contentswitch,
  r_part_density,
  r_part_maxparticles,
  r_part_sparks,
  r_part_sparks_textured,
  r_part_sparks_trifan,
  r_particle_tracelimit,
  r_particledesc,
} from "../../src/fx/particle_script.ts";
import { decals, r_decal_noperpendicular } from "../../src/fx/decal.ts";
import { clVisedicts } from "../../src/client/session.ts";
import { clState } from "../../src/client/client_state.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { Entity } from "../../src/sim/entity_types.ts";
import { mod_brush, type Model } from "../../src/sim/model/types.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LAVA,
  CONTENTS_SKY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../src/sim/model/bspfile.ts";
import { d8to24table } from "../../src/platform/vid_state.ts";
import { keptAfterGc } from "../support/force_gc.ts";
import { makeHull } from "../support/hull.ts";
import { makeBrushModel, type ModelFixture } from "../support/brush_model.ts";

// Rain and its splash, as Arcane Dimensions' particles/fte_weather.cfg
const RAIN = `// a comment
r_part te_rain
{
  texture ball\r
  type texturedspark
  count 1
  alpha 0.5
  rgb 255 128 0
  die 2
  veladd 1
  scale 1
  stretchfactor -40
  cliptype weather.rainsplash
  clipbounce 100
  clipcount 5
}
r_part weather.rainsplash
{
  randomvel 50 50
  count 1
  die 0.4
  scale 50
  gravity 800
}
`;

const floorPlane = {
  normal: new Float32Array([0, 0, 1]),
  dist: 0,
  type: 2,
  signbits: 0,
};

/** A world whose hull 0 is solid below z = 0 */
function floorWorld(geometry: ModelFixture = {}) {
  return makeBrushModel({
    name: "maps/floor.bsp",
    hulls: [makeHull({
      clipnodes: [{ planenum: 0, children: [CONTENTS_EMPTY, CONTENTS_SOLID] }],
      planes: [floorPlane],
      firstclipnode: 0,
      lastclipnode: 0,
      clipMins: new Float32Array(3),
      clipMaxs: new Float32Array(3),
    })],
    ...geometry,
  });
}

/** Rain from one point, `speed` units a second downwards */
function rain(
  world: Model | null,
  count: number,
  { z = 100, speed = 400, colour = 0 } = {},
) {
  pscriptRunParticleWeather(
    world,
    new Float32Array([8, 8, z]),
    new Float32Array([8, 8, z]),
    new Float32Array([0, 0, -speed]),
    count,
    colour,
    "rain",
    1,
  );
}

/** The configs a test parses itself must not be replaced by a load */
function withConfig(world: Model | null, fn: () => void) {
  const saved = r_particledesc.string;
  const savedBeams = r_part_beams.value;
  try {
    r_part_beams.value = 1; // its default, which registration would set
    pscriptClearParticles();
    r_particledesc.string = "classic";
    // the first call loads for this r_particledesc and map, dropping the types
    rain(world, 1);
    pscriptParseParticleEffectFile("test", RAIN);
    fn();
  } finally {
    r_particledesc.string = saved;
    r_part_beams.value = savedBeams;
    pscriptClearParticles();
  }
}

Deno.test("r_part blocks become particle types, dotted names too", () => {
  withConfig(null, () => {
    const t = pscriptFindParticleType("TE_RAIN");
    assertExists(t, "te_rain");
    assertEqual(t.shape, "texturedspark");
    assertEqual(t.count, 1, "the +te_rain chain is not ported");
    assertEqual(t.stretch, -40, "stretchfactor");
    assertEqual(t.clipType, "weather.rainsplash", "cliptype");
    assertNear(t.alphaChange, -0.25, 1e-6, "fades out over die");
    const splash = pscriptFindParticleType("weather.rainsplash");
    assertEqual(splash?.config, "weather", "the dot names the config");
    assertEqual(splash?.velWRand[2], 50, "randomvel's vertical range");
  });
});

Deno.test("rain spawns nothing until a config defines it", () => {
  pscriptClearParticles();
  rain(null, 10);
  assertEqual(particles.count, 0, "r_particledesc classic");
  pscriptClearParticles();
});

Deno.test("rain spawns its count along the velocity, in palette colour", () => {
  const saved = d8to24table[12];
  d8to24table[12] = 0xff0000ff; // red
  try {
    withConfig(null, () => {
      rain(null, 3, { colour: 12 });
      assertEqual(particles.count, 3, "count");
      assertEqual(particles.org[2], 100, "in the box");
      assertEqual(particles.vel[2], -400, "veladd 1");
      assertEqual(particles.rgba[0], 1, "te_rain takes the palette colour");
      assertEqual(particles.rgba[1], 0, "te_rain takes the palette colour");
      assertEqual(particles.rgba[3], 0.5, "alpha");
    });
  } finally {
    d8to24table[12] = saved;
  }
});

Deno.test("rain that reaches the world turns into its splash", () => {
  const world = floorWorld();
  withConfig(world, () => {
    rain(world, 1, { z: 20 });
    pscriptUpdateParticles(world, 0.025, 1.025);
    assertEqual(particles.count, 1, "still falling");
    assertEqual(particles.type[0]?.name, "te_rain", "still falling");
    pscriptUpdateParticles(world, 0.05, 1.075);
    assertEqual(particles.count, 5, "clipcount splashes");
    assertEqual(particles.type[0]?.name, "rainsplash", "splash");
    assertNear(particles.org[2], 0, 0.1, "where it hit");
    pscriptUpdateParticles(world, 0.5, 2);
    assertEqual(particles.count, 0, "the splash dies");
  });
});

Deno.test("r_bouncysparks and the trace limit let rain pass the floor", () => {
  const world = floorWorld();
  withConfig(world, () => {
    for (const cvar of [r_bouncysparks, r_particle_tracelimit]) {
      const saved = cvar.value;
      cvar.value = 0;
      try {
        particles.count = 0;
        rain(world, 1, { z: 20 });
        pscriptUpdateParticles(world, 0.1, 1.1);
        assertEqual(particles.count, 1, cvar.name);
        assertEqual(particles.type[0]?.name, "te_rain", cvar.name);
        assert(particles.org[2] < 0, cvar.name + " " + particles.org[2]);
      } finally {
        cvar.value = saved;
      }
    }
  });
});

Deno.test("the light keys, clipbounce -2 and the older spellings are read", () => {
  withEffects(
    "r_part lamp\n{\n lightradius 100 200\n lightrgb 1 0.5 0\n" +
      " lightradiusfade 300\n offsetspread 3\n offsetspreadvert 4\n up 5\n" +
      " cliptype other\n clipbounce -2\n}\n",
    () => {
      const t = pscriptFindParticleType("lamp");
      assertExists(t);
      assertEqual([t.lightRadius, t.lightRadiusRand].join(), "100,100");
      assertEqual(Array.from(t.lightColor).join(), "1,0.5,0");
      assertNear(t.lightTime, 1 / 3, 1e-6, "radius over fade");
      assertEqual([t.spawnVel, t.spawnVelVert, t.orgBias[2]].join(), "3,4,5");
      assertEqual(t.splat, true);
    },
  );
});

Deno.test("r_part_density scales counts and trail spacing", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block("burst", "count 10") + block("spaced", "step 1"),
    (world, run) => {
      const saved = r_part_density.value;
      const trail = () => {
        particles.count = 0;
        const origin = new Float32Array(3);
        const end = new Float32Array([40, 0, 0]);
        pscriptTrail(world, "spaced", 9, origin, end, 1, 1);
        return particles.count;
      };
      try {
        particles.count = 0;
        run("burst", 4);
        assertEqual(particles.count, 40);
        const full = trail();
        r_part_density.value = 0.5;
        particles.count = 0;
        run("burst", 4);
        assertEqual(particles.count, 20);
        assertNear(trail(), full / 2, 1, "twice as far apart");
        r_part_density.value = 0;
        assertEqual(trail(), 0);
      } finally {
        r_part_density.value = saved;
      }
    },
  );
});

// a chain of three, the first of which draws nothing
const GUNSHOT = `effect TE_GUNSHOT
type decal
countabsolute 1
effect TE_GUNSHOT
type spark
count 3
effect TE_GUNSHOT
type smoke
count 2
sizeincrease 8
rotate 0 90 -90 90
velocitymultiplier 5
`;

Deno.test("a loaded effect spawns its whole chain, else the caller draws id's", () => {
  pscriptClearParticles();
  const desc = r_particledesc.string;
  r_particledesc.string = "classic";
  try {
    const org = new Float32Array([1, 2, 3]);
    assertEqual(pscriptRunEffect(null, "te_gunshot", org, null, 1, 10), false);
    pscriptAddEffectInfo("effectinfo", GUNSHOT, null);
    assertEqual(pscriptRunEffect(null, "te_gunshot", org, null, 1, 10), true);
    assertEqual(particles.count, 5, "3 sparks and 2 smoke");
    assertEqual(particles.type[0]?.shape, "texturedspark");
    assertEqual(particles.vel[3 * 3 + 2], -5, "veladd down, without a dir");

    const scale = particles.scale[3], angle = particles.angle[3];
    pscriptUpdateParticles(null, 0.1, 10.1);
    assert(particles.scale[3] > scale, "sizeincrease");
    assertNear(particles.angle[3], angle + particles.spin[3] * 0.1, 1e-5);
  } finally {
    r_particledesc.string = desc;
    pscriptClearParticles();
  }
});

Deno.test("r_part_maxparticles sizes the pool, and a change empties it", () => {
  const world = floorWorld();
  const saved = r_part_maxparticles.value;
  try {
    withConfig(world, () => {
      rain(world, 5);
      assertEqual(particles.capacity, 65536, "QSS's default");
      assertEqual(particles.org.length, 65536 * 3);
      r_part_maxparticles.value = 3;
      pscriptUpdateParticles(null, 0.01, 1.01);
      assertEqual(particles.count, 0, "the change drops the live ones");
      rain(world, 5);
      assertEqual(particles.count, 3, "no more than fit");
    });
  } finally {
    r_part_maxparticles.value = saved;
  }
});

/** Spawns the effect of this name; whether there is one */
type RunEffect = (name: string, count: number, at?: number[]) => boolean;

/** `fn` with `config` loaded as test.cfg over an empty world */
function withEffects(
  config: string,
  fn: (world: Model, run: RunEffect) => void,
) {
  const world = floorWorld();
  withConfig(world, () => {
    particles.count = 0;
    pscriptParseParticleEffectFile("test", config);
    fn(world, (name, count, at = [0, 0, 100]) =>
      pscriptRunEffect(
        world,
        name,
        new Float32Array(at),
        null,
        count,
        1,
      ));
  });
}

const typeNames = () =>
  Array.from({ length: particles.count }, (_, n) => {
    const type = particles.type[n];
    assertExists(type);
    return type.name;
  }).sort().join();

Deno.test("assoc spawns the type it names with the effect, and a +name chain replaces it", () => {
  const spark = (name: string, assoc = "") =>
    `r_part ${name}\n{\n  count 1\n  die 1\n  ${assoc}\n}\n`;
  withEffects(
    // flame names a type defined after it, and smoke names flame back
    spark("flame", "assoc smoke") + spark("smoke", "assoc flame") +
      spark("lone", "assoc lone") + spark("wick", "assoc flame") +
      spark("+wick"),
    (_world, run) => {
      run("flame", 1);
      assertEqual(typeNames(), "flame,smoke", "no loop back");
      particles.count = 0;
      run("lone", 1);
      assertEqual(typeNames(), "lone", "not itself");
      particles.count = 0;
      run("wick", 1);
      assertEqual(typeNames(), "+0wick,wick", "the chain took assoc's place");
    },
  );
});

Deno.test("underwater and notunderwater look for the contents they name", () => {
  const spark = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  count 1\n  die 1\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    spark("wet", "underwater") + spark("dry", "notunderwater") +
      spark("hot", "underwater lava slime") +
      spark("rain", "notunderwater water") +
      spark("both", "underwater", "notunderwater"),
    (world, run) => {
      Object.assign(world, floorWorld({ root: { contents: CONTENTS_EMPTY } }));
      const { leafs } = world;
      assertExists(leafs);
      const at = (contents: number) => {
        leafs.contents[1] = contents;
        particles.count = 0;
        for (const name of ["wet", "dry", "hot", "rain", "both"]) run(name, 1);
        return typeNames();
      };
      assertEqual(at(CONTENTS_EMPTY), "both,dry,rain", "air");
      assertEqual(at(CONTENTS_WATER), "wet", "water");
      assertEqual(at(CONTENTS_LAVA), "hot,rain,wet", "lava");
      assertEqual(at(CONTENTS_SKY), "rain,wet", "sky is a fluid");

      // only at the spawn, as QSS checks it
      at(CONTENTS_EMPTY);
      leafs.contents[1] = CONTENTS_WATER;
      pscriptUpdateParticles(world, 0.01, 1.01);
      assertEqual(typeNames(), "both,dry,rain", "they live on in water");
    },
  );
});

Deno.test("randomvel with one value spreads up and down by it too", () => {
  withEffects(
    "r_part one\n{\n  randomvel 50\n}\nr_part two\n{\n  randomvel 50 20\n}\n",
    () => {
      const spread = (name: string) => {
        const t = pscriptFindParticleType(name);
        assertExists(t);
        return [t.velWRand.join(), t.velBias.join()];
      };
      assertEqual(spread("one").join(";"), "50,50,50;0,0,0");
      assertEqual(spread("two").join(";"), "50,50,20;0,0,0");
    },
  );
});

Deno.test("areaspreadvert spreads a level trail up and down, not along it", () => {
  withEffects(
    "r_part column\n{\n  step 1\n  die 1\n  areaspread 0\n  areaspreadvert 100\n}\n",
    (world) => {
      particles.count = 0;
      const from = new Float32Array([0, 0, 200]);
      const to = new Float32Array([32, 0, 200]);
      pscriptTrail(world, "column", 1, from, to, 0.1, 1);
      let high = 0;
      for (let n = 0; n < particles.count; n++) {
        high = Math.max(high, Math.abs(particles.org[n * 3 + 2] - 200));
        const x = particles.org[n * 3];
        assert(x >= 0 && x <= 32, `along the trail, ${x}`);
      }
      assert(high > 10, `up and down, ${high}`);
    },
  );
});

Deno.test("the colour keys set a particle's colour and its change", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  count 1\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block("parts", "red 255", "green 51", "bluedelta 102") +
      block("float", "rgbf 0.5 0.25 1", "rgbdeltaf -0.12", "rgbdeltatime 0.5") +
      block("rand", "rgbrand 255", "rgbrandsync 1") +
      block("own", "rgbrandf 1 1 1") +
      block("faded", "alpha 0.5", "alpharand 0.25", "alphachange 0.1"),
    (_world, run) => {
      const spawn = (name: string) => {
        particles.count = 0;
        run(name, 1);
        return particles.rgba.subarray(0, 4);
      };
      const colour = () =>
        Array.from(particles.rgba.subarray(0, 3), (v) => v.toFixed(2)).join();
      spawn("parts");
      assertEqual(colour(), "1.00,0.20,0.00");
      pscriptUpdateParticles(null, 0.5, 1.5);
      assertEqual(colour(), "1.00,0.20,0.20", "bluedelta over die");

      spawn("float");
      assertEqual(colour(), "0.50,0.25,1.00");
      pscriptUpdateParticles(null, 0.25, 1.25);
      assertEqual(colour(), "0.47,0.22,0.97");
      pscriptUpdateParticles(null, 0.5, 1.75);
      assertEqual(colour(), "0.47,0.22,0.97", "past rgbdeltatime");

      const together = spawn("rand");
      assertEqual(together[0], together[1], "synced");
      const apart = spawn("own");
      assert(apart[0] !== apart[1], "each its own");

      const alpha = spawn("faded")[3];
      assert(alpha >= 0.5 && alpha < 0.75, `${alpha}`);
    },
  );
});

Deno.test("the motion keys set a particle's size, turn and when it spawns", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  count 1\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block(
      "turn",
      "rotation 90 90 180 180",
      "scale 3",
      "scalerand 0",
      "bounce 2",
    ) +
      block("never", "spawnchance 0", "assoc after") +
      block("after") +
      block("slow", "spawntime 1") +
      block("frame", "perframe"),
    (world, run) => {
      run("turn", 1);
      assertNear(particles.angle[0], Math.PI / 2, 1e-6);
      assertNear(particles.spin[0], Math.PI, 1e-6);
      const [turn] = particles.type;
      assertExists(turn);
      assertEqual(turn.clipBounce, 2);
      assertEqual(turn.clipType, turn.key);

      particles.count = 0;
      run("never", 5);
      assertEqual(particles.count, 0, "nor what follows in the chain");

      const origin = new Float32Array(3);
      const emit = (time: number) => {
        particles.count = 0;
        pscriptEmit(world, "slow", 7, origin, origin, 1, time);
        return particles.count;
      };
      assertEqual(emit(1), 1);
      assertEqual(emit(1.5), 0, "still waiting");
      assertEqual(emit(2.1), 1);
      const end = new Float32Array([1, 0, 0]);
      const trail = (time: number) => {
        particles.count = 0;
        pscriptTrail(world, "slow", 8, origin, end, 1, time);
        return particles.count;
      };
      assertEqual(trail(1), 1);
      assertEqual(trail(1.5), 0, "still waiting");

      const saved = hostTiming.hostFrametime;
      try {
        hostTiming.hostFrametime = 0.25;
        particles.count = 0;
        run("frame", 1);
        assertEqual(particles.count, 4);
      } finally {
        hostTiming.hostFrametime = saved;
      }
    },
  );
});

Deno.test("spawn modes and trail shapes place particles as QSS does", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  count 1\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block("splash", "spawnmode lavasplash", "spawnorg 16 0", "spawnvel 10") +
      block("shell", "spawnmode distball 0 8", "spawnorg 1") +
      block("coil", "step 4", "spawnmode spiral 16", "spawnorg 3") +
      block("sides", "step 4", "spawnmode tracer", "spawnorg 2") +
      block("ends", "step 3", "averageout", "nospreadfirst", "spawnorg 5 5") +
      block("tracer", "step 1", "colorindex 52", "citracer"),
    (world, run) => {
      const at = (n: number, j: number) => particles.org[n * 3 + j];
      run("splash", 16);
      // a 4 by 4 grid of cells of 8, the first at its low corner
      assert(at(0, 0) >= -16 && at(0, 0) < -8, `${at(0, 0)}`);
      assert(at(5, 0) >= -8 && at(5, 0) < 0, `${at(5, 0)}`);
      assert(particles.vel[2] < 0, "with no direction the axis is down");

      particles.count = 0;
      run("shell", 4);
      for (let n = 0; n < 4; n++) {
        const out = Math.hypot(at(n, 0), at(n, 1), at(n, 2) - 100);
        assert(out >= 7 && out <= 9, `${out}`);
      }

      const trail = (name: string, key: number, length: number) => {
        particles.count = 0;
        const from = new Float32Array(3);
        const to = new Float32Array([length, 0, 0]);
        pscriptTrail(world, name, key, from, to, 0.1, 1);
        return particles.count;
      };
      assertEqual(trail("coil", 21, 16), 4);
      for (let n = 0; n < 4; n++) {
        assertNear(Math.hypot(at(n, 1), at(n, 2)), 3, 1e-4, "around it");
      }
      assert(Math.abs(at(0, 1) - at(1, 1)) > 1, "turning");

      assertEqual(trail("sides", 22, 40), 10);
      assertNear(Math.abs(at(0, 1)), 2, 1e-4);
      assert(at(0, 1) * at(1, 1) < 0, "to each side by turns");

      assertEqual(trail("ends", 23, 10), 5);
      assertEqual([at(0, 0), at(0, 1)].join(), "0,0", "no spread at the start");
      assertNear(at(4, 0), 10, 5, "one on the end");

      const saved = [d8to24table[52], d8to24table[60]];
      try {
        d8to24table[52] = 10;
        d8to24table[60] = 20;
        trail("tracer", 24, 8);
        const reds = Array.from(
          { length: particles.count },
          (_, n) => Math.round(particles.rgba[n * 4] * 255),
        );
        assertEqual(reds.join(), "10,10,10,20,20,20,20,10", "by fours");
      } finally {
        [d8to24table[52], d8to24table[60]] = saved;
      }
    },
  );
});

Deno.test("each link has its own clock, and nostate switches them off", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  count 1\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block("head", "spawntime 1", "assoc tail") +
      block("tail", "spawntime 1") +
      block("free", "nostate", "spawntime 1", "assoc tail"),
    (world) => {
      const origin = new Float32Array(3);
      const to = new Float32Array([1, 0, 0]);
      const emit = (name: string, key: number, time: number) => {
        particles.count = 0;
        pscriptEmit(world, name, key, origin, origin, 1, time);
        return particles.count;
      };
      assertEqual(emit("head", 31, 1), 2, "both links");
      assertEqual(emit("head", 31, 1.5), 0);
      assertEqual(emit("free", 32, 1), 2);
      assertEqual(emit("free", 32, 1.5), 2, "no clock to wait on");
      const trail = (name: string, key: number, time: number) => {
        particles.count = 0;
        pscriptTrail(world, name, key, origin, to, 1, time);
        return particles.count;
      };
      assertEqual(trail("free", 33, 1), 2);
      assertEqual(trail("free", 33, 1.5), 2, "the next link waits no more");
    },
  );
});

Deno.test("circle, telebox, nospreadlast and countrand place particles", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block("ring", "step 4", "spawnmode circle", "spawnorg 3") +
      block("tele", "count 1", "spawnmode telebox", "spawnorg 8 8") +
      block("last", "step 3", "averageout", "nospreadlast", "spawnorg 5 5") +
      block("jitter", "step 4 0.5"),
    (world, run) => {
      const at = (n: number, j: number) => particles.org[n * 3 + j];
      run("tele", 8);
      // a 4 by 4 by 4 grid of cells of 4, thrown from the low corner
      assert(at(0, 0) >= -8 && at(0, 0) < -4, `${at(0, 0)}`);
      assert(at(1, 0) >= -4 && at(1, 0) < 0, `${at(1, 0)}`);
      // with no direction the axis is down
      assert(at(0, 2) > 104 && at(0, 2) <= 108, `${at(0, 2)}`);

      const trail = (name: string, key: number, length: number) => {
        particles.count = 0;
        const from = new Float32Array(3);
        const to = new Float32Array([length, 0, 0]);
        pscriptTrail(world, name, key, from, to, 0.1, 1);
        return particles.count;
      };
      assertEqual(trail("ring", 41, 40), 10);
      // across the trail by the radius, and ahead by the turn so far
      assertNear(Math.hypot(at(0, 1), at(0, 2)), 3, 1e-4);
      assertNear(at(0, 0), 4 * 4 * 2 * Math.PI / 256, 1e-4);

      trail("last", 42, 10);
      assertEqual([at(4, 0), at(4, 1), at(4, 2)].join(), "10,0,0");

      trail("jitter", 43, 400);
      assert(at(99, 0) > 396, `pushed ahead: ${at(99, 0)}`);
    },
  );
});

Deno.test("a full pool gives up 256 particles for new ones", () => {
  withEffects("r_part mote\n{\n  count 1\n  die 60\n}\n", (_world, run) => {
    try {
      pscriptSetParticleLimit(300);
      run("mote", 400);
      assertEqual(particles.count, 300);
      pscriptUpdateParticles(null, 0.1, 1.1);
      assertEqual(particles.count, 44);
      pscriptUpdateParticles(null, 0.1, 1.2);
      assertEqual(particles.count, 44, "only when full");
    } finally {
      pscriptSetParticleLimit(Infinity);
    }
  });
});

Deno.test("old names, redirects and namespaces find their effects", () => {
  const block = (name: string, ...lines: string[]) =>
    `r_part ${name}\n{\n  count 1\n  die 2\n  ${lines.join("\n  ")}\n}\n`;
  withEffects(
    block("t_rocket") + block("te_explosion2", "colorindex 0 1") +
      "r_part namespace other\n" + block("spark") +
      "r_partredirect te_gunshot other.spark\n" +
      "r_partredirect loop1 loop2\nr_partredirect loop2 loop1\n",
    () => {
      const key = (name: string) => pscriptFindParticleType(name)?.key;
      assertEqual(key("tr_rocket"), "test.tr_rocket");
      assertEqual(key("t_rocket"), "test.tr_rocket");
      assertEqual(key("other.spark"), "other.spark");
      assertEqual(key("TE_GUNSHOT"), "other.spark");
      assertEqual(key("loop1"), undefined, "a loop finds nothing");
      const tinted = pscriptFindParticleType("te_explosion2_64_8");
      assertExists(tinted);
      assertEqual([tinted.colorIndex, tinted.colorRand].join(), "64,8");
      assertEqual(pscriptFindParticleType("te_explosion2")?.colorIndex, 0);
      pscriptParseParticleEffectFile(
        "test",
        block("t_rocket", "die 9"),
        true,
      );
      assertEqual(pscriptFindParticleType("tr_rocket")?.die, 2, "weak");
      pscriptParseParticleEffectFile("test", "r_partredirect te_gunshot\n");
      assertEqual(key("te_gunshot"), "other.spark", "only says where it goes");
      pscriptParseParticleEffectFile("test", 'r_partredirect te_gunshot ""\n');
      assertEqual(key("te_gunshot"), undefined);
    },
  );
});

Deno.test("a recoloured explosion drops an association that would loop", () => {
  const block = (name: string, line = "") =>
    `r_part ${name}\n{\n  count 1\n  die 2\n  ${line}\n}\n`;
  const tinted = "te_explosion2_0_10";
  const loop = `assoc .${tinted}`;
  const cases = [
    ["itself", block("te_explosion2", loop), tinted],
    [
      "through another type",
      block("te_explosion2", "assoc mid") + block("mid", loop),
      `mid,${tinted}`,
    ],
    [
      "through a + link",
      block("te_explosion2") + block("+te_explosion2", loop),
      `+0te_explosion2,${tinted}`,
    ],
  ];
  for (const [what, config, spawned] of cases) {
    withEffects(config, (world, run) => {
      run(tinted, 1);
      assertEqual(typeNames(), spawned, what);
      particles.count = 0;
      const origin = new Float32Array(3);
      pscriptEmit(world, tinted, 41, origin, origin, 1, 1);
      assertEqual(typeNames(), spawned, `${what}, from an emitter`);
    });
  }
});

Deno.test("a recoloured explosion keeps an association that ends", () => {
  const block = (name: string, line = "") =>
    `r_part ${name}\n{\n  count 1\n  die 1\n  ${line}\n}\n`;
  withEffects(
    block("te_explosion2", "assoc smoke") + block("smoke"),
    (_world, run) => {
      run("te_explosion2_0_10", 1);
      assertEqual(typeNames(), "smoke,te_explosion2_0_10");
    },
  );
});

Deno.test("a recoloured explosion drops an inwater that leads back to it", () => {
  const block = (name: string, line = "") =>
    `r_part ${name}\n{\n  step 8\n  die 1\n  ${line}\n}\n`;
  withEffects(
    block("te_explosion2", "inwater foam") +
      block("foam", "assoc .te_explosion2_0_10"),
    (world) => {
      Object.assign(world, floorWorld({ root: { contents: CONTENTS_EMPTY } }));
      assertExists(world.leafs);
      world.leafs.contents[1] = CONTENTS_WATER;
      particles.count = 0;
      const from = new Float32Array([0, 0, 100]);
      const to = new Float32Array([8, 0, 100]);
      pscriptTrail(world, "te_explosion2_0_10", 42, from, to, 0.1, 1);
      assertEqual(
        [...new Set(typeNames().split(","))].join(),
        "te_explosion2_0_10",
      );
    },
  );
});

Deno.test("inwater starts the effect from the type it names, in a liquid", () => {
  const spark = (name: string, line = "") =>
    `r_part ${name}\n{\n  step 8\n  die 1\n  ${line}\n}\n`;
  withEffects(
    spark("splash", "inwater bubbles") + spark("bubbles", "inwater foam") +
      spark("foam") + spark("mute", "inwater nothing") +
      spark("wake", "assoc ring") + spark("ring", "inwater foam") +
      spark("tail", "inwater eel") + spark("eel", "assoc tail"),
    (world, run) => {
      Object.assign(world, floorWorld({ root: { contents: CONTENTS_EMPTY } }));
      const names = (name: string) => {
        particles.count = 0;
        run(name, 8);
        return typeNames();
      };
      let key = 0;
      const trail = (name: string) => {
        particles.count = 0;
        const from = new Float32Array([0, 0, 100]);
        const to = new Float32Array([64, 0, 100]);
        pscriptTrail(world, name, ++key, from, to, 0.1, 1);
        return [...new Set(typeNames().split(","))].join();
      };
      assertEqual(names("splash"), "splash", "in air");
      assertEqual(trail("wake"), "ring,wake", "a trail in air");
      try {
        assertExists(world.leafs);
        world.leafs.contents[1] = CONTENTS_WATER;
        assertEqual(names("splash"), "bubbles", "switched once");
        assertEqual(names("mute"), "", "a name nothing defines");
        assertEqual(trail("splash"), "bubbles", "a trail switches too");
        assertEqual(trail("wake"), "foam,wake", "at every link");
        assertEqual(names("wake"), "ring,wake", "a point effect's first only");
        assertEqual(trail("eel"), "eel", "a loop through inwater ends");
        r_part_contentswitch.value = 0;
        assertEqual(names("splash"), "splash", "r_part_contentswitch 0");
      } finally {
        r_part_contentswitch.value = 1;
      }
    },
  );
});

Deno.test("+name adds a type to an effect, and redefining the name drops it", () => {
  withEffects(
    `
r_part puff
{
  count 1
  die 1
}
r_part +puff
{
  count 2
  die 1
}
r_part +puff
{
  count 1
  die 1
}
`,
    (_world, run) => {
      run("puff", 1);
      assertEqual(typeNames(), "+0puff,+0puff,+1puff,puff");
      particles.count = 0;
      pscriptParseParticleEffectFile("test", "r_part puff\n{\ncount 1\n}\n");
      run("puff", 1);
      assertEqual(typeNames(), "puff");
    },
  );
});

Deno.test("spawnmode uniformcircle spaces its particles evenly", () => {
  withEffects(
    `
r_part ring
{
  count 4
  die 1
  spawnmode uniformcircle
  spawnorg 10
}
`,
    (_world, run) => {
      run("ring", 1);
      const at = Array.from(
        { length: particles.count },
        (_, n) =>
          [0, 1].map((j) => Math.round(particles.org[n * 3 + j]) + 0).join(" "),
      );
      assertEqual(at.join(), "10 0,0 10,-10 0,0 -10");
    },
  );
});

Deno.test("a type's particles emit its emit type, every interval or along each move", () => {
  withEffects(
    `
r_part spark
{
  count 1
  die 10
  velbias 100 0 0
  emit smoke
  emitinterval 0.5
  emitstart 0.25
}
r_part rocket
{
  count 1
  die 10
  velbias 100 0 0
  emit line
  emitinterval -1
}
r_part smoke
{
  count 1
  die 10
}
r_part line
{
  step 5
  die 10
}
r_part flash
{
  count 1
  die 0
  emit smoke
}
`,
    (world, run) => {
      const smoke = () => typeNames().split("smoke").length - 1;
      run("spark", 1);
      pscriptUpdateParticles(world, 0.2, 1.2);
      assertEqual(smoke(), 0, "not before emitstart");
      pscriptUpdateParticles(world, 0.1, 1.3);
      assertEqual(smoke(), 1);
      pscriptUpdateParticles(world, 0.4, 1.7);
      assertEqual(smoke(), 1, "not within the interval");
      pscriptUpdateParticles(world, 0.2, 1.9);
      assertEqual(smoke(), 2);

      particles.count = 0;
      run("rocket", 1);
      pscriptUpdateParticles(world, 0.2, 1.2);
      assertEqual(particles.count, 5, "a particle each 5 units of 20");

      particles.count = 0;
      run("flash", 1);
      pscriptUpdateParticles(world, 0.1, 1.1);
      assertEqual(typeNames(), "smoke", "a one-frame type emits as it goes");
    },
  );
});

Deno.test("a type with sounds plays one at each spawn, as its volume and weight say", () => {
  addFakePack([{ name: "sound/fx/pop.wav", data: makeWav(400) }]);
  withSound((ctx) => {
    withEffects(
      `
r_part pop
{
  count 1
  die 1
  sound fx/pop.wav vol=0.5 attn=none
}
r_part mute
{
  count 1
  die 1
  sound fx/pop.wav weight=0
  sound fx/pop.wav vol=0 weight=1000000
}
r_part quirk
{
  count 1
  die 1
  sound fx/pop.wav 1 0
}
`,
      (_world, run) => {
        run("mute", 1);
        assertEqual(ctx.playing.length, 0, "the heavy pick has no volume");
        run("pop", 1);
        assertEqual(ctx.playing.length, 1);
        const { left, right } = ctx.playing[0].ears;
        assertEqual(
          left.toFixed(1) + " " + right.toFixed(1),
          "0.5 0.5",
          "half volume, however far off",
        );
        run("quirk", 1);
        assertEqual(ctx.playing.length, 2, "positional, zeros as defaults");
      },
    );
  });
});

Deno.test("DarkPlaces blood that hits the world stays as a decal", () => {
  // floorWorld's floor, with a surface to mark
  const world = floorWorld({
    root: {
      plane: floorPlane,
      numsurfaces: 1,
      children: [{ contents: -1 }, { contents: -2 }],
    },
    surfaces: [{
      plane: floorPlane,
      verts: [[-64, -64, 0], [-64, 64, 0], [64, 64, 0], [64, -64, 0]],
    }],
  });
  const desc = r_particledesc.string;
  const facing = r_decal_noperpendicular.value;
  try {
    r_particledesc.string = "classic";
    r_decal_noperpendicular.value = 1; // its default
    pscriptClearParticles();
    const at = new Float32Array([0, 0, 20]);
    // the first run loads for this r_particledesc, dropping the types
    pscriptRunEffect(null, "drip", at, null, 1, 1);
    pscriptAddEffectInfo(
      "effectinfo",
      "effect drip\ncountabsolute 1\ntype blood\nbounce -1\nsize 4 4\nvelocityoffset 0 0 -400\n",
      null,
    );
    pscriptRunEffect(null, "drip", at, null, 1, 1);
    assertEqual(particles.count, 1);
    // the mark is cut where the particle got to, so end it just past the floor
    pscriptUpdateParticles(world, 0.055, 1.055);
    assertEqual(particles.count, 0, "gone where it hit");
    assert(decals.count > 0, "and left its mark");
    assertEqual(decals.vertex[2], 0, "on the floor");
  } finally {
    r_particledesc.string = desc;
    r_decal_noperpendicular.value = facing;
    pscriptClearParticles();
  }
});

Deno.test("a loaded trail effect spaces its particles along the move", () => {
  const saved = r_particledesc.string;
  const savedBeams = r_part_beams.value;
  try {
    r_part_beams.value = 1; // its default, which registration would set
    pscriptClearParticles();
    r_particledesc.string = "classic";
    const org = new Float32Array(3);
    const to = (x: number) => new Float32Array([x, 0, 0]);
    const draw = (from: Float32Array, end: Float32Array) =>
      pscriptTrail(null, "tr_test", 1, from, end, 0.1, 1);
    assert(!draw(org, to(10)), "no effect of the name: the caller draws");
    pscriptParseParticleEffectFile(
      "test",
      "r_part tr_test\n{\n step 10\n die 5\n}\n",
    );
    particles.count = 0;
    assert(draw(org, to(25)), "drawn");
    assertEqual(particles.count, 3, "at 0, 10 and 20");
    assertNear(particles.org[6], 20, 0.001, "the third");
    draw(to(25), to(29));
    assertEqual(particles.count, 3, "5 units still owed");
    draw(to(29), to(31));
    assertEqual(particles.count, 4, "crossed the next 10");
    draw(to(31), to(31));
    assertEqual(particles.count, 4, "standing still");
  } finally {
    r_particledesc.string = saved;
    r_part_beams.value = savedBeams;
    pscriptClearParticles();
  }
});

Deno.test("an emitter's count is per second, however short the frames", () => {
  const saved = r_particledesc.string;
  const savedBeams = r_part_beams.value;
  try {
    r_part_beams.value = 1; // its default, which registration would set
    pscriptClearParticles();
    r_particledesc.string = "classic";
    const org = new Float32Array(3);
    const up = new Float32Array([0, 0, 1]);
    const emit = (key: number, frametime: number) =>
      pscriptEmit(null, "em_test", key, org, up, frametime, 1);
    assert(!emit(1, 0.1), "no effect of the name");
    pscriptParseParticleEffectFile(
      "test",
      "r_part em_test\n{\n count 5\n die 5\n}\n",
    );
    particles.count = 0;
    for (let i = 0; i < 20; i++) emit(1, 0.1);
    assertEqual(particles.count, 10, "5 a second over 2 seconds");
    emit(1, 0);
    assertEqual(particles.count, 10, "paused");
  } finally {
    r_particledesc.string = saved;
    r_part_beams.value = savedBeams;
    pscriptClearParticles();
  }
});

function rainOnBrush() {
  const world = floorWorld();
  const plat = floorWorld(); // solid below its origin, within its bounds
  plat.type = mod_brush;
  plat.mins = new Float32Array([-32, -32, -4]);
  plat.maxs = new Float32Array([32, 32, 0]);
  const saved = clState.clNumvisedicts;
  try {
    const ent = new Entity();
    ent.model = plat;
    ent.origin[2] = 50;
    clVisedicts[0] = ent;
    clState.clNumvisedicts = 1;
    withConfig(world, () => {
      rain(world, 1, { z: 70 });
      pscriptUpdateParticles(world, 0.075, 1.075);
      assertEqual(particles.type[0]?.name, "rainsplash", "splashed");
      assertNear(particles.org[2], 50, 0.1, "on the entity");
    });
  } finally {
    clState.clNumvisedicts = saved;
    clVisedicts[0] = null;
  }
  return new WeakRef(plat);
}

Deno.test("rain splashes on a brush entity, which a new map lets go of", async () => {
  const plat = rainOnBrush();
  pscriptClearParticles();
  assertEqual((await keptAfterGc({ plat })).length, 0, "still reachable");
});

Deno.test("svc_particle takes the loaded pe_ effects, by colour then count", () => {
  const saved = r_particledesc.string;
  const savedBeams = r_part_beams.value;
  try {
    r_part_beams.value = 1; // its default, which registration would set
    pscriptClearParticles();
    r_particledesc.string = "classic";
    const org = new Float32Array(3);
    const up = new Float32Array([0, 0, 1]);
    const run = (colour: number, count: number) => {
      particles.count = 0;
      const taken = pscriptRunParticle(null, org, up, colour, count, 1);
      return taken ? particles.type[0]?.name : "id's";
    };
    assertEqual(run(73, 20), "id's", "no config");
    pscriptParseParticleEffectFile(
      "test",
      ["pe_73", "pe_default", "pe_size2", "pe_size3"].map((name) =>
        `r_part ${name}\n{\n count 1\n die 5\n}\n`
      ).join(""),
    );
    assertEqual(run(73, 200), "pe_73", "the colour's own");
    assertEqual(run(40, 20), "pe_default");
    assertEqual(run(40, 21), "pe_size2");
    assertEqual(run(40, 131), "pe_size3");
    assertEqual(particles.count, 131, "all of them");
  } finally {
    r_particledesc.string = saved;
    r_part_beams.value = savedBeams;
    pscriptClearParticles();
  }
});

const RAMPS = `r_part near
{
  count 1
  die 1
  scale 2
  rampmode nearest
  ramp 255 0 0 1 4
  ramp 0 255 0 0.5 8
}
r_part blend
{
  count 1
  die 1
  rampmode lerp
  ramp 255 0 0 1 4
  ramp 0 255 0 0 8
}
r_part add
{
  count 1
  die 1
  rgb 0 0 0
  alpha 1
  scale 1
  rampmode delta
  ramp 255 0 0 0.5 10
}
r_part bare
{
  count 1
  die 1
  scale 3
  rampmode nearest
}`;

/** One particle of the effect after `age` seconds in one step */
function aged(name: string, age: number) {
  pscriptClearParticles();
  r_particledesc.string = "classic";
  rain(null, 1);
  pscriptParseParticleEffectFile("test", RAMPS);
  const org = new Float32Array(3);
  assert(pscriptRunEffect(null, name, org, null, 1, 1), name);
  pscriptUpdateParticles(null, age, 1 + age);
  return {
    rgba: Array.from(particles.rgba.subarray(0, 4)),
    scale: particles.scale[0],
  };
}

Deno.test("a particle follows its type's ramp over its life", () => {
  const saved = r_particledesc.string;
  try {
    const near = aged("near", 0.75);
    assertEqual(near.rgba.join(), "0,1,0,0.5", "the second step");
    assertEqual(near.scale, 8, "the step's scale");

    const blend = aged("blend", 0.25);
    assertEqual(blend.rgba.join(), "0.5,0.5,0,0.5", "half way to the second");
    assertEqual(blend.scale, 6, "scale blends too");

    const add = aged("add", 0.5);
    assertEqual(add.rgba.join(), "0.5,0,0,0.75", "added a second");
    assertEqual(add.scale, 6, "scale grows");

    assertEqual(aged("bare", 0.5).scale, 3, "a mode without a ramp is none");
  } finally {
    r_particledesc.string = saved;
    pscriptClearParticles();
  }
});

const BEAMS = `
r_part beam
{
  type beam
  step 10
  scale 2
  die 5
}
r_part spoke
{
  type beam
  count 4
  scale 2
  die 5
}
`;

/** The beams as the x of the two particles each joins, sorted */
function beams() {
  const joins: [from: number, to: number][] = [];
  for (let n = 0; n < particles.count; n++) {
    const next = particles.beamNext[n];
    if (next < 0) continue;
    assertEqual(particles.beamPrev[next], n);
    joins.push([particles.org[n * 3], particles.org[next * 3]]);
  }
  return joins.sort((a, b) => a[0] - b[0]);
}

function beamTrail(
  world: Model,
  from: number,
  to: number,
  time: number,
  key = 1,
) {
  pscriptTrail(
    world,
    "test.beam",
    key,
    new Float32Array([from, 0, 100]),
    new Float32Array([to, 0, 100]),
    0.1,
    time,
  );
}

Deno.test("a beam trail joins on to where it was the frame before", () => {
  const world = floorWorld();
  withConfig(world, () => {
    pscriptParseParticleEffectFile("test", BEAMS);
    beamTrail(world, 0, 30, 1);
    beamTrail(world, 30, 50, 1.1);
    assertEqual(
      JSON.stringify(beams()),
      JSON.stringify([[0, 10], [10, 20], [20, 30], [30, 40]]),
    );
    // not drawn for a while: another entity's key, so a new beam
    beamTrail(world, 500, 520, 2);
    assertEqual(beams().length, 5);
    assertEqual(JSON.stringify(beams()[4]), JSON.stringify([500, 510]));
  });
});

Deno.test("a beam breaks where a particle dies, and keeps the rest", () => {
  const world = floorWorld();
  withConfig(world, () => {
    pscriptParseParticleEffectFile("test", BEAMS);
    beamTrail(world, 0, 50, 1);
    particles.die[1] = 0; // the one at x 10
    pscriptUpdateParticles(null, 0.01, 1.01);
    assertEqual(particles.count, 4);
    assertEqual(
      JSON.stringify(beams()),
      JSON.stringify([[20, 30], [30, 40]]),
    );
    // the trail's end still joins on, though it has moved in the pool
    beamTrail(world, 50, 60, 1.1);
    assertEqual(beams().length, 3);
    assertEqual(JSON.stringify(beams()[2]), JSON.stringify([40, 50]));
  });
});

Deno.test("an effect's beam runs through its particles, unless r_part_beams is 0", () => {
  const world = floorWorld();
  withConfig(world, () => {
    pscriptParseParticleEffectFile("test", BEAMS);
    const org = new Float32Array([0, 0, 100]);
    pscriptRunEffect(world, "test.spoke", org, null, 1, 1);
    assertEqual(particles.count, 4);
    assertEqual(beams().length, 3);
    r_part_beams.value = 0;
    pscriptRunEffect(world, "test.spoke", org, null, 1, 1);
    assertEqual(particles.count, 4);
  });
});

const ASSIGNED = `r_part flame
{
  count 100
  die 1
  scale 1
  veladd 100
}
r_effect progs/flame.mdl FLAME replace
r_effect progs/lamp.mdl flame forwards
r_effect progs/missing.mdl nothing replace
r_trail progs/flame.mdl flame
r_effect progs/player.mdl flame replace`;

Deno.test("r_effect and r_trail give models their effects", () => {
  const saved = r_particledesc.string;
  try {
    pscriptClearParticles();
    r_particledesc.string = "classic";
    rain(null, 1);
    pscriptParseParticleEffectFile("test", ASSIGNED);

    const flame = pscriptModelEffects("progs/flame.mdl");
    assertEqual(flame?.emit, "flame", "emit");
    assertEqual(flame?.trail, "flame", "trail");
    assertEqual(flame?.forwards, false, "downwards unless asked");
    assertEqual(pscriptModelEffects("progs/lamp.mdl")?.forwards, true, "lamp");
    assertEqual(pscriptModelEffects("progs/player.mdl"), undefined, "refused");

    assertEqual(flame?.replace, true, "replace");
    assertEqual(pscriptModelEffects("progs/lamp.mdl")?.replace, false, "lamp");

    pscriptClearParticles();
    assertEqual(pscriptModelEffects("progs/flame.mdl")?.emit, "flame", "kept");
  } finally {
    r_particledesc.string = saved;
    pscriptClearParticles();
  }
});

/** The type a one-block config defines */
function typeOf(keys: string): ParticleType {
  pscriptClearParticles();
  pscriptParseParticleEffectFile("looks", `r_part look\n{\n${keys}\n}\n`);
  const type = pscriptFindParticleType("looks.look");
  assertExists(type);
  return type;
}

const rect = (t: ParticleType) =>
  [t.s1, t.t1, t.s2, t.t2, t.texCount, t.texStride].join(" ");

Deno.test("a type takes its picture and how it is filtered", () => {
  const plain = typeOf("");
  assertEqual(plain.texture, "");
  assertEqual(rect(plain), "0 0 1 1 1 0");
  const sharp = typeOf("nearesttexture particles/dot");
  assertEqual(sharp.texture, "particles/dot");
  assert(sharp.nearest);
  assert(!typeOf("linear_texture dot").nearest);
  // the name, and the block that follows is skipped
  const shader = typeOf("shader\n{\n{\nmap x\n}\n}\nalpha 0.5");
  assertEqual(shader.texture, "look");
  assertEqual(shader.alpha, 0.5);
});

Deno.test("tcoords divide by their scale, and a stride given is not", () => {
  assertEqual(
    rect(typeOf("tcoords 32 0 64 32 256")),
    "0.125 0 0.25 0.125 1 0.00390625",
  );
  // four pictures, a texel's 1/scale apart without a stride
  assertEqual(
    rect(typeOf("tcoords 0 0 32 32 256 4")),
    "0 0 0.125 0.125 4 0.00390625",
  );
  assertEqual(
    rect(typeOf("tcoords 0 0 32 32 256 4 0.125")),
    "0 0 0.125 0.125 4 0.125",
  );
  assertEqual(rect(typeOf("tcoords 0 0 1 1 -1 0")).split(" ")[4], "1");
});

Deno.test("atlas takes cells of a square sheet, first to last", () => {
  assertEqual(rect(typeOf("atlas 4 5 6")), "0.25 0.25 0.5 0.5 2 0.25");
  // a last before the first is the first, and one may be left out
  assertEqual(rect(typeOf("atlas 4 5 1")), "0.25 0.25 0.5 0.5 1 0.25");
  assertEqual(rect(typeOf("atlas 2 3")), "0.5 0.5 1 1 1 0.5");
  // a run goes on to the next row
  assertEqual(typeOf("atlas 4 2 9").texCount, 8);
});

Deno.test("blend names a mode and whether the colour is premultiplied", () => {
  const modes = {
    blend: "blend 0",
    blendalpha: "blend 0",
    blendcolor: "blendcolour 0",
    add: "adda 0",
    adda: "adda 0",
    addc: "addc 0",
    subtract: "subtract 0",
    invmod: "invmoda 0",
    invmoda: "invmoda 0",
    invmodc: "invmodc 0",
    premul_add: "premul 2",
    premul_blend: "premul 1",
    premul_subtract: "invmodc 1",
    nonsense: "blend 0",
  };
  for (const [name, expected] of Object.entries(modes)) {
    const t = typeOf("blend " + name);
    assertEqual(`${t.blend} ${t.premul}`, expected, name);
  }
});

Deno.test("a beam's picture repeats every 128 units unless told", () => {
  assertEqual(typeOf("type beam").spinStart, 1 / 128);
  const stepped = typeOf("type beam\nbeamtexstep 64\nbeamtexspeed 2");
  assertEqual(stepped.spinStart, 1 / 64);
  assertEqual(stepped.spinStartRand, 0);
  assertEqual(stepped.spin, 2);
});

Deno.test("type names a free particle's shape", () => {
  const shapes = {
    spark: "spark",
    linespark: "spark",
    sparkfan: "sparkfan",
    trianglefan: "sparkfan",
    texturedspark: "texturedspark",
    normal: "normal",
    nonsense: "normal",
  };
  for (const [name, shape] of Object.entries(shapes)) {
    assertEqual(typeOf("type " + name).shape, shape, name);
  }
});

Deno.test("a type without a type or a picture is a spark of a kind", () => {
  assertEqual(typeOf("scale 4").shape, "sparkfan");
  assertEqual(typeOf("alpha 1").shape, "spark");
  assertEqual(typeOf("texture ball\nscale 4").shape, "normal");
  assertEqual(typeOf("type normal").shape, "normal");
});

Deno.test("the spark cvars turn shapes into lines, or draw nothing", () => {
  try {
    r_part_sparks_trifan.value = 0;
    r_part_sparks_textured.value = 0;
    assertEqual(typeOf("type sparkfan").shape, "spark");
    assertEqual(typeOf("type texturedspark").shape, "spark");
    r_part_sparks.value = 0;
    assertEqual(typeOf("type texturedspark").shape, "invisible");
    r_part_sparks.value = -1;
    assertEqual(typeOf("type spark").shape, "invisible");
  } finally {
    r_part_sparks.value = 1;
    r_part_sparks_trifan.value = 1;
    r_part_sparks_textured.value = 1;
  }
});

/** Spawns one particle of each effect named, of the config `keys` */
function spawnAll(keys: string, ...names: string[]) {
  pscriptClearParticles();
  r_particledesc.string = "classic";
  rain(null, 1);
  pscriptParseParticleEffectFile("test", keys);
  for (const name of names) {
    pscriptRunEffect(null, name, new Float32Array(3), null, 1, 1);
  }
}

const dots = ["a", "b", "c"].map((name) =>
  `r_part ${name}\n{\ncount 1\ndie 9\n}\n`
).join("");

Deno.test("a type joins the run list second at a point, as its first does", () => {
  spawnAll(dots, "test.a", "test.b", "test.c", "test.b");
  assertEqual(runList.map((t) => t.name).join(" "), "a c b");
  const first = new ParticleType("test", "mark");
  pscriptEnterRunList(first, true);
  assertEqual(runList[0], first, "decals and trails go first");
  pscriptClearParticles();
  assertEqual(runList.length, 0);
  assert(!first.running);
});

Deno.test("syncfield spawns around the model normals", () => {
  const keys = "r_part field\n{\ncount 200\ndie 9\n" +
    "spawnmode syncfield\nareaspread 100\nareaspreadvert 100\n}\n";
  spawnAll(keys, "test.field");
  assertEqual(particles.type[0]?.spawnParam1, 16, "the arm's length");
  assertEqual(particles.count, 200);
  for (let n = 0; n < particles.count; n++) {
    // on a ball of the spread, give or take the arm
    const r = Math.hypot(...particles.org.subarray(n * 3, n * 3 + 3));
    assert(r > 83.9 && r < 116.1, "particle " + n + " at " + r);
  }
});

/** floorWorld with a lit surface, 64x64 at the origin, to stain */
function stainableWorld() {
  const leaf = { contents: -1 };
  return floorWorld({
    root: { plane: floorPlane, children: [leaf, leaf], numsurfaces: 1 },
    surfaces: [{
      plane: floorPlane,
      texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
      extents: [64, 64],
    }],
  });
}

const STAINS = `r_part spray
{
  count 1
  die 10
  rgb 255 0 0
  velbias 0 0 -400
  stains 1
}
r_part bounce
{
  count 1
  die 10
  rgb 255 0 0
  velbias 0 0 -400
  stains 1
  cliptype bounce
}
r_part pool
{
  count 1
  die 10
  spawnstain 30 0 -1 -1
}
`;

function withStains(
  fn: (world: Model, run: (name: string) => boolean) => void,
) {
  const saved = r_stains.value;
  const world = stainableWorld();
  try {
    r_stains.value = 1;
    wipeStains();
    withConfig(world, () => {
      pscriptParseParticleEffectFile("test", STAINS);
      particles.count = 0;
      fn(world, (name) =>
        pscriptRunEffect(
          world,
          name,
          new Float32Array([32, 32, 20]),
          null,
          1,
          1,
        ));
    });
  } finally {
    wipeStains();
    r_stains.value = saved;
  }
}

Deno.test("spawnstain stains where an effect starts", () => {
  withStains((world, run) => {
    run("pool");
    assertEqual(world.surfaces?.stained[0], 1);
    // 30 less the 20 above the floor, times -1
    assertEqual(stainMaps.get(0)?.[(2 * 5 + 2) * 3 + 1], 245);
    assertEqual(stainMaps.get(0)?.[(2 * 5 + 2) * 3], 255);
  });
});

Deno.test("a stains particle ends in its stain, or bounces off it", () => {
  withStains((world, run) => {
    run("spray");
    pscriptUpdateParticles(world, 0.06, 1.06);
    assertEqual(world.surfaces?.stained[0], 1, "stained where it hit");
    assertEqual(particles.count, 0, "and is gone");
    // a red particle takes the green and blue out of the light
    const middle = (2 * 5 + 2) * 3;
    const map = stainMaps.get(0);
    assertExists(map);
    assertEqual(map[middle], 255);
    assert(map[middle + 1] < 255 && map[middle + 2] < 255);

    wipeStains();
    run("bounce");
    pscriptUpdateParticles(world, 0.06, 1.06);
    assertEqual(world.surfaces?.stained[0], 1);
    assertEqual(particles.count, 1, "a clipped one goes on");
  });
});

Deno.test("r_bloodstains 0 leaves a stains particle to fly on", () => {
  const saved = r_bloodstains.value;
  try {
    r_bloodstains.value = 0;
    withStains((world, run) => {
      run("spray");
      pscriptUpdateParticles(world, 0.06, 1.06);
      assertEqual(stainMaps.size, 0);
      assertEqual(particles.count, 1);
    });
  } finally {
    r_bloodstains.value = saved;
  }
});

Deno.test("r_stains 0 leaves a stains particle to fly on, as QSS does", () => {
  withStains((world, run) => {
    r_stains.value = 0;
    run("spray");
    pscriptUpdateParticles(world, 0.06, 1.06);
    assertEqual(stainMaps.size, 0);
    assertEqual(particles.count, 1);
  });
});

Deno.test("r_beaminfo counts each beam type's segments and ends", () => {
  const lines: string[] = [];
  pscriptInit();
  withEffects(BEAMS, (world) => {
    beamTrail(world, 0, 30, 1);
    conSetPrintFunctions((text) => lines.push(text), () => {});
    try {
      cmdExecuteString("r_beaminfo");
    } finally {
      conSetPrintFunctions(null, null);
    }
  });
  const match = lines.join("").match(/ (\d+) total/);
  assertExists(match);
  const [, total] = match;
  assert(lines.join("").includes("free beams"), "the free count");
  assert(
    lines.join("").includes(
      "Type test.beam = 0 NULL p, 0 DEAD, 1 LASTSEG, " + total + " total",
    ),
    lines.join(""),
  );
});
