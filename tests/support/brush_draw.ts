// Draws a brush entity as a view does: its model's rows from the front-end
// (frontend/brush_models.ts), then the view's material table, then the
// backend's draw.

import type {
  BrushModelDesc,
  SceneResources,
} from "../../src/platform/ports/scene_port.ts";
import type { Entity } from "../../src/sim/entity_types.ts";
import { entScaleDecode } from "../../src/sim/limits.ts";
import { newInstanceTable } from "../../src/render/shared/tables.ts";
import type { DrawCache } from "../../src/render/draw_cache.ts";
import {
  brushModelFirstRow,
  brushModelsLoad,
} from "../../src/render/frontend/brush_models.ts";
import { textureAnimationTenths } from "../../src/render/frontend/texture_anim.ts";
import { worldMaterialsFill } from "../../src/render/frontend/world_materials.ts";
import { rDrawBrushModel } from "../../src/render/brush_draw.ts";
import { threeTables } from "../../src/render/scene_tables.ts";
import { rLoadBrushModel } from "../../src/render/world_load.ts";

/**
 * Takes hand-made models with no map loaded: each is loaded when it is first
 * drawn. Returns what the backend got, in order.
 */
export function loadBrushModels(): BrushModelDesc[] {
  const loaded: BrushModelDesc[] = [];
  const resources = {
    loadBrushModel(model: BrushModelDesc) {
      loaded.push(structuredClone(model)); // the front-end frees the arrays
      rLoadBrushModel(model);
    },
  } as Partial<SceneResources> as SceneResources;
  brushModelsLoad({ resources, tables: threeTables });
  return loaded;
}

/** What viewSetup writes of the materials for a view at the record's time. */
export function fillMaterials(): void {
  const { materials, view } = threeTables;
  worldMaterialsFill(materials, view, textureAnimationTenths(view.time));
}

// Row 1 is the entity's; row 0 is another's, which the draw must not read
const _table = newInstanceTable(2);
_table.firstSurface[0] = -1;
_table.origin.fill(-999, 0, 3);
_table.angles.fill(33, 0, 3);
_table.scale[0] = 7;
_table.frame[0] = 1;
_table.alpha[0] = 77;

/**
 * Draws `e` with the record `cache`, from a row with what the fill
 * (frontend/instances.ts writeBrush) writes for it.
 */
export function drawBrush(e: Entity, cache: DrawCache): void {
  const t = _table;
  t.firstSurface[1] = e.model !== null ? brushModelFirstRow(e.model) : -1;
  t.origin.set(e.origin, 3);
  t.angles.set(e.angles, 3);
  t.scale[1] = entScaleDecode(e.scale);
  t.frame[1] = e.frame;
  t.alpha[1] = e.alpha;
  fillMaterials();
  rDrawBrushModel(t, 1, cache);
}
