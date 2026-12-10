// Origin: WinQuake/gl_rsurf.c; Ironwail Quake/gl_shaders.h; QuakeSpasm Quake/r_world.c
// The world's BatchedMeshes: R_BuildWorldMeshes builds them from the world
// model's surfaces, R_UpdateWorldTextureAnimations and
// R_UpdateWorldBatchVisibility update them each frame and R_DisposeWorldBatches
// disposes them. Split out of gl_rsurf.ts.
//
// No C counterpart as a whole: GLQuake (WinQuake/gl_rsurf.c) draws a surface
// at a time. The underwater and mirror choices are its R_RenderBrushPoly's and
// DrawTextureChains'. Fence textures: Ironwail Quake/gl_shaders.h
// (WORLDSHADER_ALPHATEST), QuakeSpasm Quake/r_world.c (SURF_DRAWFENCE).

import * as THREE from "three";
import {
  GL_RegisterCullMaterial,
  type QuakeTexture,
  VERTEXSIZE,
} from "./glquake.ts";
import {
  WORLD_ARRAY_MAX_LAYERS,
  WorldArrays_Add,
  WorldArrays_Animate,
  WorldArrays_Build,
  WorldArrays_Reset,
  type WorldTextureRef,
} from "./gl_world_arrays.ts";
import { R_MergeBatchDraws } from "./gl_world_batch.ts";
import {
  GL_CreateWorldArrayMaterial,
  GL_CreateWorldMaterial,
  type LightmapTextures,
  type WorldNodeMaterial,
} from "./gl_materials.ts";
import {
  type mleaf_t,
  type model_t,
  type msurface_t,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  type texture_t,
} from "../core/model/mod_types.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import type { Vec3Read } from "../core/common/mathlib.ts";
import {
  R_ReadFrameClock,
  R_TextureAnimationFrame,
  R_UpdateAnimatedMaterialFrame,
} from "./gl_surf_anim.ts";
import {
  DrawGLPoly,
  R_FillLightStyles,
  R_FillPolyArrays,
  R_LightStylesAttribute,
} from "./gl_surf_polys.ts";
import {
  _leafNumbers,
  type BatchTexture,
  instanceVisInfo,
  R_BatchTextureId,
  R_EnsureWorldGroup,
  R_NumberLeaves,
  R_SetStatic,
  R_SurfaceOrder,
  worldBatchedMeshes,
  worldGroup,
  type WorldInstanceVis,
} from "./gl_surf_state.ts";
import {
  lightmap_gpu_used,
  lightmapTextures,
  R_ArrayLightmap,
  R_BlockLightmap,
} from "./gl_lightmap.ts";
import {
  R_ClearMirrors,
  R_IsMirrorTexture,
  worldMirrors,
} from "./gl_mirrorchain.ts";
import {
  R_BuildWaterBatches,
  R_ClearWaterBatches,
  R_IsWaterBatch,
} from "./gl_water.ts";

/**
 * Fence ('{') textures: Ironwail's world shader (WORLDSHADER_ALPHATEST)
 * discards a texel whose alpha is below 0.666 (QuakeSpasm: glAlphaFunc
 * GL_GREATER 0.666 with GL_ALPHA_TEST on for SURF_DRAWFENCE). They stay in the
 * opaque pass with depth writes, as Ironwail's BP_ALPHATEST does.
 */
export const FENCE_ALPHATEST = 0.666;

/**
 * The alphaTest for a world or brush material drawn with diffuse:
 * gl_model_upload.ts GL_LoadTexture sets _cutout on a fence texture that has
 * transparent texels.
 */
export function R_SurfaceAlphaTest(diffuse: QuakeTexture | null): number {
  return diffuse != null && diffuse._cutout === true ? FENCE_ALPHATEST : 0;
}

