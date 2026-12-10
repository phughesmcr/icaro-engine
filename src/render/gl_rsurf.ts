// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_sky.c
// surface-related refresh code: the world
// walk (R_RecursiveWorldNode, R_DrawWorld, DrawTextureChains, R_MarkLeaves),
// R_RenderBrushPoly, R_DrawSequentialPoly, R_DrawWaterSurfaces,
// BuildSurfaceDisplayList and GL_BuildLightmaps
//
// Its caches are in gl_lightmap.ts, gl_world_meshes.ts, gl_water.ts,
// gl_skychain.ts, gl_brush.ts and gl_mirrorchain.ts. R_WarmupMeshes is
// web-only (gl_warmup.ts).

import * as THREE from "three";
import { Sky_GetSkyBox } from "./gl_sky.ts";
import { GL_SetWaterWarpTime } from "./gl_materials.ts";
import { MAX_MODELS, MAX_VISEDICTS } from "../core/common/engine_defs.ts";
import { R_StoreEfrags } from "../core/draw/gl_refrag.ts";
import { r_refdef } from "../core/draw/render.ts";
// gl_rmain.c globals from their owners, not gl_rmain.ts, which imports this
// module: the cvars and glquake.h constants from glquake.ts, frustum culling
// and modelorg from gl_frustum.ts
import {
  gl_keeptjunctions,
  gl_texsort,
  r_mirroralpha,
  r_novis,
  VERTEXSIZE,
} from "./glquake.ts";
import { modelorg, R_CullBox } from "./gl_frustum.ts";
import { PLANE_X, PLANE_Y, PLANE_Z } from "../core/model/bspfile.ts";
import {
  type mleaf_t,
  type mnode_t,
  type model_t,
  type msurface_t,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  type texture_t,
} from "../core/model/mod_types.ts";
import {
  dotProduct,
  vectorCopy,
  vectorNormalize,
} from "../core/common/mathlib.ts";
import { Mod_LeafPVS } from "../core/model/mod_shared.ts";
import { GL_CheckAnisotropy } from "./gl_model_upload.ts";
import { R_MirrorGate } from "./gl_rmirror.ts";
import { isXRActive } from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import {
  r_clock,
  R_ReadFrameClock,
  R_TextureAnimationFrame,
  R_WaterWarpTime,
} from "./gl_surf_anim.ts";
import {
  _waterMeshesInScene,
  _waterMeshesThisFrame,
  R_DisposeTurbSkyMeshes,
  R_EnsureWorldGroup,
  worldGroup,
} from "./gl_surf_state.ts";
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  GL_CreateSurfaceLightmap,
  lightmap_polys,
  R_BlendLightmaps,
  R_BuildLightmapPlanes,
  R_DisposeLightmapAtlas,
  R_RenderDynamicLightmaps,
  R_SetLightmapFormat,
  R_UpdateLightmapUniforms,
  R_UpdateSurfaceLightmap,
} from "./gl_lightmap.ts";
import { R_MirrorChain } from "./gl_mirrorchain.ts";
import {
  R_BuildWorldMeshes,
  R_DisposeWorldBatches,
  R_UpdateWorldBatchVisibility,
  R_UpdateWorldTextureAnimations,
} from "./gl_world_meshes.ts";
import {
  _getWaterMaterial,
  GL_WaterAlphaForSurface,
  R_AnyLiquidTranslucent,
  R_DisposeWaterMaterials,
  R_DrawTurbSurface,
  R_LitWaterActive,
  R_ResetLiquidAlpha,
  R_UpdateWaterBatches,
} from "./gl_water.ts";
import {
  alphaSkyMaterial,
  R_DisposeSkyMaterials,
  R_DrawSkyChain,
  R_EnsureSkyMaterials,
  R_SkyBoxMaterial,
  solidSkyMaterial,
} from "./gl_skychain.ts";
import {
  R_DisposeBrushEntities,
  R_RemoveBrushEntityGroups,
} from "./gl_brush.ts";

// Cached buffers for BuildSurfaceDisplayList colinear elimination (Golden Rule #4)
const _colinear_v1 = new Float32Array(3);
const _colinear_v2 = new Float32Array(3);

// Flag to track if PVS changed and visibility needs update
let _visibilityNeedsUpdate = true;

// For gl_texsort 0
let skychain: msurface_t | null = null;
let waterchain: msurface_t | null = null;

