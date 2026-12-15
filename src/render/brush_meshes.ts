// Origin: WinQuake/gl_rsurf.c
// The brush models' geometry (doors, lifts, buttons, an ammo box's external
// .bsp), built from the front-end's descriptor rows: at SceneResources.loadWorld
// for the models the map loads, at loadBrushModel for one it draws later. Per
// model: a merged geometry per (texture, lightmap page) of its solid surfaces
// and of its liquids, and its sky faces. Every entity drawing a model shares
// its geometries; this table owns them and frees them at clearWorld.

import * as THREE from "three";
import {
  type MaterialRows,
  type SurfaceRows,
  WORLD_MATERIAL_ALTERNATE,
  WORLD_MATERIAL_CYCLE,
  WORLD_SURF_SKY,
  WORLD_SURF_TILED,
  WORLD_SURF_WATER,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";
import { rLightStylesAttribute } from "./lightmap.ts";

/** One merged geometry of a brush model: its surfaces of one texture and page. */
export interface BrushModelGroup {
  /** its row in the view's material table */
  readonly material: number;
  /** its texture depends on the time or the entity's frame */
  readonly animated: boolean;
  /** -1 none, as for a liquid drawn without one */
  readonly lmPage: number;
  readonly geometry: THREE.BufferGeometry;
}

/** A sky face of a brush model, in the model's space. */
export interface BrushSkyFace {
  readonly position: Float32Array; // triangle list
  /** Normal and distance; the face shows to the positive side. */
  readonly plane: Float32Array;
}

/** What the entities drawing one brush model share. */
export interface BrushModelMeshes {
  readonly solid: readonly BrushModelGroup[];
  readonly liquids: readonly BrushModelGroup[];
  readonly sky: readonly BrushSkyFace[];
}

// by the model's first row (the instance table's firstSurface)
const _brushModels = new Map<number, BrushModelMeshes>();
const _brushGeometries = new Set<THREE.BufferGeometry>();
// which of the material table's textures animate (a later model's rows name
// an earlier descriptor's materials too)
const _materialAnimated: boolean[] = [];

/** The surfaces of one group being collected. */
interface GroupRows {
  readonly material: number;
  readonly lmPage: number;
  readonly rows: number[];
}

function addRow(
  groups: GroupRows[],
  material: number,
  lmPage: number,
  row: number,
): void {
  let group = groups.find((g) =>
    g.material === material && g.lmPage === lmPage
  );
  if (group === undefined) {
    group = { material, lmPage, rows: [] };
    groups.push(group);
  }
  group.rows.push(row);
}

/** The vertices of `rows` in `data`, `size` values each, one after another. */
function gather<T extends Float32Array | Uint8Array>(
  desc: SurfaceRows,
  rows: readonly number[],
  data: T,
  size: number,
  out: T,
): T {
  let o = 0;
  for (const k of rows) {
    const first = desc.firstVertex[k] * size;
    const end = first + desc.vertexCount[k] * size;
    out.set(data.subarray(first, end), o);
    o += end - first;
  }
  return out;
}

/**
 * The merged geometry of rows `rows` of `desc`: their triangle lists one after
 * another, as id drew the polygons. A liquid has no normals, and no lightmap
 * coordinates when it isn't `lit`.
 */
function rBrushGroupGeometry(
  desc: SurfaceRows,
  rows: readonly number[],
  solid: boolean,
  lit: boolean,
): THREE.BufferGeometry {
  let count = 0;
  for (const k of rows) count += desc.vertexCount[k];
  const floats = (data: Float32Array, size: number) =>
    new THREE.BufferAttribute(
      gather(desc, rows, data, size, new Float32Array(count * size)),
      size,
    );
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", floats(desc.position, 3));
  if (solid) geometry.setAttribute("normal", floats(desc.normal, 3));
  geometry.setAttribute("uv", floats(desc.uv, 2));
  if (lit) {
    geometry.setAttribute("uv1", floats(desc.lmUv, 2));
    geometry.setAttribute(
      "lmStyles",
      rLightStylesAttribute(
        gather(desc, rows, desc.lmStyles, 4, new Uint8Array(count * 4)),
      ),
    );
  }
  return geometry;
}

/** Takes a descriptor's materials, the table's from row `first` on. */
export function rAddBrushMaterials(first: number, desc: MaterialRows): void {
  for (let i = 0; i < desc.numMaterials; i++) {
    _materialAnimated[first + i] = (desc.materialFlags[i] &
      (WORLD_MATERIAL_CYCLE | WORLD_MATERIAL_ALTERNATE)) !== 0;
  }
}

/**
 * SceneResources.loadWorld's brush models: each inline submodel and external
 * model (desc's models 1 on; the world is batched).
 */
export function rBuildBrushModelMeshes(desc: WorldDesc): void {
  for (let m = 1; m < desc.numModels; m++) {
    const first = desc.modelFirstSurface[m];
    rBuildBrushMeshes(desc, first, desc.modelSurfaceCount[m], first);
  }
}

/**
 * The meshes of one model, rows `first` to `first + count` of `desc`, for the
 * entities whose firstSurface is `firstSurface`. The groups, a (texture, page)
 * each, are in the order the rows first show them.
 */
export function rBuildBrushMeshes(
  desc: SurfaceRows,
  first: number,
  count: number,
  firstSurface: number,
): void {
  // a model without surfaces shares its first row with the next one
  if (count === 0) return;
  const solid: GroupRows[] = [];
  const liquids: GroupRows[] = [];
  const sky: BrushSkyFace[] = [];
  for (let k = first; k < first + count; k++) {
    const vertexCount = desc.vertexCount[k];
    if (vertexCount === 0) continue; // no texture or no triangle
    const flags = desc.flags[k];
    if ((flags & WORLD_SURF_SKY) !== 0) {
      const v = desc.firstVertex[k];
      sky.push({
        position: desc.position.slice(v * 3, (v + vertexCount) * 3),
        plane: desc.plane.slice(k * 4, k * 4 + 4),
      });
      continue;
    }
    const water = (flags & WORLD_SURF_WATER) !== 0;
    const page = water && (flags & WORLD_SURF_TILED) !== 0 ?
      -1 :
      desc.lmPage[k];
    addRow(water ? liquids : solid, desc.material[k], page, k);
  }

  const build = (group: GroupRows, isSolid: boolean): BrushModelGroup => {
    const { material, lmPage, rows } = group;
    const geometry = rBrushGroupGeometry(
      desc,
      rows,
      isSolid,
      isSolid || lmPage >= 0,
    );
    _brushGeometries.add(geometry);
    return {
      material,
      animated: _materialAnimated[material],
      lmPage,
      geometry,
    };
  };
  _brushModels.set(firstSurface, {
    solid: solid.map((group) => build(group, true)),
    liquids: liquids.map((group) => build(group, false)),
    sky,
  });
}

/**
 * The meshes of the model whose first row is `firstSurface`, or null for one
 * with no surfaces (-1).
 */
export function rBrushModelMeshes(
  firstSurface: number,
): BrushModelMeshes | null {
  return _brushModels.get(firstSurface) ?? null;
}

/** SceneResources.clearWorld: frees every geometry the table holds. */
export function rDisposeBrushModelMeshes(): void {
  for (const geometry of _brushGeometries) geometry.dispose();
  _brushGeometries.clear();
  _brushModels.clear();
  _materialAnimated.length = 0;
}
