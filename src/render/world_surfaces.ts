// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_sky.c
// surface-related refresh code: the world's draw (rDrawWorld, rHideWorld)
// from the lists the front-end's walk wrote (frontend/world_fill.ts).
//
// Its caches are in lightmap.ts, world_meshes.ts, water.ts,
// sky_chain.ts, brush_draw.ts and mirror_chain.ts. rWarmupMeshes is
// web-only (warmup.ts).

import * as THREE from "three";
import { glCreateAliasMaterial, glSetWaterWarpTime } from "./materials.ts";
// gl_rmain.c globals from their owners, not scene_passes.ts, which imports this
// module: the cvars and glquake.h constants from definitions.ts, frustum culling
// and modelorg from frustum.ts
import { threeScene } from "./three_scene.ts";
import { glCheckAnisotropy } from "./model_upload.ts";
import { rClock, rWaterWarpTime } from "./surface_anim.ts";
import {
  _skyMeshesInScene,
  _skyMeshesThisFrame,
  rEnsureWorldGroup,
  worldGroup,
} from "./surface_state.ts";
import {
  rUpdateWorldBatchVisibility,
  rUpdateWorldTextureAnimations,
} from "./world_meshes.ts";
import { _getWaterMaterial, rUpdateWaterBatches } from "./water.ts";
import {
  alphaSkyMaterial,
  rDrawWorldSky,
  rEnsureSkyMaterials,
  rFastSkyMaterial,
  rSkyBox,
  rSkyBoxMaterial,
  solidSkyMaterial,
} from "./sky_chain.ts";
import type { WorldWarmup } from "./world_load.ts";
import { rRemoveBrushEntityGroups } from "./brush_draw.ts";

// The turbsin table (gl_warp.c) is computed in R_PatchTurbVertexShader.

// rDrawWorld

/**
 * The world's surfaces, its water and its sky are all in the world group, so
 * r_drawworld 0 (view.showWorld) hides that group once the walk has
 * stored the static entities, where QuakeSpasm returns early from
 * R_DrawWorld, R_DrawWorld_Water, Sky_ProcessTextureChains and
 * R_DrawWorld_ShowTris.
 * @see WinQuake/gl_rsurf.c R_DrawWorld
 * @see QuakeSpasm Quake/r_world.c R_DrawWorld
 */
export function rDrawWorld(): void {
  glCheckAnisotropy();
  rUpdateWorldTextureAnimations(); // reads the frame clock into rClock
  glSetWaterWarpTime(rWaterWarpTime(rClock[1]));

  // create world group if needed
  const root = rEnsureWorldGroup();
  // rHideWorld may have hidden it
  root.visible = threeScene.tables.view.showWorld;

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

// rWarmupMeshes
//
// Web-only (warmup.ts). Three.js builds a water or sky program the first
// time one is drawn, and the world's sky and water meshes only exist once a
// frame has drawn them. This returns one throwaway mesh per material the
// level's textures will use, with the geometry attributes the real meshes
// have, so warmup.ts can compile their programs behind the loading
// plaque. The meshes are never added to the scene. The water materials are
// the ones drawGLWaterPoly will use (cached by texture); the sky ones are
// the ones rDrawWorldSky and rDrawSkySurfaces will use.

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

// Alias materials of one kind share one node build, so one stand-in per kind
// builds it, and as long as a stand-in is held no model dying takes the build
// with it (NodeManager drops a build when its last user is gone): a monster
// spawning mid-game builds nothing. Their geometries have the attributes of
// mesh.ts' (a pose pair, or a skeleton's bone indices and weights), and one
// material is made for the opaque skins and one for the holey (alphaTest).
let _warmAliasMeshes: THREE.Mesh[] | null = null;

function rWarmupAliasMeshes(): THREE.Mesh[] {
  if (_warmAliasMeshes !== null) return _warmAliasMeshes;
  const attribute = (size: number) =>
    new THREE.BufferAttribute(new Float32Array(3 * size), size);
  const posed = new THREE.BufferGeometry();
  for (const name of ["position", "pose1", "normal", "normal1"]) {
    posed.setAttribute(name, attribute(3));
  }
  posed.setAttribute("uv", attribute(2));
  const skinned = new THREE.BufferGeometry();
  skinned.setAttribute("position", attribute(3));
  skinned.setAttribute("normal", attribute(3));
  skinned.setAttribute("uv", attribute(2));
  skinned.setAttribute("boneIdx", attribute(4));
  skinned.setAttribute("boneWt", attribute(4));
  _warmAliasMeshes = [
    rWarmupMesh(posed, glCreateAliasMaterial({})),
    rWarmupMesh(posed, glCreateAliasMaterial({ alphaTest: 0.5 })),
    rWarmupMesh(skinned, glCreateAliasMaterial({ skinned: true })),
  ];
  return _warmAliasMeshes;
}

export function rWarmupMeshes(level: WorldWarmup): THREE.Mesh[] {
  _warmMeshes.length = 0;
  _warmMeshes.push(...rWarmupAliasMeshes());
  const water = level.waterTexture;
  const { hasSky } = level;

  if (water >= 0) {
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
      // as rWorldWaterGeometry's: BatchedMesh's shader needs it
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
    const sky = rSkyBox();
    _warmMeshes.push(
      rWarmupMesh(
        _warmSkyGeometry,
        // rEnsureSkyMaterials made solidSkyMaterial
        sky !== null ? rSkyBoxMaterial(sky) : solidSkyMaterial!,
      ),
    );
    // the wind's variant too: its file may arrive after this
    if (sky !== null) {
      _warmMeshes.push(
        rWarmupMesh(_warmSkyGeometry, rSkyBoxMaterial(sky, true)),
      );
    }
    if (sky === null && alphaSkyMaterial !== null) {
      _warmMeshes.push(rWarmupMesh(_warmSkyGeometry, alphaSkyMaterial));
    }
    // so turning r_fastsky on mid-game doesn't stop to compile it
    _warmMeshes.push(rWarmupMesh(_warmSkyGeometry, rFastSkyMaterial()));
  }

  return _warmMeshes;
}
