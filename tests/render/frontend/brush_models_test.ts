// Origin: Icaro
// Which rows a brush entity draws (src/render/frontend/brush_models.ts).

import { assertEquals } from "@std/assert";
import type {
  BrushModelDesc,
  SceneResources,
  SceneTables,
  WorldDesc,
} from "../../../src/platform/ports/scene_port.ts";
import { type Model } from "../../../src/sim/model/types.ts";
import { SURF_DRAWTURB } from "../../../src/sim/model/types_brush.ts";
import { worldDescBuild } from "../../../src/render/frontend/world_desc.ts";
import {
  brushModelFirstRow,
  brushModelsLoad,
} from "../../../src/render/frontend/brush_models.ts";
import { newViewRecord } from "../../../src/render/shared/tables.ts";
import {
  makeBrushModel,
  square,
  type SurfaceFixture,
} from "../../support/brush_model.ts";

const texture = (name: string, glTexture: number) => ({
  texture: { name, glTexture, width: 64, height: 64 },
  vecs: [[1, 0, 0, 0], [0, 1, 0, 0]],
});
const wall = texture("wall", 5);
const box = texture("box", 6);

const surface = (
  texinfo: typeof wall,
  over: SurfaceFixture = {},
): SurfaceFixture => ({ verts: square(16), texinfo, ...over });

const model = (surfaces: SurfaceFixture[], over: Partial<Model> = {}): Model =>
  makeBrushModel({ surfaces, leafs: [null], ...over } as never);

/** A loaded map; returns its descriptor and what loadBrushModel gets. */
function loadMap(world: Model): [WorldDesc, BrushModelDesc[]] {
  const loaded: BrushModelDesc[] = [];
  const desc = worldDescBuild(world);
  brushModelsLoad({
    resources: {
      // a backend's own copy: the front-end frees the arrays after the call
      loadBrushModel: (m: BrushModelDesc) => loaded.push(structuredClone(m)),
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
});

Deno.test("the world drawn as an entity gets rows of its own", () => {
  const solid = surface(wall, { verts: square(16).slice(1) });
  const water = surface(box, { flags: SURF_DRAWTURB });
  const world = model([solid, water]);
  const [own, loaded] = loadMap(world);
  assertEquals(brushModelFirstRow(world), 2);
  const [desc] = loaded;
  assertEquals(Array.from(desc.vertexCount), [3, 6]);
  assertEquals(desc.position, own.position);
});

Deno.test("a loaded model's vertex arrays are freed once the backend has them", () => {
  const given: BrushModelDesc[] = [];
  brushModelsLoad({
    resources: {
      loadBrushModel: (m: BrushModelDesc) => given.push(m),
    } as unknown as SceneResources,
    tables: { view: newViewRecord() } as unknown as SceneTables,
  });
  worldDescBuild(model([surface(wall)]));
  brushModelFirstRow(model([surface(box)]));
  assertEquals(given[0].numVerts, 6);
  assertEquals(given[0].position.length, 0);
  assertEquals(given[0].lmStyles.length, 0);
});
