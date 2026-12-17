// Origin: WinQuake/gl_rsurf.c; Ironwail Quake/gl_shaders.h; QuakeSpasm Quake/r_world.c
// The world's BatchedMeshes: rBuildWorldMeshes builds them from the world
// model's surfaces, rUpdateWorldTextureAnimations and
// rUpdateWorldBatchVisibility update them each frame and rDisposeWorldBatches
// disposes them. Split out of world_surfaces.ts.
//
// No C counterpart as a whole: GLQuake (WinQuake/gl_rsurf.c) draws a surface
// at a time. The underwater and mirror choices are its rRenderBrushPoly's and
// DrawTextureChains'. Fence textures: Ironwail Quake/gl_shaders.h
// (WORLDSHADER_ALPHATEST), QuakeSpasm Quake/r_world.c (SURF_DRAWFENCE).

import * as THREE from "three";
import { glRegisterCullMaterial, type QuakeTexture } from "./definitions.ts";
import {
  WORLD_ARRAY_MAX_LAYERS,
  worldarraysAdd,
  worldarraysAnimate,
  worldarraysBuild,
  worldarraysReset,
  type WorldTextureRef,
} from "./world_arrays.ts";
import {
  rClearBatchUpdateRanges,
  rDropBatchBounds,
  rShareBatchTextures,
} from "./batched_mesh.ts";
import { rMergeBatchDraws } from "./world_batch.ts";
import {
  glCreateWorldArrayMaterial,
  glCreateWorldMaterial,
  type LightmapTextures,
  type WorldNodeMaterial,
} from "./materials.ts";
import {
  rReadFrameClock,
  rSetAnimatedMaterialDiffuse,
} from "./surface_anim.ts";
import {
  instanceVisInfo,
  rEnsureWorldGroup,
  rSetStatic,
  worldBatchedMeshes,
  worldGroup,
  type WorldInstanceVis,
} from "./surface_state.ts";
import {
  lightmapGpuUsed,
  lightmapTextures,
  rArrayLightmap,
  rBlockLightmap,
  rLightStylesAttribute,
} from "./lightmap.ts";
import { rClearMirrors, worldMirrors } from "./mirror_chain.ts";
import {
  rBuildWaterBatches,
  rClearWaterBatches,
  rIsWaterBatch,
} from "./water.ts";
import { rTexture } from "./texture_handles.ts";
import { rBuildWorldSky } from "./sky_chain.ts";
import { rBuildBrushModelMeshes } from "./brush_meshes.ts";
import { threeTables } from "./scene_tables.ts";
import {
  WORLD_MATERIAL_CYCLE,
  WORLD_MATERIAL_MIRROR,
  WORLD_SURF_SKY,
  WORLD_SURF_UNDERWATER,
  WORLD_SURF_WATER,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";

/**
 * Fence ('{') textures: Ironwail's world shader (WORLDSHADER_ALPHATEST)
 * discards a texel whose alpha is below 0.666 (QuakeSpasm: glAlphaFunc
 * GL_GREATER 0.666 with GL_ALPHA_TEST on for SURF_DRAWFENCE). They stay in the
 * opaque pass with depth writes, as Ironwail's BP_ALPHATEST does.
 */
export const FENCE_ALPHATEST = 0.666;

/**
 * The alphaTest for a world or brush material drawn with diffuse:
 * model_upload.ts glLoadTexture sets _cutout on a fence texture that has
 * transparent texels.
 */
export function rSurfaceAlphaTest(diffuse: QuakeTexture | null): number {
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
    rBlockLightmap(block) :
    lightmapTex === null ?
    null :
    { mono: true, styles: [lightmapTex], dlight: null };
  const material = glCreateWorldMaterial({
    diffuseMap,
    lightmap,
    fullbrightMap: diffuseMap != null && diffuseMap._fullbright != null ?
      diffuseMap._fullbright :
      null,
    underwater,
    alphaTest: rSurfaceAlphaTest(diffuseMap),
  });
  return glRegisterCullMaterial(material);
}

/** One surface of a world batch group (rCollectWorldBatchGroups). */
export interface WorldSurfaceData {
  /** The surface's index in the world model. */
  surface: number;
  /**
   * Where the surface sorts in a batch: its first leaf, then its index in the
   * model (WorldDesc.order). Surfaces of one leaf, which the PVS shows
   * together, sit together.
   */
  order: number;
  mirrorGeom: THREE.BufferGeometry | null | undefined;
}

/** The world surfaces sharing a texture, lightmap block and underwater flag. */
interface WorldBatchGroup {
  /** its WorldDesc material: its row in the view's material table */
  material: number;
  lmNum: number;
  underwater: boolean;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WorldSurfaceData[];
}

// Visible instances per world batch (indexed like worldBatchedMeshes),
// sized per map by rBuildWorldMeshes and refilled by rDrawWorld
let _worldBatchVisibleCount = new Uint32Array(0);

// Animated materials within the cached world batches.
const worldAnimatedMeshes: {
  mesh: THREE.BatchedMesh;
  /** the WorldDesc material, and its base handle for a frame with no texture */
  material: number;
  baseHandle: number;
}[] = [];

// rBuildWorldMeshes
//
// Surfaces whose textures fit a texture array (world_arrays.ts) go into one
// BatchedMesh per (texture size, lit, underwater, fence, map region), each
// surface an instance with its texture layer and lightmap page in vertex
// attributes; the rest keep one BatchedMesh per (texture, lightmap) combo.
// Visibility is toggled via setVisibleAt(). A batch's surfaces are in leaf
// order (WorldSurfaceData.order), so the ones the PVS shows sit side by side
// and rMergeBatchDraws (world_batch.ts) draws each run as one call.

/** The world batches of `desc`'s surfaces (loadWorld). */
export function rBuildWorldMeshes(desc: WorldDesc): void {
  const root = rEnsureWorldGroup();

  // Clear previous batch data
  instanceVisInfo.length = 0;
  rClearMirrors();
  worldBatchedMeshes.length = 0;
  worldAnimatedMeshes.length = 0;

  // First pass: collect geometry data per (texture, lightmap)
  const batchGroups = rCollectWorldBatchGroups(desc);

  // Identity matrix for all geometries (already in world space)
  const identityMatrix = new THREE.Matrix4();

  // Second pass: the surfaces whose textures fit texture arrays go to merged
  // batches (a few dozen for a map), the rest to a batch a (texture, lightmap
  // block) as before
  rReadFrameClock();
  const merge = rMergeWorldBatchGroups(batchGroups, desc);
  worldarraysBuild();
  worldarraysAnimate(rWorldArrayFrame);
  // merged batches of one key (all but the map region) draw with one material
  const materials = new Map<number, WorldNodeMaterial>();
  for (const m of merge.merged) {
    let material = materials.get(m.key);
    if (material === undefined) {
      material = glRegisterCullMaterial(glCreateWorldArrayMaterial({
        diffuseArray: m.ref.cls.diffuseArray!,
        fullbrightArray: m.ref.cls.fullbrightArray,
        layerMap: m.ref.cls.layerMap,
        lightmapArray: m.lit ? rArrayLightmap(m.lightmapArray) : null,
        underwater: m.underwater,
        alphaTest: m.cutout ? FENCE_ALPHATEST : 0,
      }));
      materials.set(m.key, material);
    }
    const batchedMesh = new THREE.BatchedMesh(
      m.totalGeoms,
      m.totalVerts,
      rFanIndexCount(m),
      material,
    );
    rNameWorldBatch(
      batchedMesh,
      "world_" + m.ref.cls.w + "x" + m.ref.cls.h + "_c" + m.ref.cls.id +
        (m.lit ? "_lit" : "_unlit") + (m.cutout ? "_fence" : "") +
        "_r" + m.cell + (m.lightmapArray > 0 ? "_lm" + m.lightmapArray : ""),
      m.underwater,
    );
    for (const item of m.items) {
      const geoId = batchedMesh.addGeometry(
        rWorldSurfaceGeometry(
          desc,
          item.sd.surface,
          item.ref.code,
          desc.lmPage[item.sd.surface] % WORLD_ARRAY_MAX_LAYERS,
        ),
      );
      const instanceId = batchedMesh.addInstance(geoId);
      batchedMesh.setMatrixAt(instanceId, identityMatrix);
      rAddWorldInstance(batchedMesh, instanceId, item.sd, item.texture);
    }
    rClearBatchUpdateRanges(batchedMesh);
    rDropBatchBounds(batchedMesh);
    root.add(batchedMesh);
    worldBatchedMeshes.push(batchedMesh);
  }

  for (const group of merge.rest) {
    const texture = desc.materialTexture[group.material];
    // the frame loadWorld wrote at the load's clock (rLoadWorld)
    const diffuse = rTexture(threeTables.materials.texture[group.material]) ??
      rTexture(texture);
    const lmTex = lightmapTextures[group.lmNum];
    if (lmTex != null) lightmapGpuUsed[group.lmNum] = 1;
    const material = rCreateWorldMaterial(diffuse, lmTex, group.underwater);

    // Create BatchedMesh with capacity for all geometries in this group
    const batchedMesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      rFanIndexCount(group),
      material,
    );

    // Name for debugging (texture name + lightmap number); underwater
    // batches skip frustum culling
    rInitWorldBatch(
      batchedMesh,
      desc.materialName[group.material],
      group,
    );

    // Add each surface's geometry to the batch
    for (const surfData of group.surfaceData) {
      // Add geometry, then create an instance of it. addGeometry copies the
      // vertices, so a scratch geometry carries them.
      const geoId = batchedMesh.addGeometry(
        rWorldSurfaceGeometry(desc, surfData.surface),
      );
      const instanceId = batchedMesh.addInstance(geoId);
      batchedMesh.setMatrixAt(instanceId, identityMatrix);
      rAddWorldInstance(batchedMesh, instanceId, surfData, texture);
    }
    rClearBatchUpdateRanges(batchedMesh);
    rDropBatchBounds(batchedMesh);

    root.add(batchedMesh);
    worldBatchedMeshes.push(batchedMesh);
    if (
      (desc.materialFlags[group.material] & WORLD_MATERIAL_CYCLE) !== 0
    ) {
      worldAnimatedMeshes.push({
        mesh: batchedMesh,
        material: group.material,
        baseHandle: texture,
      });
    }
  }

  // every world instance has the identity matrix, and none is sorted
  rShareBatchTextures(worldBatchedMeshes);

  // The liquids (a group of their own: see waterGroup)
  rBuildWaterBatches(desc);

  // The sky's geometries (drawn by rDrawSkySurfaces, not batched)
  rBuildWorldSky(desc);

  // The brush models' geometry, shared by their entities
  rBuildBrushModelMeshes(desc);

  // Batches stay visible until rDrawWorld first runs for this map
  _worldBatchVisibleCount = new Uint32Array(worldBatchedMeshes.length);
}

