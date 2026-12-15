// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_brush.c; QuakeSpasm Quake/gl_warp.c
// The world's Quake side at map load (stage 6 PR 3c,
// docs/design/stage-6-contracts.md, "The world, written at map load"):
// buildSurfaceDisplayList turns each face into a GLPoly, and worldDescBuild
// writes the world model's solid surfaces and liquids as the WorldDesc the
// backend builds its world and water batches from (SceneResources.loadWorld):
// drawGLPoly's triangle list (rFillPolyArrays) or the warp polygons'
// (rFillWarpArrays), the light styles, the lightmap page and the leaf order.
// No three.js.

import type { MLeaf, Model, MSurface } from "../../sim/model/types.ts";
import {
  GLPoly,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  VERTEXSIZE,
} from "../../sim/model/types.ts";
import { CONTENTS_SOLID, MAXLIGHTMAPS } from "../../sim/model/bspfile.ts";
import { dotProduct, vectorNormalize } from "../../sim/mathlib.ts";
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  LM_DLIGHT,
  type MaterialRows,
  type SurfaceRows,
  WORLD_SURF_SKY,
  WORLD_SURF_TILED,
  WORLD_SURF_UNDERWATER,
  WORLD_SURF_WATER,
  type WorldDesc,
} from "../../platform/ports/scene_port.ts";
import {
  lightmapBytes,
  lightmapPlanes,
  lightmapShared,
  lightmapState,
} from "./lightmap.ts";
import { gl_keeptjunctions } from "./refdef.ts";
import { worldMaterialsAdd, worldMaterialsClear } from "./world_materials.ts";

/** A writable array of numbers: a typed array, or a three.js attribute's. */
type Numbers = { [index: number]: number };

// Cached buffers for buildSurfaceDisplayList colinear elimination (Golden Rule #4)
const _colinearV1 = new Float32Array(3);
const _colinearV2 = new Float32Array(3);

// external references
let nColinElim = 0;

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

/**
 * Writes drawGLPoly's non-indexed triangle list for p (numverts >= 3) into
 * the four attribute arrays, which hold at least (numverts - 2) * 3 vertices.
 * (nx, ny, nz) is the flat-shading normal.
 */
export function rFillPolyArrays(
  p: GLPoly,
  nx: number,
  ny: number,
  nz: number,
  positions: Numbers,
  normals: Numbers,
  uvs: Numbers,
  lmUvs: Numbers,
): void {
  // GLPoly stores verts as flat array: [x,y,z,s,t,ls,lt] per vertex
  // (buildSurfaceDisplayList's; only warp.ts builds per-vertex ones)
  const verts = p.verts as Float32Array;
  const numTriangles = p.numverts - 2;

  for (let i = 0; i < numTriangles; i++) {
    // triangle fan: vertex 0, i+2, i+1 (reversed winding for Three.js CCW front faces)
    const i0 = 0;
    const i1 = i + 2;
    const i2 = i + 1;

    // position (x, y, z)
    positions[i * 9 + 0] = verts[i0 * VERTEXSIZE + 0];
    positions[i * 9 + 1] = verts[i0 * VERTEXSIZE + 1];
    positions[i * 9 + 2] = verts[i0 * VERTEXSIZE + 2];

    positions[i * 9 + 3] = verts[i1 * VERTEXSIZE + 0];
    positions[i * 9 + 4] = verts[i1 * VERTEXSIZE + 1];
    positions[i * 9 + 5] = verts[i1 * VERTEXSIZE + 2];

    positions[i * 9 + 6] = verts[i2 * VERTEXSIZE + 0];
    positions[i * 9 + 7] = verts[i2 * VERTEXSIZE + 1];
    positions[i * 9 + 8] = verts[i2 * VERTEXSIZE + 2];

    // normals (same for all vertices - flat shading)
    normals[i * 9 + 0] = nx;
    normals[i * 9 + 1] = ny;
    normals[i * 9 + 2] = nz;

    normals[i * 9 + 3] = nx;
    normals[i * 9 + 4] = ny;
    normals[i * 9 + 5] = nz;

    normals[i * 9 + 6] = nx;
    normals[i * 9 + 7] = ny;
    normals[i * 9 + 8] = nz;

    // texture UVs (s, t) at offsets 3, 4
    uvs[i * 6 + 0] = verts[i0 * VERTEXSIZE + 3];
    uvs[i * 6 + 1] = verts[i0 * VERTEXSIZE + 4];

    uvs[i * 6 + 2] = verts[i1 * VERTEXSIZE + 3];
    uvs[i * 6 + 3] = verts[i1 * VERTEXSIZE + 4];

    uvs[i * 6 + 4] = verts[i2 * VERTEXSIZE + 3];
    uvs[i * 6 + 5] = verts[i2 * VERTEXSIZE + 4];

    // lightmap UVs (ls, lt) at offsets 5, 6
    lmUvs[i * 6 + 0] = verts[i0 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 1] = verts[i0 * VERTEXSIZE + 6];

    lmUvs[i * 6 + 2] = verts[i1 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 3] = verts[i1 * VERTEXSIZE + 6];

    lmUvs[i * 6 + 4] = verts[i2 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 5] = verts[i2 * VERTEXSIZE + 6];
  }
}