// The turbsin table (gl_warp.c) is computed in R_PatchTurbVertexShader.

// external references
let nColinElim = 0;

// Pre-allocated scratch arrays to avoid per-frame allocations
const _cullBoxMaxs = new Float32Array(3); // for R_CullBox in R_RecursiveWorldNode

// Brush entity rendering support
// currentRenderGroup is the THREE.Group that surface renderers add meshes to.
// Defaults to worldGroup, but temporarily swapped to a brush entity group
// during R_DrawBrushModel (equivalent of glPushMatrix/glPopMatrix).
let currentRenderGroup: THREE.Group | null = null;

// R_DrawSequentialPoly
//
// Systems that have fast state and texture changes can just do everything
// as it passes with no need to sort

export function R_DrawSequentialPoly(s: msurface_t): void {
  // normal lightmaped poly
  if (!(s.flags & (SURF_DRAWSKY | SURF_DRAWTURB | SURF_UNDERWATER))) {
    R_RenderDynamicLightmaps(s);
    return;
  }

  // subdivided water surface warp
  if (s.flags & SURF_DRAWTURB) {
    const renderGroup = currentRenderGroup || worldGroup;
    if (s.polys && renderGroup) {
      // a drawn surface has a texture (Mod_LoadTexinfo)
      const texture = s.texinfo?.texture ?? null;
      if (texture !== null) {
        R_ReadFrameClock(); // the engine sends turb surfaces to waterchain
        R_DrawTurbSurface(
          s,
          R_TextureAnimationFrame(texture, 0), // the world's frame
          renderGroup,
        );
      }
    }

    return;
  }

  // subdivided sky warp
  if (s.flags & SURF_DRAWSKY) {
    // Sky rendering -- skip for now (needs sky texture setup)
    return;
  }

  // underwater warped with lightmap
  // (the warp itself is in the world material: see DrawGLWaterPoly)
  R_RenderDynamicLightmaps(s);
}

// R_RenderBrushPoly

export function R_RenderBrushPoly(fa: msurface_t): void {
  ++r_state.c_brush_polys;

  if (fa.flags & SURF_DRAWSKY) {
    // Sky surfaces are rendered via skychain in R_DrawSkyChain, not here
    return;
  }

  // a drawn surface has a texture (Mod_LoadTexinfo)
  // (the clock is the one R_DrawWorld read for this frame)
  // only the world draws through here, and its frame is 0 (R_DrawWorld)
  const faTexture = fa.texinfo?.texture ?? null;
  if (faTexture === null) return;
  const t = R_TextureAnimationFrame(faTexture, 0);

  if (fa.flags & SURF_DRAWTURB) {
    const renderGroup = currentRenderGroup || worldGroup;
    if (fa.polys && renderGroup) {
      R_DrawTurbSurface(fa, t, renderGroup);
    }

    return;
  }

  // C draws the texture pass here: DrawGLWaterPoly for SURF_UNDERWATER,
  // else DrawGLPoly. The port's world geometry is built once in
  // R_BuildWorldMeshes, which makes that choice per surface.

  // add the poly to the proper lightmap chain
  if (fa.polys) {
    fa.polys.chain = lightmap_polys[fa.lightmaptexturenum];
    lightmap_polys[fa.lightmaptexturenum] = fa.polys;
  }

  R_UpdateSurfaceLightmap(fa);
}

// R_RecursiveWorldNode

