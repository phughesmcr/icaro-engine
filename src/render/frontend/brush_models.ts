// Origin: WinQuake/gl_rsurf.c
// Which rows of the surface descriptors a brush entity draws. The map's own
// come from worldDescBuild; a model it has no shared geometry for (one
// precached during the map, or the world itself drawn as an entity) gets rows
// of its own the first time an entity draws it (SceneResources.loadBrushModel).

import type {
  BrushModelDesc,
  Scene,
  SceneResources,
  ViewRecord,
} from "../../platform/ports/scene_port.ts";
import type { Model } from "../../sim/model/types.ts";
import { textureAnimationTenths } from "./texture_anim.ts";
import {
  surfaceRowsBuild,
  surfaceRowsFree,
  worldDescFirstRow,
  worldDescNumRows,
} from "./world_desc.ts";
import { worldMaterialsCount } from "./world_materials.ts";

// the loaded map's backend, the rows after the last ones given out, and each
// drawn model's first row (-1 for one with nothing to draw)
let _resources: SceneResources | null = null;
let _view: ViewRecord | null = null;
let _nextRow = 0;
const _rowOf = new Map<Model, number>();

/**
 * A new map: forgets the last one's models. Call once SceneResources.loadWorld
 * has its WorldDesc; `scene` is null without a world.
 */
export function brushModelsLoad(
  scene: Pick<Scene, "resources" | "tables"> | null,
): void {
  _resources = scene !== null ? scene.resources : null;
  _view = scene !== null ? scene.tables.view : null;
  _nextRow = scene !== null ? worldDescNumRows() : 0;
  _rowOf.clear();
}

/**
 * The row of `model`'s first surface (the instance table's `firstSurface`), or
 * -1 for nothing to draw. Per brush instance: allocates only the first time a
 * map draws a model, when it may load one.
 */
export function brushModelFirstRow(model: Model): number {
  const known = _rowOf.get(model);
  if (known !== undefined) return known;
  if (_resources === null || _view === null) return -1;
  let row = -1;
  if (model.surfaces !== null && model.nummodelsurfaces > 0) {
    row = worldDescFirstRow(model);
    if (row < 0) {
      const desc = brushModelDescBuild(
        model,
        _nextRow,
        textureAnimationTenths(_view.time),
      );
      row = _nextRow;
      _nextRow += desc.numSurfaces;
      _resources.loadBrushModel(desc);
      surfaceRowsFree(desc);
    }
  }
  _rowOf.set(model, row);
  return row;
}

/** The descriptor of `model`'s surfaces, from row `firstSurface`. Allocates. */
export function brushModelDescBuild(
  model: Model,
  firstSurface: number,
  tenths: number,
): BrushModelDesc {
  const firstMaterial = worldMaterialsCount();
  const { firstmodelsurface: first, nummodelsurfaces: count } = model;
  const rows = surfaceRowsBuild([{ model, first, count }], tenths);
  return { ...rows, firstSurface, firstMaterial };
}
