// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_brush.c; QuakeSpasm Quake/gl_warp.c
// The world's Quake side at map load:
// buildSurfaceDisplayList turns each face into a GLPoly, and worldDescBuild
// writes the world model's solid surfaces and liquids as the WorldDesc the
// backend builds its world and water batches from (SceneResources.loadWorld):
// drawGLPoly's triangle list (rFillPolyArrays) or the warp polygons'
// (rFillWarpArrays), the light styles, the lightmap page and the leaf order.
// No three.js.

import type { Model } from "../../sim/model/types.ts";
import type { SurfaceTable } from "../../sim/model/types_brush.ts";
import {
  GLPoly,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  VERTEXSIZE,
} from "../../sim/model/types_brush.ts";
import { surfaceVertex } from "../../sim/model/types.ts";
import { CONTENTS_SOLID, MAXLIGHTMAPS } from "../../sim/model/bspfile.ts";
import { vectorNormalize } from "../../sim/mathlib.ts";
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  LM_DLIGHT,
  type MaterialRows,
  type StylePlaneSource,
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
  rStylePlaneSource,
} from "./lightmap.ts";
import { gl_keeptjunctions } from "./refdef.ts";
import { glPolyForUnlitSurface, glSubdivideSurface } from "./warp.ts";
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
// In Three.js, we build BufferGeometry instead of GLPoly display lists: the
// polygon is only a step to it.

/** @see WinQuake/gl_rsurf.c BuildSurfaceDisplayList */
export function buildSurfaceDisplayList(
  model: Model,
  surf: number,
  into: GLPoly | null = null,
): GLPoly {
  // the model, which C reads from currentmodel and r_pcurrentvertbase, is a
  // loaded brush model; loadFaces gives every face a texinfo with a texture
  const surfaces = model.surfaces!;
  const vertexes = model.vertexes!;
  const lnumverts = surfaces.numedges[surf];
  const poly = into ?? new GLPoly(lnumverts);
  poly.numverts = lnumverts;
  const verts = poly.verts;

  if (lnumverts > 0) {
    const texinfo = surfaces.texinfo[surf];
    const texture = model.texinfo!.texture[texinfo];
    if (texture === null) {
      throw new Error(
        "BuildSurfaceDisplayList: face without a texinfo texture",
      );
    }
    const vecs = model.texinfo!.vecs, u = texinfo * 8, v = u + 4;
    // a DECOUPLED_LM face has lightmap vectors of its own
    const lm = surfaces.lmvecs, lu = surf * 8, lv = lu + 4;
    const step = 1 << surfaces.lmshift[surf];

    for (let i = 0; i < lnumverts; i++) {
      const vertex = surfaceVertex(model, surf, i, 1);
      const x = vertexes[vertex];
      const y = vertexes[vertex + 1];
      const z = vertexes[vertex + 2];

      // texture coordinates
      const texS = x * vecs[u] + y * vecs[u + 1] + z * vecs[u + 2] +
        vecs[u + 3];
      const texT = x * vecs[v] + y * vecs[v + 1] + z * vecs[v + 2] +
        vecs[v + 3];
      let s = texS / texture.width;
      let t = texT / texture.height;

      // QuakeSpasm r_brush.c BuildSurfaceDisplayList: Quake 64 texture shift
      if (texture.shift > 0) {
        s /= 2 * texture.shift;
        t /= 2 * texture.shift;
      }

      const vi = i * VERTEXSIZE;
      verts[vi + 0] = x;
      verts[vi + 1] = y;
      verts[vi + 2] = z;
      verts[vi + 3] = s;
      verts[vi + 4] = t;

      // lightmap texture coordinates
      s = lm === null ?
        texS :
        x * lm[lu] + y * lm[lu + 1] + z * lm[lu + 2] + lm[lu + 3];
      s -= surfaces.texturemins[surf * 2];
      s += surfaces.lightS[surf] * step;
      s += step / 2;
      s /= BLOCK_WIDTH * step;

      t = lm === null ?
        texT :
        x * lm[lv] + y * lm[lv + 1] + z * lm[lv + 2] + lm[lv + 3];
      t -= surfaces.texturemins[surf * 2 + 1];
      t += surfaces.lightT[surf] * step;
      t += step / 2;
      t /= BLOCK_HEIGHT * step;

      verts[vi + 5] = s;
      verts[vi + 6] = t;
    }
  }

  // remove co-linear points
  if (
    !gl_keeptjunctions.value &&
    (surfaces.flags[surf] & SURF_UNDERWATER) === 0
  ) {
    let numverts = poly.numverts;
    for (let i = 0; i < numverts; i++) {
      const prevIdx = ((i + numverts - 1) % numverts) * VERTEXSIZE;
      const thisIdx = i * VERTEXSIZE;
      const nextIdx = ((i + 1) % numverts) * VERTEXSIZE;

      // Use cached buffers to avoid per-iteration allocations (Golden Rule #4)
      const v1 = _colinearV1;
      const v2 = _colinearV2;

      v1[0] = verts[thisIdx + 0] - verts[prevIdx + 0];
      v1[1] = verts[thisIdx + 1] - verts[prevIdx + 1];
      v1[2] = verts[thisIdx + 2] - verts[prevIdx + 2];
      vectorNormalize(v1);

      v2[0] = verts[nextIdx + 0] - verts[prevIdx + 0];
      v2[1] = verts[nextIdx + 1] - verts[prevIdx + 1];
      v2[2] = verts[nextIdx + 2] - verts[prevIdx + 2];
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
            verts[(j - 1) * VERTEXSIZE + k] = verts[j * VERTEXSIZE + k];
          }
        }

        numverts--;
        nColinElim++;
        i--;
      }
    }

    poly.numverts = numverts;
  }

  return poly;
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
  const verts = p.verts;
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
  surfaces: SurfaceTable,
  surf: number,
  out: Numbers,
  first: number,
  count: number,
): void {
  let end = false;
  for (let k = 0; k < MAXLIGHTMAPS; k++) {
    const style: number = end ? 255 : surfaces.styles[surf * MAXLIGHTMAPS + k];
    end = style === 255;
    for (let v = first; v < first + count; v++) out[v * 4 + k] = style;
  }
}