export function createQuakeLightmapMaterial(
  diffuseMap: QuakeTexture | null,
  lightmapTex: THREE.Texture | null,
  underwater = false,
): WorldNodeMaterial {
  // a texture of no block (tests) is one mono plane
  const block = lightmapTex === null ?
    -1 :
    lightmapTextures.indexOf(lightmapTex as THREE.DataTexture);
  const lightmap: LightmapTextures | null = block >= 0 ?
    R_BlockLightmap(block) :
    lightmapTex === null ?
    null :
    { mono: true, styles: [lightmapTex], dlight: null };
  const material = GL_CreateWorldMaterial({
    diffuseMap,
    lightmap,
    fullbrightMap: diffuseMap != null && diffuseMap._fullbright != null ?
      diffuseMap._fullbright :
      null,
    underwater,
    alphaTest: R_SurfaceAlphaTest(diffuseMap),
  });
  return GL_RegisterCullMaterial(material);
}

/** One surface of a world batch group (R_CollectWorldBatchGroups). */
export interface WorldSurfaceData {
  leaves: mleaf_t[];
  surf: msurface_t;
  /**
   * Where the surface sorts in a batch: its first leaf, then its index in the
   * model. Surfaces of one leaf, which the PVS shows together, sit together.
   */
  order: number;
  mirrorGeom: THREE.BufferGeometry | null | undefined;
}

/** The world surfaces sharing a texture, lightmap block and underwater flag. */
export interface WorldBatchGroup {
  texture: BatchTexture;
  lmNum: number;
  underwater: boolean;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WorldSurfaceData[];
}

// Visible instances per world batch (indexed like worldBatchedMeshes),
// sized per map by R_BuildWorldMeshes and refilled by R_UpdateWorldVisibility
let _worldBatchVisibleCount = new Uint32Array(0);

// Animated materials within the cached world batches.
const worldAnimatedMeshes: {
  mesh: THREE.BatchedMesh;
  baseTexture: texture_t;
}[] = [];

// R_BuildWorldMeshes
//
// Surfaces whose textures fit a texture array (gl_world_arrays.ts) go into one
// BatchedMesh per (texture size, lit, underwater, fence, map region), each
// surface an instance with its texture layer and lightmap page in vertex
// attributes; the rest keep one BatchedMesh per (texture, lightmap) combo.
// Visibility is toggled via setVisibleAt(). A batch's surfaces are in leaf
// order (WorldSurfaceData.order), so the ones the PVS shows sit side by side
// and R_MergeBatchDraws (gl_world_batch.ts) draws each run as one call.

