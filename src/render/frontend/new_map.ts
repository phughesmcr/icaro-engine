// Origin: WinQuake/gl_rmisc.c; WinQuake/gl_rmain.c; WinQuake/gl_rsurf.c
// A new map (R_NewMap): the renderer's state starts again, the world's
// lightmaps and geometry are built, and the backend gets its WorldDesc
// (platform/ports/scene_port.ts SceneResources.loadWorld).

import { MAX_MODELS } from "../../sim/limits.ts";
import { Entity } from "../../sim/entity_types.ts";
import { rClearParticles } from "../../fx/particles.ts";
import { r_stains, wipeStains } from "../../fx/stain.ts";
import { xrResetHeadOrigin } from "../../platform/vid_state.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import type { Scene } from "../../platform/ports/scene_port.ts";
import { brushModelsLoad } from "./brush_models.ts";
import { rClearLeafEfrags } from "./efrags.ts";
import { instancesNewMap } from "./instances.ts";
import { portalViewsNewMap } from "./portal_views.ts";
import {
  glCreateSurfaceLightmap,
  lightmapState,
  lightmapViewFill,
  rFillLightmapPlanes,
  rLightmapChangesLoad,
  rLitWaterActive,
  rResetLightmapBlocks,
  rSetLightmapFormat,
} from "./lightmap.ts";
import { r_dlightpixel } from "./dynamic_light.ts";
import { liquidAlphaLoad } from "./liquid_alpha.ts";
import { textureAnimationTenths } from "./texture_anim.ts";
import { viewRecordClock } from "./view_record.ts";
import {
  surfaceRowsFree,
  worldDescBuild,
  worldDescExternals,
} from "./world_desc.ts";

/** What a new map starts again of the renderer's state (rState). */
export interface NewMapState {
  rWorldEntity: Entity | null;
  rViewLeaf: number;
  rOldViewLeaf: number;
  rFrameCount: number;
  rVisFrameCount: number;
  skytexturenum: number;
  mirrortexturenum: number;
}

type MapScene = Pick<Scene, "resources" | "tables">;

/**
 * RenderSession.newMap. `frame` is the client's, for its clock; null before it
 * has one.
 * @see WinQuake/gl_rmisc.c R_NewMap
 */
export function newMap(
  scene: MapScene,
  state: NewMapState,
  world: RenderWorld,
  frame: RenderFrame | null,
): void {
  const { worldmodel } = world;
  scene.tables.styles.fill(264); // normal light value

  // clear out efrags in case the level hasn't been reloaded
  rClearLeafEfrags(worldmodel);

  xrResetHeadOrigin(); // web-only: the old map's head position is meaningless

  // clear old data
  state.rViewLeaf = -1;
  state.rOldViewLeaf = -1;
  resetWorldEntity(state).model = worldmodel;
  state.rFrameCount = 1;
  state.rVisFrameCount = 0;

  rClearParticles();

  // the render keys start again; clearWorld drops the backend's records of them
  instancesNewMap(scene.tables.instances);
  portalViewsNewMap();
  buildLightmaps(scene, state, world, frame);

  // identify sky texture
  state.skytexturenum = -1;
  state.mirrortexturenum = -1;
  const textures = worldmodel !== null ? worldmodel.textures : null;
  if (textures === null || textures === undefined) return;
  for (let i = 0; i < worldmodel!.numtextures; i++) {
    const texture = textures[i];
    if (texture === null || texture === undefined) continue;
    if (texture.name.startsWith("sky")) state.skytexturenum = i;
    if (texture.name.startsWith("window02_1")) state.mirrortexturenum = i;
  }
}

/**
 * Builds the world's lightmaps and materials again for the current map, as a
 * map load does, and nothing else of R_NewMap: the particles, the sky and the
 * view's leaf stay, and so does the frame count, whose stamps the live models
 * hold. The stains are lost, and the first frame after compiles the new
 * materials (no warm-up): expect a hitch. For a change of r_dlightpixel.
 */