/**
 * The surface's four style bytes, for count vertices from first of a lmStyles
 * attribute: 255 from the first 255 on.
 */
export function rFillLightStyles(
  surf: MSurface,
  out: Numbers,
  first: number,
  count: number,
): void {
  let end = false;
  for (let k = 0; k < MAXLIGHTMAPS; k++) {
    const style: number = end ? 255 : surf.styles[k];
    end = style === 255;
    for (let v = first; v < first + count; v++) out[v * 4 + k] = style;
  }
}

/**
 * The rows of `surfaces`, after buildSurfaceDisplayList and
 * glCreateSurfaceLightmap have run on them, and the materials the table gets
 * from them (worldMaterialsAdd). Every surface has a row; one nothing draws
 * (no texture, no polygon or fewer than 3 vertices) has no vertices. A
 * liquid's vertices are its warp polygons' (rFillWarpArrays), with normals of
 * 0; a sky's are only positions (rFillSkyArrays). `material` is the table's
 * row. Allocates: once a map, and once for each model loaded after it.
 */
export function surfaceRowsBuild(
  surfaces: readonly (MSurface | null)[],
  tenths: number,
): SurfaceRows & MaterialRows {
  const numSurfaces = surfaces.length;
  const firstVertex = new Int32Array(numSurfaces);
  const vertexCount = new Int32Array(numSurfaces);
  const lmPage = new Int32Array(numSurfaces);
  const flags = new Uint8Array(numSurfaces);
  const plane = new Float32Array(numSurfaces * 4);

  // the vertices: drawGLPoly's triangle list of each solid surface
  let numVerts = 0;
  for (let k = 0; k < numSurfaces; k++) {
    const surf = surfaces[k];
    firstVertex[k] = numVerts;
    if (surf === null || surf === undefined) {
      lmPage[k] = -1;
      continue;
    }
    lmPage[k] = surf.lightmaptexturenum;
    let f = 0;
    if ((surf.flags & SURF_DRAWSKY) !== 0) f |= WORLD_SURF_SKY;
    if ((surf.flags & SURF_DRAWTURB) !== 0) f |= WORLD_SURF_WATER;
    if ((surf.flags & SURF_UNDERWATER) !== 0) f |= WORLD_SURF_UNDERWATER;
    if ((surf.flags & SURF_DRAWTILED) !== 0) f |= WORLD_SURF_TILED;
    flags[k] = f;
    const n = surfacePlaneNormal(surf);
    if (n !== null) {
      plane[k * 4] = n[0];
      plane[k * 4 + 1] = n[1];
      plane[k * 4 + 2] = n[2];
      const dist = surf.plane!.dist; // it has a normal
      plane[k * 4 + 3] = (surf.flags & SURF_PLANEBACK) !== 0 ? -dist : dist;
    }
    const p = surf.polys;
    if (p === null) continue;
    const info = surf.texinfo;
    if (info === null || info === undefined || info.texture === null) continue;
    if ((f & (WORLD_SURF_SKY | WORLD_SURF_WATER)) !== 0) {
      vertexCount[k] = rWarpVertexCount(surf);
    } else if (p.numverts >= 3) { // else drawGLPoly draws nothing
      vertexCount[k] = (p.numverts - 2) * 3;
    }
    numVerts += vertexCount[k];
  }

  const position = new Float32Array(numVerts * 3);
  const normal = new Float32Array(numVerts * 3);
  const uv = new Float32Array(numVerts * 2);
  const lmUv = new Float32Array(numVerts * 2);
  const lmStyles = new Uint8Array(numVerts * 4);
  for (let k = 0; k < numSurfaces; k++) {
    const count = vertexCount[k];
    if (count === 0) continue;
    const surf = surfaces[k]!; // it has vertices
    const v = firstVertex[k];
    rFillLightStyles(surf, lmStyles, v, count);
    if ((flags[k] & WORLD_SURF_SKY) !== 0) {
      rFillSkyArrays(surf, position.subarray(v * 3));
      continue;
    }
    if ((flags[k] & WORLD_SURF_WATER) !== 0) {
      rFillWarpArrays(
        surf,
        position.subarray(v * 3),
        uv.subarray(v * 2),
        lmUv.subarray(v * 2),
      );
      continue;
    }
    const n = surfacePlaneNormal(surf);
    rFillPolyArrays(
      surf.polys!, // counted above
      n !== null ? n[0] : 0,
      n !== null ? n[1] : 0,
      n !== null ? n[2] : 1,
      position.subarray(v * 3),
      normal.subarray(v * 3),
      uv.subarray(v * 2),
      lmUv.subarray(v * 2),
    );
  }

  const material = new Int32Array(numSurfaces);
  const materials = worldMaterialsAdd(surfaces, material, tenths);
  return {
    numVerts,
    numSurfaces,
    position,
    normal,
    uv,
    lmUv,
    lmStyles,
    firstVertex,
    vertexCount,
    lmPage,
    flags,
    material,
    plane,
    ...materials,
  };
}

