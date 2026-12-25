import { assertEqual, assertExists } from "../support/assert.ts";
import {
  addStain,
  lessenStains,
  r_stainfadeammount,
  r_stainfadetime,
  r_stains,
  stainChangedSurfaces,
  stainMaps,
  wipeStains,
} from "../../src/fx/stain.ts";
import { Entity } from "../../src/sim/entity_types.ts";
import { Model } from "../../src/sim/model/types.ts";
import { Hull, SURF_DRAWTURB } from "../../src/sim/model/types_brush.ts";
import {
  makeBrushModel,
  type NodeFixture,
  type SurfaceFixture,
} from "../support/brush_model.ts";

/** A 64x64 floor at z=0, 5x5 luxels 16 apart, under one node */
function floor(
  flags = 0,
): { root: NodeFixture; surfaces: SurfaceFixture[] } {
  const plane = { normal: [0, 0, 1] }, leaf = { contents: -1 };
  return {
    root: { plane, children: [leaf, leaf], numsurfaces: 1 },
    surfaces: [{
      flags,
      plane,
      texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
      extents: [64, 64],
    }],
  };
}

const floorWorld = (flags?: number) => makeBrushModel(floor(flags));

/** The multiplier at luxel (s, t) */
function luxel(s: number, t: number): number[] {
  const map = stainMaps.get(0);
  assertExists(map);
  return Array.from(map.subarray((t * 5 + s) * 3, (t * 5 + s) * 3 + 3));
}

function withCvars(strength: number, fn: () => void) {
  const saved = [r_stains, r_stainfadetime, r_stainfadeammount].map((c) =>
    c.value
  );
  try {
    r_stains.value = strength;
    r_stainfadetime.value = 1;
    r_stainfadeammount.value = 1;
    wipeStains();
    fn();
  } finally {
    wipeStains();
    r_stains.value = saved[0];
    r_stainfadetime.value = saved[1];
    r_stainfadeammount.value = saved[2];
  }
}

Deno.test("a stain darkens the luxels inside its radius, by the distance in", () => {
  withCvars(1, () => {
    const world = floorWorld();
    addStain(world, [32, 32, 4], 0, -2, -3, 24, [], 0);
    // the radius less the height is 20 at the point and 4 a luxel away
    assertEqual(luxel(2, 2).join(), "255,215,195");
    assertEqual(luxel(3, 2).join(), "255,247,243");
    assertEqual(luxel(4, 2).join(), "255,255,255");
    assertEqual(world.surfaces?.stained[0], 1);
    assertEqual(stainChangedSurfaces.length, 1);
  });
});

Deno.test("r_stains limits how dark a stain gets, and 0 makes none", () => {
  withCvars(0, () => {
    const world = floorWorld();
    addStain(world, [32, 32, 0], -100, -100, -100, 24, [], 0);
    assertEqual(stainMaps.size, 0);
    r_stains.value = 0.2;
    addStain(world, [32, 32, 0], -100, -100, -100, 24, [], 0);
    assertEqual(luxel(2, 2).join(), "204,204,204");
  });
});

Deno.test("liquids take no stain", () => {
  withCvars(1, () => {
    const world = floorWorld(SURF_DRAWTURB);
    addStain(world, [32, 32, 0], -10, -10, -10, 24, [], 0);
    assertEqual(stainMaps.size, 0);
  });
});

Deno.test("a brush entity takes a stain where it has moved and turned to", () => {
  withCvars(1, () => {
    const { root, surfaces } = floor();
    // the world's own tree is empty here: only the entity's holds the floor
    const world = makeBrushModel({
      root: {
        plane: { normal: [1, 0, 0], dist: -4096 },
        children: [{ contents: -1 }, root],
      },
      surfaces,
    });
    const hull = new Hull();
    hull.firstclipnode = 1;
    const ent = new Entity();
    ent.model = Object.assign(new Model(), world, { hulls: [hull] });
    ent.origin[0] = 100;
    // turned a quarter: the model's x runs along the world's y
    ent.angles[1] = 90;
    addStain(world, [100 - 16, 48, 0], -1, -1, -1, 8, [ent], 1);
    assertEqual(luxel(3, 1).join(), "247,247,247");
    assertEqual(luxel(1, 3).join(), "255,255,255");
  });
});

Deno.test("stains fade a step each r_stainfadetime until they are gone", () => {
  withCvars(1, () => {
    const world = floorWorld();
    addStain(world, [32, 32, 0], -1, -1, -1, 4, [], 0);
    stainChangedSurfaces.length = 0;
    assertExists(world.surfaces);
    world.surfaces.stainChanged[0] = 0;
    r_stainfadeammount.value = 3;
    lessenStains(0.5);
    assertEqual(luxel(2, 2)[0], 251);
    assertEqual(stainChangedSurfaces.length, 0);
    lessenStains(0.5);
    assertEqual(luxel(2, 2)[0], 254);
    assertEqual(world.surfaces?.stained[0], 1);
    lessenStains(1);
    assertEqual(luxel(2, 2)[0], 255);
    assertEqual(world.surfaces?.stained[0], 0);
    assertEqual(stainChangedSurfaces.length, 1);
  });
});

Deno.test("r_stains 0 takes every stain off at once", () => {
  withCvars(1, () => {
    const world = floorWorld();
    addStain(world, [32, 32, 0], -10, -10, -10, 24, [], 0);
    r_stains.value = 0;
    lessenStains(0.001);
    assertEqual(luxel(2, 2).join(), "255,255,255");
    assertEqual(world.surfaces?.stained[0], 0);
  });
});
