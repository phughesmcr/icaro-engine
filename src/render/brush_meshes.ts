// Origin: WinQuake/gl_rsurf.c
// The inline brush models' solid geometry (doors, lifts, buttons), built at
// SceneResources.loadWorld from the front-end's WorldDesc: per model, one
// merged geometry per (texture, lightmap page), as rDrawBrushModel merged
// them per entity from the polygons. Every entity drawing a model shares its
// geometries; this table owns them and frees them at clearWorld.

import * as THREE from "three";
import type { Model, MSurface, Texture } from "../sim/model/types.ts";
import {
  WORLD_SURF_SKY,
  WORLD_SURF_WATER,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";
import { rLightStylesAttribute } from "./surface_polys.ts";

/** One merged geometry of a brush model: its surfaces of one texture and page. */
export interface BrushModelGroup {
  readonly baseTex: Texture;
  readonly lmPage: number; // -1 none
  readonly geometry: THREE.BufferGeometry;
}

// the world's surfaces the table's models index (null: none built)
let _brushSurfaces: MSurface[] | null = null;
// a model's first row -> its groups, and their surface count
const _brushModels = new Map<number, BrushModelGroup[]>();
const _brushModelCounts = new Map<number, number>();
const _brushGeometries = new Set<THREE.BufferGeometry>();

/**
 * The merged geometry of rows `rows` of `desc`: their triangle lists one after
 * another, as _mergeGLPolys wrote them from the polygons.
 */
function rBrushGroupGeometry(
  desc: WorldDesc,
  rows: number[],
): THREE.BufferGeometry {
  let count = 0;
  for (const k of rows) count += desc.vertexCount[k];
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const lmUv = new Float32Array(count * 2);
  const lmStyles = new Uint8Array(count * 4);
  let o = 0;
  for (const k of rows) {
    const first = desc.firstVertex[k];
    const end = first + desc.vertexCount[k];
    position.set(desc.position.subarray(first * 3, end * 3), o * 3);
    normal.set(desc.normal.subarray(first * 3, end * 3), o * 3);
    uv.set(desc.uv.subarray(first * 2, end * 2), o * 2);
    lmUv.set(desc.lmUv.subarray(first * 2, end * 2), o * 2);
    lmStyles.set(desc.lmStyles.subarray(first * 4, end * 4), o * 4);
    o += end - first;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUv, 2));
  geometry.setAttribute("lmStyles", rLightStylesAttribute(lmStyles));
  return geometry;
}

/**
 * SceneResources.loadWorld's brush models: the groups of each inline
 * submodel of `worldmodel` (desc's models 1 on; the world is batched), in
 * the order rDrawBrushModel built them: a group a (texture, page), in the
 * order its first surface comes, each holding its surfaces in order. Sky
 * and liquid surfaces are the brush sky's and liquids' (from the polygons).
 */
export function rBuildBrushModelMeshes(
  worldmodel: Model,
  desc: WorldDesc,
): void {
  const surfaces = worldmodel.surfaces;
  if (surfaces === null) return;
  _brushSurfaces = surfaces;
  for (let m = 1; m < desc.numModels; m++) {
    const first = desc.modelFirstSurface[m];
    const count = desc.modelSurfaceCount[m];
    const textures: Texture[] = [];
    const pages: number[] = [];
    const rows: number[][] = [];
    for (let k = first; k < first + count; k++) {
      if ((desc.flags[k] & (WORLD_SURF_SKY | WORLD_SURF_WATER)) !== 0) continue;
      // none without a texture or a triangle (worldDescBuild)
      if (desc.vertexCount[k] === 0) continue;
      const baseTex = surfaces[k].texinfo!.texture!;
      const page = desc.lmPage[k];
      let g = 0;
      while (
        g < textures.length && (textures[g] !== baseTex || pages[g] !== page)
      ) g++;
      if (g === textures.length) {
        textures.push(baseTex);
        pages.push(page);
        rows.push([]);
      }
      rows[g].push(k);
    }
    const groups: BrushModelGroup[] = [];
    for (let g = 0; g < textures.length; g++) {
      const geometry = rBrushGroupGeometry(desc, rows[g]);
      _brushGeometries.add(geometry);
      groups.push({ baseTex: textures[g], lmPage: pages[g], geometry });
    }
    _brushModels.set(first, groups);
    _brushModelCounts.set(first, count);
  }
}

/**
 * The groups loadWorld built for `model`, an inline submodel of the loaded
 * world, or null: the world itself, or a model of another file.
 */
export function rBrushModelGroups(model: Model): BrushModelGroup[] | null {
  if (_brushSurfaces === null || model.surfaces !== _brushSurfaces) {
    return null;
  }
  const first = model.firstmodelsurface;
  if (_brushModelCounts.get(first) !== model.nummodelsurfaces) return null;
  return _brushModels.get(first) ?? null;
}

/** Whether the table owns `geometry` (rDisposeBrushGroup leaves it). */
export function rIsBrushModelGeometry(geometry: THREE.BufferGeometry): boolean {
  return _brushGeometries.has(geometry);
}

/** SceneResources.clearWorld: frees every geometry the table holds. */
export function rDisposeBrushModelMeshes(): void {
  for (const geometry of _brushGeometries) geometry.dispose();
  _brushGeometries.clear();
  _brushModels.clear();
  _brushModelCounts.clear();
  _brushSurfaces = null;
}
