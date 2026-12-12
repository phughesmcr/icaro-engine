// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_sky.c
// surface-related refresh code: the world
// walk (rRecursiveWorldNode, rDrawWorld, drawTextureChains, rMarkLeaves),
// rRenderBrushPoly, rDrawSequentialPoly, rDrawWaterSurfaces,
// buildSurfaceDisplayList and glBuildLightmaps
//
// Its caches are in gl_lightmap.ts, gl_world_meshes.ts, gl_water.ts,
// gl_skychain.ts, gl_brush.ts and gl_mirrorchain.ts. rWarmupMeshes is
// web-only (gl_warmup.ts).

import * as THREE from "three";
import { skyGetSkyBox } from "./gl_sky.ts";
import { glSetWaterWarpTime } from "./gl_materials.ts";
import { MAX_MODELS, MAX_VISEDICTS } from "../core/common/engine_defs.ts";
import { rStoreEfrags } from "../core/draw/gl_refrag.ts";
import { rOrigin, rRefdef } from "../core/draw/render.ts";
// gl_rmain.c globals from their owners, not gl_rmain.ts, which imports this
// module: the cvars and glquake.h constants from glquake.ts, frustum culling
// and modelorg from gl_frustum.ts
import {
  gl_keeptjunctions,
  gl_texsort,
  r_drawworld,
  r_mirroralpha,
  r_novis,
} from "./glquake.ts";
import { modelorg, rCullBox } from "./gl_frustum.ts";
import { PLANE_X, PLANE_Y, PLANE_Z } from "../core/model/bspfile.ts";
import {
  type MLeaf,
  type MNode,
  type Model,
  type MSurface,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  type Texture,
  VERTEXSIZE,
} from "../core/model/mod_types.ts";
import {
  dotProduct,
  vectorCopy,
  vectorNormalize,
} from "../core/common/mathlib.ts";
import { modLeafPVS } from "../core/model/mod_shared.ts";
import { CONTENTS_SOLID } from "../core/model/bspfile.ts";
import { glCheckAnisotropy } from "./gl_model_upload.ts";
import { rMirrorGate } from "./gl_rmirror.ts";
import { isXRActive } from "../platform/vid_state.ts";
import { rState } from "./r_state.ts";
import { rBound } from "../core/draw/r_bind.ts";
import {
  rClock,
  rReadFrameClock,
  rTextureAnimationFrame,
  rWaterWarpTime,
} from "./gl_surf_anim.ts";
import {
  _waterMeshesInScene,
  _waterMeshesThisFrame,
  rDisposeTurbSkyMeshes,
  rEnsureWorldGroup,
  worldGroup,
} from "./gl_surf_state.ts";
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  glCreateSurfaceLightmap,
  lightmapPolys,
  rBlendLightmaps,
  rBuildLightmapPlanes,
  rDisposeLightmapAtlas,
  rRenderDynamicLightmaps,
  rSetLightmapFormat,
  rUpdateLightmapUniforms,
  rUpdateSurfaceLightmap,
} from "./gl_lightmap.ts";
import { r_stains, wipeStains } from "../core/client/part_stain.ts";
import { rMirrorChain } from "./gl_mirrorchain.ts";
import {
  rBuildWorldMeshes,
  rDisposeWorldBatches,
  rUpdateWorldBatchVisibility,
  rUpdateWorldTextureAnimations,
} from "./gl_world_meshes.ts";
import {
  _getWaterMaterial,
  glWaterAlphaForSurface,
  rAnyLiquidTranslucent,
  rDisposeWaterMaterials,
  rDrawTurbSurface,
  rLitWaterActive,
  rResetLiquidAlpha,
  rUpdateWaterBatches,
} from "./gl_water.ts";
import {
  alphaSkyMaterial,
  rDisposeSkyMaterials,
  rDrawSkyChain,
  rEnsureSkyMaterials,
  rSkyBoxMaterial,
  solidSkyMaterial,
} from "./gl_skychain.ts";
import { rDisposeBrushEntities, rRemoveBrushEntityGroups } from "./gl_brush.ts";

// Cached buffers for buildSurfaceDisplayList colinear elimination (Golden Rule #4)
const _colinearV1 = new Float32Array(3);
const _colinearV2 = new Float32Array(3);

// Flag to track if PVS changed and visibility needs update
let _visibilityNeedsUpdate = true;