/**
 * The WorldDesc of a loaded map's world model (surfaceRowsBuild), which
 * empties the material table first. `externals`, the external brush models
 * (worldDescExternals), follow the world's rows, a file after another, so
 * world surface k is row k. The materials' frames are those at `tenths`
 * (textureAnimationTenths). Remembers the files for worldDescFirstRow.
 * Allocates, once a map.
 */
export function worldDescBuild(
  model: Model,
  externals: readonly Model[] = [],
  tenths = 0,
): WorldDesc {
  const files = [model, ...externals];
  const bases: number[] = [];
  const surfaces: (MSurface | null)[] = [];
  for (const file of files) {
    bases.push(surfaces.length);
    const own = file.surfaces!; // a loaded brush model has surfaces
    for (let i = 0; i < file.numsurfaces; i++) surfaces.push(own[i] ?? null);
  }
  _descFiles = files;
  _descBases = bases;
  _descSurfaces = surfaces;
  worldMaterialsClear();
  const rows = surfaceRowsBuild(surfaces, tenths);
  const order = new Float64Array(surfaces.length).fill(-1);

  // the order: the first leaf, in leaf order, that lists the surface
  const indexOf = new Map<MSurface, number>();
  for (let k = 0; k < model.numsurfaces; k++) {
    const surf = surfaces[k];
    if (surf !== null) indexOf.set(surf, k);
  }
  const leafs = model.leafs;
  for (let l = 1; leafs !== null && l <= model.numleafs; l++) {
    const leaf: MLeaf | undefined = leafs[l];
    if (leaf === undefined || leaf === null) continue;
    // rBuildWorldMeshes listed no surface of a solid leaf
    if (leaf.contents === CONTENTS_SOLID) continue;
    const marks = leaf.firstmarksurface;
    if (marks === 0) continue; // none (loadLeafs)
    for (let j = 0; j < leaf.nummarksurfaces; j++) {
      const surf = marks[j];
      if (surf === null || surf === undefined) continue;
      const k = indexOf.get(surf);
      if (k !== undefined && order[k] < 0) order[k] = l * 16777216 + k;
    }
  }

  // the models: the world, then its inline submodels (Mod_LoadSubmodels),
  // then the external models, each its file's own model
  const submodels = model.submodels;
  const numInline = submodels !== null && model.numsubmodels > 0 ?
    model.numsubmodels :
    1;
  const numModels = numInline + externals.length;
  const modelFirstSurface = new Int32Array(numModels);
  const modelSurfaceCount = new Int32Array(numModels);
  if (submodels !== null && model.numsubmodels > 0) {
    for (let i = 0; i < numInline; i++) {
      modelFirstSurface[i] = submodels[i].firstface;
      modelSurfaceCount[i] = submodels[i].numfaces;
    }
  } else {
    modelFirstSurface[0] = model.firstmodelsurface;
    modelSurfaceCount[0] = model.nummodelsurfaces;
  }
  for (let i = 0; i < externals.length; i++) {
    const ext = externals[i];
    modelFirstSurface[numInline + i] = bases[i + 1] + ext.firstmodelsurface;
    modelSurfaceCount[numInline + i] = ext.nummodelsurfaces;
  }

  _descFirst = modelFirstSurface;
  _descCount = modelSurfaceCount;

  return {
    ...rows,
    order,
    numModels,
    modelFirstSurface,
    modelSurfaceCount,
    ...worldDescPlanes(),
    ...worldDescWarmup(model),
  };
}