export function R_BuildWorldMeshes(): void {
  const cl_ref = r_bound.r_world;
  if (!cl_ref || !cl_ref.worldmodel) return;

  const root = R_EnsureWorldGroup();

  const worldmodel = cl_ref.worldmodel;

  // Clear previous batch data
  instanceVisInfo.length = 0;
  R_ClearMirrors();
  worldBatchedMeshes.length = 0;
  worldAnimatedMeshes.length = 0;

  // Build a mapping from surface to ALL leaves that contain it.
  // A surface is visible if ANY of its containing leaves is visible (PVS).
  const surfaceToLeaves = new Map<msurface_t, mleaf_t[]>();

  for (let leafIdx = 1; leafIdx <= worldmodel.numleafs; leafIdx++) {
    const leaf = worldmodel.leafs![leafIdx]; // a loaded map has leafs
    if (!leaf) continue;
    if (leaf.contents === -2) continue; // CONTENTS_SOLID

    if (leaf.firstmarksurface && leaf.nummarksurfaces > 0) {
      for (let j = 0; j < leaf.nummarksurfaces; j++) {
        const surf = leaf.firstmarksurface[j];
        if (!surf) continue;

        if (!surfaceToLeaves.has(surf)) {
          surfaceToLeaves.set(surf, []);
        }

        surfaceToLeaves.get(surf)!.push(leaf); // set above
      }
    }
  }

  // First pass: collect geometry data per (texture, lightmap)
  const batchGroups = R_CollectWorldBatchGroups(worldmodel, surfaceToLeaves);

  // Identity matrix for all geometries (already in world space)
  const identityMatrix = new THREE.Matrix4();

  // Second pass: the surfaces whose textures fit texture arrays go to merged
  // batches (a few dozen for a map), the rest to a batch a (texture, lightmap
  // block) as before
  R_ReadFrameClock();
  const merge = R_MergeWorldBatchGroups(batchGroups);
  WorldArrays_Build();
  WorldArrays_Animate(R_WorldArrayFrame);
  for (const m of merge.merged) {
    const material = GL_RegisterCullMaterial(GL_CreateWorldArrayMaterial({
      diffuseArray: m.ref.cls.diffuseArray!,
      fullbrightArray: m.ref.cls.fullbrightArray,
      layerMap: m.ref.cls.layerMap,
      lightmapArray: m.lit ? R_ArrayLightmap(m.lightmapArray) : null,
      underwater: m.underwater,
      alphaTest: m.cutout ? FENCE_ALPHATEST : 0,
    }));
    const batchedMesh = new THREE.BatchedMesh(
      m.totalGeoms,
      m.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );
    R_NameWorldBatch(
      batchedMesh,
      "world_" + m.ref.cls.w + "x" + m.ref.cls.h + "_c" + m.ref.cls.id +
        (m.lit ? "_lit" : "_unlit") + (m.cutout ? "_fence" : "") +
        "_r" + m.cell + (m.lightmapArray > 0 ? "_lm" + m.lightmapArray : ""),
      m.underwater,
    );
    for (const item of m.items) {
      const geoId = batchedMesh.addGeometry(
        R_WorldSurfaceGeometry(
          item.sd,
          item.ref.code,
          item.sd.surf.lightmaptexturenum % WORLD_ARRAY_MAX_LAYERS,
        ),
      );
      const instanceId = batchedMesh.addInstance(geoId);
      batchedMesh.setMatrixAt(instanceId, identityMatrix);
      R_AddWorldInstance(batchedMesh, instanceId, item.sd, item.t);
    }
    root.add(batchedMesh);
    worldBatchedMeshes.push(batchedMesh);
  }

  for (const group of merge.rest) {
    const t = group.texture;
    const animTex = R_TextureAnimationFrame(t, 0);
    const diffuse = animTex != null && animTex.gl_texture != null ?
      animTex.gl_texture :
      t.gl_texture;
    const lmTex = lightmapTextures[group.lmNum];
    if (lmTex != null) lightmap_gpu_used[group.lmNum] = 1;
    const material = R_CreateWorldMaterial(diffuse, lmTex, group.underwater);

    // Create BatchedMesh with capacity for all geometries in this group
    const batchedMesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );

    // Name for debugging (texture name + lightmap number); underwater
    // batches skip frustum culling
    R_InitWorldBatch(batchedMesh, group);

    // Add each surface's geometry to the batch
    for (const surfData of group.surfaceData) {
      // Add geometry, then create an instance of it. addGeometry copies the
      // vertices, so a scratch geometry carries them.
      const geoId = batchedMesh.addGeometry(R_WorldSurfaceGeometry(surfData));
      const instanceId = batchedMesh.addInstance(geoId);
      batchedMesh.setMatrixAt(instanceId, identityMatrix);
      R_AddWorldInstance(batchedMesh, instanceId, surfData, t);
    }

    root.add(batchedMesh);
    worldBatchedMeshes.push(batchedMesh);
    if (t.anim_total > 0) {
      worldAnimatedMeshes.push({ mesh: batchedMesh, baseTexture: t });
    }
  }

  // The liquids (a group of their own: see waterGroup)
  R_BuildWaterBatches(worldmodel, surfaceToLeaves);

  // Batches stay visible until R_UpdateWorldVisibility first runs for this map
  _worldBatchVisibleCount = new Uint32Array(worldBatchedMeshes.length);
}

