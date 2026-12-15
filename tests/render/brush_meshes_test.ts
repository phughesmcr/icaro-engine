// The inline brush models' shared geometry (src/render/brush_meshes.ts): what
// loadWorld builds from the world descriptor is what rDrawBrushModel merged
// from the polygons (_mergeGLPolys), grouped the same way.

import { assertEquals } from "@std/assert";
import {
  type Model,
  type MSurface,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  VERTEXSIZE,
} from "../../src/sim/model/types.ts";
import {
  worldDescBuild,
  worldDescMaterial,
} from "../../src/render/frontend/world_desc.ts";
import { _mergeGLPolys } from "../../src/render/surface_polys.ts";
import {
  rBrushModelGroups,
  rBuildBrushModelMeshes,
  rDisposeBrushModelMeshes,
  rIsBrushModelGeometry,
} from "../../src/render/brush_meshes.ts";

function poly(n: number, base: number) {
  const verts = new Float32Array(n * VERTEXSIZE);
  for (let i = 0; i < verts.length; i++) verts[i] = base + i * 0.5;
  return { numverts: n, verts, next: null, flags: 0, chain: null };
}

const wall = { name: "wall" };
const door = { name: "door" };

// deno-lint-ignore no-explicit-any
function surface(over: Record<string, any> = {}) {
  return {
    flags: 0,
    polys: poly(4, 0),
    plane: { normal: new Float32Array([0, 0.6, 0.8]) },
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
function arrays(geometry: any): string[] {
  return ["position", "normal", "uv", "uv1", "lmStyles"].map((n) =>
    Array.from(geometry.attributes[n].array as ArrayLike<number>).join()
  );
}

Deno.test("an inline model's groups from the WorldDesc are _mergeGLPolys's", () => {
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
  const m = world(s, [[0, 1], [1, 6], [7, 1]]);
  const brush1 = { surfaces: s, firstmodelsurface: 1, nummodelsurfaces: 6 };
  rBuildBrushModelMeshes(worldDescBuild(m));
  try {
    const groups = rBrushModelGroups(brush1 as unknown as Model)!;
    assertEquals(
      groups.map((g) => `${g.baseTex.name}/${g.lmPage}`),
      ["wall/0", "door/0", "wall/1"],
      "a group a (texture, page), first seen first",
    );
    assertEquals(
      groups.every((g) => worldDescMaterial(g.material) === g.baseTex),
      true,
      "each group's material is its texture's",
    );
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
      assertEquals(rIsBrushModelGeometry(groups[g].geometry), true);
    }
    assertEquals(rBrushModelGroups(m), null, "the world is batched");
    const other = { ...brush1, surfaces: [...s] }; // a model of another file
    assertEquals(rBrushModelGroups(other as unknown as Model), null);
    const two = { surfaces: s, firstmodelsurface: 7, nummodelsurfaces: 1 };
    assertEquals(rBrushModelGroups(two as unknown as Model)!.length, 1, "*2");
    const fewer = { ...brush1, nummodelsurfaces: 5 }; // not *1
    assertEquals(rBrushModelGroups(fewer as unknown as Model), null);
  } finally {
    rDisposeBrushModelMeshes();
  }
  assertEquals(
    rBrushModelGroups(brush1 as unknown as Model),
    null,
    "cleared",
  );
});

Deno.test("an external model's groups come from its rows after the world's", () => {
  const ws = [surface(), surface()];
  const m = world(ws, [[0, 1], [1, 1]]);
  const box = surface({
    texinfo: { ...surface().texinfo, texture: { name: "box" } },
  });
  const es = [box, surface({ lightmaptexturenum: 1 })];
  const ext = {
    name: "maps/b_bh25.bsp",
    numsurfaces: 2,
    surfaces: es,
    firstmodelsurface: 0,
    nummodelsurfaces: 2,
  };
  rBuildBrushModelMeshes(worldDescBuild(m, [ext as unknown as Model]));
  try {
    const groups = rBrushModelGroups(ext as unknown as Model)!;
    assertEquals(
      groups.map((g) => `${g.baseTex.name}/${g.lmPage}`),
      ["box/0", "wall/1"],
    );
    const merged = _mergeGLPolys(
      [box] as unknown as MSurface[],
      [box.polys] as unknown as MSurface["polys"][],
      [box.plane!.normal] as unknown as Float32Array[],
    );
    assertEquals(arrays(groups[0].geometry), arrays(merged), "the box's rows");
    const inline = { surfaces: ws, firstmodelsurface: 1, nummodelsurfaces: 1 };
    assertEquals(rBrushModelGroups(inline as unknown as Model)!.length, 1);
  } finally {
    rDisposeBrushModelMeshes();
  }
});
