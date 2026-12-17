// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/gl_sky.c; Ironwail Quake/r_brush.c
// R_DrawBrushModel
// Culling and rotation: QuakeSpasm Quake/gl_rmain.c (R_CullModelForEntity,
// R_RotateForEntity)
// Brush sky: QuakeSpasm Quake/gl_sky.c Sky_ProcessEntities, scaled as Ironwail
// Quake/r_brush.c R_InitBModelInstance
//
// Split out of world_surfaces.ts: brush entities' cached groups, materials, animated
// surfaces and sky faces. rDrawBrushModel builds and updates them in the
// entity's render key record (draw_cache.ts), rRemoveBrushEntityGroups takes
// them out of the scene each frame, and rReleaseBrushCache and
// rDisposeBrushEntities dispose them. Their liquids are in water.ts.

import * as THREE from "three";
import {
  type BrushAnimSurface,
  type BrushLiquid,
  type BrushSky,
  glRegisterCullMaterial,
  type QuakeObject3D,
  type QuakeTexture,
  type SkySurface,
} from "./definitions.ts";
import { glCreateWorldMaterial, type WorldNodeMaterial } from "./materials.ts";
import type { InstanceTable } from "../platform/ports/scene_port.ts";
import { rState } from "./render_state.ts";
import { rReadFrameClock } from "./surface_anim.ts";
import { type BrushSkyFace, rBrushModelMeshes } from "./brush_meshes.ts";
import { BACKFACE_EPSILON } from "./shared/tables.ts";
import { _skySurfaces, rSetStatic } from "./surface_state.ts";
import {
  lightmapGpuUsed,
  lightmapTextures,
  rNeedLightmapBlock,
} from "./lightmap.ts";
import {
  createQuakeLightmapMaterial,
  rSurfaceAlphaTest,
} from "./world_meshes.ts";
import { rBuildBrushLiquids, rUpdateBrushLiquids } from "./water.ts";
import { rDrawSkySurfaces, rSkyGeometry } from "./sky_chain.ts";
import { rTexture } from "./texture_handles.ts";
import { threeTables } from "./scene_tables.ts";
import { type DrawCache, drawCaches } from "./draw_cache.ts";

/**
 * A brush group's texture for the entity's frame, from the view's material
 * table: its alternate for a frame that isn't 0.
 */
function rBrushGroupFrame(
  material: number,
  frame: number,
): QuakeTexture | null {
  const frames = threeTables.materials;
  return rTexture(
    frame !== 0 ? frames.alternate[material] : frames.texture[material],
  );
}

const brushEntityGroups: THREE.Group[] = []; // per-frame brush entity groups to dispose next frame

// Material cache for brush entities - keyed by "diffuseId_lightmapId"
// Materials are reused across frames to avoid shader recompilation
const _brushMaterialCache = new Map<string, WorldNodeMaterial>();

// Every brush group built, for disposal at clearWorld
const _allBrushEntityGroups = new Set<QuakeObject3D<THREE.Group>>();

// rDrawBrushModel

// Euler object reused for brush entity rotation (avoid per-frame allocation)
const _brushEuler = new THREE.Euler(0, 0, 0, "ZYX");

/**
 * Draws the brush entity of row `row` of the instance table, keeping its
 * meshes in `cache`, its render key's record.
 * The front-end has culled it and brought its lightmap texels up to
 * date (frontend/brush_entity.ts).
 * @see WinQuake/gl_rsurf.c R_DrawBrushModel
 */
