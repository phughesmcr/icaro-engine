// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c
// State of world_surfaces.ts that more than one of the modules split from it uses
// (world_meshes.ts, water.ts, sky_chain.ts, brush_draw.ts). C keeps
// the like as globals of gl_rsurf.c and gl_warp.c. A leaf, so those modules
// don't import each other for it.

import * as THREE from "three";
import { rState } from "./render_state.ts";
import type { MLeaf, Model, MSurface, Texture } from "../sim/model/types.ts";
import type { SkySurface } from "./definitions.ts";

/** A cached water or sky geometry (emitWaterPolysQuake, emitSkyPolysQuake). */
interface TurbGeometryCache {
  geometry: THREE.BufferGeometry;
  vertexCount: number;
}

/**
 * A surface with what the surface code caches on it: the water and sky geometry
 * built once, and the meshes that draw it. Every field is optional, so an
 * MSurface assigns to it.
 */
export type RenderSurface = MSurface & {
  _waterGeoCache?: TurbGeometryCache | null;
  _skyGeoCache?: TurbGeometryCache | null;
  _skyGeoCache2?: TurbGeometryCache | null;
  _waterMesh?: THREE.Mesh | null;
  /** Drawn by a world water batch (rBuildWaterBatches), not by a Mesh of its own. */
  _waterBatched?: boolean;
  _skyMesh?: THREE.Mesh | null;
  _skyMesh2?: THREE.Mesh | null;
};

/** A world texture with the batch key rCollectWorldBatchGroups gives it. */
export type BatchTexture = Texture & { _buildId?: number };

/** A world batch instance and the surface whose visibility shows it. */
export interface WorldInstanceVis {
  batch: THREE.BatchedMesh;
  batchIndex: number;
  instanceId: number;
  /** The surface's index in the world model: its byte in surfaceVisible. */
  surface: number;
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
export function rSetStatic<T extends THREE.Object3D>(object: T): T {
  object.matrixAutoUpdate = false;
  return object;
}

/** The world BSP's group, made and added to the scene on first use. */
export function rEnsureWorldGroup(): THREE.Group {
  if (!worldGroup) {
    worldGroup = rSetStatic(new THREE.Group());
    worldGroup.name = "quake_world";
    if (rState.scene) rState.scene.add(worldGroup);
  }
  return worldGroup;
}

// PVS visibility using BatchedMesh for efficient rendering
// instanceVisInfo: one per instance, with its surface's index; the
// front-end's surfaceVisible shows it (frontend/world_vis.ts)
export const instanceVisInfo: WorldInstanceVis[] = [];

// All BatchedMesh objects for the world (one per texture/lightmap combo)
export const worldBatchedMeshes: THREE.BatchedMesh[] = [];

// Water/sky mesh tracking: Set-based approach to add/remove from scene
// without creating/disposing meshes every frame
export let _waterMeshesInScene = new Set<THREE.Mesh>();
export const _waterMeshesThisFrame = new Set<THREE.Mesh>();

// Surfaces holding a cached water or sky geometry (emitWaterPolysQuake,
// emitSkyPolysQuake). The renderer keeps a geometry's GL buffers until
// dispose(), so glBuildLightmaps disposes them all, not just the meshes
// still in the scene at the map change.
export const _turbSkySurfaces = new Set<
  SkySurface & { _waterGeoCache?: TurbGeometryCache | null }
>();

/**
 * glBuildLightmaps: takes the water and sky meshes out of the scene and
 * disposes every cached water and sky geometry.
 */
export function rDisposeTurbSkyMeshes(): void {
  // Clear water/sky mesh caches
  for (const mesh of _waterMeshesInScene) {
    if (mesh.parent) mesh.parent.remove(mesh);
  }

  _waterMeshesInScene = new Set();
  _waterMeshesThisFrame.clear();
  rDisposeTurbSkyGeometry();
}

/**
 * Disposes every cached water and sky geometry and drops the caches, so a
 * surface that is drawn again rebuilds its geometry.
 */
function rDisposeTurbSkyGeometry(): void {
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

// Batch key for each Texture, assigned on first use (was Math.random())
let _batchBuildId = 0;

/** The batch key of t (rCollectWorldBatchGroups, rCollectWaterBatchGroups). */
export function rBatchTextureId(t: BatchTexture): number {
  return t._buildId || (t._buildId = ++_batchBuildId);
}

// leaf -> its index in the model, for rCollectWorldBatchGroups
export const _leafNumbers = new Map<MLeaf, number>();

/** Fills _leafNumbers for worldmodel (and rSurfaceOrder). */
export function rNumberLeaves(worldmodel: Model): void {
  _leafNumbers.clear();
  for (let i = 1; i <= worldmodel.numleafs; i++) {
    _leafNumbers.set(worldmodel.leafs![i], i);
  }
}

/**
 * WorldSurfaceData.order of the surface numbered k that lies in leaves: the
 * number of the first leaf (rBuildWorldMeshes lists them in leaf order) times
 * 2^24, plus k.
 */
export function rSurfaceOrder(leaves: MLeaf[], k: number): number {
  return (_leafNumbers.get(leaves[0]) ?? 0) * 16777216 + k;
}
