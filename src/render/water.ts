// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c; QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c; QuakeSpasm Quake/r_world.c; Ironwail Quake/r_brush.c; Ironwail Quake/gl_rmain.c
// The turbulent branches of R_RenderBrushPoly, R_DrawWaterSurfaces and
// R_DrawBrushModel, and EmitWaterPolys.
// Liquid alpha: QuakeSpasm Quake/gl_rmisc.c (GL_WaterAlphaForTextureType,
// R_SetWateralpha_f), Ironwail Quake/gl_rmisc.c R_ParseWorldspawn
// Lit water and brush liquids: QuakeSpasm Quake/r_world.c
// R_DrawTextureChains_Water, Ironwail Quake/r_brush.c R_DrawBrushModels_Water
//
// Split out of world_surfaces.ts: liquid materials, the world's water batches
// (rBuildWaterBatches, rUpdateWaterBatches, rClearWaterBatches) and brush
// entities' liquids (rBuildBrushLiquids, rUpdateBrushLiquids).

import * as THREE from "three";
import { type BrushLiquid, glRegisterCullMaterial } from "./definitions.ts";
import { rClearBatchUpdateRanges } from "./batched_mesh.ts";
import { rMergeBatchDraws } from "./world_batch.ts";
import { glCreateTurbMaterial, glSetTurbTime } from "./materials.ts";
import { ENTALPHA_DEFAULT, entAlphaDecode } from "../sim/limits.ts";
import { rState } from "./render_state.ts";
import { viewCopyRelease } from "./view_copy.ts";
import { isXRActive } from "../platform/vid_state.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import type { BrushModelGroup } from "./brush_meshes.ts";
import { threeTables } from "./scene_tables.ts";
import { rClock, rWaterWarpTime } from "./surface_anim.ts";
import {
  MAX_SANITY_LIGHTMAPS,
  WORLD_SURF_TILED,
  WORLD_SURF_WATER,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";
import {
  _skyMeshesInScene,
  _skyMeshesThisFrame,
  _skySurfaces,
  instanceVisInfo,
  rSetStatic,
  worldBatchedMeshes,
} from "./surface_state.ts";
import {
  lightmapGpuUsed,
  rBlockLightmap,
  rLightStylesAttribute,
} from "./lightmap.ts";
import { rTexture } from "./texture_handles.ts";

/** One surface of a world water batch group (rCollectWaterBatchGroups). */
interface WaterSurfaceData {
  /** The surface's index in the world model. */
  surface: number;
  /** as WorldSurfaceData.order */
  order: number;
}

/**
 * The world's liquid surfaces sharing a texture and, for a lit group, a
 * lightmap block (lmNum; -1 for an unlit group).
 */
interface WaterBatchGroup {
  /** its WorldDesc material */
  material: number;
  lmNum: number;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WaterSurfaceData[];
}

/** One world water batch: its mesh and what rUpdateWaterBatches picks from. */
interface WaterBatch {
  mesh: THREE.BatchedMesh;
  /** its material's base texture, as a handle */
  texture: number;
  /** its row in the view's material table, for the liquid's opacity */
  material: number;
  /** the lightmap block of a lit group, -1 for an unlit one */
  lmNum: number;
}

// The world's water batches (rBuildWaterBatches), one BatchedMesh per
// (texture, lit lightmap block). They live in a group of their own, not
// worldGroup's children, which build_bench hashes; each is also in
// worldBatchedMeshes and instanceVisInfo, so the PVS pass shows them.
let waterGroup: THREE.Group | null = null;
const _waterBatches: WaterBatch[] = [];

// Water/sky material caches: texture -> material (avoid per-frame material creation)
const _waterMaterialCache = new Map<number, MeshBasicNodeMaterial>();
// Lit water materials, keyed by texture, lightmap block and opacity bucket
const _litWaterMaterialCache = new Map<number, MeshBasicNodeMaterial>();
// brush entities' liquids (_getBrushWaterMaterial)
const _brushWaterMaterialCache = new Map<number, MeshBasicNodeMaterial>();

/**
 * Returns a cached material for the world's water/turb surfaces. Keyed by
 * texture (a handle), opacity bucket and side: batched water (batched) is
 * FrontSide, the warm-up's mesh (rWarmupMeshes) DoubleSide.
 */
export function _getWaterMaterial(
  texture: number,
  opacity: number,
  batched = false,
  refract = false,
): MeshBasicNodeMaterial {
  // Use texture + opacity bucket as key
  const opKey = opacity < 1.0 ? 0 : 1;
  const key = rTexture(texture);
  const cacheKey = (((key ? key.id * 2 + opKey : opKey) * 2) +
        (batched ? 1 : 0)) * 2 + (refract ? 1 : 0);

  let material = _waterMaterialCache.get(cacheKey);
  if (!material) {
    material = glCreateTurbMaterial({
      diffuseMap: key,
      transparent: opKey === 0,
      opacity,
      side: batched ? THREE.FrontSide : THREE.DoubleSide,
      refract,
    });
    _waterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== opacity) material.opacity = opacity;

  return material;
}

/**
 * Returns a cached material for a lit water surface (r_litwater): the turb
 * texture times its lightmap block (TSL NodeMaterial). Liquids have no
 * fullbright layer (Ironwail loads them without one), so lit *lava is
 * darkened by its lightmap too.
 */
function _getLitWaterMaterial(
  texture: number,
  lightmapnum: number,
  opacity: number,
  batched = false,
  refract = false,
): MeshBasicNodeMaterial {
  const opKey = opacity < 1.0 ? 0 : 1;
  const tex = rTexture(texture);
  const cacheKey = ((((tex !== null ? tex.id + 1 : 0) * MAX_SANITY_LIGHTMAPS +
                lightmapnum) * 2 + opKey) * 2 + (batched ? 1 : 0)) * 2 +
    (refract ? 1 : 0);

  let material = _litWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    const lightmap = rBlockLightmap(lightmapnum);
    lightmapGpuUsed[lightmapnum] = 1;
    material = glCreateTurbMaterial({
      diffuseMap: tex,
      lightmap,
      transparent: opKey === 0,
      opacity,
      side: batched ? THREE.FrontSide : THREE.DoubleSide,
      refract,
    });
    _litWaterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== opacity) material.opacity = opacity;

  return material;
}