/** Registers a world instance for the PVS pass and, on a mirror, gl_rmirror. */
function R_AddWorldInstance(
  batchedMesh: THREE.BatchedMesh,
  instanceId: number,
  surfData: WorldSurfaceData,
  t: BatchTexture,
): void {
  // Store instance with ALL its leaves for visibility updates
  // Surface is visible if ANY of its leaves is visible
  instanceVisInfo.push({
    batch: batchedMesh,
    batchIndex: worldBatchedMeshes.length,
    instanceId: instanceId,
    leaves: surfData.leaves,
  });

  if (surfData.mirrorGeom != null) {
    worldMirrors.set(surfData.surf, {
      surf: surfData.surf,
      geom: surfData.mirrorGeom,
      texture: t.gl_texture,
      batch: batchedMesh,
      instanceId: instanceId,
    });
  }
}

/** The texture of base's animation on the clock R_ReadFrameClock last read. */
function R_WorldArrayFrame(base: texture_t): QuakeTexture | null {
  return R_TextureAnimationFrame(base, 0).gl_texture;
}

/** A merged world batch: surfaces of many textures, and so of many groups. */
export interface WorldMergedBatch {
  ref: WorldTextureRef;
  lit: boolean;
  /** the lightmap array its blocks are in (R_LightmapArray), 0 when unlit */
  lightmapArray: number;
  underwater: boolean;
  cutout: boolean;
  /** the map region (R_WorldBatchRegions), 0 for an underwater batch */
  cell: number;
  totalVerts: number;
  totalGeoms: number;
  items: { sd: WorldSurfaceData; ref: WorldTextureRef; t: BatchTexture }[];
}

/**
 * The edge of a map region (R_MergeWorldBatchGroups), in map units. A merged
 * batch spans one region, so Three.js's whole-batch frustum test still drops
 * the ones off screen: a batch spanning the map is never culled, and the
 * prototype (docs/perf/perf-world-batches-2026-12.md) then drew every surface
 * the PVS shows, +7 to +19% triangles and +20-30% WebGPU draws. The edge is the
 * larger of the least and a fraction of the map's longest side.
 */
export const WORLD_REGION_MIN_EDGE = 512;
export const WORLD_REGIONS_PER_SIDE = 6;

/**
 * Second pass of R_BuildWorldMeshes: merges the groups of
 * R_CollectWorldBatchGroups whose textures fit texture arrays by (array,
 * lit, lightmap array, underwater, fence, map region) and returns the groups
 * that don't. It leaves every batch's surfaces in WorldSurfaceData.order.
 * The region is a cell of a grid over the surfaces' centres, taken in surface
 * order, so the batches and their instances come out in the same order every
 * time. An underwater batch is not split: it skips the frustum test anyway
 * (R_InitWorldBatch).
 */
