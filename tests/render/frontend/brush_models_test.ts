// Origin: Icaro
// Which rows a brush entity draws (src/render/frontend/brush_models.ts).

import { assertEquals } from "@std/assert";
import type {
  BrushModelDesc,
  SceneResources,
  SceneTables,
  WorldDesc,
} from "../../../src/platform/ports/scene_port.ts";
import {
  type Model,
  SURF_DRAWTURB,
  VERTEXSIZE,
} from "../../../src/sim/model/types.ts";
import {
  worldDescBuild,
  worldDescReleasePolys,
} from "../../../src/render/frontend/world_desc.ts";
import {
  brushModelFirstRow,
  brushModelsLoad,
} from "../../../src/render/frontend/brush_models.ts";
import { newViewRecord } from "../../../src/render/shared/tables.ts";

const wall = { name: "wall", glTexture: 5 };
const box = { name: "box", glTexture: 6 };

// deno-lint-ignore no-explicit-any
function surface(texture: any, over: Record<string, any> = {}) {
  const verts = new Float32Array(4 * VERTEXSIZE).map((_, i) => i * 0.5);
  return {
    flags: 0,
    polys: { numverts: 4, verts, next: null, flags: 0, chain: null },
    plane: { normal: new Float32Array([0, 0.6, 0.8]), dist: 24 },
    texinfo: { texture, vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [0, 0],
    lightS: 0,
    lightT: 0,
    lmshift: 4,
    lightmaptexturenum: 0,
    styles: new Uint8Array([0, 255, 255, 255]),
    ...over,
  };
}

// deno-lint-ignore no-explicit-any
function model(surfaces: any[], over: Partial<Model> = {}): Model {
  return {
    name: "maps/x.bsp",
    numsurfaces: surfaces.length,
    surfaces,
    firstmodelsurface: 0,
    nummodelsurfaces: surfaces.length,
    numleafs: 0,
    leafs: [null],
    numsubmodels: 0,
    submodels: null,
    ...over,
  } as unknown as Model;
}

/** A loaded map; returns its descriptor and what loadBrushModel gets. */
function loadMap(world: Model): [WorldDesc, BrushModelDesc[]] {
  const loaded: BrushModelDesc[] = [];
  const desc = worldDescBuild(world);
  worldDescReleasePolys(desc);
  brushModelsLoad({
    resources: {
      loadBrushModel: (m: BrushModelDesc) => loaded.push(m),
    } as unknown as SceneResources,
    tables: { view: newViewRecord() } as unknown as SceneTables,
  });
  return [desc, loaded];
}

Deno.test("a model the map loaded draws its own rows", () => {
  const surfaces = [surface(wall), surface(wall), surface(box)];
  const world = model(surfaces, {
    nummodelsurfaces: 1,
    numsubmodels: 3,
    submodels: [
      { firstface: 0, numfaces: 1 },
      { firstface: 1, numfaces: 2 },
      { firstface: 3, numfaces: 0 },
    ] as unknown as Model["submodels"],
  });
  const [, loaded] = loadMap(world);
  const inline = { ...world, firstmodelsurface: 1, nummodelsurfaces: 2 };
  const empty = { ...world, firstmodelsurface: 3, nummodelsurfaces: 0 };
  assertEquals(brushModelFirstRow(inline as Model), 1);
  assertEquals(brushModelFirstRow(empty as Model), -1, "nothing to draw");
  assertEquals(loaded.length, 0);
  brushModelsLoad(null);
  assertEquals(brushModelFirstRow(inline as Model), -1, "no map");
});

Deno.test("a model precached during the map is loaded once, after every row", () => {
  const [desc, loaded] = loadMap(model([surface(wall), surface(wall)]));
  const late = model([surface(box), surface(wall)], {
    firstmodelsurface: 1, // its file's row 1 alone
    nummodelsurfaces: 1,
  });
  const later = model([surface(wall), surface(box)]);
  assertEquals(brushModelFirstRow(late), 2);
  assertEquals(brushModelFirstRow(late), 2);
  assertEquals(brushModelFirstRow(later), 3);
  assertEquals(loaded.length, 2, "once each");

  const [first, second] = loaded;
  assertEquals([first.firstSurface, first.numSurfaces], [2, 1]);
  assertEquals([first.firstMaterial, first.numMaterials], [1, 0]);
  assertEquals(Array.from(first.material), [0], "the map's wall");
  assertEquals([second.firstSurface, second.numSurfaces], [3, 2]);
  assertEquals([second.firstMaterial, second.numMaterials], [1, 1]);
  assertEquals(Array.from(second.material), [0, 1]);
  assertEquals(Array.from(second.materialTexture), [6], "the new one alone");
  assertEquals(second.position.slice(0, 18), desc.position.slice(0, 18));
  assertEquals(later.surfaces![0].polys, null, "its polygons freed");
});

Deno.test("the world drawn as an entity gets the rows of its freed polygons again", () => {
  const normal = new Float32Array([0, 0, 1]);
  const edges = { 1: [0, 0, 0], 2: [64, 0, 0], 3: [64, 64, 0] } as const;
  const solid = surface(wall, {
    plane: { normal, dist: 0 },
    firstedge: 0,
    numedges: 3,
  });
  const water = surface(box, { flags: SURF_DRAWTURB });
  const world = model([solid, water], {
    surfedges: new Int32Array([1, 2, 3]),
    edges: [0, 1, 2, 3].map((i) => ({ v: [i, 0] })),
    vertexes: [0, 1, 2, 3].map((i) => ({
      position: edges[i as 1] ?? [0, 0, 0],
    })),
  } as unknown as Partial<Model>);
  solid.polys = null as never;
  const [, loaded] = loadMap(world);
  assertEquals(brushModelFirstRow(world), 2);
  const [desc] = loaded;
  assertEquals(Array.from(desc.vertexCount), [3, 6], "the wall's made again");
  assertEquals(solid.polys, null, "and freed again");
  assertEquals(water.polys !== null, true, "the liquid's stay");
});