const _noPlane = new Uint8Array(0);

/**
 * The lightmap pages rFillLightmapPlanes filled: the planes themselves, not
 * copies, since the front-end keeps writing them.
 */
function worldDescPlanes(): {
  numPages: number;
  monoLight: boolean;
  stylePlanes: Uint8Array[];
  dlightPlane: Uint8Array;
} {
  const numPages = lightmapState.count;
  const stylePlanes: Uint8Array[] = [];
  for (let p = 0; numPages > 0 && p < lightmapPlanes; p++) {
    stylePlanes.push(lightmapShared[p]!); // rFillLightmapPlanes made them
  }
  const dlightPlane = numPages > 0 ? lightmapShared[LM_DLIGHT]! : _noPlane;
  return {
    numPages,
    monoLight: lightmapBytes === 1,
    stylePlanes,
    dlightPlane,
  };
}

/**
 * What the warm-up compiles the map's liquids and sky for: they have no mesh
 * until a frame has drawn them. By name, so a texture no surface has counts.
 */
function worldDescWarmup(
  model: Model,
): { waterTexture: number; hasSky: boolean } {
  let waterTexture = -1;
  let hasSky = false;
  const { textures } = model;
  if (textures === null || textures === undefined) {
    return { waterTexture, hasSky };
  }
  for (let i = 0; i < model.numtextures; i++) {
    const t = textures[i];
    if (
      t === null || t === undefined || t.name === null || t.name === undefined
    ) continue;
    // one with no upload is -1 too, and the next liquid is taken
    if (waterTexture < 0 && t.name.startsWith("*")) waterTexture = t.glTexture;
    if (t.name.startsWith("sky")) hasSky = true;
  }
  return { waterTexture, hasSky };
}

// surfacePlaneNormal scratch (read before the next call)
const _planeNormal = new Float32Array(3);

/**
 * The flat-shading normal drawGLPoly takes for surf: its plane's normal,
 * flipped for SURF_PLANEBACK (the surface faces away from the plane), or
 * null without a plane.
 */
function surfacePlaneNormal(surf: MSurface): ArrayLike<number> | null {
  const plane = surf.plane;
  if (plane === null || plane === undefined) return null;
  const pn = plane.normal;
  if ((surf.flags & SURF_PLANEBACK) === 0) return pn;
  _planeNormal[0] = -pn[0];
  _planeNormal[1] = -pn[1];
  _planeNormal[2] = -pn[2];
  return _planeNormal;
}