/** Registers a world instance for the PVS pass and, on a mirror, gl_rmirror. */
function rAddWorldInstance(
  batchedMesh: THREE.BatchedMesh,
  instanceId: number,
  surfData: WorldSurfaceData,
  texture: number,
): void {
  // surfaceVisible[surface] shows it (frontend/world_vis.ts)
  instanceVisInfo.push({
    batch: batchedMesh,
    batchIndex: worldBatchedMeshes.length,
    instanceId: instanceId,
    surface: surfData.surface,
  });

  if (surfData.mirrorGeom != null) {
    worldMirrors.set(surfData.surface, {
      geom: surfData.mirrorGeom,
      texture: rTexture(texture),
      batch: batchedMesh,
      instanceId: instanceId,
    });
  }
}

/** The current frame of world material m (the view's material table). */
function rWorldArrayFrame(m: number): QuakeTexture | null {
  return rTexture(threeTables.materials.texture[m]);
}

/** A merged world batch: surfaces of many textures, and so of many groups. */
interface WorldMergedBatch {
  /** (texture array, lightmap array, lit, underwater, fence): its material */
  key: number;
  ref: WorldTextureRef;
  lit: boolean;
  /** the lightmap array its blocks are in (rLightmapArray), 0 when unlit */
  lightmapArray: number;
  underwater: boolean;
  cutout: boolean;
  /** the map region (rMergeWorldBatchGroups), 0 for an underwater batch */
  cell: number;
  totalVerts: number;
  totalGeoms: number;
  items: { sd: WorldSurfaceData; ref: WorldTextureRef; texture: number }[];
}