/**
 * Returns a cached material for a brush entity's liquid, lit while lmNum >= 0.
 * Keyed by texture, lightmap block and alpha byte, not shared with the world's:
 * an entity's own alpha must not change another's. Back faces are culled
 * (gl_cull), and a blended one doesn't write depth (QuakeSpasm
 * R_BeginTransparentDrawing, Ironwail GLS_NO_ZWRITE).
 */
function _getBrushWaterMaterial(
  texture: number,
  lmNum: number,
  alpha: number,
  refract = false,
): MeshBasicNodeMaterial {
  const tex = rTexture(texture);
  const alphaKey = alpha < 1 ? Math.max(0, Math.floor(alpha * 255)) : 255;
  const cacheKey = ((((tex !== null ? tex.id + 1 : 0) *
          (MAX_SANITY_LIGHTMAPS + 1) + lmNum + 1) * 256) + alphaKey) * 2 +
    (refract ? 1 : 0);

  let material = _brushWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    if (lmNum >= 0) lightmapGpuUsed[lmNum] = 1;
    material = glRegisterCullMaterial(glCreateTurbMaterial({
      diffuseMap: tex,
      lightmap: lmNum >= 0 ? rBlockLightmap(lmNum) : null,
      transparent: alpha < 1,
      opacity: alpha,
      refract,
    }));
    material.depthWrite = alpha >= 1;
    _brushWaterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== alpha) material.opacity = alpha;

  return material;
}

// A brush entity's liquid faces
//
// id gl_rsurf.c R_DrawBrushModel draws them with the model's other faces
// (R_RenderBrushPoly to EmitWaterPolys); QuakeSpasm R_DrawTextureChains_Water
// and Ironwail R_DrawBrushModels_Water add lit water and the entity's alpha.
// Unlike a sky face they stay in the posed brush group, one mesh per (texture,
// lit lightmap block). The material's FrontSide stands in for id's per-face
// test of the viewer's side.

