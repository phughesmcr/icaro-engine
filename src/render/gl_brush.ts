// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/gl_sky.c; Ironwail Quake/r_brush.c
// R_DrawBrushModel
// Culling and rotation: QuakeSpasm Quake/gl_rmain.c (R_CullModelForEntity,
// R_RotateForEntity)
// Brush sky: QuakeSpasm Quake/gl_sky.c Sky_ProcessEntities, scaled as Ironwail
// Quake/r_brush.c R_InitBModelInstance
//
// Split out of gl_rsurf.ts: brush entities' cached groups, materials, animated
// surfaces and sky faces. R_DrawBrushModel builds and updates them,
// R_RemoveBrushEntityGroups takes them out of the scene each frame and
// R_DisposeBrushEntities disposes them. Their liquids are in gl_water.ts.

import * as THREE from "three";
import {
  BACKFACE_EPSILON,
  type BrushAnimSurface,
  type BrushLiquid,
  type BrushSky,
  gl_flashblend,
  GL_RegisterCullMaterial,
  type QuakeObject3D,
  type RenderEntity,
  type SkySurface,
  VERTEXSIZE,
} from "./glquake.ts";
import {
  GL_CreateWorldMaterial,
  type WorldNodeMaterial,
} from "./gl_materials.ts";
import { ENTSCALE_DECODE, MAX_DLIGHTS } from "../core/common/engine_defs.ts";
import { R_MarkLights } from "./gl_rlight.ts";
import { r_refdef } from "../core/draw/render.ts";
import { R_CullBox } from "./gl_frustum.ts";
import {
  glpoly_t,
  type model_t,
  type msurface_t,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  type texture_t,
} from "../core/model/mod_types.ts";
import { type Vec3Read, VectorMA } from "../core/common/mathlib.ts";
import { r_state } from "./r_state.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import {
  r_clock,
  R_ReadFrameClock,
  R_TextureAnimationFrame,
} from "./gl_surf_anim.ts";
import { _mergeGLPolys } from "./gl_surf_polys.ts";
import { _turbSkySurfaces, R_SetStatic } from "./gl_surf_state.ts";
import {
  lightmap_gpu_used,
  lightmapTextures,
  R_BlendLightmaps,
  R_RenderDynamicLightmaps,
} from "./gl_lightmap.ts";
import {
  createQuakeLightmapMaterial,
  R_SurfaceAlphaTest,
} from "./gl_world_meshes.ts";
import { R_BuildBrushLiquids, R_UpdateBrushLiquids } from "./gl_water.ts";
import { R_DrawSkyChain } from "./gl_skychain.ts";

/** Surfaces of a brush model that R_DrawBrushModel merges into one mesh. */
interface BrushSurfaceGroup {
  surfaces: msurface_t[];
  polys: (glpoly_t | null)[];
  normals: (Vec3Read | null)[];
  baseTex: texture_t;
  lmTex: THREE.DataTexture;
}

const brushEntityGroups: THREE.Group[] = []; // per-frame brush entity groups to dispose next frame

// Material cache for brush entities - keyed by "diffuseId_lightmapId"
// Materials are reused across frames to avoid shader recompilation
const _brushMaterialCache = new Map<string, WorldNodeMaterial>();

// Track all brush entity groups for disposal on map change
const _allBrushEntityGroups = new Set<QuakeObject3D<THREE.Group>>();

// Pre-allocated scratch arrays for R_DrawBrushModel (avoid per-call allocations)
const _brushMins = new Float32Array(3);
const _brushMaxs = new Float32Array(3);
const _brushTemp = new Float32Array(3);
const _brushForward = new Float32Array(3);
const _brushRight = new Float32Array(3);
const _brushUp = new Float32Array(3);
const _brushPlaneNormal = new Float32Array(3);

// R_DrawBrushModel

// Euler object reused for brush entity rotation (avoid per-frame allocation)
const _brushEuler = new THREE.Euler(0, 0, 0, "ZYX");

