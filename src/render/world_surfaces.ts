// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_sky.c
// surface-related refresh code: the world's draw (rDrawWorld, rHideWorld,
// rDrawWaterSurfaces) from the lists the front-end's walk wrote
// (frontend/world_fill.ts), and glBuildLightmaps.
//
// Its caches are in lightmap.ts, world_meshes.ts, water.ts,
// sky_chain.ts, brush_draw.ts and mirror_chain.ts. rWarmupMeshes is
// web-only (warmup.ts).

import * as THREE from "three";
import { skyGetSkyBox } from "./sky.ts";
import { glSetWaterWarpTime } from "./materials.ts";
import { MAX_MODELS } from "../sim/limits.ts";
// gl_rmain.c globals from their owners, not scene_passes.ts, which imports this
// module: the cvars and glquake.h constants from definitions.ts, frustum culling
// and modelorg from frustum.ts
import { gl_texsort, r_drawworld } from "./definitions.ts";
import { worldVisLoad } from "./frontend/world_vis.ts";
import { rSceneSizeWorld } from "./scene_tables.ts";
import { threeScene } from "./three_scene.ts";
import { viewRecordClock } from "./frontend/view_record.ts";
import {
  type Model,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  type Texture,
} from "../sim/model/types.ts";
import { glCheckAnisotropy } from "./model_upload.ts";
import { rState } from "./render_state.ts";
import { rBound } from "./bound.ts";
import { rClock, rReadFrameClock, rWaterWarpTime } from "./surface_anim.ts";
import {
  _skyMeshesInScene,
  _skyMeshesThisFrame,
  rEnsureWorldGroup,
  worldGroup,
} from "./surface_state.ts";
import { rBlendLightmaps, rUpdateLightmapUniforms } from "./lightmap.ts";
import {
  glCreateSurfaceLightmap,
  rFillLightmapPlanes,
  rLightmapChangesLoad,
  rLitWaterActive,
  rResetLightmapBlocks,
  rSetLightmapFormat,
} from "./frontend/lightmap.ts";
import { r_stains, wipeStains } from "../fx/stain.ts";
import {
  buildSurfaceDisplayList,
  worldDescBuild,
  worldDescExternals,
  worldDescReleasePolys,
} from "./frontend/world_desc.ts";
import {
  rUpdateWorldBatchVisibility,
  rUpdateWorldTextureAnimations,
} from "./world_meshes.ts";
import {
  _getWaterMaterial,
  rAnyLiquidTranslucent,
  rResetLiquidAlpha,
  rUpdateWaterBatches,
} from "./water.ts";
import {
  alphaSkyMaterial,
  rDrawWorldSky,
  rEnsureSkyMaterials,
  rSkyBoxMaterial,
  solidSkyMaterial,
} from "./sky_chain.ts";
import { rRemoveBrushEntityGroups } from "./brush_draw.ts";

// The turbsin table (gl_warp.c) is computed in R_PatchTurbVertexShader.

/**
 * Whether the world's surfaces, water and sky are drawn: r_drawworld 0 hides
 * them, in single player only. Leaves are still marked and static entities
 * stored, so entities draw as before.
 * @see QuakeSpasm Quake/gl_rmain.c r_drawworld_cheatsafe
 */
export function rDrawWorldCheatSafe(
  drawworld: number,
  maxclients: number,
): boolean {
  return maxclients !== 1 || drawworld !== 0;
}

// rDrawWorld

/**
 * The world's surfaces, its water and its sky are all in the world group, so
 * r_drawworld 0 (rDrawWorldCheatSafe) hides that group once the walk has
 * stored the static entities, where QuakeSpasm returns early from
 * R_DrawWorld, R_DrawWorld_Water, Sky_ProcessTextureChains and
 * R_DrawWorld_ShowTris.
 * @see WinQuake/gl_rsurf.c R_DrawWorld
 * @see QuakeSpasm Quake/r_world.c R_DrawWorld
 */