/**
 * Frees the polygons of the solid surfaces `desc` gave vertices to, once
 * SceneResources.loadWorld has built from it the world batches (the surfaces
 * in a leaf) and the inline submodels' geometry (models 1 on): those hold the
 * only copy the renderer needs. A brush entity drawing the world model builds
 * them again (brush_models.ts brushModelDescBuild), but only a model's load
 * makes the liquids' and the sky's (warp.ts), so they stay for it, as does a
 * world surface in no leaf. `desc` is the last worldDescBuild's.
 */
export function worldDescReleasePolys(desc: WorldDesc): void {
  const surfaces = _descSurfaces;
  for (let m = 0; m < desc.numModels; m++) {
    const first = desc.modelFirstSurface[m];
    const end = first + desc.modelSurfaceCount[m];
    for (let k = first; k < end; k++) {
      if (desc.vertexCount[k] === 0) continue;
      // the world's batches hold only the surfaces in a leaf
      if (m === 0 && desc.order[k] < 0) continue;
      if ((desc.flags[k] & (WORLD_SURF_SKY | WORLD_SURF_WATER)) !== 0) continue;
      surfaces[k]!.polys = null; // it has vertices
    }
  }
}

// the last worldDescBuild's files (the world, then the externals), the row
// of each one's first surface, and every row's surface
let _descFiles: readonly Model[] = [];
let _descBases: readonly number[] = [];
let _descSurfaces: readonly (MSurface | null)[] = [];
// and each of its models' first row and surface count
let _descFirst = new Int32Array(0);
let _descCount = new Int32Array(0);

/**
 * The external brush models of a map's precache list, in its order: the
 * brush models of their own file (an ammo box's `.bsp`), which the world's
 * rows are followed by. `precache[1]` is the world.
 * @see WinQuake/gl_rsurf.c GL_BuildLightmaps
 */
export function worldDescExternals(
  precache: readonly (Model | null | undefined)[],
  world: Model,
): Model[] {
  const out: Model[] = [];
  for (let j = 1; j < precache.length; j++) {
    const m = precache[j];
    if (m === null || m === undefined) break; // as GL_BuildLightmaps
    if (m.surfaces === null || m.surfaces === undefined) continue; // not brush
    // the world and its inline submodels (`*n`) share the world's surfaces
    if (m.surfaces === world.surfaces) continue;
    out.push(m);
  }
  return out;
}

/**
 * The descriptor row of `model`'s first surface, or -1 when the backend has no
 * shared geometry of it from the last worldDescBuild: the world itself, which
 * is batched, a model of a file it didn't have, or one whose surfaces aren't a
 * model's there.
 */
export function worldDescFirstRow(model: Model): number {
  const surfaces = model.surfaces;
  if (surfaces === null || model === _descFiles[0]) return -1;
  for (let i = 0; i < _descFiles.length; i++) {
    if (_descFiles[i].surfaces !== surfaces) continue;
    const first = _descBases[i] + model.firstmodelsurface;
    for (let m = 1; m < _descFirst.length; m++) {
      if (_descFirst[m] === first && _descCount[m] === model.nummodelsurfaces) {
        return first;
      }
    }
    return -1;
  }
  return -1;
}

/** The rows of the last worldDescBuild: a later model's follow them. */
export function worldDescNumRows(): number {
  return _descSurfaces.length;
}

/**
 * Writes a sky surface's polygons (glPolyForUnlitSurface) as a triangle list
 * from the start of `positions`, in the winding the sky pass draws them:
 * triangle i is (v0, v_{i+1}, v_{i+2}). Only positions: the sky material
 * works out its s/t per fragment from the view direction.
 * @see WinQuake/gl_warp.c EmitSkyPolys
 */
export function rFillSkyArrays(surf: MSurface, positions: Float32Array): void {
  let o = 0;
  for (let p: GLPoly | null = surf.polys; p !== null; p = p.next) {
    for (let i = 2; i < p.numverts; i++) {
      skyVertex(p, 0, positions, o);
      skyVertex(p, i - 1, positions, o + 3);
      skyVertex(p, i, positions, o + 6);
      o += 9;
    }
  }
}