export function rDrawBrushModel(
  t: InstanceTable,
  row: number,
  cache: DrawCache,
): void {
  const meshes = rBrushModelMeshes(t.firstSurface[row]);
  const o3 = row * 3;
  const frame = t.frame[row];
  const scale = t.scale[row];
  // "stupid quake bug" — negate pitch before R_RotateForEntity
  const pitch = -t.angles[o3];
  const yaw = t.angles[o3 + 1];
  const roll = t.angles[o3 + 2];
  const rotated = pitch !== 0 || yaw !== 0 || roll !== 0;
  rReadFrameClock(); // for its liquids' warp

  // Check if we have a cached brush group for this entity
  // Invalidate cache if the entity's frame changed (for texture animation, e.g. buttons)
  let brushGroup = cache.brushGroup;
  if (brushGroup !== null && cache.brushGroupFrame !== frame) {
    // Frame changed - dispose old group and rebuild
    rDisposeBrushGroup(brushGroup);
    brushGroup = null;
    cache.brushGroup = null;
    cache.brushAnimSurfaces = null;
  }

  if (brushGroup === null) {
    // First time drawing this entity - build and cache the group.
    // Surfaces sharing the same base texture + lightmap are merged into
    // a single BufferGeometry so a 6-face box becomes 1 draw call.
    brushGroup = new THREE.Group();
    let animSurfaces: BrushAnimSurface[] | null = null;
    let liquids: BrushLiquid[] | null = null;

    if (meshes !== null) {
      const groups = meshes.solid;

      let childIdx = 0;
      for (let g = 0; g < groups.length; g++) {
        const group = groups[g];
        const geom = group.geometry;
        const lmTex = lightmapTextures[group.lmPage];
        if (lmTex != null) {
          lightmapGpuUsed[group.lmPage] = 1;
          rNeedLightmapBlock(group.lmPage);
        }

        const diffuse = rBrushGroupFrame(group.material, frame);

        // Use cached material to avoid shader recompilation
        const diffuseId = diffuse != null ? diffuse.id : 0;
        const lmId = lmTex != null ? lmTex.id : 0;
        const matKey = `${diffuseId}_${lmId}`;
        let material = _brushMaterialCache.get(matKey);
        if (material == null) {
          material = (diffuse != null && lmTex != null) ?
            createQuakeLightmapMaterial(diffuse, lmTex) :
            glRegisterCullMaterial(
              glCreateWorldMaterial({
                diffuseMap: diffuse,
                alphaTest: rSurfaceAlphaTest(diffuse),
              }),
            );
          _brushMaterialCache.set(matKey, material);
        }

        const mesh = rSetStatic(new THREE.Mesh(geom, material));
        brushGroup.add(mesh);

        // Track surfaces with time-based animation for per-frame material updates
        if (group.animated) {
          if (animSurfaces == null) animSurfaces = [];
          animSurfaces.push({ childIdx, material: group.material, lmTex });
        }

        childIdx++;
      }

      // after the solid meshes: childIdx above indexes those
      liquids = rBuildBrushLiquids(meshes.liquids, brushGroup);
    }

    // Cache in the key's record and track for disposal on map change
    cache.brushGroup = brushGroup;
    cache.brushGroupFrame = frame;
    cache.brushAnimSurfaces = animSurfaces;
    cache.brushLiquids = liquids;
    _allBrushEntityGroups.add(brushGroup);
  }

  // Update materials for surfaces with time-based texture animation
  // Geometry stays cached — only materials are swapped each frame
  const animSurfaces = cache.brushAnimSurfaces;
  if (animSurfaces !== null) {
    const children = brushGroup.children;
    for (let a = 0; a < animSurfaces.length; a++) {
      const anim = animSurfaces[a];
      const diffuse = rBrushGroupFrame(anim.material, frame);
      // the child mesh rDrawBrushModel built with a world material
      const child = children[anim.childIdx] as
        | THREE.Mesh<THREE.BufferGeometry, WorldNodeMaterial>
        | undefined;
      if (child == null) continue;

      // Check if texture actually changed
      const currentMap = child.material.map;
      if (currentMap === diffuse) continue;

      // Swap to the correct material (reuse from cache)
      const diffuseId = diffuse ? diffuse.id : 0;
      const lmId = anim.lmTex ? anim.lmTex.id : 0;
      const matKey = `${diffuseId}_${lmId}`;
      let material = _brushMaterialCache.get(matKey);
      if (!material) {
        material = (diffuse && anim.lmTex) ?
          createQuakeLightmapMaterial(diffuse, anim.lmTex) :
          glRegisterCullMaterial(
            glCreateWorldMaterial({
              diffuseMap: diffuse,
              alphaTest: rSurfaceAlphaTest(diffuse),
            }),
          );
        _brushMaterialCache.set(matKey, material);
      }

      child.material = material;
    }
  }

  // Update transform (position/rotation may change each frame for doors, etc.)
  brushGroup.position.set(t.origin[o3], t.origin[o3 + 1], t.origin[o3 + 2]);
  // QuakeSpasm gl_rmain.c R_RotateForEntity: about the model's origin
  brushGroup.scale.setScalar(scale);

  if (rotated) {
    _brushEuler.set(
      roll * (Math.PI / 180),
      -pitch * (Math.PI / 180),
      yaw * (Math.PI / 180),
    );
    brushGroup.quaternion.setFromEuler(_brushEuler);
  } else {
    brushGroup.quaternion.identity();
  }

  // Add to scene (will be removed next frame by rDrawWorld cleanup)
  if (rState.scene && !brushGroup.parent) rState.scene.add(brushGroup);
  brushEntityGroups.push(brushGroup);

  rUpdateBrushLiquids(frame, t.alpha[row], cache.brushLiquids);
  if (meshes !== null) {
    rDrawBrushSky(
      brushGroup.position,
      cache,
      meshes.sky,
      brushGroup.quaternion,
      scale,
    );
  }
}

