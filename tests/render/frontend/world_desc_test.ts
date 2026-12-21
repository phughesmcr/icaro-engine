// worldDescBuild (src/render/frontend/world_desc.ts): the world model's
// surfaces as the WorldDesc the backend builds its batches from.

import { assertEquals } from "@std/assert";
import {
  buildSurfaceDisplayList,
  rFillPolyArrays,
  rFillWarpArrays,
  worldDescBuild,
  worldDescExternals,
  worldDescFirstRow,
  worldDescNumRows,
} from "../../../src/render/frontend/world_desc.ts";
import { rSetLightmapFormat } from "../../../src/render/frontend/lightmap.ts";
import {
  WORLD_SURF_SKY,
  WORLD_SURF_TILED,
  WORLD_SURF_UNDERWATER,
  WORLD_SURF_WATER,
} from "../../../src/platform/ports/scene_port.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
} from "../../../src/sim/model/types_brush.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import { glSubdivideSurface } from "../../../src/render/frontend/warp.ts";
import {
  type LeafFixture,
  makeBrushModel,
  type SurfaceFixture,
} from "../../support/brush_model.ts";

// The four corners of a 16 unit square at height z, or the first `n`
const corners = (n: number, z = 0) =>
  [[0, 0, z], [0, 16, z], [16, 16, z], [16, 0, z]].slice(0, n);

const texture = (name: string, glTexture = -1) => ({ name, glTexture });

function surface(over: SurfaceFixture = {}): SurfaceFixture {
  return {
    verts: corners(4),
    plane: { normal: [0, 0.6, 0.8] },
    texinfo: {
      texture: { name: "wall", width: 64, height: 64 },
      vecs: [[1, 0, 0, 0], [0, 1, 0, 0]],
    },
    lightmaptexturenum: 2,
    styles: [0, 5, 255, 9],
    ...over,
  };
}

const model = (surfaces: SurfaceFixture[], leafs: LeafFixture[] = []): Model =>
  makeBrushModel({ surfaces, leafs: [null, ...leafs] });

Deno.test("worldDescBuild gives the solid surfaces drawGLPoly's triangle list", () => {
  const a = surface();
  const b = surface({ verts: corners(3, 100), flags: SURF_PLANEBACK });
  const m = model([a, b]);
  const desc = worldDescBuild(m);
  assertEquals(desc.numSurfaces, 2);
  assertEquals(Array.from(desc.vertexCount), [6, 3], "(numverts - 2) * 3");
  assertEquals(Array.from(desc.firstVertex), [0, 6], "one after another");
  assertEquals(desc.numVerts, 9);

  // the same bytes rFillPolyArrays writes for each, b's normal flipped
  for (
    const [k, n] of [[0, [0, 0.6, 0.8]], [1, [-0, -0.6, -0.8]]] as const
  ) {
    const count = desc.vertexCount[k];
    const pos = new Float32Array(count * 3);
    const nor = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const lm = new Float32Array(count * 2);
    const poly = buildSurfaceDisplayList(m, k);
    rFillPolyArrays(poly, n[0], n[1], n[2], pos, nor, uv, lm);
    const v = desc.firstVertex[k];
    const at = (a: Float32Array, size: number) =>
      Array.from(a.subarray(v * size, (v + count) * size));
    assertEquals(at(desc.position, 3), Array.from(pos), `position ${k}`);
    assertEquals(at(desc.normal, 3), Array.from(nor), `normal ${k}`);
    assertEquals(at(desc.uv, 2), Array.from(uv), `uv ${k}`);
    assertEquals(at(desc.lmUv, 2), Array.from(lm), `lmUv ${k}`);
  }

  // the styles on every vertex, 255 from the first 255 on
  assertEquals(
    Array.from(desc.lmStyles.subarray(0, 8)),
    [0, 5, 255, 255, 0, 5, 255, 255],
  );
  assertEquals(Array.from(desc.lmPage), [2, 2]);
});