/** Adds a mesh for each of the model's liquid groups to the brush group. */
export function rBuildBrushLiquids(
  groups: readonly BrushModelGroup[],
  brushGroup: THREE.Group,
): BrushLiquid[] | null {
  if (groups.length === 0) return null;

  return groups.map(({ geometry, lmPage, material }) => {
    // rUpdateBrushLiquids picks the material before the mesh is drawn
    const mesh = rSetStatic(
      new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry),
    );
    brushGroup.add(mesh);
    return { mesh, lmNum: lmPage, material };
  });
}

/**
 * Each draw of a brush entity: the turbulence clock and each liquid's material
 * for its opacity and r_litwater (the front-end has brought its lightmap
 * texels up to date). `frame` and `alpha` are the row's: the entity's own
 * alpha replaces the liquid's (QuakeSpasm GL_WaterAlphaForEntitySurface).
 */
export function rUpdateBrushLiquids(
  frame: number,
  alpha: number,
  liquids: readonly BrushLiquid[] | null,
): void {
  if (liquids === null) return;

  glSetTurbTime(rWaterWarpTime(rClock[0]));
  const { materials, view } = threeTables;
  const refracts = rWaterRefracts();
  for (let i = 0; i < liquids.length; i++) {
    const liquid = liquids[i];
    const m = liquid.material;
    const opacity = alpha === ENTALPHA_DEFAULT ?
      materials.alpha[m] :
      entAlphaDecode(alpha);
    const material = _getBrushWaterMaterial(
      frame !== 0 ? materials.alternate[m] : materials.texture[m],
      view.litWater ? liquid.lmNum : -1,
      opacity,
      refracts && materials.refracts[m] === 1 && opacity < 1,
    );
    if (liquid.mesh.material !== material) liquid.mesh.material = material;
  }
}

/**
 * First pass of rBuildWaterBatches: group the world's turbulent surfaces
 * (SURF_DRAWTURB: water, slime, lava, teleporters) by texture and, for a lit
 * surface (rIsLitTurb), lightmap block. The texture fixes the liquid, so
 * every surface of a group has the same alpha cvar.
 *
 * Deliberate deviation: GLQuake (gl_rsurf.c R_DrawWaterSurfaces, gl_warp.c
 * EmitWaterPolys) draws a liquid polygon by polygon as the BSP walk reaches
 * it. Here the static polygons are batched and the PVS shows them, as for the
 * world's other surfaces (rCollectWorldBatchGroups); the batch's FrontSide
 * material stands in for the walk's per-surface test of the viewer's side.
 */
export function rCollectWaterBatchGroups(
  desc: WorldDesc,
): Map<number, WaterBatchGroup> {
  const groups = new Map<number, WaterBatchGroup>();

  const surfStart = desc.modelFirstSurface[0];
  const surfEnd = surfStart + (desc.modelSurfaceCount[0] || desc.numSurfaces);

  for (let k = surfStart; k < surfEnd; k++) {
    if ((desc.flags[k] & WORLD_SURF_WATER) === 0) continue;
    // the front-end gives no vertices to one without a texture or a polygon
    // of 3 vertices (worldDescBuild)
    const vertCount = desc.vertexCount[k];
    if (vertCount === 0) continue;
    // in no leaf: the PVS never shows it
    if (desc.order[k] < 0) continue;
    const m = desc.material[k]; // it has vertices, so a texture
    const lmNum = (desc.flags[k] & WORLD_SURF_TILED) === 0 ?
      desc.lmPage[k] :
      -1;
    const key = m * 2097152 + lmNum + 1;

    let group = groups.get(key);
    if (group === undefined) {
      group = {
        material: m,
        lmNum: lmNum,
        totalVerts: 0,
        totalGeoms: 0,
        surfaceData: [],
      };
      groups.set(key, group);
    }

    group.totalVerts += vertCount;
    group.totalGeoms++;
    group.surfaceData.push({
      surface: k,
      order: desc.order[k],
    });
  }

  // neighbours in a batch, so rMergeBatchDraws can draw the shown ones at once
  for (const group of groups.values()) {
    group.surfaceData.sort((a, b) => a.order - b.order);
  }
  return groups;
}