export function R_RecursiveWorldNode(node: mnode_t | mleaf_t | null): void {
  if (!node) return;

  if (node.contents === -2) { // CONTENTS_SOLID
    return;
  }

  if (node.visframe !== r_state.r_visframecount) {
    return;
  }

  // Use pre-allocated scratch array for maxs to avoid per-call allocation
  _cullBoxMaxs[0] = node.minmaxs[3];
  _cullBoxMaxs[1] = node.minmaxs[4];
  _cullBoxMaxs[2] = node.minmaxs[5];
  if (R_CullBox(node.minmaxs, _cullBoxMaxs)) {
    return;
  }

  // if a leaf node, draw stuff
  if (node.contents < 0) {
    const pleaf = node as mleaf_t; // C: pleaf = (mleaf_t *)node

    const framecount = r_state.r_framecount;
    if (pleaf.firstmarksurface && pleaf.nummarksurfaces) {
      for (let c = 0; c < pleaf.nummarksurfaces; c++) {
        pleaf.firstmarksurface[c].visframe = framecount;
      }
    }

    // deal with model fragments in this leaf
    const cl = r_bound.r_frame;
    if (pleaf.efrags && cl !== null) {
      cl.numvisedicts = R_StoreEfrags(
        pleaf.efrags,
        cl.visedicts,
        cl.numvisedicts,
        MAX_VISEDICTS,
        framecount,
      );
    }

    return;
  }

  // node is just a decision point, so go down the appropriate sides

  // find which side of the node we are on
  // not a leaf (C reads node->plane unchecked)
  const plane = (node as mnode_t).plane!;
  let dot;

  switch (plane.type) {
    case PLANE_X:
      dot = modelorg[0] - plane.dist;
      break;
    case PLANE_Y:
      dot = modelorg[1] - plane.dist;
      break;
    case PLANE_Z:
      dot = modelorg[2] - plane.dist;
      break;
    default:
      dot = dotProduct(modelorg, plane.normal) - plane.dist;
      break;
  }

  const side = dot >= 0 ? 0 : 1;

  // recurse down the children, front side first
  R_RecursiveWorldNode((node as mnode_t).children[side]);

  // draw stuff
  const c = (node as mnode_t).numsurfaces;

  if (c) {
    const cl_ref = r_bound.r_world;
    const worldmodel = cl_ref ? cl_ref.worldmodel : null;

    if (worldmodel && worldmodel.surfaces) {
      // Only render surfaces within the world model's surface range.
      // Submodel surfaces (triggers, doors, etc.) share the global
      // surfaces array but must not be drawn during world traversal.
      const worldSurfEnd = worldmodel.firstmodelsurface +
        worldmodel.nummodelsurfaces;
      // nothing in the loop writes these
      const framecount = r_state.r_framecount;
      const mirror = r_state.mirror;
      const mirrortexturenum = r_state.mirrortexturenum;

      for (let ci = 0; ci < c; ci++) {
        const surfIdx = (node as mnode_t).firstsurface + ci;
        if (surfIdx < worldmodel.firstmodelsurface || surfIdx >= worldSurfEnd) {
          continue;
        }

        const surf = worldmodel.surfaces[surfIdx];
        if (!surf) continue;

        if (surf.visframe !== framecount) {
          continue;
        }

        // don't backface underwater surfaces, because they warp
        if (
          !(surf.flags & SURF_UNDERWATER) &&
          ((dot < 0) !== !!(surf.flags & SURF_PLANEBACK))
        ) {
          continue; // wrong side
        }

        // if sorting by texture, just store it out
        if (gl_texsort.value) {
          // a world face has a texture (Mod_LoadTexinfo)
          const surfTexture = surf.texinfo?.texture ?? null;
          if (surfTexture === null) continue;
          if (
            !mirror ||
            // textures is set when there are surfaces
            surfTexture !== worldmodel.textures![mirrortexturenum]
          ) {
            surf.texturechain = surfTexture.texturechain;
            surfTexture.texturechain = surf;
          }
        } else if (surf.flags & SURF_DRAWSKY) {
          surf.texturechain = skychain;
          skychain = surf;
        } else if (surf.flags & SURF_DRAWTURB) {
          surf.texturechain = waterchain;
          waterchain = surf;
        } else {
          R_DrawSequentialPoly(surf);
        }
      }
    }
  }

  // recurse down the back side
  R_RecursiveWorldNode((node as mnode_t).children[side ? 0 : 1]);
}

// R_DrawWorld

export function R_DrawWorld(): void {
  const cl_ref = r_bound.r_world;
  if (!cl_ref || !cl_ref.worldmodel) return;
  // R_Init creates the world entity before any frame
  r_state.r_worldentity!.model = cl_ref.worldmodel;
  r_state.r_worldentity!.frame = 0;

  vectorCopy(r_refdef.vieworg, modelorg);
  GL_CheckAnisotropy();
  R_UpdateWorldTextureAnimations(); // reads the frame clock into r_clock
  GL_SetWaterWarpTime(R_WaterWarpTime(r_clock[1]));

  r_state.currenttexture = -1;

  // clear lightmap polys
  for (let i = 0; i < r_state.lightmap_count; i++) {
    lightmap_polys[i] = null;
  }

  // create world group if needed
  const root = R_EnsureWorldGroup();

  // Begin new water/sky frame: clear "this frame" set
  _waterMeshesThisFrame.clear();

  R_RemoveBrushEntityGroups();

  // Set currentRenderGroup to worldGroup for world surface rendering
  currentRenderGroup = root;

  R_RecursiveWorldNode(cl_ref.worldmodel.nodes![0]); // a loaded map has nodes

  // Update mesh visibility based on PVS (leaf visframe set by R_MarkLeaves)
  R_UpdateWorldVisibility();
  R_UpdateWaterBatches();

  DrawTextureChains();

  R_BlendLightmaps();
}

