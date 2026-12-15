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
  BACKFACE_EPSILON,
  type BrushAnimSurface,
  type BrushLiquid,
  type BrushSky,
  gl_flashblend,
  glRegisterCullMaterial,
  type QuakeObject3D,
  type QuakeTexture,
  type RenderEntity,
  type SkySurface,
} from "./definitions.ts";
import { glCreateWorldMaterial, type WorldNodeMaterial } from "./materials.ts";
import { entScaleDecode, MAX_DLIGHTS } from "../sim/limits.ts";
import {
  rDlightBoxLeafBit,
  rDlightSeesLeaf,
  rMarkLights,
} from "./frontend/dynamic_light.ts";
import { rCullBox } from "./frontend/view_frustum.ts";
import {
  GLPoly,
  type Model,
  type MSurface,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  type Texture,
  VERTEXSIZE,
} from "../sim/model/types.ts";
import { type Vec3Read, vectorMA } from "../sim/mathlib.ts";
import { rState } from "./render_state.ts";
import { rBound } from "./bound.ts";
import {
  rClock,
  rReadFrameClock,
  rTextureAnimationFrame,
} from "./surface_anim.ts";
import {
  type BrushModelGroup,
  rBrushModelGroups,
  rIsBrushModelGeometry,
} from "./brush_meshes.ts";
import { _mergeGLPolys } from "./surface_polys.ts";
import { buildSurfaceDisplayList } from "./frontend/world_desc.ts";
import { _skySurfaces, rSetStatic } from "./surface_state.ts";
import {
  lightmapGpuUsed,
  lightmapTextures,
  rBlendLightmaps,
  rRenderDynamicLightmaps,
} from "./lightmap.ts";
import {
  createQuakeLightmapMaterial,
  rSurfaceAlphaTest,
} from "./world_meshes.ts";
import { rBuildBrushLiquids, rUpdateBrushLiquids } from "./water.ts";
import { rDrawSkySurfaces } from "./sky_chain.ts";
import { skyroomPass } from "./frontend/sky_room.ts";
import { rTexture } from "./texture_handles.ts";
import { threeTables } from "./scene_tables.ts";
import { type DrawCache, drawCaches } from "./draw_cache.ts";

/** Surfaces of a brush model that rDrawBrushModel merges into one mesh. */
interface BrushSurfaceGroup {
  surfaces: MSurface[];
  polys: (GLPoly | null)[];
  normals: (Vec3Read | null)[];
  baseTex: Texture;
  lmTex: THREE.DataTexture;
  lmPage: number; // its first surface's, which lmTex is
}

/**
 * A brush group's texture for the entity's frame: a world material's from the
 * view's material table (its alternate for a frame that isn't 0), else
 * baseTex's animation on the clock rReadFrameClock last read.
 */
function rBrushGroupFrame(
  material: number,
  baseTex: Texture,
  frame: number,
): QuakeTexture | null {
  if (material >= 0) {
    const frames = threeTables.materials;
    return rTexture(
      frame !== 0 ? frames.alternate[material] : frames.texture[material],
    );
  }
  return rTexture(rTextureAnimationFrame(baseTex, frame).glTexture);
}

const brushEntityGroups: THREE.Group[] = []; // per-frame brush entity groups to dispose next frame

// Material cache for brush entities - keyed by "diffuseId_lightmapId"
// Materials are reused across frames to avoid shader recompilation
const _brushMaterialCache = new Map<string, WorldNodeMaterial>();

// Every brush group built, for disposal at glBuildLightmaps
const _allBrushEntityGroups = new Set<QuakeObject3D<THREE.Group>>();

// Pre-allocated scratch arrays for rDrawBrushModel (avoid per-call allocations)
const _brushMins = new Float32Array(3);
const _brushMaxs = new Float32Array(3);
const _brushTemp = new Float32Array(3);
const _brushForward = new Float32Array(3);
const _brushRight = new Float32Array(3);
const _brushUp = new Float32Array(3);
const _brushPlaneNormal = new Float32Array(3);

// rDrawBrushModel

// Euler object reused for brush entity rotation (avoid per-frame allocation)
const _brushEuler = new THREE.Euler(0, 0, 0, "ZYX");

/**
 * A brush model's solid surfaces merged from their polygons, a geometry a
 * (texture, lightmap): what rBuildBrushModelMeshes builds at load for an
 * inline submodel, for a model it hasn't (the world drawn as an entity, a
 * model of another file). Marks the pages it uses. Its geometries are the
 * entity's, freed with its group.
 */
