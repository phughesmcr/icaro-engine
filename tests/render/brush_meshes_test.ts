// The brush models' shared geometry (src/render/brush_meshes.ts): what
// loadWorld and loadBrushModel build from the front-end's rows is what the
// polygons give (tests/support/gl_polys.ts), grouped the same way.

import { assert, assertEquals } from "@std/assert";
import { type Model } from "../../src/sim/model/types.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
} from "../../src/sim/model/types_brush.ts";
import {
  WORLD_MATERIAL_ALTERNATE,
  WORLD_MATERIAL_CYCLE,
  WORLD_MATERIAL_MIRROR,
  type WorldDesc,
} from "../../src/platform/ports/scene_port.ts";
import {
  buildSurfaceDisplayList,
  worldDescBuild,
} from "../../src/render/frontend/world_desc.ts";
import { glPolyForUnlitSurface } from "../../src/render/frontend/warp.ts";
import {
  makeBrushModel,
  square,
  type SurfaceFixture,
} from "../support/brush_model.ts";
import {
  _mergeGLPolys,
  skyPolyTriangles,
  waterSurfaceGeometry,
} from "../support/gl_polys.ts";
import {
  type BrushModelGroup,
  rAddBrushMaterials,
  rBrushModelMeshes,
  rBuildBrushModelMeshes,
  rDisposeBrushModelMeshes,
} from "../../src/render/brush_meshes.ts";

const size = { width: 64, height: 64 };
const vecs = [[1, 0, 0, 0], [0, 1, 0, 0]];
const tex = (name: string) => ({ texture: { name, ...size }, vecs });
const wall = tex("wall");
const door = tex("door");
const water = tex("*water1");

function surface(over: SurfaceFixture = {}): SurfaceFixture {
  return {
    verts: square(16),
    plane: { normal: [0, 0.6, 0.8], dist: 24 },
    texinfo: wall,
    styles: [0, 3, 255, 255],
    ...over,
  };
}

function world(
  surfaces: SurfaceFixture[],
  submodels: [number, number][],
): Model {
  return makeBrushModel({
    surfaces,
    leafs: [null],
    firstmodelsurface: submodels[0][0],
    nummodelsurfaces: submodels[0][1],
    numsubmodels: submodels.length,
    submodels: submodels.map(([firstface, numfaces]) => ({
      firstface,
      numfaces,
    })) as Model["submodels"],
  });
}

/** Surfaces `surfs` of `model` merged, each with its normal. */
const merge = (model: Model, surfs: number[], normals: Float32Array[]) =>
  _mergeGLPolys(
    model,
    surfs,
    surfs.map((k) => buildSurfaceDisplayList(model, k)),
    normals,
  );

/** The arrays of a geometry, by attribute, as strings. */
// deno-lint-ignore no-explicit-any
function arrays(geometry: any, names = SOLID): string[] {
  return names.map((n) =>
    Array.from(geometry.attributes[n].array as ArrayLike<number>).join()
  );
}
const SOLID = ["position", "normal", "uv", "uv1", "lmStyles"];
const LIT = ["position", "uv", "uv1", "lmStyles"];

/** What rLoadWorld does of the brush models. */
function load(desc: WorldDesc): void {
  rAddBrushMaterials(0, desc);
  rBuildBrushModelMeshes(desc);
}

const named = (desc: WorldDesc, groups: readonly BrushModelGroup[]) =>
  groups.map((g) => `${desc.materialName[g.material]}/${g.lmPage}`);

Deno.test("an inline model's solid groups from the WorldDesc are its merged polygons", () => {
  const up = { normal: [0, 0, 1] };
  const s = [
    surface(), // the world's
    surface({ verts: [...square(16, 10), [18, -8, 0]] }), // *1: wall, page 0
    surface({ texinfo: door }),
    surface({ verts: square(16, 30).slice(1), flags: SURF_PLANEBACK }), // wall, page 0
    surface({ lightmaptexturenum: 1, plane: up }), // wall, page 1
    surface({ flags: SURF_DRAWSKY }), // the brush sky's
    surface({ flags: SURF_DRAWTURB }), // the brush liquids'
    surface({ verts: square(16, 60) }), // *2
  ];
  const m = world(s, [[0, 1], [1, 6], [7, 1]]);
  const desc = worldDescBuild(m);
  load(desc);
  try {
    const groups = rBrushModelMeshes(1)!.solid;
    assertEquals(
      named(desc, groups),
      ["wall/0", "door/0", "wall/1"],
      "a group a (texture, page), first seen first",
    );
    assertEquals(groups.some((g) => g.animated), false);
    const front = new Float32Array([0, 0.6, 0.8]);
    const want = [
      merge(m, [1, 3], [front, front.map((n) => -n)]), // 3 is PLANEBACK
      merge(m, [2], [front]),
      merge(m, [4], [new Float32Array(up.normal)]),
    ];
    want.forEach((merged, g) =>
      assertEquals(arrays(groups[g].geometry), arrays(merged), `group ${g}`)
    );
    assertEquals(rBrushModelMeshes(0), null, "the world is batched");
    assertEquals(rBrushModelMeshes(-1), null, "nothing to draw");
    assertEquals(rBrushModelMeshes(7)!.solid.length, 1, "*2");
  } finally {
    rDisposeBrushModelMeshes();
  }
  assertEquals(rBrushModelMeshes(1), null, "cleared");
});

