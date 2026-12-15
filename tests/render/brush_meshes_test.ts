// The brush models' shared geometry (src/render/brush_meshes.ts): what
// loadWorld and loadBrushModel build from the front-end's rows is what the
// polygons give (tests/support/gl_polys.ts), grouped the same way.

import { assert, assertEquals } from "@std/assert";
import {
  type Model,
  type MSurface,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  VERTEXSIZE,
} from "../../src/sim/model/types.ts";
import {
  WORLD_MATERIAL_ALTERNATE,
  WORLD_MATERIAL_CYCLE,
  WORLD_MATERIAL_MIRROR,
  type WorldDesc,
} from "../../src/platform/ports/scene_port.ts";
import { worldDescBuild } from "../../src/render/frontend/world_desc.ts";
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

function poly(n: number, base: number) {
  const verts = new Float32Array(n * VERTEXSIZE);
  for (let i = 0; i < verts.length; i++) verts[i] = base + i * 0.5;
  return { numverts: n, verts, next: null, flags: 0, chain: null };
}

const wall = { name: "wall" };
const door = { name: "door" };
const water = { name: "*water1" };

// deno-lint-ignore no-explicit-any
function surface(over: Record<string, any> = {}) {
  return {
    flags: 0,
    polys: poly(4, 0),
    plane: { normal: new Float32Array([0, 0.6, 0.8]), dist: 24 },
    texinfo: { texture: wall, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [0, 0],
    lightS: 0,
    lightT: 0,
    lmshift: 4,
    lightmaptexturenum: 0,
    styles: new Uint8Array([0, 3, 255, 255]),
    ...over,
  };
}

function world(surfaces: unknown[], submodels: [number, number][]): Model {
  return {
    numsurfaces: surfaces.length,
    surfaces,
    numleafs: 0,
    leafs: [null],
    firstmodelsurface: submodels[0][0],
    nummodelsurfaces: submodels[0][1],
    numsubmodels: submodels.length,
    submodels: submodels.map(([firstface, numfaces]) => ({
      firstface,
      numfaces,
    })),
  } as unknown as Model;
}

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
  const s = [
    surface(), // the world's
    surface({ polys: poly(5, 10) }), // *1: wall, page 0
    surface({ texinfo: { texture: door, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] } }),
    surface({ polys: poly(3, 30), flags: SURF_PLANEBACK }), // wall, page 0
    surface({ lightmaptexturenum: 1, plane: null }), // wall, page 1
    surface({ flags: SURF_DRAWSKY }), // the brush sky's
    surface({ flags: SURF_DRAWTURB }), // the brush liquids'
    surface({ polys: poly(4, 60) }), // *2
  ];
  const desc = worldDescBuild(world(s, [[0, 1], [1, 6], [7, 1]]));
  load(desc);
  try {
    const groups = rBrushModelMeshes(1)!.solid;
    assertEquals(
      named(desc, groups),
      ["wall/0", "door/0", "wall/1"],
      "a group a (texture, page), first seen first",
    );
    assertEquals(groups.some((g) => g.animated), false);
    const flipped = new Float32Array([-0, -0.6, -0.8]);
    const want = [
      [[s[1], s[3]], [s[1].plane!.normal, flipped]],
      [[s[2]], [s[2].plane!.normal]],
      [[s[4]], [null]],
    ] as const;
    for (let g = 0; g < want.length; g++) {
      const [surfs, normals] = want[g];
      const merged = _mergeGLPolys(
        surfs as unknown as MSurface[],
        surfs.map((x) => x.polys) as unknown as MSurface["polys"][],
        normals as unknown as Float32Array[],
      );
      assertEquals(arrays(groups[g].geometry), arrays(merged), `group ${g}`);
    }
    assertEquals(rBrushModelMeshes(0), null, "the world is batched");
    assertEquals(rBrushModelMeshes(-1), null, "nothing to draw");
    assertEquals(rBrushModelMeshes(7)!.solid.length, 1, "*2");
  } finally {
    rDisposeBrushModelMeshes();
  }
  assertEquals(rBrushModelMeshes(1), null, "cleared");
});

