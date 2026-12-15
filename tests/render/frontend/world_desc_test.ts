// worldDescBuild (src/render/frontend/world_desc.ts): the world model's
// surfaces as the WorldDesc the backend builds its batches from.

import { assertEquals } from "@std/assert";
import {
  rFillPolyArrays,
  rFillWarpArrays,
  worldDescBuild,
  worldDescExternals,
  worldDescFirstRow,
  worldDescNumRows,
  worldDescReleasePolys,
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
  VERTEXSIZE,
} from "../../../src/sim/model/types.ts";
import type { Model, MSurface } from "../../../src/sim/model/types.ts";

// A polygon of n vertices whose fields count up from base
function poly(n: number, base: number) {
  const verts = new Float32Array(n * VERTEXSIZE);
  for (let i = 0; i < verts.length; i++) verts[i] = base + i * 0.5;
  return { numverts: n, verts, next: null, flags: 0, chain: null };
}

// deno-lint-ignore no-explicit-any
function surface(over: Record<string, any> = {}) {
  return {
    flags: 0,
    polys: poly(4, 0),
    plane: { normal: new Float32Array([0, 0.6, 0.8]) },
    texinfo: {
      texture: { name: "wall" },
      vecs: [[1, 0, 0, 0], [0, 1, 0, 0]],
    },
    texturemins: [0, 0],
    lightS: 0,
    lightT: 0,
    lmshift: 4,
    lightmaptexturenum: 2,
    styles: new Uint8Array([0, 5, 255, 9]),
    ...over,
  };
}

// deno-lint-ignore no-explicit-any
function model(surfaces: any[], leafs: any[] = [null]): Model {
  return {
    numsurfaces: surfaces.length,
    surfaces,
    numleafs: leafs.length - 1,
    leafs,
    numsubmodels: 0,
    submodels: null,
  } as unknown as Model;
}