/** `count` surfaces of `model` from surface `first`. */
export interface SurfaceSpan {
  model: Model;
  first: number;
  count: number;
}

/**
 * Frees the vertex arrays of rows the backend has loaded. It holds copies, and
 * the arrays are the largest thing left to collect while the load still grows.
 */
export function surfaceRowsFree(rows: SurfaceRows): void {
  for (
    const array of [
      rows.position,
      rows.normal,
      rows.uv,
      rows.lmUv,
      rows.lmStyles,
    ]
  ) {
    (array.buffer as ArrayBuffer).transfer(0);
  }
}

/** Whether surface `surf`'s vertex count is bounded by its edges: not a liquid. */
function rowBounded(model: Model, surf: number): boolean {
  const surfaces = model.surfaces!;
  if (model.texinfo!.texture[surfaces.texinfo[surf]] === null) return false;
  return (surfaces.flags[surf] & (SURF_DRAWSKY | SURF_DRAWTURB)) !==
    SURF_DRAWTURB;
}

/** `array`'s buffer at `length` elements, the old one freed at once. */
function rResize(
  array: Float32Array | Uint8Array,
  length: number,
): ArrayBuffer {
  return (array.buffer as ArrayBuffer).transfer(
    length * array.BYTES_PER_ELEMENT,
  );
}

/**
 * The rows of the surfaces of `spans`, in their order, once
 * glCreateSurfaceLightmap has run on them, and the materials the table gets
 * from them (worldMaterialsAdd). Every surface has a row; one nothing draws
 * (no texture, or fewer than 3 vertices) has no vertices. A liquid's vertices
 * are its warp polygons' (rFillWarpArrays), with normals of 0; a sky's are only
 * positions (rFillSkyArrays). `material` is the table's row. Allocates: once a
 * map, and once for each model loaded after it.
 */
