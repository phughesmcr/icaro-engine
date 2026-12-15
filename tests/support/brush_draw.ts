// Draws a brush entity as a view does: its model's rows from the front-end
// (frontend/brush_models.ts), then the view's material table, then the
// backend's draw.

import type {
  BrushModelDesc,
  SceneResources,
} from "../../src/platform/ports/scene_port.ts";
import type { RenderEntity } from "../../src/render/definitions.ts";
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
      loaded.push(model);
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

/** Draws `e` with the record `cache`. */
export function drawBrush(e: RenderEntity, cache: DrawCache): void {
  const row = e.model !== null ? brushModelFirstRow(e.model) : -1;
  fillMaterials();
  rDrawBrushModel(e, row, cache);
}