/**
 * The edge of a map region (rMergeWorldBatchGroups), in map units. A merged
 * batch spans one region, so Three.js's whole-batch frustum test still drops
 * the ones off screen: a batch spanning the map is never culled, and the
 * prototype then drew every surface
 * the PVS shows, +7 to +19% triangles and +20-30% WebGPU draws. The edge is the
 * larger of the least and a fraction of the map's longest side.
 */
export const WORLD_REGION_MIN_EDGE = 512;
const WORLD_REGIONS_PER_SIDE = 6;

/**
 * Second pass of rBuildWorldMeshes: merges the groups of
 * rCollectWorldBatchGroups whose textures fit texture arrays by (array,
 * lit, lightmap array, underwater, fence, map region) and returns the groups
 * that don't. It leaves every batch's surfaces in WorldSurfaceData.order.
 * The region is a cell of a grid over the surfaces' centres, taken in surface
 * order, so the batches and their instances come out in the same order every
 * time. An underwater batch is not split: it skips the frustum test anyway
 * (rInitWorldBatch).
 */
export function rMergeWorldBatchGroups(
  batchGroups: Map<number, WorldBatchGroup>,
  desc: WorldDesc,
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
    const ref = worldarraysAdd(
      group.material,
      desc.materialCycle[group.material],
      (desc.materialFlags[group.material] & WORLD_MATERIAL_CYCLE) !== 0,
    );
    if (ref === null) {
      rest.push(group);
      continue;
    }
    kept.push({ group, ref });
    for (const sd of group.surfaceData) {
      rSurfaceCenter(desc, sd.surface, _regionCenter);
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
    const texture = desc.materialTexture[group.material];
    const diffuse = rTexture(threeTables.materials.texture[group.material]) ??
      rTexture(texture);
    const cutout = rSurfaceAlphaTest(diffuse) !== 0;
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
        rSurfaceCenter(desc, sd.surface, _regionCenter);
        // up to 255 cells a side
        const ix = Math.min(255, ((_regionCenter[0] - min0) / edge) | 0);
        const iy = Math.min(255, ((_regionCenter[1] - min1) / edge) | 0);
        const iz = Math.min(255, ((_regionCenter[2] - min2) / edge) | 0);
        cell = ix + 256 * (iy + 256 * iz);
      }
      let m = regions.get(cell);
      if (m === undefined) {
        m = {
          key,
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
      m.totalVerts += rFanVertexCount(desc.vertexCount[sd.surface]);
      m.totalGeoms++;
      m.items.push({ sd, ref, texture });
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

/**
 * The mean of surface `surface`'s polygon vertices, into out, from `desc`'s
 * triangle fan (rFillPolyArrays: triangle i is vertices 0, i + 2, i + 1). The
 * polygon's vertices are summed in their own order, as from the polygon, so
 * the regions come out the same.
 */
function rSurfaceCenter(
  desc: WorldDesc,
  surface: number,
  out: Float32Array,
): void {
  const pos = desc.position;
  const first = desc.firstVertex[surface];
  const numTriangles = desc.vertexCount[surface] / 3; // > 0: collected
  const numverts = numTriangles + 2;
  // vertex 0, then vertex 1 (the first triangle's third)
  let a = first * 3;
  const b = (first + 2) * 3;
  let x = pos[a] + pos[b];
  let y = pos[a + 1] + pos[b + 1];
  let z = pos[a + 2] + pos[b + 2];
  // vertex i + 2: triangle i's second
  for (let i = 0; i < numTriangles; i++) {
    a = (first + i * 3 + 1) * 3;
    x += pos[a];
    y += pos[a + 1];
    z += pos[a + 2];
  }
  out[0] = x / numverts;
  out[1] = y / numverts;
  out[2] = z / numverts;
}

/**
 * A mirror surface's own geometry (mirror_chain.ts), from `desc`: drawGLPoly's
 * layout, one buffer for its four attributes.
 */
function rWorldMirrorGeometry(
  desc: WorldDesc,
  surface: number,
): THREE.BufferGeometry {
  const first = desc.firstVertex[surface];
  const n = desc.vertexCount[surface]; // > 0: collected
  const slab = new ArrayBuffer(n * 10 * 4);
  const positions = new Float32Array(slab, 0, n * 3);
  const normals = new Float32Array(slab, n * 12, n * 3);
  const uvs = new Float32Array(slab, n * 24, n * 2);
  const lmUvs = new Float32Array(slab, n * 32, n * 2);
  positions.set(desc.position.subarray(first * 3, (first + n) * 3));
  normals.set(desc.normal.subarray(first * 3, (first + n) * 3));
  uvs.set(desc.uv.subarray(first * 2, (first + n) * 2));
  lmUvs.set(desc.lmUv.subarray(first * 2, (first + n) * 2));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUvs, 2));
  return geometry;
}

/**
 * First pass of rBuildWorldMeshes: group the world's drawn surfaces by
 * (texture, lightmap). SURF_UNDERWATER surfaces get their own groups, because
 * gl_rsurf.c draws them with DrawGLWaterPoly and here their batch takes the
 * warping material.
 */
export function rCollectWorldBatchGroups(
  desc: WorldDesc,
): Map<number, WorldBatchGroup> {
  // Each surface stores its geometry and ALL leaves that contain it
  // Structure: batchGroups: Map<texKey, { texture, lmNum, totalVerts, totalGeoms, surfaceData: Array<{geom, leaves}> }>
  const batchGroups = new Map<number, WorldBatchGroup>();

  const surfStart = desc.modelFirstSurface[0];
  const surfEnd = surfStart + (desc.modelSurfaceCount[0] || desc.numSurfaces);

  for (let k = surfStart; k < surfEnd; k++) {
    // the sky's and the liquids' passes draw them
    if ((desc.flags[k] & (WORLD_SURF_SKY | WORLD_SURF_WATER)) !== 0) continue;
    // the front-end gives no vertices to one without a texture or a polygon
    // of 3 vertices (worldDescBuild)
    const vertCount = desc.vertexCount[k];
    if (vertCount === 0) continue;
    // in no leaf: the PVS never shows it
    if (desc.order[k] < 0) continue;
    const m = desc.material[k]; // it has vertices, so a texture
    if (rTexture(desc.materialTexture[m]) === null) continue;

    // gl_rsurf.c R_RenderBrushPoly: SURF_UNDERWATER surfaces take
    // drawGLWaterPoly (the same static geometry as drawGLPoly), and their
    // batch gets the warping material. rBuildWorldMeshes writes the
    // vertices into the batch (rWorldSurfaceGeometry), so no per-surface
    // BufferGeometry is built here.
    const underwater = (desc.flags[k] & WORLD_SURF_UNDERWATER) !== 0;

    // by name: mirrortexturenum is only set after the world meshes are built
    const isMirrorTexture =
      (desc.materialFlags[m] & WORLD_MATERIAL_MIRROR) !== 0;

    const lmNum = desc.lmPage[k];
    // numeric key (material, lightmap block < 2^20, underwater bit): no
    // string built per surface
    const texKey = m * 2097152 +
      lmNum * 2 +
      (underwater ? 1 : 0);

    let group = batchGroups.get(texKey);
    if (group === undefined) {
      group = {
        material: m,
        lmNum: lmNum,
        underwater: underwater,
        totalVerts: 0,
        totalGeoms: 0,
        surfaceData: [],
      };
      batchGroups.set(texKey, group);
    }

    group.totalVerts += rFanVertexCount(vertCount);
    group.totalGeoms++;
    group.surfaceData.push({
      surface: k,
      order: desc.order[k],
      mirrorGeom: isMirrorTexture ? rWorldMirrorGeometry(desc, k) : null,
    });
  }

  return batchGroups;
}

// A polygon's vertices in the descriptor are rFillPolyArrays' triangle list:
// triangle i is vertices 0, i + 2, i + 1. A world batch holds each vertex once
// and draws the same triangles through an index.

/** The distinct vertices of a polygon whose triangle list has `count`. */
function rFanVertexCount(count: number): number {
  return count / 3 + 2;
}

/** The indices of `totalGeoms` polygons of `totalVerts` distinct vertices. */
function rFanIndexCount(
  { totalVerts, totalGeoms }: { totalVerts: number; totalGeoms: number },
): number {
  return (totalVerts - 2 * totalGeoms) * 3;
}

/** The list vertex that is polygon vertex `j`. */
function rFanVertex(j: number): number {
  return j === 0 ? 0 : j === 1 ? 2 : 3 * j - 5;
}

/**
 * Copies the distinct vertices of the polygon at list vertex `first` of `data`,
 * `size` values each, into `out`, in the polygon's order.
 */
function rCopyFanVertices(
  data: Float32Array | Uint8Array,
  first: number,
  size: number,
  out: Float32Array | Uint8Array,
): void {
  const n = out.length / size;
  for (let j = 0; j < n; j++) {
    const v = first + rFanVertex(j);
    for (let c = 0; c < size; c++) out[j * size + c] = data[v * size + c];
  }
}

/**
 * rCopyFanVertices for lightmap coordinates, packed as unorm16. A lit surface's
 * are inside its lightmap block, so in 0 to 1, and a step is 1/257 of a luxel
 * of a BLOCK_WIDTH block; an unlit batch reads none.
 */
function rPackLightmapCoords(
  data: Float32Array,
  first: number,
  out: Uint16Array,
): void {
  for (let j = 0; j < out.length / 2; j++) {
    const v = (first + rFanVertex(j)) * 2;
    out[j * 2] = Math.min(1, Math.max(0, data[v])) * 65535 + 0.5;
    out[j * 2 + 1] = Math.min(1, Math.max(0, data[v + 1])) * 65535 + 0.5;
  }
}

// Scratch BufferGeometry per triangle count for rWorldSurfaceGeometry; kept
// across map loads (world polygons have few distinct vertex counts)
const _worldScratchGeoms = new Map<number, THREE.BufferGeometry>();
// the same with a layerPage attribute (merged batches)
const _worldLayerScratchGeoms = new Map<number, THREE.BufferGeometry>();

/**
 * Fills and returns a scratch geometry holding the vertices of `desc`'s
 * surface `surface` (drawGLPoly's, written by the front-end). Building a BufferGeometry and four BufferAttributes
 * per surface (each with an id property and a UUID) cost more than the rest of
 * the world mesh build; BatchedMesh.addGeometry copies the arrays, so one
 * geometry per triangle count serves every surface.
 */
export function rWorldSurfaceGeometry(
  desc: WorldDesc,
  surface: number,
  texLayer: number | null = null,
  lmPage = 0,
): THREE.BufferGeometry {
  const first = desc.firstVertex[surface];
  const count = desc.vertexCount[surface]; // > 0: rCollectWorldBatchGroups
  const numTriangles = count / 3;
  // a merged batch's vertices also carry the texture layer and lightmap block
  const scratch = texLayer !== null ?
    _worldLayerScratchGeoms :
    _worldScratchGeoms;
  let geometry = scratch.get(numTriangles);
  if (geometry === undefined) {
    const n = rFanVertexCount(count);
    geometry = new THREE.BufferGeometry();
    const index = new Uint32Array(count);
    for (let i = 0; i < numTriangles; i++) {
      index[i * 3 + 1] = i + 2;
      index[i * 3 + 2] = i + 1;
    }
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(n * 3), 3),
    );
    // three.js's batch node reads a normal in every batched shader, and warns
    // without one; no world material draws from it, so it is 4 bytes of zeros
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Int8Array(n * 4), 4, true),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(n * 2), 2),
    );
    geometry.setAttribute(
      "uv1",
      new THREE.BufferAttribute(new Uint16Array(n * 2), 2, true),
    );
    geometry.setAttribute(
      "lmStyles",
      rLightStylesAttribute(new Uint8Array(n * 4)),
    );
    if (texLayer !== null) {
      // Int16 holds any layer, animation slot and block layer. Normalised,
      // because WebGPU widens other 16-bit integers to 32.
      geometry.setAttribute(
        "layerPage",
        new THREE.BufferAttribute(new Int16Array(n * 2), 2, true),
      );
    }
    scratch.set(numTriangles, geometry);
  }
  const attrs = geometry.attributes;
  if (texLayer !== null) {
    const layerPage = attrs.layerPage.array as Int16Array;
    for (let i = 0; i < layerPage.length; i += 2) {
      layerPage[i] = texLayer;
      layerPage[i + 1] = lmPage < 0 ? 0 : lmPage;
    }
  }

  rCopyFanVertices(
    desc.position,
    first,
    3,
    attrs.position.array as Float32Array,
  );
  rCopyFanVertices(desc.uv, first, 2, attrs.uv.array as Float32Array);
  rPackLightmapCoords(desc.lmUv, first, attrs.uv1.array as Uint16Array);
  rCopyFanVertices(
    desc.lmStyles,
    first,
    4,
    attrs.lmStyles.array as Uint8Array,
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
 * rSetWorldBatchVisibility. What is left shown draws as one call per run of
 * neighbouring instances (rMergeBatchDraws), not one per instance: on WebGPU
 * every instance was a draw.
 * C culls BSP nodes, not single surfaces, against the frustum (R_CullBox in
 * R_RecursiveWorldNode); the whole-batch bounding-sphere test stays on.
 *
 * An underwater group also turns that off: the warp moves vertices up to 8
 * units past the static bounds Three.js culls with, so culling could drop a
 * surface still on screen.
 */
export function rInitWorldBatch(
  batchedMesh: THREE.BatchedMesh,
  texName: string,
  group: Pick<WorldBatchGroup, "lmNum" | "underwater">,
): void {
  rNameWorldBatch(
    batchedMesh,
    `world_${texName}_lm${group.lmNum}`,
    group.underwater,
  );
}

/** rInitWorldBatch for a batch named name. */
function rNameWorldBatch(
  batchedMesh: THREE.BatchedMesh,
  name: string,
  underwater: boolean,
): void {
  rSetStatic(batchedMesh);
  batchedMesh.name = name + (underwater ? "_underwater" : "");

  batchedMesh.sortObjects = false;
  batchedMesh.perObjectFrustumCulled = false;
  rMergeBatchDraws(batchedMesh);
  if (underwater) batchedMesh.frustumCulled = false;
}

export function rCreateWorldMaterial(
  diffuse: QuakeTexture | null,
  lmTex: THREE.Texture | null | undefined,
  underwater: boolean,
): WorldNodeMaterial {
  if (lmTex) {
    return createQuakeLightmapMaterial(diffuse, lmTex, underwater);
  }

  const material = glCreateWorldMaterial({
    diffuseMap: diffuse,
    underwater: underwater === true,
    alphaTest: rSurfaceAlphaTest(diffuse),
  });

  return glRegisterCullMaterial(material);
}

export function rUpdateWorldTextureAnimations(): void {
  rReadFrameClock();
  worldarraysAnimate(rWorldArrayFrame);
  const frames = threeTables.materials.texture;
  for (let i = 0; i < worldAnimatedMeshes.length; i++) {
    const animated = worldAnimatedMeshes[i];
    rSetAnimatedMaterialDiffuse(
      animated.mesh.material,
      rTexture(frames[animated.material]) ?? rTexture(animated.baseHandle),
    );
  }
}

/** rDrawWorld's pass over this map's batches. */
export function rUpdateWorldBatchVisibility(surfaceVisible: Uint8Array): void {
  rSetWorldBatchVisibility(
    instanceVisInfo,
    worldBatchedMeshes,
    _worldBatchVisibleCount,
    surfaceVisible,
  );
}

/**
 * The body of R_UpdateWorldVisibility, which has no C counterpart: GLQuake walks
 * the BSP and draws only the surfaces it reaches, so it has nothing to hide.
 *
 * Sets each world instance visible when the front-end's surfaceVisible shows
 * its surface (a leaf of the PVS holds it), then hides every batch with no
 * visible instance. Three.js
 * still binds the program, uniforms and textures for a visible BatchedMesh
 * whose instances are all hidden; on big maps most batches are empty, and
 * that cost several milliseconds a frame. counts holds one slot per batch.
 */
export function rSetWorldBatchVisibility(
  visInfo: WorldInstanceVis[],
  batches: THREE.BatchedMesh[],
  counts: Uint32Array,
  surfaceVisible: Uint8Array,
): void {
  counts.fill(0);

  for (let i = 0; i < visInfo.length; i++) {
    const info = visInfo[i];
    const visible = surfaceVisible[info.surface] !== 0;

    info.batch.setVisibleAt(info.instanceId, visible);
    if (visible) counts[info.batchIndex]++;
  }

  for (let i = 0; i < batches.length; i++) {
    batches[i].visible = counts[i] > 0;
  }
}

/**
 * clearWorld: disposes the world and water batches, the world group's
 * other meshes and the mirrors.
 */
export function rDisposeWorldBatches(): void {
  // Dispose old BatchedMesh objects. World batches share materials and
  // textures (disposing one again does nothing). A water batch's material is
  // the water material caches' to dispose (rDisposeWaterMaterials).
  for (const batchedMesh of worldBatchedMeshes) {
    const isWater = rIsWaterBatch(batchedMesh);
    if (batchedMesh.parent) batchedMesh.parent.remove(batchedMesh);
    batchedMesh.dispose();
    if (batchedMesh.material && !isWater) batchedMesh.material.dispose();
  }

  rClearWaterBatches();
  worldBatchedMeshes.length = 0;
  worldAnimatedMeshes.length = 0;
  worldarraysReset();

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
  rClearMirrors();
}