// Scratch BufferGeometry per (triangle count, lit) for rWorldWaterGeometry
const _waterScratchGeoms = new Map<number, THREE.BufferGeometry>();

/** The scratch geometry for `tris` triangles of a liquid, lit or not. */
function rWaterScratchGeometry(
  tris: number,
  lit: boolean,
): THREE.BufferGeometry {
  const cacheKey = tris * 2 + (lit ? 1 : 0);
  let geometry = _waterScratchGeoms.get(cacheKey);
  if (geometry === undefined) {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(tris * 9), 3),
    );
    // Left at zero: no water material reads it, but Three.js's BatchedMesh
    // shader transforms the normal whether or not one does, and warns when
    // the geometry has none
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(tris * 9), 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(tris * 6), 2),
    );
    if (lit) {
      geometry.setAttribute(
        "uv1",
        new THREE.BufferAttribute(new Float32Array(tris * 6), 2),
      );
      geometry.setAttribute(
        "lmStyles",
        rLightStylesAttribute(new Uint8Array(tris * 12)),
      );
    }
    _waterScratchGeoms.set(cacheKey, geometry);
  }
  return geometry;
}

/**
 * Fills and returns a scratch geometry holding the world liquid `surface`'s
 * warp polygons from `desc` (the front-end's rFillWarpArrays): position, the
 * unwarped s/t, and for a lit surface its lightmap coordinates and styles.
 * The normals stay 0. BatchedMesh.addGeometry copies it.
 */
export function rWorldWaterGeometry(
  desc: WorldDesc,
  surface: number,
  lit: boolean,
): THREE.BufferGeometry {
  const first = desc.firstVertex[surface];
  const count = desc.vertexCount[surface]; // > 0: rCollectWaterBatchGroups
  const geometry = rWaterScratchGeometry(count / 3, lit);
  const end = first + count;
  geometry.attributes.position.array.set(
    desc.position.subarray(first * 3, end * 3),
  );
  geometry.attributes.uv.array.set(desc.uv.subarray(first * 2, end * 2));
  if (lit) {
    geometry.attributes.uv1.array.set(desc.lmUv.subarray(first * 2, end * 2));
    geometry.attributes.lmStyles.array.set(
      desc.lmStyles.subarray(first * 4, end * 4),
    );
  }
  return geometry;
}

/**
 * rBuildWorldMeshes' second pass for the liquids: one BatchedMesh per
 * rCollectWaterBatchGroups group, in waterGroup, with an instance per
 * surface shown by the PVS (instanceVisInfo, worldBatchedMeshes) like the
 * world's batches. A brush entity's liquid is in its brush group
 * (rBuildBrushLiquids).
 */
export function rBuildWaterBatches(desc: WorldDesc): void {
  if (waterGroup === null) {
    waterGroup = rSetStatic(new THREE.Group());
    waterGroup.name = "quake_water";
  }
  if (waterGroup.parent === null && rState.scene) {
    rState.scene.add(waterGroup);
  }

  const identityMatrix = new THREE.Matrix4();
  const groups = rCollectWaterBatchGroups(desc);
  for (const group of groups.values()) {
    const lit = group.lmNum >= 0;
    const texture = desc.materialTexture[group.material];
    const material = rWaterBatchMaterial(texture, group.lmNum, 1, false);
    const mesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );
    // static, no per-instance sort or frustum test (rInitWorldBatch): the
    // PVS picks the surfaces. The warp moves texels, not vertices, so the
    // batch's bounds stay right.
    rSetStatic(mesh);
    mesh.name = `water_${desc.materialName[group.material]}` +
      (lit ? `_lm${group.lmNum}` : "");
    mesh.sortObjects = false;
    mesh.perObjectFrustumCulled = false;
    // an opaque batch; a translucent one is sorted and takes Three.js's draws
    rMergeBatchDraws(mesh);

    for (const data of group.surfaceData) {
      const geoId = mesh.addGeometry(
        rWorldWaterGeometry(desc, data.surface, lit),
      );
      const instanceId = mesh.addInstance(geoId);
      mesh.setMatrixAt(instanceId, identityMatrix);
      instanceVisInfo.push({
        batch: mesh,
        batchIndex: worldBatchedMeshes.length,
        instanceId: instanceId,
        surface: data.surface,
      });
    }

    // its bounds stay: a translucent batch sorts by them (rUpdateWaterBatches)
    rClearBatchUpdateRanges(mesh);

    waterGroup.add(mesh);
    worldBatchedMeshes.push(mesh);
    _waterBatches.push({
      mesh: mesh,
      texture,
      material: group.material,
      lmNum: group.lmNum,
    });
  }
}

