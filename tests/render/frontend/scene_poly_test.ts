// scene_poly.ts: the scene's polygons that the renderer draws with the view.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import { d2dCreateImage } from "../../../src/ui/draw2d.ts";
import {
  scenePolyAddFan,
  scenePolyClear,
} from "../../../src/render/frontend/scene_poly.ts";
import {
  SCENE_POLY_MAX_VERTS,
  scenePolyList,
} from "../../../src/render/shared/tables.ts";
import {
  SCENE_POLY_MAX_RUNS,
  SCENE_POLY_RUN_INTS,
  SPR_BLEND,
  SPR_COUNT,
  SPR_PAGE,
  SPR_START,
  SPR_TWOSIDED,
} from "../../../src/platform/ports/scene_port.ts";

const tri = new Float32Array([0, 0, 0, 0, 0, 10, 0, 0, 1, 0, 0, 10, 0, 0, 1]);
const white = new Uint32Array([0xffffffff, 0xff0000ff, 0xff00ff00]);

function run(k) {
  const o = k * SCENE_POLY_RUN_INTS;
  const r = scenePolyList.runs;
  return {
    page: r[o + SPR_PAGE],
    blend: r[o + SPR_BLEND],
    twoSided: r[o + SPR_TWOSIDED],
    start: r[o + SPR_START],
    count: r[o + SPR_COUNT],
  };
}

Deno.test("a polygon is triangles in a run, and a run goes on while picture, blend and culling stay", () => {
  scenePolyClear();
  const image = d2dCreateImage(8, 8);
  assertEqual(scenePolyAddFan(image, tri, white, 3, 0, false), true);
  assertEqual(scenePolyAddFan(image, tri, white, 3, 0, false), true);
  assertEqual(scenePolyList.runCount, 1, "one run");
  assertEqual(run(0).count, 6, "two triangles");
  scenePolyAddFan(image, tri, white, 3, 1, false);
  scenePolyAddFan(image, tri, white, 3, 1, true);
  scenePolyAddFan(null, tri, white, 3, 1, true);
  assertEqual(scenePolyList.runCount, 4, "a run for each change");
  assertEqual(run(1).blend, 1, "blend");
  assertEqual(run(2).twoSided, 1, "both sides");
  assertEqual(run(3).page, -1, "no picture");
  assertEqual(run(3).start, 12, "after the others");
  assertEqual(scenePolyList.verts, 15);

  // a quad is two triangles; colours and positions go to their vertices
  scenePolyClear();
  const quad = new Float32Array([
    0,
    0,
    5,
    0,
    0,
    1,
    0,
    5,
    1,
    0,
    1,
    1,
    5,
    1,
    1,
    0,
    1,
    5,
    0,
    1,
  ]);
  scenePolyAddFan(
    null,
    quad,
    new Uint32Array([0xff0000ff, 0xff00ff00, 0xffff0000, 0x80ffffff]),
    4,
    0,
    false,
  );
  assertEqual(scenePolyList.verts, 6);
  assertEqual(
    Array.from(scenePolyList.pos.subarray(0, 18)).join(),
    [0, 0, 5, 1, 0, 5, 1, 1, 5, 0, 0, 5, 1, 1, 5, 0, 1, 5].join(),
    "fan order",
  );
  assertEqual(
    Array.from(scenePolyList.color.subarray(0, 4)).join(),
    [255, 0, 0, 255].join(),
    "red",
  );
  assertEqual(scenePolyList.color[5 * 4 + 3], 0x80, "alpha of the last");
});

Deno.test("texture coordinates land in the picture's rectangle of its page", () => {
  scenePolyClear();
  const image = d2dCreateImage(16, 16);
  const v = new Float32Array([0, 0, 0, 0, 0, 1, 0, 0, 2, -1, 0, 1, 0, -1, 1]);
  scenePolyAddFan(image, v, white, 3, 0, false);
  const w = image.tex.width;
  assertEqual(scenePolyList.uv[0] * w, image.x, "0");
  assertEqual(scenePolyList.uv[2] * w, image.x + 16, "2 is held to 1");
  assertEqual(scenePolyList.uv[4] * w, image.x, "-1 is held to 0");
});

Deno.test("a full list drops what does not fit, and fewer than three vertices draw nothing", () => {
  scenePolyClear();
  assertEqual(scenePolyAddFan(null, tri, white, 2, 0, false), true);
  assertEqual(scenePolyList.verts, 0);
  const warn = console.warn;
  let warnings = 0;
  console.warn = () => warnings++;
  try {
    let accepted = 0;
    while (scenePolyAddFan(null, tri, white, 3, 0, false)) accepted++;
    assertEqual(accepted * 3, SCENE_POLY_MAX_VERTS - SCENE_POLY_MAX_VERTS % 3);
    assertEqual(scenePolyList.verts <= SCENE_POLY_MAX_VERTS, true);
    // runs: a change of blend a polygon past the cap is dropped
    scenePolyClear();
    let n = 0;
    while (scenePolyAddFan(null, tri, white, 3, n % 2, false)) n++;
    assertEqual(n, SCENE_POLY_MAX_RUNS, "a run each");
    assertEqual(warnings, 1, "one warning for both");
  } finally {
    console.warn = warn;
    scenePolyClear();
  }
});