export function R_MergeWorldBatchGroups(
  batchGroups: Map<number, WorldBatchGroup>,
): { merged: WorldMergedBatch[]; rest: WorldBatchGroup[] } {
  const rest: WorldBatchGroup[] = [];
  const kept: { group: WorldBatchGroup; ref: WorldTextureRef }[] = [];
  let min0 = Infinity;
  let min1 = Infinity;
  let min2 = Infinity;
  let max0 = -Infinity;
  let max1 = -Infinity;
  let max2 = -Infinity;

  for (const group of batchGroups.values()) {
    const ref = WorldArrays_Add(group.texture);
    if (ref === null) {
      rest.push(group);
      continue;
    }
    kept.push({ group, ref });
    for (const sd of group.surfaceData) {
      R_SurfaceCenter(sd.surf, _regionCenter);
      if (_regionCenter[0] < min0) min0 = _regionCenter[0];
      if (_regionCenter[1] < min1) min1 = _regionCenter[1];
      if (_regionCenter[2] < min2) min2 = _regionCenter[2];
      if (_regionCenter[0] > max0) max0 = _regionCenter[0];
      if (_regionCenter[1] > max1) max1 = _regionCenter[1];
      if (_regionCenter[2] > max2) max2 = _regionCenter[2];
    }
  }

  const longest = Math.max(max0 - min0, max1 - min1, max2 - min2);
  const edge = Math.max(
    WORLD_REGION_MIN_EDGE,
    longest / WORLD_REGIONS_PER_SIDE,
  );

  const merged: WorldMergedBatch[] = [];
  // key (array, lightmap array, lit, underwater, fence) -> region -> batch
  const byKey = new Map<number, Map<number, WorldMergedBatch>>();
  for (const { group, ref } of kept) {
    const t = group.texture;
    const diffuse = R_TextureAnimationFrame(t, 0).gl_texture ?? t.gl_texture;
    const cutout = R_SurfaceAlphaTest(diffuse) !== 0;
    const lit = lightmapTextures[group.lmNum] != null;
    const lightmapArray = lit ?
      Math.floor(group.lmNum / WORLD_ARRAY_MAX_LAYERS) :
      0;
    // fewer than 65536 texture arrays
    const key = (lightmapArray * 65536 + ref.cls.id) * 8 + (lit ? 1 : 0) +
      (group.underwater ? 2 : 0) + (cutout ? 4 : 0);
    let regions = byKey.get(key);
    if (regions === undefined) {
      regions = new Map();
      byKey.set(key, regions);
    }
    for (const sd of group.surfaceData) {
      let cell = 0;
      if (!group.underwater) {
        R_SurfaceCenter(sd.surf, _regionCenter);
        // up to 255 cells a side
        const ix = Math.min(255, ((_regionCenter[0] - min0) / edge) | 0);
        const iy = Math.min(255, ((_regionCenter[1] - min1) / edge) | 0);
        const iz = Math.min(255, ((_regionCenter[2] - min2) / edge) | 0);
        cell = ix + 256 * (iy + 256 * iz);
      }
      let m = regions.get(cell);
      if (m === undefined) {
        m = {
          ref,
          lit,
          lightmapArray,
          underwater: group.underwater,
          cutout,
          cell,
          totalVerts: 0,
          totalGeoms: 0,
          items: [],
        };
        regions.set(cell, m);
        merged.push(m);
      }
      m.totalVerts += (sd.surf.polys!.numverts - 2) * 3;
      m.totalGeoms++;
      m.items.push({ sd, ref, t });
    }
  }
  // Order each batch's surfaces by leaf, so the ones the PVS shows sit side by
  // side in its vertex buffer and WorldBatchedMesh draws them as one
  for (const m of merged) m.items.sort((a, b) => a.sd.order - b.sd.order);
  for (const group of rest) {
    group.surfaceData.sort((a, b) => a.order - b.order);
  }
  return { merged, rest };
}

const _regionCenter = new Float32Array(3);

/** The mean of a surface's polygon vertices, into out. */
function R_SurfaceCenter(surf: msurface_t, out: Float32Array): void {
  const p = surf.polys!; // R_CollectWorldBatchGroups kept surfaces with polys
  const verts = p.verts as Float32Array;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < p.numverts; i++) {
    x += verts[i * VERTEXSIZE];
    y += verts[i * VERTEXSIZE + 1];
    z += verts[i * VERTEXSIZE + 2];
  }
  out[0] = x / p.numverts;
  out[1] = y / p.numverts;
  out[2] = z / p.numverts;
}

/**
 * First pass of R_BuildWorldMeshes: group the world's drawn surfaces by
 * (texture, lightmap). SURF_UNDERWATER surfaces get their own groups, because
 * gl_rsurf.c draws them with DrawGLWaterPoly and here their batch takes the
 * warping material.
 */
