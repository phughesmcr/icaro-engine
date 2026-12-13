// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import {
  addStain,
  lessenStains,
  r_stainfadeammount,
  r_stainfadetime,
  r_stains,
  stainChangedSurfaces,
  wipeStains,
} from "../../src/fx/stain.ts";
import { MSurface, SURF_DRAWTURB } from "../../src/sim/model/types.ts";

/** A 64x64 floor at z=0, 5x5 luxels 16 apart, under one node */
function floor(flags = 0) {
  const plane = { normal: new Float32Array([0, 0, 1]), dist: 0 };
  const surf = Object.assign(new MSurface(), {
    flags,
    plane,
    texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    extents: [64, 64],
    texturemins: [0, 0],
    lmshift: 4,
  });
  const leaf = { contents: -1 };
  const node = {
    contents: 0,
    plane,
    children: [leaf, leaf],
    firstsurface: 0,
    numsurfaces: 1,
  };
  return { surf, world: { nodes: [node], surfaces: [surf] } };
}

/** The multiplier at luxel (s, t) */
const luxel = (surf, s, t) =>
  Array.from(surf.stain.subarray((t * 5 + s) * 3, (t * 5 + s) * 3 + 3));

function withCvars(strength, fn) {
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
    const { surf, world } = floor();
    addStain(world, [32, 32, 4], 0, -2, -3, 24, [], 0);
    // the radius less the height is 20 at the point and 4 a luxel away
    assertEqual(luxel(surf, 2, 2).join(), "255,215,195");
    assertEqual(luxel(surf, 3, 2).join(), "255,247,243");
    assertEqual(luxel(surf, 4, 2).join(), "255,255,255");
    assert(surf.stained);
    assertEqual(stainChangedSurfaces.length, 1);
  });
});

Deno.test("r_stains limits how dark a stain gets, and 0 makes none", () => {
  withCvars(0, () => {
    const { surf, world } = floor();
    addStain(world, [32, 32, 0], -100, -100, -100, 24, [], 0);
    assertEqual(surf.stain, null);
    r_stains.value = 0.2;
    addStain(world, [32, 32, 0], -100, -100, -100, 24, [], 0);
    assertEqual(luxel(surf, 2, 2).join(), "204,204,204");
  });
});

Deno.test("liquids take no stain", () => {
  withCvars(1, () => {
    const { surf, world } = floor(SURF_DRAWTURB);
    addStain(world, [32, 32, 0], -10, -10, -10, 24, [], 0);
    assertEqual(surf.stain, null);
  });
});

Deno.test("a brush entity takes a stain where it has moved and turned to", () => {
  withCvars(1, () => {
    const { surf, world } = floor();
    const nowhere = { contents: -1 };
    // the world's own tree is empty here: only the entity's holds the floor
    world.nodes = [nowhere, world.nodes[0]];
    const model = {
      surfaces: world.surfaces,
      nodes: world.nodes,
      hulls: [{ firstclipnode: 1 }],
    };
    // turned a quarter: the model's x runs along the world's y
    const ent = { model, origin: [100, 0, 0], angles: [0, 90, 0] };
    addStain(world, [100 - 16, 48, 0], -1, -1, -1, 8, [ent], 1);
    assertEqual(luxel(surf, 3, 1).join(), "247,247,247");
    assertEqual(luxel(surf, 1, 3).join(), "255,255,255");
  });
});

Deno.test("stains fade a step each r_stainfadetime until they are gone", () => {
  withCvars(1, () => {
    const { surf, world } = floor();
    addStain(world, [32, 32, 0], -1, -1, -1, 4, [], 0);
    stainChangedSurfaces.length = 0;
    surf.stainChanged = false;
    r_stainfadeammount.value = 3;
    lessenStains(0.5);
    assertEqual(luxel(surf, 2, 2)[0], 251);
    assertEqual(stainChangedSurfaces.length, 0);
    lessenStains(0.5);
    assertEqual(luxel(surf, 2, 2)[0], 254);
    assert(surf.stained);
    lessenStains(1);
    assertEqual(luxel(surf, 2, 2)[0], 255);
    assert(!surf.stained);
    assertEqual(stainChangedSurfaces.length, 1);
  });
});

Deno.test("r_stains 0 takes every stain off at once", () => {
  withCvars(1, () => {
    const { surf, world } = floor();
    addStain(world, [32, 32, 0], -10, -10, -10, 24, [], 0);
    r_stains.value = 0;
    lessenStains(0.001);
    assertEqual(luxel(surf, 2, 2).join(), "255,255,255");
    assert(!surf.stained);
  });
});