Deno.test("a brush model's liquids and sky are its warp polygons and sky fans", () => {
  const tex = (texture: unknown) => ({ ...surface().texinfo, texture });
  const two = (base: number) => ({
    ...poly(4, base),
    next: poly(3, base + 50),
  });
  const lit = { flags: SURF_DRAWTURB, texinfo: tex(water) };
  const s = [
    surface(), // the world's
    surface({ ...lit, polys: two(5), lightS: 3, lightT: 5 }),
    surface({ flags: SURF_DRAWSKY, polys: two(200) }),
    surface({ ...lit, flags: SURF_DRAWTURB | SURF_DRAWTILED, polys: two(300) }),
    surface({
      ...lit,
      polys: two(400),
      styles: new Uint8Array([2, 7, 255, 1]),
    }),
    surface({ flags: SURF_DRAWSKY | SURF_PLANEBACK }),
  ];
  const desc = worldDescBuild(world(s, [[0, 1], [1, 5]]));
  load(desc);
  try {
    const { solid, liquids, sky } = rBrushModelMeshes(1)!;
    assertEquals(solid.length, 0, "none of them is solid");
    assertEquals(named(desc, liquids), ["*water1/0", "*water1/-1"]);
    const oracle = (k: number, isLit: boolean) =>
      waterSurfaceGeometry(s[k] as unknown as MSurface, isLit);
    const a = arrays(oracle(1, true), LIT);
    const b = arrays(oracle(4, true), LIT);
    assertEquals(
      arrays(liquids[0].geometry, LIT),
      a.map((x, i) => x + "," + b[i]),
      "both lit surfaces, in order",
    );
    assertEquals(
      arrays(liquids[1].geometry, ["position", "uv"]),
      arrays(oracle(3, false), ["position", "uv"]),
    );
    assertEquals(liquids[1].geometry.attributes.uv1, undefined, "unlit");

    const faces = [s[2], s[5]] as unknown as MSurface[];
    assertEquals(
      sky.map((f) => Array.from(f.position)),
      faces.map((f) => skyPolyTriangles(f)),
    );
    const [x, y, z] = faces[0].plane!.normal;
    assertEquals(Array.from(sky[0].plane), [x, y, z, 24]);
    assertEquals(Array.from(sky[1].plane), [-x, -y, -z, -24], "PLANEBACK");
  } finally {
    rDisposeBrushModelMeshes();
  }
});

Deno.test("an external model's groups come from its rows after the world's", () => {
  const ws = [surface(), surface()];
  const m = world(ws, [[0, 1], [1, 1]]);
  const box = surface({
    texinfo: { ...surface().texinfo, texture: { name: "box" } },
  });
  const ext = {
    name: "maps/b_bh25.bsp",
    numsurfaces: 2,
    surfaces: [box, surface({ lightmaptexturenum: 1 })],
    firstmodelsurface: 0,
    nummodelsurfaces: 2,
  };
  const desc = worldDescBuild(m, [ext as unknown as Model]);
  load(desc);
  try {
    const groups = rBrushModelMeshes(2)!.solid;
    assertEquals(named(desc, groups), ["box/0", "wall/1"]);
    const merged = _mergeGLPolys(
      [box] as unknown as MSurface[],
      [box.polys] as unknown as MSurface["polys"][],
      [box.plane!.normal] as unknown as Float32Array[],
    );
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
  const bare = surface({ polys: null, lightmaptexturenum: 3 });
  const pool = surface({ polys: null, flags: SURF_DRAWTURB });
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
  const names = ["a", "b", "c", "d", "e"].map((name) => ({ name }));
  const s = names.map((texture) =>
    surface({ texinfo: { ...surface().texinfo, texture } })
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