/**
 * Remove water/sky meshes that were in the scene last frame but not rendered
 * this frame. Called from R_RenderView after all water rendering is done.
 */
export function R_CleanupWaterMeshes(): void {
  for (const mesh of _waterMeshesInScene) {
    if (!_waterMeshesThisFrame.has(mesh)) {
      if (mesh.parent) mesh.parent.remove(mesh);
      _waterMeshesInScene.delete(mesh);
    }
  }
}

// DrawTextureChains

export function DrawTextureChains(): void {
  const cl_ref = r_bound.r_world;
  if (!cl_ref || !cl_ref.worldmodel) return;

  if (!gl_texsort.value) {
    if (skychain) {
      R_DrawSkyChain(skychain);
      skychain = null;
    }

    return;
  }

  const worldmodel = cl_ref.worldmodel;
  const mirrortexturenum = r_state.mirrortexturenum;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures![i]; // set when numtextures > 0
    if (!t) continue;

    let s = t.texturechain;
    if (!s) continue;

    // QuakeSpasm Sky_ProcessTextureChains: every sky texture's chain, not
    // only skytexturenum's (id's other sky chains reach EmitBothSkyLayers
    // through R_RenderBrushPoly, which here skips them). All sample the one
    // cloud pair, the last sky texture loaded (Sky_LoadTexture); Ironwail
    // keeps a pair per texture.
    if (s.flags & SURF_DRAWSKY) {
      R_DrawSkyChain(s);
    } else if (
      i === mirrortexturenum &&
      R_MirrorGate(r_mirroralpha.value, isXRActive())
    ) {
      R_MirrorChain(s);
    } else {
      if ((s.flags & SURF_DRAWTURB) && GL_WaterAlphaForSurface(s) !== 1.0) {
        continue; // draw translucent water later
      }

      for (; s; s = s.texturechain) {
        R_RenderBrushPoly(s);
      }
    }

    t.texturechain = null;
  }
}

// R_DrawWaterSurfaces

export function R_DrawWaterSurfaces(): void {
  const cl_ref = r_bound.r_world;
  R_ReadFrameClock();

  if (!R_AnyLiquidTranslucent() && gl_texsort.value) {
    return;
  }

  if (!gl_texsort.value) {
    if (!waterchain) {
      return;
    }

    for (let s: msurface_t | null = waterchain; s; s = s.texturechain) {
      if (s.polys && worldGroup) {
        R_DrawTurbSurface(s, s.texinfo?.texture ?? null, worldGroup); // a face
      }
    }

    waterchain = null;
  } else {
    // r_world.worldmodel is a getter: read it once, not per texture
    const worldmodel = cl_ref !== null ? cl_ref.worldmodel : null;
    if (worldmodel === null || worldmodel === undefined) return;

    for (let i = 0; i < worldmodel.numtextures; i++) {
      const t = worldmodel.textures![i]; // set when numtextures > 0
      if (!t) continue;

      let s = t.texturechain;
      if (!s) continue;

      if (!(s.flags & SURF_DRAWTURB)) {
        continue;
      }

      for (; s; s = s.texturechain) {
        if (s.polys && worldGroup) {
          R_DrawTurbSurface(s, t, worldGroup);
        }
      }

      t.texturechain = null;
    }
  }

  // R_DrawWorld uploaded the lightmaps before these were drawn: upload what
  // lit water changed this frame, not next
  if (R_LitWaterActive()) {
    R_BlendLightmaps();
  }
}

// R_MarkLeaves

// Cached buffer for r_novis solid visibility (matches C's static byte solid[4096])
let _markleaves_solid = new Uint8Array(4096);

