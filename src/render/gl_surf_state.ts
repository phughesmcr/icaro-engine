// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c
// State of gl_rsurf.ts that more than one of the modules split from it uses
// (gl_world_meshes.ts, gl_water.ts, gl_skychain.ts, gl_brush.ts). C keeps
// the like as globals of gl_rsurf.c and gl_warp.c. A leaf, so those modules
// don't import each other for it.

import * as THREE from "three";
import { r_state } from "./r_state.ts";
import type {
  mleaf_t,
  model_t,
  msurface_t,
  texture_t,
} from "../core/model/mod_types.ts";
import type { SkySurface } from "./glquake.ts";

/** A cached water or sky geometry (EmitWaterPolysQuake, EmitSkyPolysQuake). */
interface TurbGeometryCache {
  geometry: THREE.BufferGeometry;
  vertexCount: number;
}

/**
 * A surface with what the surface code caches on it: the water and sky geometry
 * built once, and the meshes that draw it. Every field is optional, so an
 * msurface_t assigns to it.
 */
export type RenderSurface = msurface_t & {
  _waterGeoCache?: TurbGeometryCache | null;
  _skyGeoCache?: TurbGeometryCache | null;
  _skyGeoCache2?: TurbGeometryCache | null;
  _waterMesh?: THREE.Mesh | null;
  /** Drawn by a world water batch (R_BuildWaterBatches), not by a Mesh of its own. */
  _waterBatched?: boolean;
  _skyMesh?: THREE.Mesh | null;
  _skyMesh2?: THREE.Mesh | null;
};

/** A world texture with the batch key R_CollectWorldBatchGroups gives it. */
export type BatchTexture = texture_t & { _buildId?: number };

/** A world batch instance and the leaves whose visibility shows it. */
export interface WorldInstanceVis {
  batch: THREE.BatchedMesh;
  batchIndex: number;
  instanceId: number;
  leaves: mleaf_t[];
}

// Three.js geometry cache for BSP surfaces
export let worldGroup: THREE.Group | null = null; // world BSP

/**
 * Marks an object whose local transform is the identity for good (the world
 * group, its batches and its water and sky meshes; a brush entity's child
 * meshes, which only follow their group). three.js then skips updateMatrix
 * for it each frame (1000+ objects on lq_e1m1). matrixWorld still follows the
 * parent through the scene's force flag, so XR's scene.scale keeps working.
 * Never use it on an object that is posed (brush entity groups, the camera).
 */
export function R_SetStatic<T extends THREE.Object3D>(object: T): T {
  object.matrixAutoUpdate = false;
  return object;
}

/** The world BSP's group, made and added to the scene on first use. */
export function R_EnsureWorldGroup(): THREE.Group {
  if (!worldGroup) {
    worldGroup = R_SetStatic(new THREE.Group());
    worldGroup.name = "quake_world";
    if (r_state.scene) r_state.scene.add(worldGroup);
  }
  return worldGroup;
}

// PVS visibility using BatchedMesh for efficient rendering
// instanceVisInfo: Array<{batch: BatchedMesh, instanceId: number, leaves: leaf[]}>
// Each instance tracks all leaves that contain its surface - visible if ANY leaf is visible
export const instanceVisInfo: WorldInstanceVis[] = [];

// All BatchedMesh objects for the world (one per texture/lightmap combo)
export const worldBatchedMeshes: THREE.BatchedMesh[] = [];

// Water/sky mesh tracking: Set-based approach to add/remove from scene
// without creating/disposing meshes every frame
export let _waterMeshesInScene = new Set<THREE.Mesh>();
export const _waterMeshesThisFrame = new Set<THREE.Mesh>();

// Surfaces holding a cached water or sky geometry (EmitWaterPolysQuake,
// EmitSkyPolysQuake). The renderer keeps a geometry's GL buffers until
// dispose(), so GL_BuildLightmaps disposes them all, not just the meshes
// still in the scene at the map change.
export const _turbSkySurfaces = new Set<
  SkySurface & { _waterGeoCache?: TurbGeometryCache | null }
>();

/**
 * GL_BuildLightmaps: takes the water and sky meshes out of the scene and
 * disposes every cached water and sky geometry.
 */
export function R_DisposeTurbSkyMeshes(): void {
  // Clear water/sky mesh caches
  for (const mesh of _waterMeshesInScene) {
    if (mesh.parent) mesh.parent.remove(mesh);
  }

  _waterMeshesInScene = new Set();
  _waterMeshesThisFrame.clear();
  R_DisposeTurbSkyGeometry();
}

/**
 * Disposes every cached water and sky geometry and drops the caches, so a
 * surface that is drawn again rebuilds its geometry.
 */
function R_DisposeTurbSkyGeometry(): void {
  for (const fa of _turbSkySurfaces) {
    if (fa._waterGeoCache) fa._waterGeoCache.geometry.dispose();
    if (fa._skyGeoCache) fa._skyGeoCache.geometry.dispose();
    if (fa._skyGeoCache2) fa._skyGeoCache2.geometry.dispose();
    fa._waterGeoCache = null;
    fa._skyGeoCache = null;
    fa._skyGeoCache2 = null;
  }

  _turbSkySurfaces.clear();
}

// Batch key for each texture_t, assigned on first use (was Math.random())
let _batchBuildId = 0;

/** The batch key of t (R_CollectWorldBatchGroups, R_CollectWaterBatchGroups). */
export function R_BatchTextureId(t: BatchTexture): number {
  return t._buildId || (t._buildId = ++_batchBuildId);
}

// leaf -> its index in the model, for R_CollectWorldBatchGroups
export const _leafNumbers = new Map<mleaf_t, number>();

/** Fills _leafNumbers for worldmodel (and R_SurfaceOrder). */
export function R_NumberLeaves(worldmodel: model_t): void {
  _leafNumbers.clear();
  for (let i = 1; i <= worldmodel.numleafs; i++) {
    _leafNumbers.set(worldmodel.leafs![i], i);
  }
}

/**
 * WorldSurfaceData.order of the surface numbered k that lies in leaves: the
 * number of the first leaf (R_BuildWorldMeshes lists them in leaf order) times
 * 2^24, plus k.
 */
export function R_SurfaceOrder(leaves: mleaf_t[], k: number): number {
  return (_leafNumbers.get(leaves[0]) ?? 0) * 16777216 + k;
}