export function R_DrawBrushModel(e: RenderEntity): void {
  // Use pre-allocated scratch arrays to avoid per-call allocations
  const mins = _brushMins;
  const maxs = _brushMaxs;
  let rotated;

  const clmodel = e.model;
  if (!clmodel) return;

  // QuakeSpasm gl_rmain.c R_CullModelForEntity: the box scales with the entity
  const scale = ENTSCALE_DECODE(e.scale);
  if (e.angles[0] || e.angles[1] || e.angles[2]) {
    rotated = true;
    for (let i = 0; i < 3; i++) {
      mins[i] = e.origin[i] - clmodel.radius * scale;
      maxs[i] = e.origin[i] + clmodel.radius * scale;
    }
  } else {
    rotated = false;
    VectorMA(e.origin, scale, clmodel.mins, mins);
    VectorMA(e.origin, scale, clmodel.maxs, maxs);
  }

  if (R_CullBox(mins, maxs)) {
    return;
  }

  // The clock for this entity's texture animation and dlight expiry
  R_ReadFrameClock();
  const time = r_clock[0];

  // Calculate dynamic lighting for non-instanced brush models.
  const cl = r_bound.r_frame;
  const cl_dlights = cl !== null ? cl.dlights : null;
  if (
    clmodel.firstmodelsurface !== 0 && gl_flashblend.value === 0 &&
    cl !== null && cl_dlights !== null
  ) {
    // a brush model has nodes and surfaces (Mod_LoadBrushModel)
    const root = clmodel.nodes![clmodel.hulls[0].firstclipnode];
    for (let k = 0; k < MAX_DLIGHTS; k++) {
      const light = cl_dlights[k];
      if (light.die < time || light.radius === 0) {
        continue;
      }

      R_MarkLights(light, k, root, clmodel.surfaces!);
    }
  }

  // Update dynamic lightmaps for brush entity surfaces (flickering lights, etc.)
  // This must happen every frame, even when using cached geometry, because
  // the lightmap textures are shared with world surfaces and need updating.
  if (clmodel.surfaces && clmodel.nummodelsurfaces) {
    const startSurf = clmodel.firstmodelsurface;
    for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
      const psurf = clmodel.surfaces[startSurf + i];
      if (psurf) R_RenderDynamicLightmaps(psurf);
    }
  }

  // Check if we have a cached brush group for this entity
  // Invalidate cache if entity.frame changed (for texture animation, e.g. buttons)
  let brushGroup = e._brushGroup;
  if (brushGroup && e._brushGroupFrame !== e.frame) {
    // Frame changed - dispose old group and rebuild
    _allBrushEntityGroups.delete(brushGroup);
    brushGroup._quakeOwner = null;
    if (brushGroup.parent) brushGroup.parent.remove(brushGroup);
    // a brush group holds only the meshes built below
    for (const child of brushGroup.children as THREE.Mesh[]) {
      if (child.geometry) child.geometry.dispose();
      // Don't dispose materials - they're cached in _brushMaterialCache
    }
    brushGroup = null;
    e._brushGroup = null;
    e._brushAnimSurfaces = null;
  }

  if (brushGroup == null) {
    // First time drawing this entity - build and cache the group.
    // Surfaces sharing the same base texture + lightmap are merged into
    // a single BufferGeometry so a 6-face box becomes 1 draw call.
    brushGroup = new THREE.Group();
    let animSurfaces: BrushAnimSurface[] | null = null;
    let liquids: BrushLiquid[] | null = null;

    if (clmodel.surfaces && clmodel.nummodelsurfaces) {
      // First pass: collect surfaces grouped by (baseTex, lightmap)
      const surfaceGroups: BrushSurfaceGroup[] = [];
      const startSurf = clmodel.firstmodelsurface;

      for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
        const psurf = clmodel.surfaces[startSurf + i];
        if (psurf == null) continue;
        if (psurf.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) continue;
        if (psurf.polys == null) continue;

        // Get plane normal, flip if SURF_PLANEBACK
        let planeNormal: Vec3Read | null = null;
        if (psurf.plane != null) {
          const pn = psurf.plane.normal;
          if (psurf.flags & SURF_PLANEBACK) {
            planeNormal = new Float32Array([-pn[0], -pn[1], -pn[2]]);
          } else {
            planeNormal = pn;
          }
        }

        // BuildSurfaceDisplayList read the texture of a surface with polys
        const baseTex = psurf.texinfo?.texture ?? null;
        if (baseTex === null) continue;
        const lmTex = lightmapTextures[psurf.lightmaptexturenum];
        if (lmTex != null) lightmap_gpu_used[psurf.lightmaptexturenum] = 1;

        // Find existing group with same baseTex and lightmap (object reference match)
        let group: BrushSurfaceGroup | null = null;
        for (let g = 0; g < surfaceGroups.length; g++) {
          if (
            surfaceGroups[g].baseTex === baseTex &&
            surfaceGroups[g].lmTex === lmTex
          ) {
            group = surfaceGroups[g];
            break;
          }
        }

        if (group === null) {
          group = { surfaces: [], polys: [], normals: [], baseTex, lmTex };
          surfaceGroups.push(group);
        }

        group.surfaces.push(psurf);
        group.polys.push(psurf.polys);
        group.normals.push(planeNormal);
      }

      // Second pass: create one merged mesh per group
      let childIdx = 0;
      for (let g = 0; g < surfaceGroups.length; g++) {
        const group = surfaceGroups[g];
        const geom = _mergeGLPolys(
          group.surfaces,
          group.polys,
          group.normals,
        );
        if (geom == null) continue;

        const t = R_TextureAnimationFrame(group.baseTex, e.frame);
        const diffuse = (t != null && t.gl_texture != null) ?
          t.gl_texture :
          null;
        const lmTex = group.lmTex;

        // Use cached material to avoid shader recompilation
        const diffuseId = diffuse != null ? diffuse.id : 0;
        const lmId = lmTex != null ? lmTex.id : 0;
        const matKey = `${diffuseId}_${lmId}`;
        let material = _brushMaterialCache.get(matKey);
        if (material == null) {
          material = (diffuse != null && lmTex != null) ?
            createQuakeLightmapMaterial(diffuse, lmTex) :
            GL_RegisterCullMaterial(
              GL_CreateWorldMaterial({
                diffuseMap: diffuse,
                alphaTest: R_SurfaceAlphaTest(diffuse),
              }),
            );
          _brushMaterialCache.set(matKey, material);
        }

        const mesh = R_SetStatic(new THREE.Mesh(geom, material));
        brushGroup.add(mesh);

        // Track surfaces with time-based animation for per-frame material updates
        if (
          group.baseTex != null &&
          (group.baseTex.anim_total > 0 ||
            group.baseTex.alternate_anims != null)
        ) {
          if (animSurfaces == null) animSurfaces = [];
          animSurfaces.push({ childIdx, baseTex: group.baseTex, lmTex });
        }

        childIdx++;
      }

      // after the solid meshes: childIdx above indexes those
      liquids = R_BuildBrushLiquids(clmodel, brushGroup);
    }

    // Cache on entity and track for disposal on map change
    e._brushGroup = brushGroup;
    e._brushGroupFrame = e.frame;
    e._brushAnimSurfaces = animSurfaces;
    e._brushLiquids = liquids;
    brushGroup._quakeOwner = e;
    _allBrushEntityGroups.add(brushGroup);
  }

  // Update materials for surfaces with time-based texture animation
  // Geometry stays cached — only materials are swapped each frame
  if (e._brushAnimSurfaces != null) {
    const children = brushGroup.children;
    for (let a = 0; a < e._brushAnimSurfaces.length; a++) {
      const anim = e._brushAnimSurfaces[a];
      const t = R_TextureAnimationFrame(anim.baseTex, e.frame);
      const diffuse = (t && t.gl_texture) ? t.gl_texture : null;
      // the child mesh R_DrawBrushModel built with a world material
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
          GL_RegisterCullMaterial(
            GL_CreateWorldMaterial({
              diffuseMap: diffuse,
              alphaTest: R_SurfaceAlphaTest(diffuse),
            }),
          );
        _brushMaterialCache.set(matKey, material);
      }

      child.material = material;
    }
  }

  // Update transform (position/rotation may change each frame for doors, etc.)
  brushGroup.position.set(e.origin[0], e.origin[1], e.origin[2]);
  // QuakeSpasm gl_rmain.c R_RotateForEntity: about the model's origin
  brushGroup.scale.setScalar(scale);

  if (rotated) {
    // "stupid quake bug" — negate pitch before R_RotateForEntity
    const pitch = -e.angles[0];
    const yaw = e.angles[1];
    const roll = e.angles[2];

    _brushEuler.set(
      roll * (Math.PI / 180),
      -pitch * (Math.PI / 180),
      yaw * (Math.PI / 180),
    );
    brushGroup.quaternion.setFromEuler(_brushEuler);
  } else {
    brushGroup.quaternion.identity();
  }

  // Add to scene (will be removed next frame by R_DrawWorld cleanup)
  if (r_state.scene && !brushGroup.parent) r_state.scene.add(brushGroup);
  brushEntityGroups.push(brushGroup);

  R_UpdateBrushLiquids(e);
  R_DrawBrushSky(e, clmodel, brushGroup.quaternion, scale);

  // Upload any modified lightmaps (matches original C: R_BlendLightmaps called
  // at end of R_DrawBrushModel to ensure brush entity lightmap changes are applied)
  R_BlendLightmaps();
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

