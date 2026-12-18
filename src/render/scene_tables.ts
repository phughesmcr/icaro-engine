// Origin: Icaro
// The tables the three.js backend's Scene allocates (three_scene.ts). Apart from the
// Scene so that the tables' readers (lightmap.ts, the particles) don't import
// the resources, which load the world (world_load.ts).

import {
  BLOCK_HEIGHT,
  type LightmapChanges,
  type LineList,
  type MaterialFrames,
  type ParticlePools,
  type SceneTables,
  type WorldVisibility,
} from "../platform/ports/scene_port.ts";
import {
  dLightStyleValue,
  INSTANCE_CAPACITY,
  newCoronaList,
  newDlightList,
  newInstanceTable,
  newViewRecord,
  scenePolyList,
} from "./shared/tables.ts";

interface Tables extends SceneTables {
  particles: ParticlePools;
  world: WorldVisibility;
  lightmaps: LightmapChanges;
  materials: MaterialFrames;
}

function newParticlePools(limit: number): ParticlePools {
  return {
    position: new Float32Array(limit * 3),
    color: new Uint8Array(limit * 4),
    count: 0,
  };
}

/** The Scene's tables (three_scene.ts threeScene.tables). */
export const threeTables: Tables = {
  view: newViewRecord(),
  particles: newParticlePools(0),
  world: newWorldVisibility(0),
  instances: newInstanceTable(INSTANCE_CAPACITY),
  lightmaps: { rows: new Uint8Array(0), dirty: new Uint8Array(0) },
  materials: newMaterialFrames(0),
  styles: dLightStyleValue,
  coronas: newCoronaList(),
  dlights: newDlightList(),
  polys: scenePolyList,
  lines: newLineList(),
};

function newMaterialFrames(count: number): MaterialFrames {
  return {
    texture: new Int32Array(count),
    alternate: new Int32Array(count),
    alpha: new Float64Array(count),
    refracts: new Uint8Array(count),
  };
}

/** An empty line list, whose arrays are made when a debug view first asks. */
function newLineList(): LineList {
  const list = {
    position: new Float32Array(0),
    color: new Uint32Array(0),
    count: 0,
    reserve(n: number): void {
      if (n <= list.color.length) return;
      const { position, color } = list;
      list.position = new Float32Array(n * 6);
      list.color = new Uint32Array(n);
      list.position.set(position);
      list.color.set(color);
    },
  };
  return list;
}

/** The world's visibility for `numsurfaces` surfaces; its first draw shows it. */
function newWorldVisibility(numsurfaces: number): WorldVisibility {
  return {
    surfaceVisible: new Uint8Array(numsurfaces),
    visibleChanged: true,
    sky: { index: new Int32Array(numsurfaces), count: 0 },
    mirror: { index: new Int32Array(numsurfaces), count: 0 },
  };
}

/**
 * Sizes the world's visibility for a map of `numsurfaces` surfaces
 * (loadWorld). Allocates only when the map has more surfaces than any
 * before it.
 */
export function rSceneSizeWorld(numsurfaces: number): void {
  if (threeTables.world.surfaceVisible.length >= numsurfaces) return;
  threeTables.world = newWorldVisibility(numsurfaces);
}

/**
 * Sizes the lightmaps' changes for a map of `pages` lightmap pages
 * (loadWorld). Allocates only when the
 * map has more pages than any before it.
 */
export function rSceneSizeLightmaps(pages: number): void {
  if (threeTables.lightmaps.dirty.length >= pages) return;
  threeTables.lightmaps = {
    rows: new Uint8Array(pages * BLOCK_HEIGHT),
    dirty: new Uint8Array(pages),
  };
}

/**
 * Puts a descriptor's materials in the table from row `first` on, at the
 * frames of its load: the ones that don't animate keep them until the next
 * map's. Allocates only when the table has to grow, keeping the rows before
 * `first`.
 */
export function rSceneAddMaterials(
  first: number,
  frames: MaterialFrames,
): void {
  const count = first + frames.texture.length;
  if (threeTables.materials.texture.length < count) {
    const old = threeTables.materials;
    const grown = newMaterialFrames(count);
    grown.texture.set(old.texture);
    grown.alternate.set(old.alternate);
    grown.alpha.set(old.alpha);
    grown.refracts.set(old.refracts);
    threeTables.materials = grown;
  }
  const { texture, alternate, alpha, refracts } = threeTables.materials;
  texture.set(frames.texture, first);
  alternate.set(frames.alternate, first);
  alpha.set(frames.alpha, first);
  refracts.set(frames.refracts, first);
}

/**
 * Sizes the particle pools for `limit` particles (rInit, after -particles is
 * read). Allocates only when the limit changes; returns whether it did, so the
 * draw drops buffers that wrapped the old arrays.
 */
export function rSceneSizeParticles(limit: number): boolean {
  if (threeTables.particles.color.length === limit * 4) return false;
  threeTables.particles = newParticlePools(limit);
  return true;
}
