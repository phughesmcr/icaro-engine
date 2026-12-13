// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertNear } from "../support/assert.ts";
import {
  decals,
  pscriptClearDecals,
  pscriptClipDecal,
  pscriptUpdateDecals,
  r_decal_noperpendicular,
  r_part_maxdecals,
} from "../../src/fx/decal.ts";
import { ParticleType } from "../../src/fx/particle_type.ts";
import { SURF_DRAWTURB } from "../../src/sim/model/types.ts";

/** A floor 128 units square at height 0, facing up */
function floor(flags = 0) {
  const corners = [[-64, -64], [-64, 64], [64, 64], [64, -64]];
  const plane = { normal: new Float32Array([0, 0, 1]), dist: 0 };
  const node = {
    contents: 0,
    plane,
    firstsurface: 0,
    numsurfaces: 1,
    children: [{ contents: -1 }, { contents: -2 }],
  };
  return {
    nodes: [node],
    hulls: [{ firstclipnode: 0 }],
    surfaces: [{ flags, plane, firstedge: 0, numedges: 4 }],
    surfedges: new Int32Array([0, 1, 2, 3]),
    edges: corners.map((_, i) => ({ v: [i, (i + 1) % 4] })),
    vertexes: corners.map(([x, y]) => ({
      position: new Float32Array([x, y, 0]),
    })),
  };
}

function decalType() {
  const t = new ParticleType("test", "mark");
  t.decal = true;
  t.alpha = 1;
  t.die = 10;
  t.alphaChange = -0.1;
  return t;
}

/** A mark of side `size` on the floor, from above */
function mark(model, size, center = [0, 0, 0], type = decalType()) {
  const saved = r_decal_noperpendicular.value;
  try {
    r_decal_noperpendicular.value = 1; // its default
    pscriptClipDecal(
      type,
      model,
      null,
      new Float32Array(center),
      new Float32Array([0, 0, -1]),
      new Float32Array([1, 0, 0]),
      new Float32Array([0, 1, 0]),
      size,
      0,
    );
  } finally {
    r_decal_noperpendicular.value = saved;
  }
}

/** The area of the live decals, and their corners' range along each axis */
function cover() {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let area = 0;
  for (let n = 0; n < decals.count; n++) {
    const v = decals.vertex.subarray(n * 9, n * 9 + 9);
    area += Math.abs(
      (v[3] - v[0]) * (v[7] - v[1]) - (v[6] - v[0]) * (v[4] - v[1]),
    ) / 2;
    for (let i = 0; i < 9; i++) {
      lo[i % 3] = Math.min(lo[i % 3], v[i]);
      hi[i % 3] = Math.max(hi[i % 3], v[i]);
    }
  }
  return { area, lo, hi };
}

Deno.test("a decal is the surface cut to the mark's box", () => {
  pscriptClearDecals();
  mark(floor(), 8);
  assertEqual(decals.count, 2);
  const whole = cover();
  assertNear(whole.area, 64, 1e-3);
  assertEqual(whole.lo.join(), "-4,-4,0");
  assertEqual(whole.hi.join(), "4,4,0");
  // the texture's whole rectangle, 0 to 1, across the box
  for (let i = 0; i < decals.count * 6; i++) {
    assert(Math.abs(decals.texcoord[i] - 0.5) === 0.5, "a corner");
  }

  // over the floor's edge: only what is on it
  pscriptClearDecals();
  mark(floor(), 8, [62, 0, 0]);
  assertNear(cover().area, 48, 1e-3);
});

Deno.test("water takes no decals, nor a surface facing away", () => {
  pscriptClearDecals();
  mark(floor(SURF_DRAWTURB), 8);
  assertEqual(decals.count, 0);
  const back = floor();
  back.surfaces[0].flags = 2; // SURF_PLANEBACK: it faces down
  mark(back, 8);
  assertEqual(decals.count, 0);
});

Deno.test("a decal fades over its life and then goes", () => {
  pscriptClearDecals();
  mark(floor(), 8);
  pscriptUpdateDecals(5, 5);
  assertNear(decals.rgba[3], 0.5, 1e-6);
  pscriptUpdateDecals(6, 11);
  assertEqual(decals.count, 0);
});

Deno.test("a decal changes colour for its type's change time", () => {
  pscriptClearDecals();
  const type = decalType();
  type.rgbChange[0] = 0.1;
  type.rgbChangeTime = 5;
  mark(floor(), 8, [0, 0, 0], type);
  pscriptUpdateDecals(4, 4);
  assertNear(decals.rgba[0], 0.4, 1e-6);
  pscriptUpdateDecals(4, 8);
  assertNear(decals.rgba[0], 0.4, 1e-6);
});

Deno.test("a splat's mark stays 20 s before it fades", () => {
  pscriptClearDecals();
  const type = decalType();
  type.decal = false;
  type.die = 2;
  type.alpha = 1;
  type.alphaChange = -0.5;
  mark(floor(), 8, [0, 0, 0], type);
  assert(decals.count > 0);
  const alpha = decals.rgba[3];
  pscriptUpdateDecals(1, decals.die[0] - 10);
  assertEqual(decals.rgba[3], alpha, "held");
  pscriptUpdateDecals(1, decals.die[0] - 1);
  assertNear(decals.rgba[3], alpha - 0.5, 1e-6, "fading");
  pscriptClearDecals();
});

Deno.test("r_part_maxdecals sizes the pool at the next mark", () => {
  try {
    pscriptClearDecals();
    r_part_maxdecals.value = 1;
    mark(floor(), 8);
    assertEqual(decals.capacity, 1);
    assertEqual(decals.count, 1, "one of the mark's two triangles");
    r_part_maxdecals.value = 0;
    mark(floor(), 8);
    assertEqual(decals.capacity, 1, "no fewer than one");
  } finally {
    r_part_maxdecals.value = 8192;
    mark(floor(), 8);
    pscriptClearDecals();
  }
});

Deno.test("a rotated brush entity takes no mark", () => {
  pscriptClearDecals();
  const clip = (angles) =>
    pscriptClipDecal(
      decalType(),
      floor(),
      { angles: new Float32Array(angles), origin: new Float32Array(3) },
      new Float32Array(3),
      new Float32Array([0, 0, -1]),
      new Float32Array([1, 0, 0]),
      new Float32Array([0, 1, 0]),
      32,
      0,
    );
  try {
    clip([0, 45, 0]);
    assertEqual(decals.count, 0, "rotated");
    clip([0, 0, 0]);
    assert(decals.count > 0, "square on");
  } finally {
    pscriptClearDecals();
  }
});
