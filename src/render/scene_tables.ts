// Origin: Icaro
// The tables the three.js backend's Scene allocates (three_scene.ts;
// docs/design/stage-6-contracts.md, Tables written each view): the particle
// pools, the view record, the world's visibility, the lightmaps' changes, the materials'
// frames, the light styles and the instances so far; each later stage 6 PR adds its own. Apart from the
// Scene so that the tables' readers (lightmap.ts, the particles) don't import
// the resources, which load the world (world_load.ts).

import type {
  LightmapChanges,
  LineList,
  MaterialFrames,
  ParticlePools,
  SceneTables,
  WorldVisibility,
} from "../platform/ports/scene_port.ts";
import { INSTANCE_CAPACITY, newInstanceTable } from "./frontend/instances.ts";
import { newCoronaList } from "./frontend/coronas.ts";
import { scenePolyList } from "./frontend/scene_poly.ts";
import { dLightStyleValue } from "./frontend/refdef.ts";
import { newViewRecord } from "./frontend/view_record.ts";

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
  lightmaps: { rects: new Int32Array(0), dirty: new Uint8Array(0) },
  materials: { texture: new Int32Array(0), alternate: new Int32Array(0) },
  styles: dLightStyleValue,
  coronas: newCoronaList(),
  polys: scenePolyList,
  lines: newLineList(),
};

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
 * (glBuildLightmaps). Allocates only when the map has more surfaces than any
 * before it.
 */
export function rSceneSizeWorld(numsurfaces: number): void {
  if (threeTables.world.surfaceVisible.length >= numsurfaces) return;
  threeTables.world = newWorldVisibility(numsurfaces);
}

/**
 * Sizes the lightmaps' changes for a map of `pages` lightmap pages
 * (glBuildLightmaps, once every surface is placed). Allocates only when the
 * map has more pages than any before it.
 */
export function rSceneSizeLightmaps(pages: number): void {
  if (threeTables.lightmaps.dirty.length >= pages) return;
  threeTables.lightmaps = {
    rects: new Int32Array(pages * 4),
    dirty: new Uint8Array(pages),
  };
}

/**
 * Sizes the world materials' frames for a map of `count` materials
 * (SceneResources.loadWorld). Allocates only when the map has more materials
 * than any before it.
 */
export function rSceneSizeMaterials(count: number): void {
  if (threeTables.materials.texture.length >= count) return;
  threeTables.materials = {
    texture: new Int32Array(count),
    alternate: new Int32Array(count),
  };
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