export function R_MarkLeaves(): void {
  // r_world.worldmodel is a getter (cl_frame.ts cl_world): read it once, not
  // twice per leaf in the loop below.
  const worldmodel = r_bound.r_world !== null ?
    r_bound.r_world.worldmodel :
    null;
  if (worldmodel === null || worldmodel === undefined) return;

  if (r_state.r_oldviewleaf === r_state.r_viewleaf && !r_novis.value) {
    _visibilityNeedsUpdate = false;
    return;
  }

  if (r_state.mirror) {
    // Mirror rendering - keep visibility from main view, don't update
    _visibilityNeedsUpdate = false;
    return;
  }

  _visibilityNeedsUpdate = true;
  const visframecount = ++r_state.r_visframecount;
  r_state.r_oldviewleaf = r_state.r_viewleaf;

  let vis;
  if (r_novis.value || r_state.r_viewleaf == null) {
    // mark everything visible (also when r_viewleaf is null - player outside map)
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (_markleaves_solid.length < numBytes) {
      _markleaves_solid = new Uint8Array(numBytes);
    }

    _markleaves_solid.fill(0xff, 0, numBytes);
    vis = _markleaves_solid;
  } else {
    vis = Mod_LeafPVS(r_state.r_viewleaf, worldmodel);
  }

  if (!vis) return;

  for (let i = 0; i < worldmodel.numleafs; i++) {
    if (vis[i >> 3] & (1 << (i & 7))) {
      // a loaded map has leafs
      let node: mnode_t | mleaf_t | null = worldmodel.leafs![i + 1];
      if (!node) continue;

      while (node) {
        if (node.visframe === visframecount) {
          break;
        }
        node.visframe = visframecount;
        node = node.parent;
      }
    }
  }
}

// R_WarmupMeshes
//
// Web-only (gl_warmup.ts). Three.js builds a water or sky program the first
// time one is drawn, and the world's sky and water meshes only exist once a
// frame has drawn them. This returns one throwaway mesh per material the
// level's textures will use, with the geometry attributes the real meshes
// have, so gl_warmup.ts can compile their programs behind the loading
// plaque. The meshes are never added to the scene. The water materials are
// the ones DrawGLWaterPoly will use (cached by texture); the sky ones are
// the ones R_DrawSkyChain will use.

let _warmWaterGeometry: THREE.BufferGeometry | null = null;
let _warmWaterBatch: THREE.BatchedMesh | null = null;
let _warmSkyGeometry: THREE.BufferGeometry | null = null;
const _warmMeshes: THREE.Mesh[] = [];

function R_WarmupGeometry(withNormals: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(9), 3),
  );
  if (withNormals === true) {
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(9), 3),
    );
  }
  geometry.setAttribute(
    "uv",
    new THREE.BufferAttribute(new Float32Array(6), 2),
  );
  if (withNormals === true) {
    geometry.setAttribute(
      "uv1",
      new THREE.BufferAttribute(new Float32Array(6), 2),
    );
  }
  return geometry;
}

function R_WarmupMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export function R_WarmupMeshes(
  worldmodel: model_t | null | undefined,
): THREE.Mesh[] {
  _warmMeshes.length = 0;
  if (
    worldmodel === null || worldmodel === undefined ||
    worldmodel.textures === null || worldmodel.textures === undefined
  ) return _warmMeshes;

  let water: texture_t | null = null;
  let hasSky = false;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures[i];
    if (
      t === null || t === undefined || t.name === null || t.name === undefined
    ) continue;
    if (
      water === null && t.name.charCodeAt(0) === 42 && t.gl_texture !== null &&
      t.gl_texture !== undefined
    ) water = t; // '*'
    if (t.name.substring(0, 3) === "sky") hasSky = true;
  }

  if (water !== null) {
    if (_warmWaterGeometry === null) {
      _warmWaterGeometry = R_WarmupGeometry(true);
    }
    // the opaque and the r_wateralpha < 1 (transparent) variants
    _warmMeshes.push(
      R_WarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 1)),
    );
    _warmMeshes.push(
      R_WarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 0.5)),
    );
    // the world's liquids are BatchedMeshes with a FrontSide material (a
    // program of their own); the real batches cover the opaque variant
    if (_warmWaterBatch === null) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(9), 3),
      );
      // as R_WaterSurfaceGeometry's: BatchedMesh's shader needs it
      geometry.setAttribute(
        "normal",
        new THREE.BufferAttribute(new Float32Array(9), 3),
      );
      geometry.setAttribute(
        "uv",
        new THREE.BufferAttribute(new Float32Array(6), 2),
      );
      _warmWaterBatch = new THREE.BatchedMesh(1, 3, 0);
      _warmWaterBatch.frustumCulled = false;
      _warmWaterBatch.addInstance(_warmWaterBatch.addGeometry(geometry));
    }
    _warmWaterBatch.material = _getWaterMaterial(water, 0.5, true);
    _warmMeshes.push(_warmWaterBatch);
  }

  if (hasSky === true) {
    if (_warmSkyGeometry === null) _warmSkyGeometry = R_WarmupGeometry(false);
    R_EnsureSkyMaterials();
    const sky = Sky_GetSkyBox();
    _warmMeshes.push(
      R_WarmupMesh(
        _warmSkyGeometry,
        // R_EnsureSkyMaterials made solidSkyMaterial
        sky !== null ? R_SkyBoxMaterial(sky.cubemap) : solidSkyMaterial!,
      ),
    );
    if (sky === null && alphaSkyMaterial !== null) {
      _warmMeshes.push(R_WarmupMesh(_warmSkyGeometry, alphaSkyMaterial));
    }
  }

  return _warmMeshes;
}