export function surfaceRowsBuild(
  spans: readonly SurfaceSpan[],
  tenths: number,
): SurfaceRows & MaterialRows {
  let numSurfaces = 0;
  for (const span of spans) numSurfaces += span.count;
  const firstVertex = new Int32Array(numSurfaces);
  const vertexCount = new Int32Array(numSurfaces);
  const lmPage = new Int32Array(numSurfaces);
  const flags = new Uint8Array(numSurfaces);
  const plane = new Float32Array(numSurfaces * 4);
  // Sized first for the walls and the sky, then grown for the liquids' warp
  // polygons as they are cut. No surface's polygons are kept: all of a big map's
  // at once take as much as its vertices do, at the load's peak.
  let solidLeft = 0; // the most the walls and sky still to come can take
  let maxEdges = 0;
  for (const { model, first, count } of spans) {
    const surfaces = model.surfaces!; // a brush model has all of these
    for (let surf = first; surf < first + count; surf++) {
      if (!rowBounded(model, surf)) continue;
      const edges = surfaces.numedges[surf];
      solidLeft += Math.max(edges - 2, 0) * 3;
      if (edges > maxEdges) maxEdges = edges;
    }
  }

  let capacity = solidLeft;
  let position = new Float32Array(capacity * 3);
  let normal = new Float32Array(capacity * 3);
  let uv = new Float32Array(capacity * 2);
  let lmUv = new Float32Array(capacity * 2);
  let lmStyles = new Uint8Array(capacity * 4);
  const scratch = new GLPoly(maxEdges);
  let numVerts = 0;
  let k = 0;
  for (const { model, first, count } of spans) {
    const surfaces = model.surfaces!;
    const planes = model.planes!;
    for (let surf = first; surf < first + count; surf++, k++) {
      const v = numVerts;
      firstVertex[k] = v;
      lmPage[k] = surfaces.lightmaptexturenum[surf];
      const surfflags = surfaces.flags[surf];
      let f = 0;
      if ((surfflags & SURF_DRAWSKY) !== 0) f |= WORLD_SURF_SKY;
      if ((surfflags & SURF_DRAWTURB) !== 0) f |= WORLD_SURF_WATER;
      if ((surfflags & SURF_UNDERWATER) !== 0) f |= WORLD_SURF_UNDERWATER;
      if ((surfflags & SURF_DRAWTILED) !== 0) f |= WORLD_SURF_TILED;
      flags[k] = f;

      // the flat-shading normal drawGLPoly takes: the plane's, flipped when
      // the surface faces away from it
      const p = surfaces.plane[surf];
      const back = (surfflags & SURF_PLANEBACK) !== 0;
      for (let j = 0; j < 3; j++) {
        const value = planes.normal[p * 3 + j];
        plane[k * 4 + j] = back ? -value : value;
      }
      plane[k * 4 + 3] = back ? -planes.dist[p] : planes.dist[p];

      if (model.texinfo!.texture[surfaces.texinfo[surf]] === null) continue;
      const sky = (surfflags & SURF_DRAWSKY) !== 0;
      const water = !sky && (surfflags & SURF_DRAWTURB) !== 0;
      // drawGLPoly's may drop colinear corners, so its bound can be slack
      if (rowBounded(model, surf)) {
        solidLeft -= Math.max(surfaces.numedges[surf] - 2, 0) * 3;
      }
      const poly = sky ?
        glPolyForUnlitSurface(model, surf) :
        water ?
        glSubdivideSurface(model, surf) :
        buildSurfaceDisplayList(model, surf, scratch);
      const n = rPolysVertexCount(poly);
      if (poly === null || n === 0) continue;
      if (numVerts + n + solidLeft > capacity) {
        capacity = Math.max(numVerts + n + solidLeft, capacity * 1.25 | 0);
        position = new Float32Array(rResize(position, capacity * 3));
        normal = new Float32Array(rResize(normal, capacity * 3));
        uv = new Float32Array(rResize(uv, capacity * 2));
        lmUv = new Float32Array(rResize(lmUv, capacity * 2));
        lmStyles = new Uint8Array(rResize(lmStyles, capacity * 4));
      }
      vertexCount[k] = n;
      numVerts += n;
      rFillLightStyles(surfaces, surf, lmStyles, v, n);
      if (sky) {
        rFillSkyArrays(poly, position.subarray(v * 3));
      } else if (water) {
        rFillWarpArrays(
          model,
          surf,
          poly,
          position.subarray(v * 3),
          uv.subarray(v * 2),
          lmUv.subarray(v * 2),
        );
      } else {
        rFillPolyArrays(
          poly,
          plane[k * 4],
          plane[k * 4 + 1],
          plane[k * 4 + 2],
          position.subarray(v * 3),
          normal.subarray(v * 3),
          uv.subarray(v * 2),
          lmUv.subarray(v * 2),
        );
      }
    }
  }

  const material = new Int32Array(numSurfaces);
  const materials = worldMaterialsAdd(spans, material, tenths);
  return {
    numVerts,
    numSurfaces,
    position: position.subarray(0, numVerts * 3),
    normal: normal.subarray(0, numVerts * 3),
    uv: uv.subarray(0, numVerts * 2),
    lmUv: lmUv.subarray(0, numVerts * 2),
    lmStyles: lmStyles.subarray(0, numVerts * 4),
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
  const spans: SurfaceSpan[] = [];
  let numRows = 0;
  for (const file of files) {
    bases.push(numRows);
    spans.push({ model: file, first: 0, count: file.numsurfaces });
    numRows += file.numsurfaces;
  }
  _descFiles = files;
  _descBases = bases;
  _descRows = numRows;
  worldMaterialsClear();
  const rows = surfaceRowsBuild(spans, tenths);
  const order = new Float64Array(numRows).fill(-1);

  // the order: the first leaf, in leaf order, that lists the surface
  const leafs = model.leafs!; // a loaded map has leafs
  const marks = model.marksurfaces!;
  for (let l = 1; l <= model.numleafs; l++) {
    // rBuildWorldMeshes listed no surface of a solid leaf
    if (leafs.contents[l] === CONTENTS_SOLID) continue;
    const end = leafs.firstmarksurface[l] + leafs.nummarksurfaces[l];
    for (let j = leafs.firstmarksurface[l]; j < end; j++) {
      const k = marks[j]; // the world's surfaces are the first rows
      if (order[k] < 0) order[k] = l * 16777216 + k;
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
  styleSource: StylePlaneSource;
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
    styleSource: rStylePlaneSource,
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

// the last worldDescBuild's files (the world, then the externals), the row
// of each one's first surface, and the number of rows
let _descFiles: readonly Model[] = [];
let _descBases: readonly number[] = [];
let _descRows = 0;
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
  return _descRows;
}

/**
 * Writes a sky surface's polygons (glPolyForUnlitSurface) as a triangle list
 * from the start of `positions`, in the winding the sky pass draws them:
 * triangle i is (v0, v_{i+1}, v_{i+2}). Only positions: the sky material
 * works out its s/t per fragment from the view direction.
 * @see WinQuake/gl_warp.c EmitSkyPolys
 */
export function rFillSkyArrays(polys: GLPoly, positions: Float32Array): void {
  let o = 0;
  for (let p: GLPoly | null = polys; p !== null; p = p.next) {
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
  const vi = j * VERTEXSIZE;
  positions[o] = p.verts[vi];
  positions[o + 1] = p.verts[vi + 1];
  positions[o + 2] = p.verts[vi + 2];
}

/** The vertices of a surface's polygons as a triangle list. */
function rPolysVertexCount(polys: GLPoly | null): number {
  let tris = 0;
  for (let p = polys; p !== null; p = p.next) {
    if (p.numverts >= 3) tris += p.numverts - 2; // else nothing is drawn
  }
  return tris * 3;
}

/**
 * Writes a liquid surface's warp polygons (glSubdivideSurface) as
 * drawGLPoly's non-indexed triangle list, from the start of the arrays:
 * position, the unwarped s/t that the material's vertex shader turbulates, and
 * its lightmap coordinates as EmitWaterPolys computes them (read only for
 * a lit liquid).
 * @see QuakeSpasm Quake/gl_warp.c DrawWaterPoly
 */
export function rFillWarpArrays(
  model: Model,
  surf: number,
  polys: GLPoly,
  positions: Numbers,
  uvs: Numbers,
  lmUvs: Numbers,
): void {
  const surfaces = model.surfaces!;
  const vecs = model.texinfo!.vecs, u = surfaces.texinfo[surf] * 8;
  const step = 1 << surfaces.lmshift[surf];
  // a DECOUPLED_LM face's own, from the position
  const lm = surfaces.lmvecs, lu = surf * 8, lv = lu + 4;
  const lightS = surfaces.lightS[surf], lightT = surfaces.lightT[surf];
  const sOffset = vecs[u + 3] - surfaces.texturemins[surf * 2] +
    lightS * step + step / 2;
  const tOffset = vecs[u + 7] - surfaces.texturemins[surf * 2 + 1] +
    lightT * step + step / 2;

  let v = 0; // output vertex
  for (let p: GLPoly | null = polys; p !== null; p = p.next) {
    const verts = p.verts;
    for (let i = 0; i < p.numverts - 2; i++) {
      // triangle fan: vertex 0, i+2, i+1 (rFillPolyArrays' winding)
      for (let c = 0; c < 3; c++) {
        const o = (c === 0 ? 0 : (c === 1 ? i + 2 : i + 1)) * VERTEXSIZE;
        const vx = verts[o], vy = verts[o + 1], vz = verts[o + 2];
        const os = verts[o + 3], ot = verts[o + 4];
        positions[v * 3] = vx;
        positions[v * 3 + 1] = vy;
        positions[v * 3 + 2] = vz;
        uvs[v * 2] = os;
        uvs[v * 2 + 1] = ot;
        // os/ot are the texture's s/t without the vecs[3] offset (warp.ts
        // warpMakePoly, as in C)
        const ls = lm === null ?
          os + sOffset :
          vx * lm[lu] + vy * lm[lu + 1] + vz * lm[lu + 2] + lm[lu + 3] +
          lightS * step + step / 2;
        const lt = lm === null ?
          ot + tOffset :
          vx * lm[lv] + vy * lm[lv + 1] + vz * lm[lv + 2] + lm[lv + 3] +
          lightT * step + step / 2;
        lmUvs[v * 2] = ls / (BLOCK_WIDTH * step);
        lmUvs[v * 2 + 1] = lt / (BLOCK_HEIGHT * step);
        v++;
      }
    }
  }
}