export function R_CollectWorldBatchGroups(
  worldmodel: model_t,
  surfaceToLeaves: Map<msurface_t, mleaf_t[]>,
): Map<number, WorldBatchGroup> {
  // Each surface stores its geometry and ALL leaves that contain it
  // Structure: batchGroups: Map<texKey, { texture, lmNum, totalVerts, totalGeoms, surfaceData: Array<{geom, leaves}> }>
  const batchGroups = new Map<number, WorldBatchGroup>();

  R_NumberLeaves(worldmodel);

  const surfStart = worldmodel.firstmodelsurface || 0;
  const surfEnd = surfStart +
    (worldmodel.nummodelsurfaces || worldmodel.numsurfaces);

  for (let k = surfStart; k < surfEnd; k++) {
    const surf = worldmodel.surfaces![k]; // a loaded map has surfaces
    if (!surf) continue;
    if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) continue;
    if (!surf.polys) continue;
    if (!surf.texinfo || !surf.texinfo.texture) continue;

    const t: BatchTexture = surf.texinfo.texture;
    if (!t.gl_texture) continue;

    // Get all leaves that contain this surface
    const leaves = surfaceToLeaves.get(surf);
    if (!leaves || leaves.length === 0) continue;

    // DrawGLPoly draws nothing for fewer than 3 vertices
    if (surf.polys.numverts < 3) continue;

    // gl_rsurf.c R_RenderBrushPoly: SURF_UNDERWATER surfaces take
    // DrawGLWaterPoly (the same static geometry as DrawGLPoly), and their
    // batch gets the warping material. R_BuildWorldMeshes writes the
    // vertices into the batch (R_WorldSurfaceGeometry), so no per-surface
    // BufferGeometry is built here.
    const underwater = (surf.flags & SURF_UNDERWATER) !== 0;

    // by name: mirrortexturenum is only set after the world meshes are built
    const isMirrorTexture = R_IsMirrorTexture(t);

    const lmNum = surf.lightmaptexturenum;
    // numeric key (texture id, lightmap block < 2^20, underwater bit): no
    // string built per surface
    const texKey = R_BatchTextureId(t) * 2097152 +
      lmNum * 2 +
      (underwater ? 1 : 0);

    let group = batchGroups.get(texKey);
    if (group === undefined) {
      group = {
        texture: t,
        lmNum: lmNum,
        underwater: underwater,
        totalVerts: 0,
        totalGeoms: 0,
        surfaceData: [],
      };
      batchGroups.set(texKey, group);
    }

    const vertCount = (surf.polys.numverts - 2) * 3;

    group.totalVerts += vertCount;
    group.totalGeoms++;
    group.surfaceData.push({
      leaves: leaves,
      surf: surf,
      order: R_SurfaceOrder(leaves, k),
      mirrorGeom: isMirrorTexture ?
        DrawGLPoly(surf.polys, R_SurfacePlaneNormal(surf, _surfNormal)) :
        null,
    });
  }

  _leafNumbers.clear();
  return batchGroups;
}

// R_SurfacePlaneNormal scratch (read before the next call)
const _surfNormal = new Float32Array(3);

/**
 * The flat-shading normal DrawGLPoly takes for surf: its plane's normal,
 * flipped into out for SURF_PLANEBACK (the surface faces away from the
 * plane), or null without a plane.
 */
function R_SurfacePlaneNormal(
  surf: msurface_t,
  out: Float32Array,
): Vec3Read | null {
  if (!surf.plane) return null;
  const pn = surf.plane.normal;
  if ((surf.flags & SURF_PLANEBACK) === 0) return pn;
  out[0] = -pn[0];
  out[1] = -pn[1];
  out[2] = -pn[2];
  return out;
}

// Scratch BufferGeometry per triangle count for R_WorldSurfaceGeometry; kept
// across map loads (world polygons have few distinct vertex counts)
const _worldScratchGeoms = new Map<number, THREE.BufferGeometry>();
// the same with texLayer and lmPage attributes (merged batches)
const _worldLayerScratchGeoms = new Map<number, THREE.BufferGeometry>();

/**
 * Fills and returns a scratch geometry holding DrawGLPoly's vertices for a
 * collected world surface. Building a BufferGeometry and four BufferAttributes
 * per surface (each with an id property and a UUID) cost more than the rest of
 * the world mesh build; BatchedMesh.addGeometry copies the arrays, so one
 * geometry per triangle count serves every surface.
 */
