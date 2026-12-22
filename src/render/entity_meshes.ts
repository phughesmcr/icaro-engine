// Origin: WinQuake/gl_rmisc.c
// The entities' meshes the three.js backend has in the scene, and the sprites'
// materials: scene_passes.ts adds to them as it draws, and a new map frees them
// with every entity's record (draw_cache.ts).

import type * as THREE from "three";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import type { QuakeObject3D, QuakeTexture } from "./definitions.ts";
import { type DrawCache, drawCaches, drawCachesClear } from "./draw_cache.ts";
import { rReleaseBrushCache } from "./brush_draw.ts";
import { rPortalClear } from "./portal_pass.ts";
import { aliasBatchesClear } from "./alias_batch.ts";

/** The entity meshes in the scene, for efficient add and remove. */
export const entityMeshesInScene = new Set<THREE.Mesh>();
/** Those this view has drawn: the others leave the scene. */
export const entityMeshesThisFrame = new Set<THREE.Mesh>();

/**
 * Sprite material caches: texture -> material. Decals (SPR_ORIENTED) get
 * their own materials with a polygon offset.
 */
export const spriteMaterials = new Map<QuakeTexture, MeshBasicNodeMaterial>();
export const spriteDecalMaterials = new Map<
  QuakeTexture,
  MeshBasicNodeMaterial
>();
/** EF_ADDITIVE sprites, and their decals */
export const spriteAdditiveMaterials = new Map<
  QuakeTexture,
  MeshBasicNodeMaterial
>();
export const spriteAdditiveDecalMaterials = new Map<
  QuakeTexture,
  MeshBasicNodeMaterial
>();

function _disposeEntityGeometry(
  geometry: THREE.BufferGeometry | null | undefined,
  geometries: Set<THREE.BufferGeometry>,
): void {
  if (geometry == null || geometries.has(geometry)) return;
  geometries.add(geometry);
  geometry.dispose();
}

function _disposeEntityMaterial(
  material: THREE.Material | null | undefined,
  materials: Set<THREE.Material>,
): void {
  if (material == null || materials.has(material)) return;
  materials.add(material);
  material.dispose();
}

function _detachEntityMesh(
  mesh: QuakeObject3D<THREE.Mesh> | null | undefined,
): void {
  if (mesh == null) return;
  if (mesh.parent != null) mesh.parent.remove(mesh);
  mesh._quakeLabel = null;
}

function _clearDrawCache(
  cache: DrawCache,
  geometries: Set<THREE.BufferGeometry>,
  materials: Set<THREE.Material>,
): void {
  const spriteMesh = cache.spriteMesh;
  _detachEntityMesh(spriteMesh);
  _detachEntityMesh(cache.portalBoxMesh);
  _disposeEntityGeometry(
    cache.portalBoxMesh !== null ? cache.portalBoxMesh.geometry : null,
    geometries,
  );
  _detachEntityMesh(cache.aliasMesh);
  _detachEntityMesh(cache.aliasShadowMesh);

  _disposeEntityGeometry(
    spriteMesh !== null ? spriteMesh.geometry : null,
    geometries,
  );
  _disposeEntityGeometry(cache.aliasGeo, geometries);
  _disposeEntityGeometry(cache.aliasShadowGeo, geometries);
  const viewmodelMaterials = cache.viewmodelMaterials;
  if (viewmodelMaterials !== null) {
    for (const clone of viewmodelMaterials.values()) {
      _disposeEntityMaterial(clone, materials);
    }
  }

  _disposeEntityMaterial(cache.playerMaterial, materials);
  _disposeEntityMaterial(cache.aliasLerpMaterial, materials);
  // the brush group's geometry and sky faces (its materials are shared, and
  // go at clearWorld)
  rReleaseBrushCache(cache);
}

/**
 * SceneResources.clearWorld's entities: disposes what every record holds and
 * forgets the records, whose keys start again (frontend/instances.ts
 * instancesNewMap), then the meshes left in the scene and the sprites'
 * materials.
 * @see WinQuake/gl_rmisc.c R_NewMap
 */
export function rDisposeEntityMeshes(): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const caches = drawCaches();
  for (let i = 0; i < caches.length; i++) {
    const cache = caches[i];
    if (cache !== null) _clearDrawCache(cache, geometries, materials);
  }
  drawCachesClear();
  aliasBatchesClear();

  for (const mesh of entityMeshesInScene) {
    if (mesh.parent != null) mesh.parent.remove(mesh);
    if (mesh.geometry != null && geometries.has(mesh.geometry) === false) {
      geometries.add(mesh.geometry);
      mesh.geometry.dispose();
    }
  }

  entityMeshesInScene.clear();
  entityMeshesThisFrame.clear();
  for (
    const cache of [
      spriteMaterials,
      spriteDecalMaterials,
      spriteAdditiveMaterials,
      spriteAdditiveDecalMaterials,
    ]
  ) {
    for (const material of cache.values()) {
      if (materials.has(material) === false) {
        materials.add(material);
        material.dispose();
      }
    }

    cache.clear();
  }
  rPortalClear();
}