Deno.test("worldDescBuild gives no vertices to what nothing draws from it", () => {
  // cut at each 128 units: two warp polygons
  const turb = [[0, 0, 0], [0, 16, 0], [192, 16, 0], [192, 0, 0]];
  const noTexture = { texture: null };
  const surfaces = [
    surface({ flags: SURF_DRAWSKY }), // in no leaf: a brush model's
    surface({ flags: SURF_DRAWTURB, verts: turb }),
    surface({ texinfo: noTexture }),
    surface({ verts: corners(2) }), // fewer than 3: no triangle
    surface({ flags: SURF_UNDERWATER, plane: { normal: [0, 0, 1] } }),
    surface({ flags: SURF_DRAWTURB | SURF_DRAWTILED }),
    surface({ flags: SURF_DRAWTURB, texinfo: noTexture }),
    surface({ flags: SURF_DRAWTURB }), // in no leaf: a brush model's
  ];
  const m = model(surfaces, [{
    contents: -1,
    surfaces: surfaces.slice(1, 7),
  }]);
  const desc = worldDescBuild(m);
  assertEquals(Array.from(desc.vertexCount), [6, 12, 0, 0, 6, 6, 0, 6]);
  assertEquals(Array.from(desc.flags), [
    WORLD_SURF_SKY,
    WORLD_SURF_WATER,
    0,
    0,
    WORLD_SURF_UNDERWATER,
    WORLD_SURF_WATER | WORLD_SURF_TILED,
    WORLD_SURF_WATER,
    WORLD_SURF_WATER,
  ]);
  assertEquals(desc.numVerts, 36);
  // a sky's and a liquid's normals are 0
  assertEquals(
    Array.from(desc.normal.subarray(0, 54)).every((n) => n === 0),
    true,
  );
  assertEquals(Array.from(desc.normal.subarray(54, 57)), [0, 0, 1]);
  // the liquid's warp vertices, both polygons, as rFillWarpArrays writes them
  const pos = new Float32Array(36);
  const uv = new Float32Array(24);
  const lm = new Float32Array(24);
  rFillWarpArrays(m, 1, glSubdivideSurface(m, 1)!, pos, uv, lm);
  assertEquals(Array.from(desc.position.subarray(18, 54)), Array.from(pos));
  assertEquals(Array.from(desc.uv.subarray(12, 36)), Array.from(uv));
  assertEquals(Array.from(desc.lmUv.subarray(12, 36)), Array.from(lm));
});

Deno.test("worldDescBuild writes a world sky's triangles in the sky pass's winding", () => {
  // a sky face is one polygon, however big
  const pentagon = [...corners(4), [8, -8, 0]];
  const sky = surface({ flags: SURF_DRAWSKY, verts: pentagon });
  const noTexture = surface({
    flags: SURF_DRAWSKY,
    texinfo: { texture: null },
  });
  const desc = worldDescBuild(
    model([sky, noTexture], [{ contents: -1, surfaces: [sky, noTexture] }]),
  );
  assertEquals(Array.from(desc.vertexCount), [9, 0], "3 triangles");
  assertEquals(Array.from(desc.flags), [WORLD_SURF_SKY, WORLD_SURF_SKY]);
  // a fan: (v0, v1, v2) (v0, v2, v3) (v0, v3, v4)
  const want = [0, 1, 2, 0, 2, 3, 0, 3, 4].flatMap((j) => pentagon[j]);
  assertEquals(Array.from(desc.position.subarray(0, 27)), want);
  assertEquals(
    Array.from(desc.normal.subarray(0, 27)).every((n) => n === 0),
    true,
    "positions only",
  );
});

Deno.test("worldDescBuild orders each surface by the first leaf that lists it", () => {
  const s = [surface(), surface(), surface(), surface()];
  const leafs = [
    { contents: -2, surfaces: [s[0]] }, // solid
    { contents: -1, surfaces: [s[2], s[0]] },
    { contents: -1, surfaces: [s[0], s[1]] },
    { contents: -1 },
  ];
  const desc = worldDescBuild(model(s, leafs));
  const leaf = 16777216;
  assertEquals(Array.from(desc.order), [
    2 * leaf + 0, // leaf 2 before leaf 3; the solid leaf 1 lists nothing
    3 * leaf + 1,
    2 * leaf + 2,
    -1, // in no leaf: a brush model's
  ]);
});

Deno.test("worldDescBuild gives each inline submodel its own rows", () => {
  const m = model(Array.from({ length: 6 }, () => surface()));
  m.numsubmodels = 2;
  m.submodels = [
    { firstface: 0, numfaces: 4 },
    { firstface: 4, numfaces: 2 },
  ] as unknown as Model["submodels"];
  const desc = worldDescBuild(m);
  assertEquals(desc.numModels, 2);
  assertEquals(Array.from(desc.modelFirstSurface), [0, 4]);
  assertEquals(Array.from(desc.modelSurfaceCount), [4, 2]);
});

Deno.test("worldDescBuild gives a map without submodels one model, the world", () => {
  const m = model([surface(), surface()]);
  const desc = worldDescBuild(m);
  assertEquals(desc.numModels, 1);
  assertEquals(Array.from(desc.modelFirstSurface), [0]);
  assertEquals(Array.from(desc.modelSurfaceCount), [2]);
});