Deno.test("worldDescBuild gives the solid surfaces drawGLPoly's triangle list", () => {
  const a = surface();
  const b = surface({ polys: poly(3, 100), flags: SURF_PLANEBACK });
  const desc = worldDescBuild(model([a, b]));
  assertEquals(desc.numSurfaces, 2);
  assertEquals(Array.from(desc.vertexCount), [6, 3], "(numverts - 2) * 3");
  assertEquals(Array.from(desc.firstVertex), [0, 6], "one after another");
  assertEquals(desc.numVerts, 9);

  // the same bytes rFillPolyArrays writes for each, b's normal flipped
  for (
    const [k, surf, n] of [[0, a, [0, 0.6, 0.8]], [1, b, [
      -0,
      -0.6,
      -0.8,
    ]]] as const
  ) {
    const count = desc.vertexCount[k];
    const pos = new Float32Array(count * 3);
    const nor = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const lm = new Float32Array(count * 2);
    rFillPolyArrays(surf.polys, n[0], n[1], n[2], pos, nor, uv, lm);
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
  const turb = { ...poly(4, 0), next: poly(3, 50) }; // two warp polygons
  const surfaces = [
    surface({ flags: SURF_DRAWSKY }), // in no leaf: a brush model's
    surface({ flags: SURF_DRAWTURB, polys: turb }),
    surface({ texinfo: { texture: null } }),
    surface({ polys: null }),
    surface({ polys: poly(1, 0) }), // fewer than 3: no triangle
    surface({ flags: SURF_UNDERWATER, plane: null }),
    surface({ flags: SURF_DRAWTURB | SURF_DRAWTILED }),
    surface({ flags: SURF_DRAWTURB, texinfo: { texture: null } }),
    surface({ flags: SURF_DRAWTURB }), // in no leaf: a brush model's
  ];
  const leaf = {
    contents: -1,
    firstmarksurface: surfaces.slice(1, 8),
    nummarksurfaces: 7,
  };
  const desc = worldDescBuild(model(surfaces, [null, leaf]));
  assertEquals(Array.from(desc.vertexCount), [6, 9, 0, 0, 0, 6, 6, 0, 6]);
  assertEquals(Array.from(desc.flags), [
    WORLD_SURF_SKY,
    WORLD_SURF_WATER,
    0,
    0,
    0,
    WORLD_SURF_UNDERWATER,
    WORLD_SURF_WATER | WORLD_SURF_TILED,
    WORLD_SURF_WATER,
    WORLD_SURF_WATER,
  ]);
  assertEquals(desc.numVerts, 33);
  // a sky's and a liquid's normals are 0; no plane: the normal drawGLPoly
  // defaults to
  assertEquals(
    Array.from(desc.normal.subarray(0, 45)).every((n) => n === 0),
    true,
  );
  assertEquals(Array.from(desc.normal.subarray(45, 48)), [0, 0, 1]);
  // the liquid's warp vertices, both polygons, as rFillWarpArrays writes them
  const pos = new Float32Array(27);
  const uv = new Float32Array(18);
  const lm = new Float32Array(18);
  rFillWarpArrays(surfaces[1] as unknown as MSurface, pos, uv, lm);
  assertEquals(Array.from(desc.position.subarray(18, 45)), Array.from(pos));
  assertEquals(Array.from(desc.uv.subarray(12, 30)), Array.from(uv));
  assertEquals(Array.from(desc.lmUv.subarray(12, 30)), Array.from(lm));
});

Deno.test("worldDescBuild writes a world sky's triangles in the sky pass's winding", () => {
  const two = { ...poly(4, 0), next: poly(3, 50) };
  const sky = surface({ flags: SURF_DRAWSKY, polys: two });
  const noTexture = surface({
    flags: SURF_DRAWSKY,
    texinfo: { texture: null },
  });
  const leaf = {
    contents: -1,
    firstmarksurface: [sky, noTexture],
    nummarksurfaces: 2,
  };
  const desc = worldDescBuild(model([sky, noTexture], [null, leaf]));
  assertEquals(Array.from(desc.vertexCount), [9, 0], "2 + 1 triangles");
  assertEquals(Array.from(desc.flags), [WORLD_SURF_SKY, WORLD_SURF_SKY]);
  // (v0, v1, v2) (v0, v2, v3), then the second polygon's (v0, v1, v2)
  const at = (p: { verts: Float32Array }, j: number) =>
    Array.from(p.verts.subarray(j * VERTEXSIZE, j * VERTEXSIZE + 3));
  const want = [0, 1, 2, 0, 2, 3].flatMap((j) => at(two, j))
    .concat([0, 1, 2].flatMap((j) => at(two.next, j)));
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
    null,
    { contents: -2, firstmarksurface: [s[0]], nummarksurfaces: 1 }, // solid
    { contents: -1, firstmarksurface: [s[2], s[0]], nummarksurfaces: 2 },
    { contents: -1, firstmarksurface: [s[0], s[1]], nummarksurfaces: 2 },
    { contents: -1, firstmarksurface: 0, nummarksurfaces: 0 },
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

Deno.test("worldDescReleasePolys frees only the polygons loadWorld holds", () => {
  const solid = surface();
  const water = surface({ flags: SURF_DRAWTURB });
  const sky = surface({ flags: SURF_DRAWSKY });
  const hidden = surface(); // the world's, in no leaf
  const brush = surface(); // *1's
  const brushWater = surface({ flags: SURF_DRAWTURB });
  const leafs = [
    null,
    { contents: -1, firstmarksurface: [solid, water, sky], nummarksurfaces: 3 },
  ];
  const m = model([solid, water, sky, hidden, brush, brushWater], leafs);
  m.numsubmodels = 2;
  m.submodels = [
    { firstface: 0, numfaces: 4 },
    { firstface: 4, numfaces: 2 },
  ] as unknown as Model["submodels"];
  const desc = worldDescBuild(m);
  assertEquals(desc.numModels, 2);
  assertEquals(Array.from(desc.modelFirstSurface), [0, 4]);
  assertEquals(Array.from(desc.modelSurfaceCount), [4, 2]);
  worldDescReleasePolys(desc);
  assertEquals(solid.polys, null, "in the world batches");
  assertEquals(brush.polys, null, "in *1's geometry");
  assertEquals(
    water.polys !== null,
    true,
    "the world drawn as an entity copies it",
  );
  assertEquals(sky.polys !== null, true, "and the sky's");
  assertEquals(hidden.polys !== null, true, "nothing holds a copy");
  assertEquals(brushWater.polys !== null, true, "and *1's liquid");
});

Deno.test("worldDescBuild gives a map without submodels one model, the world", () => {
  const m = model([surface(), surface()]);
  (m as { firstmodelsurface: number }).firstmodelsurface = 0;
  (m as { nummodelsurfaces: number }).nummodelsurfaces = 2;
  const desc = worldDescBuild(m);
  assertEquals(desc.numModels, 1);
  assertEquals(Array.from(desc.modelFirstSurface), [0]);
  assertEquals(Array.from(desc.modelSurfaceCount), [2]);
});

Deno.test("worldDescBuild appends the external models' rows after the world's", () => {
  const solid = surface();
  const m = model([solid], [null, {
    contents: -1,
    firstmarksurface: [solid],
    nummarksurfaces: 1,
  }]);
  (m as { firstmodelsurface: number }).firstmodelsurface = 0;
  (m as { nummodelsurfaces: number }).nummodelsurfaces = 1;
  const boxSolid = surface({ lightmaptexturenum: 3 });
  const boxWater = surface({ flags: SURF_DRAWTURB });
  const ext = {
    ...model([surface(), boxSolid, boxWater]),
    name: "maps/b_bh25.bsp",
    firstmodelsurface: 1,
    nummodelsurfaces: 2,
  } as unknown as Model;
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
  const other = { ...ext, surfaces: [] } as unknown as Model;
  assertEquals(worldDescFirstRow(other), -1, "a file the descriptor lacks");

  worldDescReleasePolys(desc);
  assertEquals(solid.polys, null, "in the world batches");
  assertEquals(boxSolid.polys, null, "in the box's geometry");
  assertEquals(boxWater.polys !== null, true, "the brush liquids' own");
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
  const wall = { name: "wall", glTexture: 7 };
  const door = { name: "door", glTexture: 9 };
  const tex = (texture: unknown) => ({ ...surface().texinfo, texture });
  const m = model([
    surface({ texinfo: tex(door) }),
    surface({ texinfo: tex(wall) }),
    surface({ texinfo: tex(null) }),
    surface({ texinfo: tex(door), polys: null }), // no vertices, a texture
  ]);
  const box = {
    ...model([surface({ texinfo: tex(wall) })]),
    name: "maps/b_box.bsp",
  };
  const desc = worldDescBuild(m, [box as unknown as Model]);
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
    surface({ plane: null }),
  ]));
  const [x, y, z] = normal;
  assertEquals(Array.from(desc.plane.subarray(0, 4)), [x, y, z, 24]);
  assertEquals(Array.from(desc.plane.subarray(4, 8)), [-x, -y, -z, -24]);
  assertEquals(Array.from(desc.plane.subarray(8)), [0, 0, 0, 0]);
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
