// Origin: Icaro
// The three.js backend's cache for each drawn entity
// (docs/design/stage-6-contracts.md, "The entity cache"): the meshes,
// geometry and materials it keeps between frames for an alias, sprite or
// brush entity, and its alpha state, in an array indexed by the entity's
// render key (the instance table's `key` column, frontend/instances.ts).
// They were fields on the Entity (EntitySlots, gone in stage 6 3c). Keys
// start again at a new map, so rNewMap
// (scene_passes.ts) disposes every record and drawCachesClear empties the
// array.

import type * as THREE from "three";
import type { AliasHdr } from "../sim/model/types.ts";
import type { AliasMaterial } from "./materials.ts";
import type {
  BrushAnimSurface,
  BrushLiquid,
  BrushSky,
  QuakeObject3D,
  QuakeTexture,
} from "./definitions.ts";

/** What the backend keeps for one render key. */
export class DrawCache {
  // mesh.ts rDrawAliasModel
  aliasMesh:
    | QuakeObject3D<THREE.Mesh<THREE.BufferGeometry, AliasMaterial>>
    | null = null;
  aliasGeo: THREE.BufferGeometry | null = null;
  /** The header and poses aliasGeo holds; -1 before the first draw */
  aliasPaliashdr: AliasHdr | null = null;
  aliasPosenum = -1;
  aliasPose1 = -1;
  aliasLerpMaterial: AliasMaterial | null = null;
  playerMaterial: AliasMaterial | null = null;
  playerSkinTexture: QuakeTexture | null = null;
  // mesh.ts glDrawAliasShadow
  aliasShadowMesh: QuakeObject3D<THREE.Mesh> | null = null;
  aliasShadowGeo: THREE.BufferGeometry | null = null;
  /** Set with aliasShadowGeo */
  aliasShadowPosArray: Float32Array | null = null;
  aliasShadowVertCount = -1;
  // scene_passes.ts rDrawViewModel: base material to its depth-hacked clone
  viewmodelMaterials: Map<AliasMaterial, AliasMaterial> | null = null;
  // scene_passes.ts rDrawSpriteModel
  spriteMesh: QuakeObject3D<THREE.Mesh> | null = null;
  // brush_draw.ts rDrawBrushModel: the merged meshes and the frame they
  // were built for (-1 before the first draw), the children whose texture
  // animates, and the liquids (water.ts rBuildBrushLiquids)
  brushGroup: QuakeObject3D<THREE.Group> | null = null;
  brushGroupFrame = -1;
  brushAnimSurfaces: BrushAnimSurface[] | null = null;
  brushLiquids: BrushLiquid[] | null = null;
  // brush_draw.ts rDrawBrushSky
  brushSky: BrushSky | null = null;
  // entity_alpha.ts: a blended clone was put on the meshes last draw
  entalphaApplied = false;
}

// By render key; 0 is no key and stays null
const _caches: (DrawCache | null)[] = [null];

/**
 * The record of render key `key`, made the first time the key is drawn.
 * Throws for a key below 1: every row the backend draws has one.
 */
export function drawCache(key: number): DrawCache {
  if (key >= 1 && key < _caches.length) {
    const cache = _caches[key];
    if (cache !== null) return cache;
  }
  if (!(key >= 1)) {
    throw new RangeError("drawCache: no render key (" + key + ")");
  }
  while (_caches.length <= key) _caches.push(null);
  const cache = new DrawCache();
  _caches[key] = cache;
  return cache;
}

/** The record of render key `key`, or null if the key hasn't been drawn. */
export function drawCachePeek(key: number): DrawCache | null {
  if (!(key >= 1) || key >= _caches.length) return null;
  return _caches[key];
}

/** Every record, by key (null where a key has none), for rNewMap. */
export function drawCaches(): readonly (DrawCache | null)[] {
  return _caches;
}

/** A new map: the records go, after rNewMap has disposed of what they hold. */
export function drawCachesClear(): void {
  _caches.length = 1;
}
