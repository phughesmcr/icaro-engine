import { assert, assertEqual, assertNear } from "../../support/assert.js";
import { cl, cl_entities } from "../../../src/core/client/client.ts";
import {
  particles,
  PScript_ClearParticles,
  PScript_ParseParticleEffectFile,
  PScript_RunEffect,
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
    cl.num_entities,
    cl_entities[0],
    cl.model_precache,
  ];
  try {
    r_particledesc.string = "classic";
    r_part_rain.value = 1; // their defaults, which registration would set
    r_part_rain_quantity.value = 1;
    PScript_ClearParticles();
    // the first run loads for this r_particledesc and map, dropping the types
    PScript_RunEffect(world, "none", new Float32Array(3), null, 1, 1);
    PScript_ParseParticleEffectFile("test", CONFIG);
    const ent = new Entity();
    ent.model = world;
    cl_entities[0] = ent;
    cl.num_entities = 1;
    cl.model_precache = [null, world];
    fn();
  } finally {
    [
      r_particledesc.string,
      r_part_rain.value,
      r_part_rain_quantity.value,
      cl.num_entities,
      cl_entities[0],
      cl.model_precache,
    ] = saved;
    PScript_ClearParticles();
  }
}

const eye = new Float32Array(3);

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
  withLevel(world, () => {
    runSurfaceEmitters(world, 0.5, 1, 7, eye);
    assert(particles.count > 0, "emits");
    assertEqual(particles.type[0]?.name, "snow");
  });
});