// A brush entity's sky faces
//
// QuakeSpasm gl_sky.c Sky_ProcessEntities (id: R_RenderBrushPoly to
// EmitBothSkyLayers): the faces turned to the viewer, moved into world space
// and drawn as the world's are. The sky materials sample by vertex position,
// so these can't be children of the posed brush group. The entity's scale is
// applied as Ironwail's R_InitBModelInstance does for every face; QuakeSpasm
// leaves sky faces unscaled.

const _brushSkyVec = new THREE.Vector3();
const _brushSkyInverse = new THREE.Quaternion();
const _brushSkyShown: SkySurface[] = []; // one entity's faces at a time

function rBuildBrushSky(source: readonly BrushSkyFace[]): BrushSky {
  const faces: BrushSky["faces"] = [];
  for (const { position } of source) {
    const count = position.length / 3;
    const world: SkySurface = {
      _skyGeoCache: {
        geometry: rSkyGeometry(new Float32Array(position.length)),
        vertexCount: count,
      },
      _skyGeoCache2: {
        geometry: rSkyGeometry(new Float32Array(position.length)),
        vertexCount: count,
      },
    };
    _skySurfaces.add(world);
    faces.push(world);
  }

  // NaN matches no pose, so the first draw moves the faces
  return { source, faces, pose: new Float64Array(8).fill(NaN) };
}

function rDisposeBrushSky(sky: BrushSky): void {
  for (const world of sky.faces) {
    if (world._skyGeoCache) world._skyGeoCache.geometry.dispose();
    if (world._skyGeoCache2) world._skyGeoCache2.geometry.dispose();
    _skySurfaces.delete(world);
  }
}

/** Moves a face's vertices into world space, into one of its geometries. */
function rMoveSkyGeometry(
  geometry: THREE.BufferGeometry,
  from: Float32Array,
  origin: THREE.Vector3,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  for (let v = 0; v < from.length / 3; v++) {
    _brushSkyVec.fromArray(from, v * 3);
    _brushSkyVec.multiplyScalar(scale).applyQuaternion(rotation);
    position.setXYZ(
      v,
      _brushSkyVec.x + origin.x,
      _brushSkyVec.y + origin.y,
      _brushSkyVec.z + origin.z,
    );
  }
  position.needsUpdate = true;
  geometry.computeBoundingSphere();
}

function rMoveBrushSky(
  sky: BrushSky,
  origin: THREE.Vector3,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  for (let i = 0; i < sky.faces.length; i++) {
    const { _skyGeoCache, _skyGeoCache2 } = sky.faces[i];
    const from = sky.source[i].position;
    if (_skyGeoCache) {
      rMoveSkyGeometry(_skyGeoCache.geometry, from, origin, rotation, scale);
    }
    if (_skyGeoCache2) {
      rMoveSkyGeometry(_skyGeoCache2.geometry, from, origin, rotation, scale);
    }
  }
}