Deno.test("worldDescBuild appends the external models' rows after the world's", () => {
  const solid = surface();
  const m = model([solid], [{ contents: -1, surfaces: [solid] }]);
  const ext = model([
    surface(),
    surface({ lightmaptexturenum: 3 }),
    surface({ flags: SURF_DRAWTURB }),
  ]);
  ext.name = "maps/b_bh25.bsp";
  ext.firstmodelsurface = 1;
  ext.nummodelsurfaces = 2;
  const desc = worldDescBuild(m, [ext]);
  assertEquals(desc.numSurfaces, 4, "the world's row, then the box file's 3");
  assertEquals(Array.from(desc.order), [16777216, -1, -1, -1], "in no leaf");
  assertEquals(desc.numModels, 2);
  assertEquals(Array.from(desc.modelFirstSurface), [0, 2]);
  assertEquals(Array.from(desc.modelSurfaceCount), [1, 2]);
  assertEquals(desc.lmPage[2], 3);
  assertEquals(Array.from(desc.vertexCount), [6, 6, 6, 6]);

  assertEquals(worldDescFirstRow(m), -1, "the world is batched");
  assertEquals(worldDescNumRows(), 4);
  assertEquals(worldDescFirstRow(ext), 2, "its file's row 1");
  const other = model([]);
  assertEquals(worldDescFirstRow(other), -1, "a file the descriptor lacks");
});

Deno.test("worldDescExternals takes the precache list's brush models of their own file", () => {
  const world = { name: "maps/e1m1.bsp", surfaces: [] } as unknown as Model;
  const inline = { name: "*1", surfaces: world.surfaces } as unknown as Model;
  const box = { name: "maps/b_bh25.bsp", surfaces: [] } as unknown as Model;
  const alias = {
    name: "progs/player.mdl",
    surfaces: null,
  } as unknown as Model;
  const late = { name: "maps/b_nail0.bsp", surfaces: [] } as unknown as Model;
  const precache = [null, world, inline, alias, box, null, late];
  assertEquals(worldDescExternals(precache, world), [box]);
});

Deno.test("worldDescBuild numbers each texture the rows name, first named first", () => {
  const named = (tex: ReturnType<typeof texture> | null, verts = corners(4)) =>
    surface({ texinfo: { texture: tex }, verts });
  const wall = texture("wall", 7), door = texture("door", 9);
  const m = model([
    named(door),
    named(wall),
    named(null),
    named(door, corners(2)), // no vertices, a texture
  ]);
  const desc = worldDescBuild(m, [model([named(wall)])]);
  assertEquals(desc.numMaterials, 2);
  assertEquals(Array.from(desc.material), [0, 1, -1, 0, 1], "across files too");
  assertEquals(Array.from(desc.materialTexture), [9, 7], "the base handles");
  assertEquals(desc.materialName, ["door", "wall"]);
});

Deno.test("worldDescBuild gives each surface the plane it shows to the front of", () => {
  const normal = new Float32Array([0, 0.6, 0.8]);
  const desc = worldDescBuild(model([
    surface({ plane: { normal, dist: 24 } }),
    surface({ plane: { normal, dist: 24 }, flags: SURF_PLANEBACK }),
  ]));
  const [x, y, z] = normal;
  assertEquals(Array.from(desc.plane.subarray(0, 4)), [x, y, z, 24]);
  assertEquals(Array.from(desc.plane.subarray(4)), [-x, -y, -z, -24]);
});

Deno.test("worldDescBuild says whether the pages hold one light a texel", () => {
  try {
    rSetLightmapFormat(true);
    assertEquals(worldDescBuild(model([])).monoLight, false, "coloured");
  } finally {
    rSetLightmapFormat(false);
  }
  assertEquals(worldDescBuild(model([])).monoLight, true);
});

Deno.test("worldDescBuild names the map's first liquid texture and its sky for the warm-up", () => {
  const warm = (textures: unknown[]) => {
    const m = { ...model([]), textures, numtextures: textures.length };
    const { waterTexture, hasSky } = worldDescBuild(m as unknown as Model);
    return [waterTexture, hasSky];
  };
  const wall = { name: "wall", glTexture: 3 };
  const unloaded = { name: "*lava1", glTexture: -1 };
  const water = { name: "*water1", glTexture: 0 };
  const slime = { name: "*slime0", glTexture: 8 };
  const sky = { name: "sky1", glTexture: 5 };
  // no surface has any of them
  assertEquals(warm([null, wall, unloaded, water, slime]), [0, false]);
  assertEquals(warm([wall, sky]), [-1, true]);
  assertEquals(warm([]), [-1, false]);
  const none = worldDescBuild(model([]));
  assertEquals([none.waterTexture, none.hasSky], [-1, false], "no textures");
});