/** Copies vertex j of p's position to positions[o..o+2]. */
function skyVertex(
  p: GLPoly,
  j: number,
  positions: Float32Array,
  o: number,
): void {
  const verts = p.verts;
  if (verts instanceof Float32Array) {
    const vi = j * VERTEXSIZE;
    positions[o] = verts[vi];
    positions[o + 1] = verts[vi + 1];
    positions[o + 2] = verts[vi + 2];
  } else {
    const vert = verts[j];
    positions[o] = vert[0];
    positions[o + 1] = vert[1];
    positions[o + 2] = vert[2];
  }
}

/** The vertices of a sky's or liquid's polygons as a triangle list. */
export function rWarpVertexCount(surf: MSurface): number {
  let tris = 0;
  for (let p: GLPoly | null = surf.polys; p !== null; p = p.next) {
    if (p.numverts >= 3) tris += p.numverts - 2;
  }
  return tris * 3;
}

/**
 * Writes a liquid surface's warp polygons (warp.ts subdividePolygon) as
 * drawGLPoly's non-indexed triangle list, from the start of the arrays:
 * position, the unwarped s/t that the material's vertex shader turbulates, and
 * its lightmap coordinates as EmitWaterPolys computes them (read only for
 * a lit liquid). The surface needs a texinfo (worldDescBuild, the brush
 * liquids check it).
 * @see QuakeSpasm Quake/gl_warp.c DrawWaterPoly
 */
export function rFillWarpArrays(
  surf: MSurface,
  positions: Numbers,
  uvs: Numbers,
  lmUvs: Numbers | null,
): void {
  const info = surf.texinfo;
  if (info === null) {
    throw new Error("rFillWarpArrays: surface without a texinfo");
  }
  const step = 1 << surf.lmshift;
  const lm = surf.lmvecs; // a DECOUPLED_LM face's own, from the position
  const sOffset = info.vecs[0][3] - surf.texturemins[0] +
    surf.lightS * step + step / 2;
  const tOffset = info.vecs[1][3] - surf.texturemins[1] +
    surf.lightT * step + step / 2;

  let v = 0; // output vertex
  for (let p: GLPoly | null = surf.polys; p !== null; p = p.next) {
    const numverts = p.numverts;
    const flat = p.verts instanceof Float32Array;
    for (let i = 0; i < numverts - 2; i++) {
      // triangle fan: vertex 0, i+2, i+1 (rFillPolyArrays' winding)
      for (let c = 0; c < 3; c++) {
        const vi = c === 0 ? 0 : (c === 1 ? i + 2 : i + 1);
        let vx, vy, vz, os, ot;
        if (flat) {
          const f = p.verts as Float32Array;
          const o = vi * VERTEXSIZE;
          vx = f[o];
          vy = f[o + 1];
          vz = f[o + 2];
          os = f[o + 3];
          ot = f[o + 4];
        } else {
          const a = (p.verts as Float32Array[])[vi];
          vx = a[0];
          vy = a[1];
          vz = a[2];
          os = a[3];
          ot = a[4];
        }
        positions[v * 3] = vx;
        positions[v * 3 + 1] = vy;
        positions[v * 3 + 2] = vz;
        uvs[v * 2] = os;
        uvs[v * 2 + 1] = ot;
        if (lmUvs !== null) {
          // os/ot are the texture's s/t without the vecs[3] offset (warp.ts
          // subdividePolygon, as in C)
          const ls = lm == null ?
            os + sOffset :
            vx * lm[0][0] + vy * lm[0][1] + vz * lm[0][2] + lm[0][3] +
            surf.lightS * step + step / 2;
          const lt = lm == null ?
            ot + tOffset :
            vx * lm[1][0] + vy * lm[1][1] + vz * lm[1][2] + lm[1][3] +
            surf.lightT * step + step / 2;
          lmUvs[v * 2] = ls / (BLOCK_WIDTH * step);
          lmUvs[v * 2 + 1] = lt / (BLOCK_HEIGHT * step);
        }
        v++;
      }
    }
  }
}