Deno.test("a brush model's liquids and sky are its warp polygons and sky fans", () => {
  // more than 128 units wide: cut into several warp polygons
  const pool = (x: number) => ({
    flags: SURF_DRAWTURB,
    texinfo: water,
    verts: square(200, x),
  });
  const s = [
    surface(), // the world's
    surface({ ...pool(5), lightS: 3, lightT: 5 }),
    surface({ flags: SURF_DRAWSKY, verts: square(200, 200) }),
    surface({ ...pool(300), flags: SURF_DRAWTURB | SURF_DRAWTILED }),
    surface({ ...pool(400), styles: [2, 7, 255, 1] }),
    surface({ flags: SURF_DRAWSKY | SURF_PLANEBACK }),
  ];
  const m = world(s, [[0, 1], [1, 5]]);
  const desc = worldDescBuild(m);
  load(desc);
  try {
    const { solid, liquids, sky } = rBrushModelMeshes(1)!;
    assertEquals(solid.length, 0, "none of them is solid");
    assertEquals(named(desc, liquids), ["*water1/0", "*water1/-1"]);
    const a = arrays(waterSurfaceGeometry(m, 1, true), LIT);
    const b = arrays(waterSurfaceGeometry(m, 4, true), LIT);
    assertEquals(
      arrays(liquids[0].geometry, LIT),
      a.map((x, i) => x + "," + b[i]),
      "both lit surfaces, in order",
    );
    assertEquals(
      arrays(liquids[1].geometry, ["position", "uv"]),
      arrays(waterSurfaceGeometry(m, 3, false), ["position", "uv"]),
    );
    assertEquals(liquids[1].geometry.attributes.uv1, undefined, "unlit");

    assertEquals(
      sky.map((f) => Array.from(f.position)),
      [2, 5].map((k) => skyPolyTriangles(glPolyForUnlitSurface(m, k))),
    );
    const [x, y, z] = new Float32Array([0, 0.6, 0.8]);
    assertEquals(Array.from(sky[0].plane), [x, y, z, 24]);
    assertEquals(Array.from(sky[1].plane), [-x, -y, -z, -24], "PLANEBACK");
  } finally {
    rDisposeBrushModelMeshes();
  }
});

Deno.test("an external model's groups come from its rows after the world's", () => {
  const ws = [surface(), surface()];
  const m = world(ws, [[0, 1], [1, 1]]);
  const ext = makeBrushModel({
    name: "maps/b_bh25.bsp",
    surfaces: [
      surface({ texinfo: tex("box") }),
      surface({ lightmaptexturenum: 1 }),
    ],
  });
  const desc = worldDescBuild(m, [ext]);
  load(desc);
  try {
    const groups = rBrushModelMeshes(2)!.solid;
    assertEquals(named(desc, groups), ["box/0", "wall/1"]);
    const merged = merge(ext, [0], [new Float32Array([0, 0.6, 0.8])]);
    assertEquals(arrays(groups[0].geometry), arrays(merged), "the box's rows");
    assertEquals(rBrushModelMeshes(1)!.solid.length, 1, "the inline one's");
  } finally {
    rDisposeBrushModelMeshes();
  }
});

Deno.test("a model without surfaces leaves its row to the next one", () => {
  const s = [surface(), surface()];
  load(worldDescBuild(world(s, [[0, 1], [1, 1], [1, 0]])));
  try {
    assertEquals(rBrushModelMeshes(1)!.solid.length, 1, "*1's, not *2's none");
  } finally {
    rDisposeBrushModelMeshes();
  }
});

Deno.test("a row with no polygon makes no mesh", () => {
  const verts = square(16).slice(2); // two corners: no triangle
  const bare = surface({ verts, lightmaptexturenum: 3 });
  const pool = surface({ verts, flags: SURF_DRAWTURB });
  const s = [surface(), bare, pool, surface()];
  load(worldDescBuild(world(s, [[0, 1], [1, 3]])));
  try {
    const { solid, liquids } = rBrushModelMeshes(1)!;
    assertEquals(solid.map((g) => g.lmPage), [0]);
    assertEquals(liquids.length, 0);
  } finally {
    rDisposeBrushModelMeshes();
  }
});

Deno.test("a group is animated by its material's cycle or its other state", () => {
  const still = new Uint8Array([0, 0]);
  rAddBrushMaterials(
    0,
    { numMaterials: 2, materialFlags: still } as unknown as WorldDesc,
  );
  // a later model's, after the map's two
  rAddBrushMaterials(
    2,
    {
      numMaterials: 3,
      materialFlags: new Uint8Array([
        WORLD_MATERIAL_CYCLE,
        WORLD_MATERIAL_ALTERNATE,
        WORLD_MATERIAL_MIRROR,
      ]),
    } as unknown as WorldDesc,
  );
  const s = ["a", "b", "c", "d", "e"].map((name) =>
    surface({ texinfo: tex(name) })
  );
  rBuildBrushModelMeshes(worldDescBuild(world(s, [[0, 0], [0, 5]])));
  try {
    assertEquals(
      rBrushModelMeshes(0)!.solid.map((g) => g.animated),
      [false, false, true, true, false],
    );
  } finally {
    rDisposeBrushModelMeshes();
  }
});

Deno.test("clearWorld frees every brush geometry once", () => {
  const s = [surface(), surface(), surface({ flags: SURF_DRAWTURB })];
  load(worldDescBuild(world(s, [[0, 1], [1, 2]])));
  const { solid, liquids } = rBrushModelMeshes(1)!;
  const freed = [0, 0];
  solid[0].geometry.addEventListener("dispose", () => freed[0]++);
  liquids[0].geometry.addEventListener("dispose", () => freed[1]++);
  rDisposeBrushModelMeshes();
  rDisposeBrushModelMeshes();
  assertEquals(freed, [1, 1]);
  assert(rBrushModelMeshes(1) === null);
});
