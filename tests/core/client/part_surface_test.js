import { assert, assertEqual, assertNear } from "../../support/assert.js";
import { cl, clEntities } from "../../../src/core/client/client.ts";
import {
  particles,
  pscriptClearParticles,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
  r_particledesc,
} from "../../../src/core/client/part_script.ts";
import {
  r_part_rain,
  r_part_rain_quantity,
  runSurfaceEmitters,
} from "../../../src/core/client/part_surface.ts";
import { Entity } from "../../../src/core/common/engine_defs.ts";
import { CONTENTS_EMPTY } from "../../../src/core/model/bspfile.ts";
import {
  mod_brush,
  SURF_PLANEBACK,
} from "../../../src/core/model/mod_types.ts";

const CONFIG = `
r_part tex_sky1
{
  count 1
  die 5
  veladd 100
  rainfrequency 100
}
r_part snow
{
  count 1
  die 5
}
`;

/** A ceiling 128 units square at height 128, facing down, in the open */
function ceiling(texture, entities = "") {
  const corners = [[-64, -64], [64, -64], [64, 64], [-64, 64]];
  const sky = { name: texture };
  const plane = { normal: new Float32Array([0, 0, 1]), dist: 128 };
  return {
    name: "maps/rain.bsp",
    type: mod_brush,
    entities,
    textures: [sky],
    // a point is in one empty leaf
    nodes: [{ contents: CONTENTS_EMPTY }],
    surfaces: [{
      flags: SURF_PLANEBACK,
      plane,
      firstedge: 0,
      numedges: 4,
      texinfo: { texture: sky },
      visframe: 7,
    }],
    firstmodelsurface: 0,
    nummodelsurfaces: 1,
    surfedges: new Int32Array([0, 1, 2, 3]),
    edges: corners.map((_, i) => ({ v: [i, (i + 1) % 4] })),
    vertexes: corners.map(([x, y]) => ({
      position: new Float32Array([x, y, 128]),
    })),
  };
}

/** Runs `fn` with `world` as the level and the CONFIG effects loaded */
function withLevel(world, fn) {
  const saved = [
    r_particledesc.string,
    r_part_rain.value,
    r_part_rain_quantity.value,
    cl.numEntities,
    clEntities[0],
    cl.modelPrecache,
  ];
  try {
    r_particledesc.string = "classic";
    r_part_rain.value = 1; // their defaults, which registration would set
    r_part_rain_quantity.value = 1;
    pscriptClearParticles();
    // the first run loads for this r_particledesc and map, dropping the types
    pscriptRunEffect(world, "none", new Float32Array(3), null, 1, 1);
    pscriptParseParticleEffectFile("test", CONFIG);
    const ent = new Entity();
    ent.model = world;
    clEntities[0] = ent;
    cl.numEntities = 1;
    cl.modelPrecache = [null, world];
    fn();
  } finally {
    [
      r_particledesc.string,
      r_part_rain.value,
      r_part_rain_quantity.value,
      cl.numEntities,
      clEntities[0],
      cl.modelPrecache,
    ] = saved;
    pscriptClearParticles();
  }
}

const eye = new Float32Array(3);

/**
 * Runs `fn` with every random number 0.5: a drop is then kept within 768 units
 * of the eye and culled beyond
 */
function withEvenOdds(fn) {
  const random = Math.random;
  Math.random = () => 0.5;
  try {
    fn();
  } finally {
    Math.random = random;
  }
}

Deno.test("a texture with a tex_ effect rains from its surfaces", () => {
  const world = ceiling("sky1");
  withLevel(world, () => {
    // 128*128 twice over for each of 2 triangles, by 100 / 10000: 164 owed
    runSurfaceEmitters(world, 0.5, 1, 7, eye);
    assert(particles.count > 100, `${particles.count} drops`);
    assert(particles.count <= 166, "no more than are owed");
    for (let n = 0; n < particles.count; n++) {
      assertNear(particles.org[n * 3 + 2], 127.5, 1e-3, "just under it");
      assert(Math.abs(particles.org[n * 3]) <= 64, "on the surface");
      assertEqual(particles.vel[n * 3 + 2], -100, "along its normal");
    }
  });
});

Deno.test("surfaces nobody sees, or r_part_rain 0, emit nothing", () => {
  const world = ceiling("sky1");
  withLevel(world, () => {
    runSurfaceEmitters(world, 0.5, 1, 8, eye);
    assertEqual(particles.count, 0, "unseen");
    r_part_rain.value = 0;
    runSurfaceEmitters(world, 0.5, 1.5, 7, eye);
    assertEqual(particles.count, 0, "off");
  });
});

Deno.test("worldspawn's _texpart_ key names a texture's effect", () => {
  const world = ceiling("clouds", '{\n"_texpart_clouds" "snow"\n}\n');
  // the two drops this owes could both be culled by chance
  withLevel(world, () =>
    withEvenOdds(() => {
      runSurfaceEmitters(world, 0.5, 1, 7, eye);
      assert(particles.count > 0, "emits");
      assertEqual(particles.type[0]?.name, "snow");
    }));
});

Deno.test("a drop is culled by its distance from the eye", () => {
  const world = ceiling("sky1");
  withLevel(world, () =>
    withEvenOdds(() => {
      runSurfaceEmitters(world, 0.5, 1, 7, new Float32Array([2000, 0, 0]));
      assertEqual(particles.count, 0, "too far");
      runSurfaceEmitters(world, 0.5, 1.5, 7, eye);
      assert(particles.count > 0, "near enough");
    }));
});

Deno.test("a full pool doesn't stop a later model's rain clock", () => {
  const world = ceiling("sky1");
  const lift = ceiling("sky1");
  lift.name = "*1";
  const saved = clEntities[1];
  withLevel(world, () => {
    const ent = new Entity();
    ent.model = lift;
    ent.origin[0] = 512;
    clEntities[1] = ent;
    cl.numEntities = 2;
    cl.modelPrecache = [null, world, lift];
    try {
      // the lift is far enough that chance would cull a third of its drops
      withEvenOdds(() => {
        runSurfaceEmitters(world, 0.5, 1, 7, eye);
        particles.count = particles.capacity;
        runSurfaceEmitters(world, 0.5, 1.5, 7, eye);
        particles.count = 0;
        runSurfaceEmitters(world, 0, 1.5, 7, eye);
      });
      let owed = 0;
      for (let n = 0; n < particles.count; n++) {
        if (particles.org[n * 3] > 256) owed++;
      }
      assert(owed > 100, `${owed} drops owed from the later model`);
    } finally {
      clEntities[1] = saved;
    }
  });
});

Deno.test("it rains from a surface only the skyroom sees", () => {
  const world = ceiling("sky1");
  withLevel(world, () => {
    // the view is frame 8, far off; the skyroom was frame 7, under the ceiling
    const far = new Float32Array([9000, 0, 0]);
    withEvenOdds(() => {
      runSurfaceEmitters(world, 0.5, 1, 8, far, 7, eye);
    });
    assert(particles.count > 100, `${particles.count} drops`);
  });
});