function rDrawBrushSky(
  origin: THREE.Vector3,
  cache: DrawCache,
  source: readonly BrushSkyFace[],
  rotation: THREE.Quaternion,
  scale: number,
): void {
  let sky = cache.brushSky;
  if (sky === null || sky.source !== source) {
    if (sky !== null) rDisposeBrushSky(sky);
    sky = rBuildBrushSky(source);
    cache.brushSky = sky;
  }

  if (sky.faces.length === 0) return;

  const pose = sky.pose;
  if (
    pose[0] !== origin.x || pose[1] !== origin.y || pose[2] !== origin.z ||
    pose[3] !== rotation.x || pose[4] !== rotation.y ||
    pose[5] !== rotation.z || pose[6] !== rotation.w || pose[7] !== scale
  ) {
    rMoveBrushSky(sky, origin, rotation, scale);
    pose[0] = origin.x;
    pose[1] = origin.y;
    pose[2] = origin.z;
    pose[3] = rotation.x;
    pose[4] = rotation.y;
    pose[5] = rotation.z;
    pose[6] = rotation.w;
    pose[7] = scale;
  }

  // the viewer turned into the model's axes, for the backface test (in world
  // units: the plane's distance is scaled instead)
  _brushSkyInverse.copy(rotation).invert();
  const eye = threeTables.view.origin;
  _brushSkyVec.set(
    eye[0] - origin.x,
    eye[1] - origin.y,
    eye[2] - origin.z,
  ).applyQuaternion(_brushSkyInverse);

  let count = 0;
  for (let i = 0; i < sky.faces.length; i++) {
    const { plane } = source[i];
    const dot = _brushSkyVec.x * plane[0] + _brushSkyVec.y * plane[1] +
      _brushSkyVec.z * plane[2] - plane[3] * scale;
    if (dot > BACKFACE_EPSILON) _brushSkyShown[count++] = sky.faces[i];
  }

  if (count === 0) return;
  rDrawSkySurfaces(_brushSkyShown, count);
}

/** rDrawWorld: takes last frame's brush entity groups out of the scene. */
export function rRemoveBrushEntityGroups(): void {
  // Remove brush entity groups from scene (don't dispose - they're cached by key)
  for (let i = 0; i < brushEntityGroups.length; i++) {
    const group = brushEntityGroups[i];
    if (group.parent) group.parent.remove(group);
  }

  brushEntityGroups.length = 0;
}

// Takes a brush group out of the scene. Its geometries are its model's
// entities' to share (brush_meshes.ts), its materials every entity's
// (_brushMaterialCache)
function rDisposeBrushGroup(group: QuakeObject3D<THREE.Group>): void {
  _allBrushEntityGroups.delete(group);
  if (group.parent) group.parent.remove(group);
}

/**
 * Disposes the brush group and sky faces a render key's record holds and
 * clears them, so the next draw builds them again. clearWorld calls it for
 * each record before the records go.
 */
export function rReleaseBrushCache(cache: DrawCache): void {
  const group = cache.brushGroup;
  if (group !== null) rDisposeBrushGroup(group);
  cache.brushGroup = null;
  cache.brushGroupFrame = -1;
  cache.brushAnimSurfaces = null;
  cache.brushLiquids = null;
  const sky = cache.brushSky;
  if (sky !== null) rDisposeBrushSky(sky);
  cache.brushSky = null;
}

/**
 * clearWorld: disposes the brush materials and every cached brush
 * entity group.
 */
export function rDisposeBrushEntities(): void {
  // Clear brush entity material cache (dispose old materials first)
  for (const mat of _brushMaterialCache.values()) mat.dispose();
  _brushMaterialCache.clear();

  // the records still held, then any group whose record has gone
  const caches = drawCaches();
  for (let i = 0; i < caches.length; i++) {
    const cache = caches[i];
    if (cache !== null) rReleaseBrushCache(cache);
  }

  for (const group of _allBrushEntityGroups) rDisposeBrushGroup(group);
  _allBrushEntityGroups.clear();
  brushEntityGroups.length = 0;
}
