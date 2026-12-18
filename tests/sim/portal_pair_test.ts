// portal_pair.ts: the transform between a pair of portals.

import { assert, assertNear } from "../support/assert.ts";
import { angleVectors } from "../../src/sim/mathlib.ts";
import {
  newPortalTransform,
  PORTAL_EXIT,
  portalExitPoint,
  portalKey,
  portalPlane,
  portalTransformAngles,
  portalTransformDir,
  portalTransformPoint,
  portalTransformSet,
} from "../../src/sim/portal_pair.ts";

const v = (x: number, y: number, z: number) => new Float32Array([x, y, z]);

function near3(a: ArrayLike<number>, b: ArrayLike<number>, what: string) {
  for (let i = 0; i < 3; i++) assertNear(a[i], b[i], 1e-3, `${what} [${i}]`);
}

// a small deterministic generator, so a failure repeats
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

Deno.test("a fall into a floor portal comes out of a wall one level", () => {
  const floor = v(0, 0, 0), floorAngles = v(-90, 0, 0);
  const wall = v(500, 200, 64), wallAngles = v(0, 0, 0);
  const m = newPortalTransform();
  portalTransformSet(m, floor, floorAngles, wall, wallAngles);

  near3(portalTransformDir(v(0, 0, 0), m, v(0, 0, -1)), [1, 0, 0], "fall");
  near3(portalTransformPoint(v(0, 0, 0), m, floor), wall, "origin");
  // 10 above the floor, in front of it, is 10 behind the wall
  near3(
    portalTransformPoint(v(0, 0, 0), m, v(0, 0, 10)),
    [490, 200, 64],
    "in front",
  );
});

Deno.test("a pair's transform turns back on itself", () => {
  const rand = lcg(7);
  const a = v(0, 0, 0), b = v(0, 0, 0), pa = v(0, 0, 0), pb = v(0, 0, 0);
  const there = newPortalTransform(), back = newPortalTransform();
  const p = v(0, 0, 0), q = v(0, 0, 0);
  for (let n = 0; n < 50; n++) {
    for (let i = 0; i < 3; i++) {
      a[i] = rand() * 360 - 180;
      b[i] = rand() * 360 - 180;
      pa[i] = rand() * 2000 - 1000;
      pb[i] = rand() * 2000 - 1000;
      p[i] = rand() * 2000 - 1000;
    }
    portalTransformSet(there, pa, a, pb, b);
    portalTransformSet(back, pb, b, pa, a);
    portalTransformPoint(q, there, p);
    portalTransformPoint(q, back, q);
    near3(q, p, `case ${n}`);
  }
});

Deno.test("angles through a portal give the view's turned axes", () => {
  const rand = lcg(11);
  const m = newPortalTransform();
  const a = v(0, 0, 0), b = v(0, 0, 0), view = v(0, 0, 0), out = v(0, 0, 0);
  const f = v(0, 0, 0), r = v(0, 0, 0), u = v(0, 0, 0);
  const f2 = v(0, 0, 0), r2 = v(0, 0, 0), u2 = v(0, 0, 0);
  const check = (what: string) => {
    angleVectors(view, f, r, u);
    portalTransformDir(f, m, f);
    portalTransformDir(r, m, r);
    portalTransformDir(u, m, u);
    portalTransformAngles(out, m, view);
    angleVectors(out, f2, r2, u2);
    near3(f2, f, `${what} forward`);
    near3(r2, r, `${what} right`);
    near3(u2, u, `${what} up`);
  };
  const origin = v(0, 0, 0);
  for (let n = 0; n < 100; n++) {
    for (let i = 0; i < 3; i++) {
      a[i] = rand() * 360 - 180;
      b[i] = rand() * 360 - 180;
    }
    view[0] = rand() * 170 - 85;
    view[1] = rand() * 360 - 180;
    view[2] = rand() * 60 - 30;
    portalTransformSet(m, origin, a, origin, b);
    check(`case ${n}`);
  }

  // looking straight down into a floor portal, out of a wall: level
  portalTransformSet(m, origin, v(-90, 0, 0), origin, v(0, 90, 0));
  view.set([90, 30, 0]);
  check("down into the floor");
  // a wall to a floor: looking at the wall, out looking straight up
  portalTransformSet(m, origin, v(0, 0, 0), origin, v(-90, 0, 0));
  view.set([0, 180, 0]);
  check("up out of the floor");
  assertNear(portalTransformAngles(out, m, view)[0], -90, 1e-3, "pitch");
});

Deno.test("a portal's exit point and plane face out of its surface", () => {
  const origin = v(10, 20, 30), out = v(0, 0, 0);
  near3(
    portalExitPoint(out, origin, v(-90, 0, 0)),
    [10, 20, 30 + PORTAL_EXIT],
    "floor",
  );
  near3(
    portalExitPoint(out, origin, v(0, 180, 0)),
    [10 - PORTAL_EXIT, 20, 30],
    "wall",
  );
  const plane = new Float32Array(4);
  portalPlane(plane, origin, v(0, 90, 0));
  near3(plane, [0, 1, 0], "normal");
  assertNear(plane[3], 20, 1e-4, "dist");
});

Deno.test("a portal's pair key is its skin, 1 to 255", () => {
  assert(portalKey(0) === 0, "0 is no pair");
  assert(portalKey(1) === 1 && portalKey(255) === 255, "in range");
  assert(portalKey(256) === 0 && portalKey(-1) === 0, "out of range");
  assert(portalKey(3.7) === 3, "a float skin truncates");
});