export function rDrawWorld(): void {
  const clRef = rBound.rWorld;
  if (clRef === null || clRef.worldmodel === null) return;
  glCheckAnisotropy();
  rUpdateWorldTextureAnimations(); // reads the frame clock into rClock
  glSetWaterWarpTime(rWaterWarpTime(rClock[1]));

  rState.currenttexture = -1;

  // create world group if needed
  const root = rEnsureWorldGroup();
  // rHideWorld may have hidden it
  const cl = rBound.rFrame;
  root.visible = rDrawWorldCheatSafe(
    r_drawworld.value,
    cl !== null ? cl.maxclients : 1,
  );

  // Begin new water/sky frame: clear "this frame" set
  _skyMeshesThisFrame.clear();

  rRemoveBrushEntityGroups();

  const world = threeScene.tables.world;
  // the batches stay as they are while the PVS is the same
  if (world.visibleChanged) {
    rUpdateWorldBatchVisibility(world.surfaceVisible);
    world.visibleChanged = false;
  }
  rUpdateWaterBatches();
  rDrawWorldSky(world.sky);

  rBlendLightmaps();
}

/**
 * A view that doesn't draw the world (CSQC's VF_DRAWWORLD 0): nothing of the
 * last view stays in the scene. rDrawWorld brings the world back.
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderScene
 */
export function rHideWorld(): void {
  if (worldGroup !== null) worldGroup.visible = false;
  _skyMeshesThisFrame.clear(); // rCleanupSkyMeshes removes last frame's
  rRemoveBrushEntityGroups();
}

/**
 * Remove water/sky meshes that were in the scene last frame but not rendered
 * this frame. Called from the view pass after all water rendering is done.
 */
export function rCleanupSkyMeshes(): void {
  for (const mesh of _skyMeshesInScene) {
    if (!_skyMeshesThisFrame.has(mesh)) {
      if (mesh.parent) mesh.parent.remove(mesh);
      _skyMeshesInScene.delete(mesh);
    }
  }
}

// rDrawWaterSurfaces

/**
 * The world's liquids are in batches (rUpdateWaterBatches), which draw the
 * translucent ones after the rest. What is left of this pass is its lightmap
 * upload: on a map with lit water it is the brush entities' dynamic light.
 * @see WinQuake/gl_rsurf.c R_DrawWaterSurfaces
 */
export function rDrawWaterSurfaces(): void {
  rReadFrameClock();
  if (!rAnyLiquidTranslucent() && gl_texsort.value) return;

  const world = rBound.rWorld;
  if (world !== null && rLitWaterActive(world.worldmodel)) rBlendLightmaps();
}

// rWarmupMeshes
//
// Web-only (warmup.ts). Three.js builds a water or sky program the first
// time one is drawn, and the world's sky and water meshes only exist once a
// frame has drawn them. This returns one throwaway mesh per material the
// level's textures will use, with the geometry attributes the real meshes
// have, so warmup.ts can compile their programs behind the loading
// plaque. The meshes are never added to the scene. The water materials are
// the ones drawGLWaterPoly will use (cached by texture); the sky ones are
// the ones rDrawSkySurfaces will use.

let _warmWaterGeometry: THREE.BufferGeometry | null = null;
let _warmWaterBatch: THREE.BatchedMesh | null = null;
let _warmSkyGeometry: THREE.BufferGeometry | null = null;
const _warmMeshes: THREE.Mesh[] = [];

function rWarmupGeometry(withNormals: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(9), 3),
  );
  if (withNormals === true) {
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(9), 3),
    );
  }
  geometry.setAttribute(
    "uv",
    new THREE.BufferAttribute(new Float32Array(6), 2),
  );
  if (withNormals === true) {
    geometry.setAttribute(
      "uv1",
      new THREE.BufferAttribute(new Float32Array(6), 2),
    );
  }
  return geometry;
}

function rWarmupMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export function rWarmupMeshes(
  worldmodel: Model | null | undefined,
): THREE.Mesh[] {
  _warmMeshes.length = 0;
  if (
    worldmodel === null || worldmodel === undefined ||
    worldmodel.textures === null || worldmodel.textures === undefined
  ) return _warmMeshes;

  let water: Texture | null = null;
  let hasSky = false;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures[i];
    if (
      t === null || t === undefined || t.name === null || t.name === undefined
    ) continue;
    if (
      water === null && t.name.charCodeAt(0) === 42 && t.glTexture >= 0
    ) water = t; // '*'
    if (t.name.substring(0, 3) === "sky") hasSky = true;
  }

  if (water !== null) {
    if (_warmWaterGeometry === null) {
      _warmWaterGeometry = rWarmupGeometry(true);
    }
    // the opaque and the r_wateralpha < 1 (transparent) variants
    _warmMeshes.push(
      rWarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 1)),
    );
    _warmMeshes.push(
      rWarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 0.5)),
    );
    // the world's liquids are BatchedMeshes with a FrontSide material (a
    // program of their own); the real batches cover the opaque variant
    if (_warmWaterBatch === null) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(9), 3),
      );
      // as rWaterSurfaceGeometry's: BatchedMesh's shader needs it
      geometry.setAttribute(
        "normal",
        new THREE.BufferAttribute(new Float32Array(9), 3),
      );
      geometry.setAttribute(
        "uv",
        new THREE.BufferAttribute(new Float32Array(6), 2),
      );
      _warmWaterBatch = new THREE.BatchedMesh(1, 3, 0);
      _warmWaterBatch.frustumCulled = false;
      _warmWaterBatch.addInstance(_warmWaterBatch.addGeometry(geometry));
    }
    _warmWaterBatch.material = _getWaterMaterial(water, 0.5, true);
    _warmMeshes.push(_warmWaterBatch);
  }

  if (hasSky === true) {
    if (_warmSkyGeometry === null) _warmSkyGeometry = rWarmupGeometry(false);
    rEnsureSkyMaterials();
    const sky = skyGetSkyBox();
    _warmMeshes.push(
      rWarmupMesh(
        _warmSkyGeometry,
        // rEnsureSkyMaterials made solidSkyMaterial
        sky !== null ? rSkyBoxMaterial(sky.cubemap) : solidSkyMaterial!,
      ),
    );
    if (sky === null && alphaSkyMaterial !== null) {
      _warmMeshes.push(rWarmupMesh(_warmSkyGeometry, alphaSkyMaterial));
    }
  }

  return _warmMeshes;
}

/** @see WinQuake/gl_rsurf.c GL_BuildLightmaps */
export function glBuildLightmaps(): void {
  // a new map: reparse its worldspawn's liquid alpha (QS R_NewMap)
  rResetLiquidAlpha();

  const clRef = rBound.rWorld;
  if (clRef === null) return;

  threeScene.resources.clearWorld();

  // Force visibility update on first frame after map load
  threeScene.tables.world.visibleChanged = true;

  rResetLightmapBlocks(); // clearWorld disposed their textures

  rState.rFrameCount = 1; // no dlightcache

  // set lightmap format -- use luminance (1 byte per texel), or RGBA for
  // .lit coloured lighting (QuakeSpasm keeps every map RGBA; this port only
  // those that need it). The blocks always hold 4 bytes a texel.
  let litfile = false;
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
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
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
    if (m === null || m === undefined) break;
    if (m.name && m.name.charAt(0) === "*") {
      continue;
    }

    if (m.surfaces) {
      // Iterate ALL surfaces (m->numsurfaces), not just the world model's
      // own range. The world model's surfaces array includes submodel
      // surfaces (doors, platforms, buttons) which also need polys built.
      // This matches the original C: for (i=0; i<m->numsurfaces; i++)
      for (let i = 0; i < m.numsurfaces; i++) {
        glCreateSurfaceLightmap(m.surfaces[i]);

        if (m.surfaces[i].flags & SURF_DRAWTURB) {
          continue;
        }
        if (m.surfaces[i].flags & SURF_DRAWSKY) {
          continue;
        }

        buildSurfaceDisplayList(m.surfaces[i], m);
      }
    }
  }

  rFillLightmapPlanes(clRef, coloured);

  rUpdateLightmapUniforms();

  // The front-end's per-leaf surface lists and the scene's surface bytes
  const worldmodel = clRef.worldmodel;
  if (worldmodel !== null && worldmodel !== undefined) {
    rSceneSizeWorld(worldmodel.numsurfaces);
    worldVisLoad(worldmodel);
  }

  // Build cached meshes for all world surfaces (after lightmap textures are
  // ready), from the front-end's descriptor of them
  if (worldmodel !== null && worldmodel !== undefined) {
    // the world's rows, then the external brush models' (an ammo box)
    const externals = worldDescExternals(clRef.modelPrecache ?? [], worldmodel);
    const desc = worldDescBuild(worldmodel, externals);
    // the load's clock, which no view has written: loadWorld picks the
    // materials' first frames and the batches' textures at it
    if (rBound.rFrame !== null) {
      viewRecordClock(threeScene.tables.view, rBound.rFrame);
    }
    threeScene.resources.loadWorld(desc);
    // loadWorld sized the changes for the pages: mark them from now on
    rLightmapChangesLoad(threeScene.tables.lightmaps);
    // the batches and brush models hold these surfaces' vertices now
    worldDescReleasePolys(desc);
  }
}