export function R_WorldSurfaceGeometry(
  surfData: { surf: msurface_t },
  texLayer: number | null = null,
  lmPage = 0,
): THREE.BufferGeometry {
  const surf = surfData.surf;
  const p = surf.polys!; // R_CollectWorldBatchGroups kept surfaces with polys
  const numTriangles = p.numverts - 2;
  // a merged batch's vertices also carry the texture layer and lightmap block
  const scratch = texLayer !== null ?
    _worldLayerScratchGeoms :
    _worldScratchGeoms;
  let geometry = scratch.get(numTriangles);
  if (geometry === undefined) {
    const n = numTriangles * 3;
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(n * 3), 3),
    );
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(n * 3), 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(n * 2), 2),
    );
    geometry.setAttribute(
      "uv1",
      new THREE.BufferAttribute(new Float32Array(n * 2), 2),
    );
    geometry.setAttribute(
      "lmStyles",
      R_LightStylesAttribute(new Uint8Array(n * 4)),
    );
    if (texLayer !== null) {
      geometry.setAttribute(
        "texLayer",
        new THREE.BufferAttribute(new Float32Array(n), 1),
      );
      geometry.setAttribute(
        "lmPage",
        new THREE.BufferAttribute(new Float32Array(n), 1),
      );
    }
    scratch.set(numTriangles, geometry);
  }
  if (texLayer !== null) {
    geometry.attributes.texLayer.array.fill(texLayer);
    geometry.attributes.lmPage.array.fill(lmPage < 0 ? 0 : lmPage);
  }

  const n = R_SurfacePlaneNormal(surf, _surfNormal);
  const attrs = geometry.attributes;
  R_FillLightStyles(surf, attrs.lmStyles.array, 0, numTriangles * 3);
  R_FillPolyArrays(
    p,
    n !== null ? n[0] : 0,
    n !== null ? n[1] : 0,
    n !== null ? n[2] : 1,
    attrs.position.array,
    attrs.normal.array,
    attrs.uv.array,
    attrs.uv1.array,
  );
  return geometry;
}

/**
 * Names a world batch and sets how Three.js culls and sorts it.
 *
 * Every batch skips the per-instance work BatchedMesh does by default: sorting
 * instances by depth and testing each one against the frustum. Both run on
 * every frame for every batch while either is on, and re-upload the batch's
 * indirect texture. The world is static and the PVS (setVisibleAt) already picks
 * the surfaces, so with both off BatchedMesh does that work only when visibility
 * changes. In E1M1 this halved the frame time of a busy view (GPU included).
 * A batch with no instance in the PVS is hidden whole by
 * R_SetWorldBatchVisibility. What is left shown draws as one call per run of
 * neighbouring instances (R_MergeBatchDraws), not one per instance: on WebGPU
 * every instance was a draw.
 * C culls BSP nodes, not single surfaces, against the frustum (R_CullBox in
 * R_RecursiveWorldNode); the whole-batch bounding-sphere test stays on.
 *
 * An underwater group also turns that off: the warp moves vertices up to 8
 * units past the static bounds Three.js culls with, so culling could drop a
 * surface still on screen.
 */
export function R_InitWorldBatch(
  batchedMesh: THREE.BatchedMesh,
  group: WorldBatchGroup,
): void {
  const texName = group.texture.name || "";
  R_NameWorldBatch(
    batchedMesh,
    `world_${texName}_lm${group.lmNum}`,
    group.underwater,
  );
}

/** R_InitWorldBatch for a batch named name. */
function R_NameWorldBatch(
  batchedMesh: THREE.BatchedMesh,
  name: string,
  underwater: boolean,
): void {
  R_SetStatic(batchedMesh);
  batchedMesh.name = name + (underwater ? "_underwater" : "");

  batchedMesh.sortObjects = false;
  batchedMesh.perObjectFrustumCulled = false;
  R_MergeBatchDraws(batchedMesh);
  if (underwater) batchedMesh.frustumCulled = false;
}