// BuildSurfaceDisplayList
//
// Reconstructs polygon from BSP edges and computes texture coordinates.
// In Three.js, we build BufferGeometry instead of glpoly_t display lists.

export function BuildSurfaceDisplayList(fa: msurface_t, model: model_t): void {
  // the model, which C reads from currentmodel and r_pcurrentvertbase, is a
  // loaded brush model; Mod_LoadFaces gives every face a texinfo with a texture
  const pedges = model.edges!;
  const vertexes = model.vertexes!;
  const lnumverts = fa.numedges;
  // create glpoly_t equivalent
  const poly = {
    next: fa.polys,
    flags: fa.flags,
    numverts: lnumverts,
    verts: new Float32Array(lnumverts * VERTEXSIZE),
    chain: null,
  };

  fa.polys = poly;

  if (lnumverts > 0) {
    const info = fa.texinfo;
    const texture = info === null || info === undefined ? null : info.texture;
    if (info === null || info === undefined || texture === null) {
      throw new Error(
        "BuildSurfaceDisplayList: face without a texinfo texture",
      );
    }
    const vecS = info.vecs[0];
    const vecT = info.vecs[1];

    for (let i = 0; i < lnumverts; i++) {
      const lindex = model.surfedges![fa.firstedge + i];
      let vec;

      if (lindex > 0) {
        const r_pedge = pedges[lindex];
        vec = vertexes[r_pedge.v[0]].position;
      } else {
        const r_pedge = pedges[-lindex];
        vec = vertexes[r_pedge.v[1]].position;
      }

      // texture coordinates
      let s = dotProduct(vec, vecS) + vecS[3];
      s /= texture.width;

      let t = dotProduct(vec, vecT) + vecT[3];
      t /= texture.height;

      // QuakeSpasm r_brush.c BuildSurfaceDisplayList: Quake 64 texture shift
      if (texture.shift > 0) {
        s /= 2 * texture.shift;
        t /= 2 * texture.shift;
      }

      const vi = i * VERTEXSIZE;
      poly.verts[vi + 0] = vec[0];
      poly.verts[vi + 1] = vec[1];
      poly.verts[vi + 2] = vec[2];
      poly.verts[vi + 3] = s;
      poly.verts[vi + 4] = t;

      // lightmap texture coordinates
      s = dotProduct(vec, vecS) + vecS[3];
      const lm = fa.lmvecs;
      const step = 1 << fa.lmshift;
      if (lm != null) s = dotProduct(vec, lm[0]) + lm[0][3];
      s -= fa.texturemins[0];
      s += fa.light_s * step;
      s += step / 2;
      s /= BLOCK_WIDTH * step;

      t = dotProduct(vec, vecT) + vecT[3];
      if (lm != null) t = dotProduct(vec, lm[1]) + lm[1][3];
      t -= fa.texturemins[1];
      t += fa.light_t * step;
      t += step / 2;
      t /= BLOCK_HEIGHT * step;

      poly.verts[vi + 5] = s;
      poly.verts[vi + 6] = t;
    }
  }

  // remove co-linear points
  if (!gl_keeptjunctions.value && !(fa.flags & SURF_UNDERWATER)) {
    let numverts = poly.numverts;
    for (let i = 0; i < numverts; i++) {
      const prevIdx = ((i + numverts - 1) % numverts) * VERTEXSIZE;
      const thisIdx = i * VERTEXSIZE;
      const nextIdx = ((i + 1) % numverts) * VERTEXSIZE;

      // Use cached buffers to avoid per-iteration allocations (Golden Rule #4)
      const v1 = _colinear_v1;
      const v2 = _colinear_v2;

      v1[0] = poly.verts[thisIdx + 0] - poly.verts[prevIdx + 0];
      v1[1] = poly.verts[thisIdx + 1] - poly.verts[prevIdx + 1];
      v1[2] = poly.verts[thisIdx + 2] - poly.verts[prevIdx + 2];
      vectorNormalize(v1);

      v2[0] = poly.verts[nextIdx + 0] - poly.verts[prevIdx + 0];
      v2[1] = poly.verts[nextIdx + 1] - poly.verts[prevIdx + 1];
      v2[2] = poly.verts[nextIdx + 2] - poly.verts[prevIdx + 2];
      vectorNormalize(v2);

      const COLINEAR_EPSILON = 0.001;
      if (
        (Math.abs(v1[0] - v2[0]) <= COLINEAR_EPSILON) &&
        (Math.abs(v1[1] - v2[1]) <= COLINEAR_EPSILON) &&
        (Math.abs(v1[2] - v2[2]) <= COLINEAR_EPSILON)
      ) {
        // remove this vertex by shifting subsequent vertices
        for (let j = i + 1; j < numverts; j++) {
          for (let k = 0; k < VERTEXSIZE; k++) {
            poly.verts[(j - 1) * VERTEXSIZE + k] =
              poly.verts[j * VERTEXSIZE + k];
          }
        }

        numverts--;
        nColinElim++;
        i--;
      }
    }

    poly.numverts = numverts;
  }
}

