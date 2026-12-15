// Origin: WinQuake/gl_rsurf.c
// The backend's SceneResources.loadWorld and clearWorld (model_upload.ts
// threeResources): the world batches built from the front-end's WorldDesc,
// and what the last map built for its world, brush entities, liquids and sky
// freed before the next.

import type {
  BrushModelDesc,
  WorldDesc,
} from "../platform/ports/scene_port.ts";
import { rBuildWorldMeshes, rDisposeWorldBatches } from "./world_meshes.ts";
import { rDisposeSkyMeshes } from "./surface_state.ts";
import { rDisposeWaterMaterials } from "./water.ts";
import { rDisposeBrushEntities } from "./brush_draw.ts";
import {
  rAddBrushMaterials,
  rBuildBrushMeshes,
  rDisposeBrushModelMeshes,
} from "./brush_meshes.ts";
import { rDisposeSkyMaterials } from "./sky_chain.ts";
import { rSceneAddMaterials } from "./scene_tables.ts";
import { rBuildLightmapPlanes, rDisposeLightmapAtlas } from "./lightmap.ts";

/**
 * SceneResources.clearWorld: frees the world's batches, the turb and sky
 * meshes, the liquid materials, the brush entities' meshes, the brush
 * models' shared geometry, the sky materials and the lightmap pages' textures,
 * in GL_BuildLightmaps' order.
 * @see WinQuake/gl_rsurf.c GL_BuildLightmaps
 */
export function rClearWorld(): void {
  rDisposeWorldBatches();
  rDisposeSkyMeshes();
  rDisposeWaterMaterials();
  rDisposeBrushEntities();
  rDisposeBrushModelMeshes();
  rDisposeSkyMaterials();
  rDisposeLightmapAtlas();
}

/**
 * SceneResources.loadWorld: the world batches of `world`'s surfaces, with the
 * liquids, the sky and the inline brush models (rBuildWorldMeshes), over the
 * lightmap pages' textures. Of `world` the backend keeps only the lightmap
 * planes, which the front-end goes on writing; the rest hold their own copies.
 */
export function rLoadWorld(world: WorldDesc): void {
  rBuildLightmapPlanes(world); // the batches take their pages' textures
  // at the load's clock: the batches pick their first textures (and a fence
  // batch its key) from them
  rSceneAddMaterials(0, world.materialFrames);
  rAddBrushMaterials(0, world);
  rBuildWorldMeshes(world);
}

/**
 * SceneResources.loadBrushModel: the shared geometry of a brush model the
 * loaded world's descriptor doesn't have.
 */
export function rLoadBrushModel(model: BrushModelDesc): void {
  rSceneAddMaterials(model.firstMaterial, model.materialFrames);
  rAddBrushMaterials(model.firstMaterial, model);
  rBuildBrushMeshes(model, 0, model.numSurfaces, model.firstSurface);
}