export function R_CreateWorldMaterial(
  diffuse: QuakeTexture | null,
  lmTex: THREE.Texture | null | undefined,
  underwater: boolean,
): WorldNodeMaterial {
  if (lmTex) {
    return createQuakeLightmapMaterial(diffuse, lmTex, underwater);
  }

  const material = GL_CreateWorldMaterial({
    diffuseMap: diffuse,
    underwater: underwater === true,
    alphaTest: R_SurfaceAlphaTest(diffuse),
  });

  return GL_RegisterCullMaterial(material);
}

export function R_UpdateWorldTextureAnimations(): void {
  R_ReadFrameClock();
  WorldArrays_Animate(R_WorldArrayFrame);
  for (let i = 0; i < worldAnimatedMeshes.length; i++) {
    const animated = worldAnimatedMeshes[i];
    R_UpdateAnimatedMaterialFrame(
      animated.mesh.material,
      animated.baseTexture,
      0,
    );
  }
}

/** R_UpdateWorldVisibility's pass over this map's batches. */
export function R_UpdateWorldBatchVisibility(visframecount: number): void {
  R_SetWorldBatchVisibility(
    instanceVisInfo,
    worldBatchedMeshes,
    _worldBatchVisibleCount,
    visframecount,
  );
}

/**
 * The body of R_UpdateWorldVisibility, which has no C counterpart: GLQuake walks
 * the BSP and draws only the surfaces it reaches, so it has nothing to hide.
 *
 * Sets each world instance visible when any of its leaves has visframe ===
 * visframecount, then hides every batch with no visible instance. Three.js
 * still binds the program, uniforms and textures for a visible BatchedMesh
 * whose instances are all hidden; on big maps most batches are empty, and
 * that cost several milliseconds a frame. counts holds one slot per batch.
 */
export function R_SetWorldBatchVisibility(
  visInfo: WorldInstanceVis[],
  batches: THREE.BatchedMesh[],
  counts: Uint32Array,
  visframecount: number,
): void {
  counts.fill(0);

  for (let i = 0; i < visInfo.length; i++) {
    const info = visInfo[i];
    const leaves = info.leaves;

    // Surface is visible if ANY of its leaves is visible
    let visible = false;
    for (let j = 0; j < leaves.length; j++) {
      if (leaves[j].visframe === visframecount) {
        visible = true;
        break;
      }
    }

    info.batch.setVisibleAt(info.instanceId, visible);
    if (visible) counts[info.batchIndex]++;
  }

  for (let i = 0; i < batches.length; i++) {
    batches[i].visible = counts[i] > 0;
  }
}

/**
 * GL_BuildLightmaps: disposes the world and water batches, the world group's
 * other meshes and the mirrors.
 */
export function R_DisposeWorldBatches(): void {
  // Dispose old BatchedMesh objects. A water batch's material is shared (the
  // water material caches dispose it: R_DisposeWaterMaterials).
  for (const batchedMesh of worldBatchedMeshes) {
    const isWater = R_IsWaterBatch(batchedMesh);
    if (batchedMesh.parent) batchedMesh.parent.remove(batchedMesh);
    batchedMesh.dispose();
    if (batchedMesh.material && !isWater) batchedMesh.material.dispose();
  }

  R_ClearWaterBatches();
  worldBatchedMeshes.length = 0;
  worldAnimatedMeshes.length = 0;
  WorldArrays_Reset();

  // Dispose any other children in worldGroup (water/sky meshes added dynamically)
  if (worldGroup) {
    while (worldGroup.children.length > 0) {
      // the world batches and the water and sky meshes
      const child = worldGroup.children[0] as THREE.Mesh<
        THREE.BufferGeometry,
        THREE.Material
      >;
      worldGroup.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    }
  }

  // Clear PVS instance visibility info
  instanceVisInfo.length = 0;
  R_ClearMirrors();
}