// For gl_texsort 0
let skychain: MSurface | null = null;
let waterchain: MSurface | null = null;

// The turbsin table (gl_warp.c) is computed in R_PatchTurbVertexShader.

// external references
let nColinElim = 0;

// Pre-allocated scratch arrays to avoid per-frame allocations
const _cullBoxMaxs = new Float32Array(3); // for rCullBox in rRecursiveWorldNode

// Brush entity rendering support
// currentRenderGroup is the THREE.Group that surface renderers add meshes to.
// Defaults to worldGroup, but temporarily swapped to a brush entity group
// during rDrawBrushModel (equivalent of glPushMatrix/glPopMatrix).
let currentRenderGroup: THREE.Group | null = null;

// rDrawSequentialPoly
//
// Systems that have fast state and texture changes can just do everything
// as it passes with no need to sort

/** @see WinQuake/gl_rsurf.c R_DrawSequentialPoly */
export function rDrawSequentialPoly(s: MSurface): void {
  // normal lightmaped poly
  if (!(s.flags & (SURF_DRAWSKY | SURF_DRAWTURB | SURF_UNDERWATER))) {
    rRenderDynamicLightmaps(s);
    return;
  }

  // subdivided water surface warp
  if (s.flags & SURF_DRAWTURB) {
    const renderGroup = currentRenderGroup || worldGroup;
    if (s.polys && renderGroup) {
      // a drawn surface has a texture (loadTexinfo)
      const texture = s.texinfo?.texture ?? null;
      if (texture !== null) {
        rReadFrameClock(); // the engine sends turb surfaces to waterchain
        rDrawTurbSurface(
          s,
          rTextureAnimationFrame(texture, 0), // the world's frame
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
  // (the warp itself is in the world material: see drawGLWaterPoly)
  rRenderDynamicLightmaps(s);
}

// rRenderBrushPoly

/** @see WinQuake/gl_rsurf.c R_RenderBrushPoly */
export function rRenderBrushPoly(fa: MSurface): void {
  ++rState.cBrushPolys;

  if (fa.flags & SURF_DRAWSKY) {
    // Sky surfaces are rendered via skychain in rDrawSkyChain, not here
    return;
  }

  // a drawn surface has a texture (loadTexinfo)
  // (the clock is the one rDrawWorld read for this frame)
  // only the world draws through here, and its frame is 0 (rDrawWorld)
  const faTexture = fa.texinfo?.texture ?? null;
  if (faTexture === null) return;
  const t = rTextureAnimationFrame(faTexture, 0);

  if (fa.flags & SURF_DRAWTURB) {
    const renderGroup = currentRenderGroup || worldGroup;
    if (fa.polys && renderGroup) {
      rDrawTurbSurface(fa, t, renderGroup);
    }

    return;
  }

  // C draws the texture pass here: DrawGLWaterPoly for SURF_UNDERWATER,
  // else drawGLPoly. The port's world geometry is built once in
  // rBuildWorldMeshes, which makes that choice per surface.

  // add the poly to the proper lightmap chain
  if (fa.polys) {
    fa.polys.chain = lightmapPolys[fa.lightmaptexturenum];
    lightmapPolys[fa.lightmaptexturenum] = fa.polys;
  }

  rUpdateSurfaceLightmap(fa);
}

// rRecursiveWorldNode

/** @see WinQuake/gl_rsurf.c R_RecursiveWorldNode */
export function rRecursiveWorldNode(node: MNode | MLeaf | null): void {
  if (node === null) return;

  if (node.contents === -2) { // CONTENTS_SOLID
    return;
  }

  if (node.visframe !== rState.rVisFrameCount) {
    return;
  }

  // Use pre-allocated scratch array for maxs to avoid per-call allocation
  _cullBoxMaxs[0] = node.minmaxs[3];
  _cullBoxMaxs[1] = node.minmaxs[4];
  _cullBoxMaxs[2] = node.minmaxs[5];
  if (rCullBox(node.minmaxs, _cullBoxMaxs)) {
    return;
  }

  // if a leaf node, draw stuff
  if (node.contents < 0) {
    const pleaf = node as MLeaf; // C: pleaf = (mleaf_t *)node

    const framecount = rState.rFrameCount;
    if (pleaf.firstmarksurface && pleaf.nummarksurfaces) {
      for (let c = 0; c < pleaf.nummarksurfaces; c++) {
        pleaf.firstmarksurface[c].visframe = framecount;
      }
    }

    // deal with model fragments in this leaf
    const cl = rBound.rFrame;
    if (pleaf.efrags && cl !== null) {
      cl.numvisedicts = rStoreEfrags(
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
  const plane = (node as MNode).plane!;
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
  rRecursiveWorldNode((node as MNode).children[side]);

  // draw stuff
  const c = (node as MNode).numsurfaces;

  if (c) {
    const clRef = rBound.rWorld;
    const worldmodel = clRef ? clRef.worldmodel : null;

    if (worldmodel && worldmodel.surfaces) {
      // Only render surfaces within the world model's surface range.
      // Submodel surfaces (triggers, doors, etc.) share the global
      // surfaces array but must not be drawn during world traversal.
      const worldSurfEnd = worldmodel.firstmodelsurface +
        worldmodel.nummodelsurfaces;
      // nothing in the loop writes these
      const framecount = rState.rFrameCount;
      const mirror = rState.mirror;
      const mirrortexturenum = rState.mirrortexturenum;

      for (let ci = 0; ci < c; ci++) {
        const surfIdx = (node as MNode).firstsurface + ci;
        if (surfIdx < worldmodel.firstmodelsurface || surfIdx >= worldSurfEnd) {
          continue;
        }

        const surf = worldmodel.surfaces[surfIdx];
        if (surf === undefined) continue;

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
          // a world face has a texture (loadTexinfo)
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
          rDrawSequentialPoly(surf);
        }
      }
    }
  }

  // recurse down the back side
  rRecursiveWorldNode((node as MNode).children[side ? 0 : 1]);
}

/**
 * Whether the world's surfaces, water and sky are drawn: r_drawworld 0 hides
 * them, in single player only. Leaves are still marked and static entities
 * stored, so entities draw as before.
 * @see QuakeSpasm Quake/gl_rmain.c r_drawworld_cheatsafe
 */
export function rDrawWorldCheatSafe(
  drawworld: number,
  maxclients: number,
): boolean {
  return maxclients !== 1 || drawworld !== 0;
}

// rDrawWorld

/**
 * The world's surfaces, its water and its sky are all in the world group, so
 * r_drawworld 0 (rDrawWorldCheatSafe) hides that group once the walk has
 * stored the static entities, where QuakeSpasm returns early from
 * R_DrawWorld, R_DrawWorld_Water, Sky_ProcessTextureChains and
 * R_DrawWorld_ShowTris.
 * @see WinQuake/gl_rsurf.c R_DrawWorld
 * @see QuakeSpasm Quake/r_world.c R_DrawWorld
 */
export function rDrawWorld(): void {
  const clRef = rBound.rWorld;
  if (clRef === null || clRef.worldmodel === null) return;
  // rInit creates the world entity before any frame
  rState.rWorldEntity!.model = clRef.worldmodel;
  rState.rWorldEntity!.frame = 0;

  vectorCopy(rRefdef.vieworg, modelorg);
  glCheckAnisotropy();
  rUpdateWorldTextureAnimations(); // reads the frame clock into rClock
  glSetWaterWarpTime(rWaterWarpTime(rClock[1]));

  rState.currenttexture = -1;

  // clear lightmap polys
  for (let i = 0; i < rState.lightmapCount; i++) {
    lightmapPolys[i] = null;
  }

  // create world group if needed
  const root = rEnsureWorldGroup();
  // rHideWorld may have hidden it
  const cl = rBound.rFrame;
  root.visible = rDrawWorldCheatSafe(
    r_drawworld.value,
    cl !== null ? cl.maxclients : 1,
  );

  // Begin new water/sky frame: clear "this frame" set
  _waterMeshesThisFrame.clear();

  rRemoveBrushEntityGroups();

  // Set currentRenderGroup to worldGroup for world surface rendering
  currentRenderGroup = root;

  rRecursiveWorldNode(clRef.worldmodel.nodes![0]); // a loaded map has nodes

  // Update mesh visibility based on PVS (leaf visframe set by rMarkLeaves)
  rUpdateWorldVisibility();
  rUpdateWaterBatches();

  drawTextureChains();

  rBlendLightmaps();
}

/**
 * A view that doesn't draw the world (CSQC's VF_DRAWWORLD 0): nothing of the
 * last view stays in the scene. rDrawWorld brings the world back.
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderScene
 */
export function rHideWorld(): void {
  if (worldGroup !== null) worldGroup.visible = false;
  _waterMeshesThisFrame.clear(); // rCleanupWaterMeshes removes last frame's
  rRemoveBrushEntityGroups();
}

/**
 * Remove water/sky meshes that were in the scene last frame but not rendered
 * this frame. Called from rRenderView after all water rendering is done.
 */
export function rCleanupWaterMeshes(): void {
  for (const mesh of _waterMeshesInScene) {
    if (!_waterMeshesThisFrame.has(mesh)) {
      if (mesh.parent) mesh.parent.remove(mesh);
      _waterMeshesInScene.delete(mesh);
    }
  }
}

// drawTextureChains

/** @see WinQuake/gl_rsurf.c DrawTextureChains */
export function drawTextureChains(): void {
  const clRef = rBound.rWorld;
  if (clRef === null || clRef.worldmodel === null) return;

  if (!gl_texsort.value) {
    if (skychain) {
      rDrawSkyChain(skychain);
      skychain = null;
    }

    return;
  }

  const worldmodel = clRef.worldmodel;
  const mirrortexturenum = rState.mirrortexturenum;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures![i]; // set when numtextures > 0
    if (t === null) continue;

    let s = t.texturechain;
    if (s === null) continue;

    // QuakeSpasm Sky_ProcessTextureChains: every sky texture's chain, not
    // only skytexturenum's (id's other sky chains reach EmitBothSkyLayers
    // through R_RenderBrushPoly, which here skips them). All sample the one
    // cloud pair, the last sky texture loaded (Sky_LoadTexture); Ironwail
    // keeps a pair per texture.
    if (s.flags & SURF_DRAWSKY) {
      rDrawSkyChain(s);
    } else if (
      i === mirrortexturenum &&
      rMirrorGate(r_mirroralpha.value, isXRActive())
    ) {
      rMirrorChain(s);
    } else {
      if ((s.flags & SURF_DRAWTURB) && glWaterAlphaForSurface(s) !== 1.0) {
        continue; // draw translucent water later
      }

      for (; s; s = s.texturechain) {
        rRenderBrushPoly(s);
      }
    }

    t.texturechain = null;
  }
}

// rDrawWaterSurfaces

/** @see WinQuake/gl_rsurf.c R_DrawWaterSurfaces */
export function rDrawWaterSurfaces(): void {
  const clRef = rBound.rWorld;
  rReadFrameClock();

  if (!rAnyLiquidTranslucent() && gl_texsort.value) {
    return;
  }

  if (!gl_texsort.value) {
    if (waterchain === null) {
      return;
    }

    for (let s: MSurface | null = waterchain; s; s = s.texturechain) {
      if (s.polys && worldGroup) {
        rDrawTurbSurface(s, s.texinfo?.texture ?? null, worldGroup); // a face
      }
    }

    waterchain = null;
  } else {
    // rWorld.worldmodel is a getter: read it once, not per texture
    const worldmodel = clRef !== null ? clRef.worldmodel : null;
    if (worldmodel === null || worldmodel === undefined) return;

    for (let i = 0; i < worldmodel.numtextures; i++) {
      const t = worldmodel.textures![i]; // set when numtextures > 0
      if (t === null) continue;

      let s = t.texturechain;
      if (s === null) continue;

      if (!(s.flags & SURF_DRAWTURB)) {
        continue;
      }

      for (; s; s = s.texturechain) {
        if (s.polys && worldGroup) {
          rDrawTurbSurface(s, t, worldGroup);
        }
      }

      t.texturechain = null;
    }
  }

  // rDrawWorld uploaded the lightmaps before these were drawn: upload what
  // lit water changed this frame, not next
  if (rLitWaterActive()) {
    rBlendLightmaps();
  }
}

// rMarkLeaves

// Cached buffer for r_novis solid visibility (matches C's static byte solid[4096])
let _markleavesSolid = new Uint8Array(4096);

// The server sends the entities visible from a fat PVS (sv_main.ts svFatPVS):
// the leaves within 8 units of the eye, so a bob across a waterline doesn't
// drop one. A map that wasn't vised for transparent water has no leaf PVS
// that sees across its water surface, so with the eye just under or over one
// the client drew only the leaf's own side while the server's entities came
// from both: the world cut away behind a translucent surface (or at the
// waterline, with the 1/32 view offset, which can put the eye on the other
// side of the surface from the server's) and entities hanging in the void
// (Quake Info Pool bug list #127). QuakeSpasm and Ironwail (r_world.c
// R_MarkSurfaces) use the fat PVS of the view origin when the view leaf has a
// liquid surface ("nearwaterportal"); GLQuake's R_MarkLeaves, which this
// ported, never did.
let _portalLeaf: MLeaf | null = null;
let _portalResult = false;

/**
 * Whether the leaf holds a liquid surface (a water portal). Cached for the
 * last leaf asked about.
 * @see QuakeSpasm Quake/r_world.c R_MarkSurfaces nearwaterportal
 */
function rLeafNearWaterPortal(leaf: MLeaf): boolean {
  if (leaf === _portalLeaf) return _portalResult;
  let portal = false;
  const marks = leaf.firstmarksurface;
  if (marks !== 0) {
    for (let i = 0; i < leaf.nummarksurfaces; i++) {
      if ((marks[i].flags & SURF_DRAWTURB) !== 0) {
        portal = true;
        break;
      }
    }
  }
  _portalLeaf = leaf;
  _portalResult = portal;
  return portal;
}

let _fatpvs = new Uint8Array(4096);
let _fatbytes = 0;
// the fat PVS the leaves were last marked from, to skip marking again
let _lastfat = new Uint8Array(4096);

/**
 * Adds the PVS of every leaf within 8 units of org to _fatpvs.
 * @see WinQuake/sv_main.c SV_AddToFatPVS
 */
function rAddToFatPVS(
  org: Float32Array,
  node: MNode | MLeaf,
  worldmodel: Model,
): void {
  while (true) {
    if (node.contents < 0) {
      if (node.contents !== CONTENTS_SOLID) {
        const pvs = modLeafPVS(node as MLeaf, worldmodel);
        for (let i = 0; i < _fatbytes; i++) _fatpvs[i] |= pvs[i];
      }
      return;
    }

    const plane = (node as MNode).plane!;
    const d = dotProduct(org, plane.normal) - plane.dist;
    if (d > 8) {
      node = (node as MNode).children[0]!;
    } else if (d < -8) {
      node = (node as MNode).children[1]!;
    } else {
      rAddToFatPVS(org, (node as MNode).children[0]!, worldmodel);
      node = (node as MNode).children[1]!;
    }
  }
}

/**
 * The inclusive or of the PVS of all leaves within 8 units of org, in
 * _fatpvs (_fatbytes bytes). The client's own copy of the server's: it has
 * no sv.worldmodel when it plays on a remote server.
 * @see WinQuake/sv_main.c SV_FatPVS
 */
function rFatPVS(org: Float32Array, worldmodel: Model): void {
  _fatbytes = (worldmodel.numleafs + 31) >> 3;
  if (_fatpvs.length < _fatbytes) {
    _fatpvs = new Uint8Array(_fatbytes);
    _lastfat = new Uint8Array(_fatbytes);
  }
  _fatpvs.fill(0, 0, _fatbytes);
  rAddToFatPVS(org, worldmodel.nodes![0], worldmodel);
}

/** @see WinQuake/gl_rsurf.c R_MarkLeaves */
export function rMarkLeaves(): void {
  // rWorld.worldmodel is a getter (cl_frame.ts clWorld): read it once, not
  // twice per leaf in the loop below.
  const worldmodel = rBound.rWorld !== null ? rBound.rWorld.worldmodel : null;
  if (worldmodel === null || worldmodel === undefined) return;

  // The view origin's fat PVS depends on the origin, not only the leaf, so a
  // leaf with a liquid surface works it out every frame (a tree walk and an
  // or of a few PVSs) and marks again only when it changed.
  const portal = !r_novis.value && rState.rViewLeaf !== null &&
    rLeafNearWaterPortal(rState.rViewLeaf);
  if (rState.rOldViewLeaf === rState.rViewLeaf && !r_novis.value && !portal) {
    _visibilityNeedsUpdate = false;
    return;
  }

  if (rState.mirror) {
    // Mirror rendering - keep visibility from main view, don't update
    _visibilityNeedsUpdate = false;
    return;
  }

  let vis;
  if (portal) {
    rFatPVS(rOrigin, worldmodel);
    if (rState.rOldViewLeaf === rState.rViewLeaf) {
      let same = true;
      for (let i = 0; i < _fatbytes; i++) {
        if (_fatpvs[i] !== _lastfat[i]) {
          same = false;
          break;
        }
      }
      if (same) {
        _visibilityNeedsUpdate = false;
        return;
      }
    }
    _lastfat.set(_fatpvs.subarray(0, _fatbytes));
  }

  _visibilityNeedsUpdate = true;
  const visframecount = ++rState.rVisFrameCount;
  rState.rOldViewLeaf = rState.rViewLeaf;

  if (portal) {
    vis = _fatpvs;
  } else if (r_novis.value || rState.rViewLeaf == null) {
    // mark everything visible (also when rViewLeaf is null - player outside map)
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (_markleavesSolid.length < numBytes) {
      _markleavesSolid = new Uint8Array(numBytes);
    }

    _markleavesSolid.fill(0xff, 0, numBytes);
    vis = _markleavesSolid;
  } else {
    vis = modLeafPVS(rState.rViewLeaf, worldmodel);
  }

  if (!vis) return;

  for (let i = 0; i < worldmodel.numleafs; i++) {
    if (vis[i >> 3] & (1 << (i & 7))) {
      // a loaded map has leafs
      let node: MNode | MLeaf | null = worldmodel.leafs![i + 1];
      if (node === null || node === undefined) continue;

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

// rWarmupMeshes
//
// Web-only (gl_warmup.ts). Three.js builds a water or sky program the first
// time one is drawn, and the world's sky and water meshes only exist once a
// frame has drawn them. This returns one throwaway mesh per material the
// level's textures will use, with the geometry attributes the real meshes
// have, so gl_warmup.ts can compile their programs behind the loading
// plaque. The meshes are never added to the scene. The water materials are
// the ones drawGLWaterPoly will use (cached by texture); the sky ones are
// the ones rDrawSkyChain will use.

let _warmWaterGeometry: THREE.BufferGeometry | null = null;
let _warmWaterBatch: THREE.BatchedMesh | null = null;
let _warmSkyGeometry: THREE.BufferGeometry | null = null;
const _warmMeshes: THREE.Mesh[] = [];

function rWarmupGeometry(withNormals: boolean): THREE.BufferGeometry {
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

function rWarmupMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export function rWarmupMeshes(
  worldmodel: Model | null | undefined,
): THREE.Mesh[] {
  _warmMeshes.length = 0;
  if (
    worldmodel === null || worldmodel === undefined ||
    worldmodel.textures === null || worldmodel.textures === undefined
  ) return _warmMeshes;

  let water: Texture | null = null;
  let hasSky = false;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures[i];
    if (
      t === null || t === undefined || t.name === null || t.name === undefined
    ) continue;
    if (
      water === null && t.name.charCodeAt(0) === 42 && t.glTexture !== null &&
      t.glTexture !== undefined
    ) water = t; // '*'
    if (t.name.substring(0, 3) === "sky") hasSky = true;
  }

  if (water !== null) {
    if (_warmWaterGeometry === null) {
      _warmWaterGeometry = rWarmupGeometry(true);
    }
    // the opaque and the r_wateralpha < 1 (transparent) variants
    _warmMeshes.push(
      rWarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 1)),
    );
    _warmMeshes.push(
      rWarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 0.5)),
    );
    // the world's liquids are BatchedMeshes with a FrontSide material (a
    // program of their own); the real batches cover the opaque variant
    if (_warmWaterBatch === null) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(9), 3),
      );
      // as rWaterSurfaceGeometry's: BatchedMesh's shader needs it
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
    if (_warmSkyGeometry === null) _warmSkyGeometry = rWarmupGeometry(false);
    rEnsureSkyMaterials();
    const sky = skyGetSkyBox();
    _warmMeshes.push(
      rWarmupMesh(
        _warmSkyGeometry,
        // rEnsureSkyMaterials made solidSkyMaterial
        sky !== null ? rSkyBoxMaterial(sky.cubemap) : solidSkyMaterial!,
      ),
    );
    if (sky === null && alphaSkyMaterial !== null) {
      _warmMeshes.push(rWarmupMesh(_warmSkyGeometry, alphaSkyMaterial));
    }
  }

  return _warmMeshes;
}

// buildSurfaceDisplayList
//
// Reconstructs polygon from BSP edges and computes texture coordinates.
// In Three.js, we build BufferGeometry instead of GLPoly display lists.

/** @see WinQuake/gl_rsurf.c BuildSurfaceDisplayList */
export function buildSurfaceDisplayList(fa: MSurface, model: Model): void {
  // the model, which C reads from currentmodel and r_pcurrentvertbase, is a
  // loaded brush model; loadFaces gives every face a texinfo with a texture
  const pedges = model.edges!;
  const vertexes = model.vertexes!;
  const lnumverts = fa.numedges;
  // create GLPoly equivalent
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
        const rPedge = pedges[lindex];
        vec = vertexes[rPedge.v[0]].position;
      } else {
        const rPedge = pedges[-lindex];
        vec = vertexes[rPedge.v[1]].position;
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
      s += fa.lightS * step;
      s += step / 2;
      s /= BLOCK_WIDTH * step;

      t = dotProduct(vec, vecT) + vecT[3];
      if (lm != null) t = dotProduct(vec, lm[1]) + lm[1][3];
      t -= fa.texturemins[1];
      t += fa.lightT * step;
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
      const v1 = _colinearV1;
      const v2 = _colinearV2;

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

// rUpdateWorldVisibility
//
// Called each frame after rMarkLeaves. Uses BatchedMesh.setVisibleAt() to
// toggle visibility. A surface is visible if ANY of its containing leaves
// is in the PVS (has visframe === rVisFrameCount). A batch with no visible
// instance is hidden whole (rSetWorldBatchVisibility).

function rUpdateWorldVisibility(): void {
  // Skip update if viewleaf hasn't changed (PVS is the same)
  if (!_visibilityNeedsUpdate) return;

  rUpdateWorldBatchVisibility(rState.rVisFrameCount);
}

/** @see WinQuake/gl_rsurf.c GL_BuildLightmaps */
export function glBuildLightmaps(): void {
  // a new map: reparse its worldspawn's liquid alpha (QS R_NewMap)
  rResetLiquidAlpha();

  const clRef = rBound.rWorld;
  if (clRef === null) return;

  rDisposeWorldBatches();

  // Force visibility update on first frame after map load
  _visibilityNeedsUpdate = true;

  rDisposeTurbSkyMeshes();
  rDisposeWaterMaterials();
  rDisposeBrushEntities();
  rDisposeSkyMaterials();
  rDisposeLightmapAtlas();

  rState.rFrameCount = 1; // no dlightcache

  // set lightmap format -- use luminance (1 byte per texel), or RGBA for
  // .lit coloured lighting (QuakeSpasm keeps every map RGBA; this port only
  // those that need it). The blocks always hold 4 bytes a texel.
  let litfile = false;
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
    if (m === null || m === undefined) break;
    if (m.litfile === true) {
      litfile = true;
      break;
    }
  }

  // a new map's lightmaps carry no stain. With stains on, a map without
  // colour gets RGB planes, as FTE gives it one, so that they keep theirs
  wipeStains();
  const coloured = litfile || r_stains.value > 0;
  rSetLightmapFormat(coloured);

  // build lightmaps for all brush models
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = clRef.modelPrecache ? clRef.modelPrecache[j] : null;
    if (m === null || m === undefined) break;
    if (m.name && m.name.charAt(0) === "*") {
      continue;
    }

    if (m.surfaces) {
      // Iterate ALL surfaces (m->numsurfaces), not just the world model's
      // own range. The world model's surfaces array includes submodel
      // surfaces (doors, platforms, buttons) which also need polys built.
      // This matches the original C: for (i=0; i<m->numsurfaces; i++)
      for (let i = 0; i < m.numsurfaces; i++) {
        glCreateSurfaceLightmap(m.surfaces[i]);

        if (m.surfaces[i].flags & SURF_DRAWTURB) {
          continue;
        }
        if (m.surfaces[i].flags & SURF_DRAWSKY) {
          continue;
        }

        buildSurfaceDisplayList(m.surfaces[i], m);
      }
    }
  }

  rBuildLightmapPlanes(clRef, coloured);

  rUpdateLightmapUniforms();

  // Build cached meshes for all world surfaces (after lightmap textures are ready)
  rBuildWorldMeshes();
}