function R_BuildBrushSky(
  surfaces: msurface_t[],
  first: number,
  count: number,
): BrushSky {
  const faces: BrushSky["faces"] = [];
  for (let i = first; i < first + count; i++) {
    const source = surfaces[i];
    if (!source || !(source.flags & SURF_DRAWSKY) || !source.polys) continue;

    // a copy of the polys to move, with the same vertex counts
    let polys: glpoly_t | null = null;
    let tail: glpoly_t | null = null;
    for (let p: glpoly_t | null = source.polys; p; p = p.next) {
      const copy = new glpoly_t();
      copy.numverts = p.numverts;
      copy.verts = new Float32Array(p.numverts * VERTEXSIZE);
      if (tail === null) polys = copy;
      else tail.next = copy;
      tail = copy;
    }

    faces.push({ source, world: { polys, texturechain: null } });
  }

  // NaN matches no pose, so the first draw moves the polys
  return { surfaces, first, faces, pose: new Float64Array(8).fill(NaN) };
}

function R_DisposeBrushSky(sky: BrushSky): void {
  for (const { world } of sky.faces) {
    if (world._skyGeoCache) world._skyGeoCache.geometry.dispose();
    if (world._skyGeoCache2) world._skyGeoCache2.geometry.dispose();
    _turbSkySurfaces.delete(world);
  }
}