/** Tests only: the world's water batches, in build order. */
export function rWaterBatchMeshes(): THREE.BatchedMesh[] {
  return _waterBatches.map((batch) => batch.mesh);
}

/** The FrontSide material for a world water batch: lit (lmNum >= 0) or not. */
function rWaterBatchMaterial(
  texture: number,
  lmNum: number,
  alpha: number,
  refract: boolean,
): MeshBasicNodeMaterial {
  if (lmNum >= 0 && threeTables.view.litWater) {
    return _getLitWaterMaterial(texture, lmNum, alpha, true, refract);
  }
  return _getWaterMaterial(texture, alpha, true, refract);
}

/**
 * Whether see-through water and slime refract this frame: r_waterstyle 2 or
 * more, and not in WebXR, whose eye buffers aren't what view_copy.ts copies.
 * Otherwise the copies of the view are freed.
 *
 * Deliberate deviations from FTEQW (engine/client/renderer.c r_waterstyle,
 * gl_rsurf.c): FTEQW refracts a liquid of any opacity, and mixes the water's
 * own colour in by a fresnel term; here only a liquid with an alpha below 1
 * refracts (an opaque one hides what is behind it), and the water's texture is
 * mixed in by its opacity. Lava and teleporters stay as they were, as FTEQW's
 * r_lavastyle and r_telestyle (default 1) do.
 * @see FTEQW engine/client/renderer.c r_waterstyle
 */
function rWaterRefracts(): boolean {
  if (threeTables.view.refractWater && !isXRActive()) return true;
  viewCopyRelease();
  return false;
}

/**
 * Each frame, after the PVS pass: sets the turbulence clock and gives every
 * shown water batch the material for its liquid's opacity in the view's
 * material table and for r_litwater. The materials come from the
 * caches, so nothing is created per frame.
 */
export function rUpdateWaterBatches(): void {
  if (_waterBatches.length === 0) return;

  if (waterGroup !== null && waterGroup.parent === null && rState.scene) {
    rState.scene.add(waterGroup);
  }

  glSetTurbTime(rWaterWarpTime(rClock[0]));
  const refracts = rWaterRefracts();
  for (let i = 0; i < _waterBatches.length; i++) {
    const batch = _waterBatches[i];
    if (!batch.mesh.visible) continue;
    const alpha = threeTables.materials.alpha[batch.material];
    const material = rWaterBatchMaterial(
      batch.texture,
      batch.lmNum,
      alpha,
      refracts && threeTables.materials.refracts[batch.material] === 1 &&
        alpha < 1,
    );
    if (batch.mesh.material !== material) batch.mesh.material = material;
    // A translucent batch draws its instances back to front, as the old
    // per-surface meshes were sorted: the layers write depth, so a near face
    // drawn first would hide the far one. An opaque batch skips the sort.
    batch.mesh.sortObjects = material.transparent;
  }
}

/** Whether mesh is one of the world's water batches. */
export function rIsWaterBatch(mesh: THREE.BatchedMesh): boolean {
  return mesh.parent === waterGroup && waterGroup !== null;
}

/** Forgets the world's water batches (rDisposeWorldBatches disposes them). */
export function rClearWaterBatches(): void {
  _waterBatches.length = 0;
}

/** clearWorld: disposes the cached liquid materials. */
export function rDisposeWaterMaterials(): void {
  for (const mat of _waterMaterialCache.values()) mat.dispose();
  _waterMaterialCache.clear();
  for (const mat of _litWaterMaterialCache.values()) mat.dispose();
  _litWaterMaterialCache.clear();
  for (const mat of _brushWaterMaterialCache.values()) mat.dispose();
  _brushWaterMaterialCache.clear();
  viewCopyRelease();
}