function rMergeBrushPolys(clmodel: Model): BrushModelGroup[] {
  const surfaces = clmodel.surfaces!; // rDrawBrushModel checked
  const surfaceGroups: BrushSurfaceGroup[] = [];
  const startSurf = clmodel.firstmodelsurface;

  for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
    const psurf = surfaces[startSurf + i];
    if (psurf == null) continue;
    if (psurf.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) continue;
    // the world model drawn as an entity: loadWorld freed its polygons
    // (frontend/world_desc.ts worldDescReleasePolys), so build them again
    if (psurf.polys === null) buildSurfaceDisplayList(psurf, clmodel);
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

    // buildSurfaceDisplayList read the texture of a surface with polys
    const baseTex = psurf.texinfo?.texture ?? null;
    if (baseTex === null) continue;
    const lmTex = lightmapTextures[psurf.lightmaptexturenum];
    if (lmTex != null) lightmapGpuUsed[psurf.lightmaptexturenum] = 1;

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
      group = {
        surfaces: [],
        polys: [],
        normals: [],
        baseTex,
        lmTex,
        lmPage: psurf.lightmaptexturenum,
      };
      surfaceGroups.push(group);
    }

    group.surfaces.push(psurf);
    group.polys.push(psurf.polys);
    group.normals.push(planeNormal);
  }

  const groups: BrushModelGroup[] = [];
  for (let g = 0; g < surfaceGroups.length; g++) {
    const group = surfaceGroups[g];
    const geometry = _mergeGLPolys(group.surfaces, group.polys, group.normals);
    if (geometry == null) continue;
    // a model precached after the load: not in the material table
    groups.push({
      baseTex: group.baseTex,
      material: -1,
      lmPage: group.lmPage,
      geometry,
    });
  }
  return groups;
}

/**
 * Draws brush entity `e`, keeping its meshes in `cache`, its render key's
 * record.
 * @see WinQuake/gl_rsurf.c R_DrawBrushModel
 */