/** Copies moved polys into a geometry EmitSkyPolysQuake built from them. */
function R_MoveSkyGeometry(
  geometry: THREE.BufferGeometry,
  polys: glpoly_t | null,
): void {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  let out = 0;
  for (let p = polys; p; p = p.next) {
    const verts = p.verts as Float32Array; // R_BuildBrushSky's copy
    for (let i = 0; i < p.numverts; i++) {
      const v = i * VERTEXSIZE;
      position.setXYZ(out++, verts[v], verts[v + 1], verts[v + 2]);
    }
  }
  position.needsUpdate = true;
  geometry.computeBoundingSphere();
}

function R_MoveBrushSky(
  sky: BrushSky,
  origin: Vec3Read,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  for (const { source, world } of sky.faces) {
    let to = world.polys;
    for (let p = source.polys; p && to; p = p.next, to = to.next) {
      const out = to.verts as Float32Array; // R_BuildBrushSky's copy
      for (let i = 0; i < p.numverts; i++) {
        // one array per vertex (SubdividePolygon), or one flat array
        if (p.verts instanceof Float32Array) {
          _brushSkyVec.fromArray(p.verts, i * VERTEXSIZE);
        } else {
          _brushSkyVec.fromArray(p.verts[i]);
        }
        _brushSkyVec.multiplyScalar(scale).applyQuaternion(rotation);
        const v = i * VERTEXSIZE;
        out[v] = _brushSkyVec.x + origin[0];
        out[v + 1] = _brushSkyVec.y + origin[1];
        out[v + 2] = _brushSkyVec.z + origin[2];
      }
    }

    if (world._skyGeoCache) {
      R_MoveSkyGeometry(world._skyGeoCache.geometry, world.polys);
    }
    if (world._skyGeoCache2) {
      R_MoveSkyGeometry(world._skyGeoCache2.geometry, world.polys);
    }
  }
}

