// Origin: WinQuake/gl_rsurf.c
// The brush models' solid geometry (doors, lifts, buttons, an ammo box's
// external .bsp), built at
// SceneResources.loadWorld from the front-end's WorldDesc: per model, one
// merged geometry per (texture, lightmap page), as rDrawBrushModel merged
// them per entity from the polygons. Every entity drawing a model shares its
// geometries; this table owns them and frees them at clearWorld.

import * as THREE from "three";
import type { Model, Texture } from "../sim/model/types.ts";
import type { WorldDesc } from "../platform/ports/scene_port.ts";
import { worldDescFirstRow, worldDescMaterial } from "./frontend/world_desc.ts";
import { rLightStylesAttribute } from "./surface_polys.ts";

/** One merged geometry of a brush model: its surfaces of one texture and page. */
export interface BrushModelGroup {
  readonly baseTex: Texture;
  /** baseTex's WorldDesc material (the view's material table); -1 for none */
  readonly material: number;
  readonly lmPage: number; // -1 none
  readonly geometry: THREE.BufferGeometry;
}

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
 * submodel and external model (desc's models 1 on; the world is batched), in
 * the order rDrawBrushModel built them: a group a (texture, page), in the
 * order its first surface comes, each holding its surfaces in order. Sky
 * and liquid surfaces are the brush sky's and liquids' (from the polygons).
 */
export function rBuildBrushModelMeshes(desc: WorldDesc): void {
  for (let m = 1; m < desc.numModels; m++) {
    const first = desc.modelFirstSurface[m];
    const count = desc.modelSurfaceCount[m];
    const materials: number[] = [];
    const pages: number[] = [];
    const rows: number[][] = [];
    for (let k = first; k < first + count; k++) {
      // none without a texture or a triangle, nor a brush model's sky or
      // liquid, which the brush sky and liquids draw (worldDescBuild)
      if (desc.vertexCount[k] === 0) continue;
      const material = desc.material[k]; // it has vertices, so a texture
      const page = desc.lmPage[k];
      let g = 0;
      while (
        g < materials.length &&
        (materials[g] !== material || pages[g] !== page)
      ) g++;
      if (g === materials.length) {
        materials.push(material);
        pages.push(page);
        rows.push([]);
      }
      rows[g].push(k);
    }
    const groups: BrushModelGroup[] = [];
    for (let g = 0; g < materials.length; g++) {
      const geometry = rBrushGroupGeometry(desc, rows[g]);
      _brushGeometries.add(geometry);
      const material = materials[g];
      const baseTex = worldDescMaterial(material);
      groups.push({ baseTex, material, lmPage: pages[g], geometry });
    }
    _brushModels.set(first, groups);
    _brushModelCounts.set(first, count);
  }
}

/**
 * The groups loadWorld built for `model`, a brush model of the loaded
 * world's descriptor, or null: the world itself, or a model of a file the
 * descriptor doesn't have (one precached after the map's load).
 */
export function rBrushModelGroups(model: Model): BrushModelGroup[] | null {
  const first = worldDescFirstRow(model);
  if (first < 0) return null;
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
}