export function rebuildLightmaps(
  scene: MapScene,
  state: Pick<NewMapState, "rFrameCount">,
  world: RenderWorld,
  frame: RenderFrame | null,
): void {
  // the render keys start again; clearWorld drops the backend's records of them
  instancesNewMap(scene.tables.instances);
  portalViewsNewMap();
  buildLightmaps(scene, state, world, frame, true);
}

// WinQuake memsets one static entity, so the object stays the same one
function resetWorldEntity(state: Pick<NewMapState, "rWorldEntity">): Entity {
  const entity = new Entity();
  if (state.rWorldEntity === null) {
    state.rWorldEntity = entity;
    return entity;
  }
  for (const key of Object.keys(state.rWorldEntity)) {
    Reflect.deleteProperty(state.rWorldEntity, key);
  }
  return Object.assign(state.rWorldEntity, entity);
}

/**
 * Builds the lightmaps and geometry of the world and its external brush
 * models, and hands them to the backend in place of the last map's.
 * @see WinQuake/gl_rsurf.c GL_BuildLightmaps
 */
export function buildLightmaps(
  scene: MapScene,
  state: Pick<NewMapState, "rFrameCount">,
  world: RenderWorld,
  frame: RenderFrame | null,
  keepFrameCount = false,
): void {
  const worldmodel = world.worldmodel ?? null;
  // r_dlightpixel as the map is built: what the dlight plane holds and which
  // shader the materials get
  lightmapState.pixel = r_dlightpixel.value !== 0;
  // a new map: reparse its worldspawn's liquid alpha (QS R_NewMap)
  liquidAlphaLoad(worldmodel);
  brushModelsLoad(null);

  scene.resources.clearWorld();

  // Force visibility update on first frame after map load
  scene.tables.world.visibleChanged = true;

  rResetLightmapBlocks(); // clearWorld disposed their textures

  // no dlightcache. A rebuild on a live map keeps the count: the models'
  // visframe, efrag and dlight stamps are still in it
  if (!keepFrameCount) state.rFrameCount = 1;

  // set lightmap format -- use luminance (1 byte per texel), or RGBA for
  // .lit coloured lighting (QuakeSpasm keeps every map RGBA; this port only
  // those that need it). The blocks always hold 4 bytes a texel.
  const precache = world.modelPrecache;
  let litfile = false;
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = precache ? precache[j] : null;
    if (m === null || m === undefined) break;
    if (m.litfile === true) {
      litfile = true;
      break;
    }
  }

  // a new map's lightmaps carry no stain. With stains on, a map without
  // colour gets RGB planes, as FTE gives it one, so that they keep theirs
  wipeStains();
  const coloured = litfile || r_stains.value > 0;
  rSetLightmapFormat(coloured);

  // build lightmaps for all brush models
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = precache ? precache[j] : null;
    if (m === null || m === undefined) break;
    if (m.name && m.name.charAt(0) === "*") {
      continue;
    }

    if (m.surfaces) {
      // Iterate ALL surfaces (m->numsurfaces), not just the world model's
      // own range. The world model's surfaces array includes submodel
      // surfaces (doors, platforms, buttons) which need lightmaps too.
      // This matches the original C: for (i=0; i<m->numsurfaces; i++)
      for (let i = 0; i < m.numsurfaces; i++) {
        glCreateSurfaceLightmap(m.surfaces, i);
      }
    }
  }

  rFillLightmapPlanes(world, coloured);

  const { view } = scene.tables;
  lightmapViewFill(view, worldmodel, state.rFrameCount);
  if (worldmodel === null) return;

  // the world's rows, then the external brush models' (an ammo box)
  const externals = worldDescExternals(precache ?? [], worldmodel);
  // the load's clock and r_litwater, which no view has written: loadWorld
  // picks the batches' first textures and materials by them
  if (frame !== null) viewRecordClock(view, frame);
  view.litWater = rLitWaterActive(worldmodel);
  const desc = worldDescBuild(
    worldmodel,
    externals,
    textureAnimationTenths(view.time),
  );
  scene.resources.loadWorld(desc);
  surfaceRowsFree(desc);
  // loadWorld sized the changes for the pages: mark them from now on
  rLightmapChangesLoad(scene.tables.lightmaps);
  brushModelsLoad(scene);
}
