// Origin: WinQuake/gl_rsurf.c
// The backend's SceneResources.loadWorld and clearWorld (model_upload.ts
// threeResources): the world batches built from the front-end's WorldDesc,
// and what the last map built for its world, brush entities, liquids and sky
// freed before the next.

import type { WorldDesc } from "../platform/ports/scene_port.ts";
import { rBuildWorldMeshes, rDisposeWorldBatches } from "./world_meshes.ts";
import { rDisposeTurbSkyMeshes } from "./surface_state.ts";
import { rDisposeWaterMaterials } from "./water.ts";
import { rDisposeBrushEntities } from "./brush_draw.ts";
import { rDisposeBrushModelMeshes } from "./brush_meshes.ts";
import { rDisposeSkyMaterials } from "./sky_chain.ts";
import { rSceneSizeMaterials, threeTables } from "./scene_tables.ts";
import { rBuildLightmapPlanes, rDisposeLightmapAtlas } from "./lightmap.ts";
import { rClock, rReadFrameClock } from "./surface_anim.ts";
import {
  materialFramesLoad,
  textureAnimationTenths,
} from "./frontend/texture_anim.ts";

/**
 * SceneResources.clearWorld: frees the world's batches, the turb and sky
 * meshes, the liquid materials, the brush entities' meshes, the brush
 * models' shared geometry, the sky materials and the lightmap pages' textures,
 * in GL_BuildLightmaps' order.
 * @see WinQuake/gl_rsurf.c GL_BuildLightmaps
 */
export function rClearWorld(): void {
  rDisposeWorldBatches();
  rDisposeTurbSkyMeshes();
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
  // every material's frames at the load's clock: the batches pick their first
  // textures (and a fence batch its key) from them, and the ones that don't
  // animate keep them until the next load
  rSceneSizeMaterials(world.numMaterials);
  rReadFrameClock();
  materialFramesLoad(threeTables.materials, textureAnimationTenths(rClock[0]));
  rBuildWorldMeshes(world);
}