export function rDrawBrushModel(e: RenderEntity, cache: DrawCache): void {
  // Use pre-allocated scratch arrays to avoid per-call allocations
  const mins = _brushMins;
  const maxs = _brushMaxs;
  let rotated;

  const clmodel = e.model;
  if (!clmodel) return;

  // QuakeSpasm gl_rmain.c R_CullModelForEntity: the box scales with the entity
  const scale = entScaleDecode(e.scale);
  if (e.angles[0] || e.angles[1] || e.angles[2]) {
    rotated = true;
    for (let i = 0; i < 3; i++) {
      mins[i] = e.origin[i] - clmodel.radius * scale;
      maxs[i] = e.origin[i] + clmodel.radius * scale;
    }
  } else {
    rotated = false;
    vectorMA(e.origin, scale, clmodel.mins, mins);
    vectorMA(e.origin, scale, clmodel.maxs, maxs);
  }

  if (rCullBox(mins, maxs)) {
    return;
  }

  // The clock for this entity's texture animation and dlight expiry
  rReadFrameClock();
  const time = rClock[0];

  // Calculate dynamic lighting for non-instanced brush models.
  const cl = rBound.rFrame;
  const clDlights = cl !== null ? cl.dlights : null;
  if (
    clmodel.firstmodelsurface !== 0 && gl_flashblend.value === 0 &&
    cl !== null && clDlights !== null
  ) {
    // a brush model has nodes and surfaces (modLoadBrushModel)
    const root = clmodel.nodes![clmodel.hulls[0].firstclipnode];
    // r_dlightpvs (dynamic_light.ts): the world leaf the model's box lies in (-1
    // when it spans several), found at the first light (-2 until then)
    const world = rBound.rWorld !== null ? rBound.rWorld.worldmodel : null;
    let leafBit = -2;
    for (let k = 0; k < MAX_DLIGHTS; k++) {
      const light = clDlights[k];
      if (light.die < time || light.radius === 0) {
        continue;
      }

      if (leafBit === -2) {
        leafBit = rDlightBoxLeafBit(mins, maxs, world);
      }
      if (!rDlightSeesLeaf(k, light, world, leafBit)) continue;

      rMarkLights(light, k, root, clmodel.surfaces!);
    }
  }

  // Update dynamic lightmaps for brush entity surfaces (flickering lights, etc.)
  // This must happen every frame, even when using cached geometry, because
  // the lightmap textures are shared with world surfaces and need updating.
  if (clmodel.surfaces && clmodel.nummodelsurfaces) {
    const startSurf = clmodel.firstmodelsurface;
    for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
      const psurf = clmodel.surfaces[startSurf + i];
      if (psurf) rRenderDynamicLightmaps(psurf);
    }
  }

  // Check if we have a cached brush group for this entity
  // Invalidate cache if entity.frame changed (for texture animation, e.g. buttons)
  let brushGroup = cache.brushGroup;
  if (brushGroup !== null && cache.brushGroupFrame !== e.frame) {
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

    if (clmodel.surfaces && clmodel.nummodelsurfaces) {
      // the merged solid geometries: loadWorld's for an inline submodel
      // (brush_meshes.ts), shared by its entities, else merged here from the
      // polygons (the world drawn as an entity, a model of another file)
      const shared = rBrushModelGroups(clmodel);
      const groups = shared ?? rMergeBrushPolys(clmodel);

      let childIdx = 0;
      for (let g = 0; g < groups.length; g++) {
        const group = groups[g];
        const geom = group.geometry;
        const lmTex = lightmapTextures[group.lmPage];
        // rMergeBrushPolys marked its surfaces' pages
        if (shared !== null && lmTex != null) {
          lightmapGpuUsed[group.lmPage] = 1;
        }

        const diffuse = rBrushGroupFrame(
          group.material,
          group.baseTex,
          e.frame,
        );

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
        if (
          group.baseTex != null &&
          (group.baseTex.animTotal > 0 ||
            group.baseTex.alternateAnims != null)
        ) {
          if (animSurfaces == null) animSurfaces = [];
          animSurfaces.push({
            childIdx,
            baseTex: group.baseTex,
            material: group.material,
            lmTex,
          });
        }

        childIdx++;
      }

      // after the solid meshes: childIdx above indexes those
      liquids = rBuildBrushLiquids(clmodel, brushGroup);
    }

    // Cache in the key's record and track for disposal on map change
    cache.brushGroup = brushGroup;
    cache.brushGroupFrame = e.frame;
    cache.brushAnimSurfaces = animSurfaces;
    cache.brushLiquids = liquids;
    brushGroup._quakeOwner = e;
    _allBrushEntityGroups.add(brushGroup);
  }

  // Update materials for surfaces with time-based texture animation
  // Geometry stays cached — only materials are swapped each frame
  const animSurfaces = cache.brushAnimSurfaces;
  if (animSurfaces !== null) {
    const children = brushGroup.children;
    for (let a = 0; a < animSurfaces.length; a++) {
      const anim = animSurfaces[a];
      const diffuse = rBrushGroupFrame(anim.material, anim.baseTex, e.frame);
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

  // Add to scene (will be removed next frame by rDrawWorld cleanup)
  if (rState.scene && !brushGroup.parent) rState.scene.add(brushGroup);
  brushEntityGroups.push(brushGroup);

  rUpdateBrushLiquids(e, cache.brushLiquids);
  rDrawBrushSky(e, cache, clmodel, brushGroup.quaternion, scale);

  // Upload any modified lightmaps (matches original C: R_BlendLightmaps called
  // at end of rDrawBrushModel to ensure brush entity lightmap changes are applied)
  rBlendLightmaps();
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

function rBuildBrushSky(
  surfaces: MSurface[],
  first: number,
  count: number,
): BrushSky {
  const faces: BrushSky["faces"] = [];
  for (let i = first; i < first + count; i++) {
    const source = surfaces[i];
    if (!source || !(source.flags & SURF_DRAWSKY) || !source.polys) continue;

    // a copy of the polys to move, with the same vertex counts
    let polys: GLPoly | null = null;
    let tail: GLPoly | null = null;
    for (let p: GLPoly | null = source.polys; p; p = p.next) {
      const copy = new GLPoly();
      copy.numverts = p.numverts;
      copy.verts = new Float32Array(p.numverts * VERTEXSIZE);
      if (tail === null) polys = copy;
      else tail.next = copy;
      tail = copy;
    }

    faces.push({ source, world: { polys } });
  }

  // NaN matches no pose, so the first draw moves the polys
  return { surfaces, first, faces, pose: new Float64Array(8).fill(NaN) };
}

function rDisposeBrushSky(sky: BrushSky): void {
  for (const { world } of sky.faces) {
    if (world._skyGeoCache) world._skyGeoCache.geometry.dispose();
    if (world._skyGeoCache2) world._skyGeoCache2.geometry.dispose();
    _skySurfaces.delete(world);
  }
}

/** Copies moved polys into a geometry emitSkyPolysQuake built from them. */
function rMoveSkyGeometry(
  geometry: THREE.BufferGeometry,
  polys: GLPoly | null,
): void {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  let out = 0;
  for (let p = polys; p; p = p.next) {
    const verts = p.verts as Float32Array; // rBuildBrushSky's copy
    for (let i = 0; i < p.numverts; i++) {
      const v = i * VERTEXSIZE;
      position.setXYZ(out++, verts[v], verts[v + 1], verts[v + 2]);
    }
  }
  position.needsUpdate = true;
  geometry.computeBoundingSphere();
}

function rMoveBrushSky(
  sky: BrushSky,
  origin: Vec3Read,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  for (const { source, world } of sky.faces) {
    let to = world.polys;
    for (let p = source.polys; p && to; p = p.next, to = to.next) {
      const out = to.verts as Float32Array; // rBuildBrushSky's copy
      for (let i = 0; i < p.numverts; i++) {
        // one array per vertex (subdividePolygon), or one flat array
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
      rMoveSkyGeometry(world._skyGeoCache.geometry, world.polys);
    }
    if (world._skyGeoCache2) {
      rMoveSkyGeometry(world._skyGeoCache2.geometry, world.polys);
    }
  }
}

function rDrawBrushSky(
  e: RenderEntity,
  cache: DrawCache,
  clmodel: Model,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  const surfaces = clmodel.surfaces;
  if (!surfaces) return;

  let sky = cache.brushSky;
  if (
    sky === null || sky.surfaces !== surfaces ||
    sky.first !== clmodel.firstmodelsurface
  ) {
    if (sky !== null) rDisposeBrushSky(sky);
    sky = rBuildBrushSky(
      surfaces,
      clmodel.firstmodelsurface,
      clmodel.nummodelsurfaces,
    );
    cache.brushSky = sky;
  }

  if (sky.faces.length === 0) return;

  const origin = e.origin;
  const pose = sky.pose;
  if (
    pose[0] !== origin[0] || pose[1] !== origin[1] || pose[2] !== origin[2] ||
    pose[3] !== rotation.x || pose[4] !== rotation.y ||
    pose[5] !== rotation.z || pose[6] !== rotation.w || pose[7] !== scale
  ) {
    rMoveBrushSky(sky, origin, rotation, scale);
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
  const eye = threeTables.view.origin;
  _brushSkyVec.set(
    eye[0] - origin[0],
    eye[1] - origin[1],
    eye[2] - origin[2],
  ).applyQuaternion(_brushSkyInverse);

  let count = 0;
  for (let i = 0; i < sky.faces.length; i++) {
    const { source, world } = sky.faces[i];
    const plane = source.plane!; // loadFaces sets every surface's plane
    const dot = _brushSkyVec.x * plane.normal[0] +
      _brushSkyVec.y * plane.normal[1] + _brushSkyVec.z * plane.normal[2] -
      plane.dist * scale;
    if (
      (source.flags & SURF_PLANEBACK) ?
        dot < -BACKFACE_EPSILON :
        dot > BACKFACE_EPSILON
    ) {
      _brushSkyShown[count++] = world;
    }
  }

  if (count === 0) return;
  skyroomPass.seen = true;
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

// Takes a brush group out of the scene and frees its geometry; its materials
// are shared (_brushMaterialCache)
function rDisposeBrushGroup(group: QuakeObject3D<THREE.Group>): void {
  _allBrushEntityGroups.delete(group);
  group._quakeOwner = null;
  if (group.parent) group.parent.remove(group);
  for (const child of group.children as THREE.Mesh[]) { // brush meshes
    // an inline submodel's are its entities' to share (brush_meshes.ts)
    if (child.geometry && !rIsBrushModelGeometry(child.geometry)) {
      child.geometry.dispose();
    }
  }
}

/**
 * Disposes the brush group and sky faces a render key's record holds and
 * clears them, so the next draw builds them again. rNewMap calls it for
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
 * glBuildLightmaps: disposes the brush materials and every cached brush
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