function R_DrawBrushSky(
  e: RenderEntity,
  clmodel: model_t,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  const surfaces = clmodel.surfaces;
  if (!surfaces) return;

  let sky = e._brushSky;
  if (
    sky == null || sky.surfaces !== surfaces ||
    sky.first !== clmodel.firstmodelsurface
  ) {
    if (sky != null) R_DisposeBrushSky(sky);
    sky = R_BuildBrushSky(
      surfaces,
      clmodel.firstmodelsurface,
      clmodel.nummodelsurfaces,
    );
    e._brushSky = sky;
  }

  if (sky.faces.length === 0) return;

  const origin = e.origin;
  const pose = sky.pose;
  if (
    pose[0] !== origin[0] || pose[1] !== origin[1] || pose[2] !== origin[2] ||
    pose[3] !== rotation.x || pose[4] !== rotation.y ||
    pose[5] !== rotation.z || pose[6] !== rotation.w || pose[7] !== scale
  ) {
    R_MoveBrushSky(sky, origin, rotation, scale);
    pose[0] = origin[0];
    pose[1] = origin[1];
    pose[2] = origin[2];
    pose[3] = rotation.x;
    pose[4] = rotation.y;
    pose[5] = rotation.z;
    pose[6] = rotation.w;
    pose[7] = scale;
  }

  // the viewer turned into the model's axes, for the backface test (in world
  // units: the plane's distance is scaled instead)
  _brushSkyInverse.copy(rotation).invert();
  _brushSkyVec.set(
    r_refdef.vieworg[0] - origin[0],
    r_refdef.vieworg[1] - origin[1],
    r_refdef.vieworg[2] - origin[2],
  ).applyQuaternion(_brushSkyInverse);

  let chain: SkySurface | null = null;
  for (let i = 0; i < sky.faces.length; i++) {
    const { source, world } = sky.faces[i];
    const plane = source.plane!; // Mod_LoadFaces sets every surface's plane
    const dot = _brushSkyVec.x * plane.normal[0] +
      _brushSkyVec.y * plane.normal[1] + _brushSkyVec.z * plane.normal[2] -
      plane.dist * scale;
    if (
      (source.flags & SURF_PLANEBACK) ?
        dot < -BACKFACE_EPSILON :
        dot > BACKFACE_EPSILON
    ) {
      world.texturechain = chain;
      chain = world;
    }
  }

  if (chain !== null) R_DrawSkyChain(chain);
}

/** R_DrawWorld: takes last frame's brush entity groups out of the scene. */
export function R_RemoveBrushEntityGroups(): void {
  // Remove brush entity groups from scene (don't dispose - they're cached on entities)
  for (let i = 0; i < brushEntityGroups.length; i++) {
    const group = brushEntityGroups[i];
    if (group.parent) group.parent.remove(group);
  }

  brushEntityGroups.length = 0;
}

/**
 * GL_BuildLightmaps: disposes the brush materials and every cached brush
 * entity group.
 */
export function R_DisposeBrushEntities(): void {
  // Clear brush entity material cache (dispose old materials first)
  for (const mat of _brushMaterialCache.values()) mat.dispose();
  _brushMaterialCache.clear();

  // Dispose all cached brush entity groups (geometry disposal)
  for (const group of _allBrushEntityGroups) {
    const owner = group._quakeOwner;
    if (owner != null && owner._brushGroup === group) {
      owner._brushGroup = null;
      owner._brushGroupFrame = undefined;
      owner._brushAnimSurfaces = null;
    }
    group._quakeOwner = null;
    if (group.parent) group.parent.remove(group);
    for (const child of group.children as THREE.Mesh[]) { // brush meshes
      if (child.geometry) child.geometry.dispose();
    }
  }

  _allBrushEntityGroups.clear();
  brushEntityGroups.length = 0;
}
