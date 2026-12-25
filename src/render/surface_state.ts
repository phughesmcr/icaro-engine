// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c
// State of world_surfaces.ts that more than one of the modules split from it uses
// (world_meshes.ts, water.ts, sky_chain.ts, brush_draw.ts). C keeps
// the like as globals of gl_rsurf.c and gl_warp.c. A leaf, so those modules
// don't import each other for it.

import * as THREE from "three";
import { rState } from "./render_state.ts";
import type { SkySurface } from "./definitions.ts";
import type { WorldBatch } from "./world_batch.ts";

/** A batch whose surfaces the PVS shows: a world wall batch or a liquid's. */
export type PvsBatch = WorldBatch;

/** A world batch instance and the surface whose visibility shows it. */
export interface WorldInstanceVis {
  batch: Pick<PvsBatch, "setVisibleAt">;
  batchIndex: number;
  instanceId: number;
  /** The surface's index in the world model: its byte in surfaceVisible. */
  surface: number;
}

// Three.js geometry cache for BSP surfaces
export let worldGroup: THREE.Group | null = null; // world BSP

/**
 * Marks an object whose local transform is the identity for good (the scene
 * outside XR, the world group, its batches and its water and sky meshes; a
 * brush entity's child meshes, which only follow their group). three.js then
 * skips updateMatrix for it, and, as nothing forces the tree, leaves its
 * matrixWorld alone until a posed parent moves. A mesh under a static parent
 * must not be re-parented from a posed one.
 * Never use it on an object that is posed (brush entity groups, the camera).
 */
export function rSetStatic<T extends THREE.Object3D>(object: T): T {
  object.matrixAutoUpdate = false;
  return object;
}

/**
 * XR scales the world scene (webxr.ts). From the first scaled frame the scene
 * updates as three.js's default does, forcing every matrixWorld under it, so
 * the static objects follow the scale, and follow it back after the session.
 */
export function rSyncSceneMatrix(scene: THREE.Scene): void {
  if (scene.scale.x !== 1) scene.matrixAutoUpdate = true;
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

// PVS visibility: each surface is an instance of a batch
// instanceVisInfo: one per instance, with its surface's index; the
// front-end's surfaceVisible shows it (frontend/world_vis.ts)
export const instanceVisInfo: WorldInstanceVis[] = [];

// All batches of the world and its liquids (a wall batch a texture array, size class and region)
export const worldBatchedMeshes: PvsBatch[] = [];

// Water/sky mesh tracking: Set-based approach to add/remove from scene
// without creating/disposing meshes every frame
export let _skyMeshesInScene = new Set<THREE.Mesh>();
export const _skyMeshesThisFrame = new Set<THREE.Mesh>();

// Surfaces holding a cached sky geometry (rBuildWorldSky, rBuildBrushSky). The renderer keeps a geometry's GL buffers until
// dispose(), so clearWorld disposes them all, not just the meshes
// still in the scene at the map change.
export const _skySurfaces = new Set<SkySurface>();

/**
 * clearWorld: takes the sky meshes out of the scene and disposes every
 * cached sky geometry.
 */
export function rDisposeSkyMeshes(): void {
  for (const mesh of _skyMeshesInScene) {
    if (mesh.parent) mesh.parent.remove(mesh);
  }

  _skyMeshesInScene = new Set();
  _skyMeshesThisFrame.clear();
  rDisposeSkyGeometry();
}

/**
 * Disposes every cached sky geometry and drops the caches, so a
 * surface that is drawn again rebuilds its geometry.
 */
function rDisposeSkyGeometry(): void {
  for (const fa of _skySurfaces) {
    if (fa._skyGeoCache) fa._skyGeoCache.geometry.dispose();
    if (fa._skyGeoCache2) fa._skyGeoCache2.geometry.dispose();
    fa._skyGeoCache = null;
    fa._skyGeoCache2 = null;
  }

  _skySurfaces.clear();
}