// R_UpdateWorldVisibility
//
// Called each frame after R_MarkLeaves. Uses BatchedMesh.setVisibleAt() to
// toggle visibility. A surface is visible if ANY of its containing leaves
// is in the PVS (has visframe === r_visframecount). A batch with no visible
// instance is hidden whole (R_SetWorldBatchVisibility).

function R_UpdateWorldVisibility(): void {
  // Skip update if viewleaf hasn't changed (PVS is the same)
  if (!_visibilityNeedsUpdate) return;

  R_UpdateWorldBatchVisibility(r_state.r_visframecount);
}

export function GL_BuildLightmaps(): void {
  // a new map: reparse its worldspawn's liquid alpha (QS R_NewMap)
  R_ResetLiquidAlpha();

  const cl_ref = r_bound.r_world;
  if (!cl_ref) return;

  R_DisposeWorldBatches();

  // Force visibility update on first frame after map load
  _visibilityNeedsUpdate = true;

  R_DisposeTurbSkyMeshes();
  R_DisposeWaterMaterials();
  R_DisposeBrushEntities();
  R_DisposeSkyMaterials();
  R_DisposeLightmapAtlas();

  r_state.r_framecount = 1; // no dlightcache

  // set lightmap format -- use luminance (1 byte per texel), or RGBA for
  // .lit coloured lighting (QuakeSpasm keeps every map RGBA; this port only
  // those that need it). The blocks always hold 4 bytes a texel.
  let litfile = false;
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = cl_ref.model_precache ? cl_ref.model_precache[j] : null;
    if (!m) break;
    if (m.litfile === true) {
      litfile = true;
      break;
    }
  }

  R_SetLightmapFormat(litfile);

  // build lightmaps for all brush models
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = cl_ref.model_precache ? cl_ref.model_precache[j] : null;
    if (!m) break;
    if (m.name && m.name.charAt(0) === "*") {
      continue;
    }

    if (m.surfaces) {
      // Iterate ALL surfaces (m->numsurfaces), not just the world model's
      // own range. The world model's surfaces array includes submodel
      // surfaces (doors, platforms, buttons) which also need polys built.
      // This matches the original C: for (i=0; i<m->numsurfaces; i++)
      for (let i = 0; i < m.numsurfaces; i++) {
        GL_CreateSurfaceLightmap(m.surfaces[i]);

        if (m.surfaces[i].flags & SURF_DRAWTURB) {
          continue;
        }
        if (m.surfaces[i].flags & SURF_DRAWSKY) {
          continue;
        }

        BuildSurfaceDisplayList(m.surfaces[i], m);
      }
    }
  }

  R_BuildLightmapPlanes(cl_ref, litfile);

  R_UpdateLightmapUniforms();

  // Build cached meshes for all world surfaces (after lightmap textures are ready)
  R_BuildWorldMeshes();
}
