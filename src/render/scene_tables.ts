// Origin: Icaro
// The three.js backend's Scene (src/platform/ports/scene_port.ts) and the
// tables it allocates (docs/design/stage-6-contracts.md, Tables written each
// view). The texture and mesh resources (model_upload.ts), the particle
// pools, the world's visibility, the lightmaps' changes, the light styles, the
// instances and readHeadPose so far; each later stage 6 PR adds its own.

import type {
  LightmapChanges,
  ParticlePools,
  Scene,
  SceneTables,
  WorldVisibility,
} from "../platform/ports/scene_port.ts";
import { INSTANCE_CAPACITY, newInstanceTable } from "./frontend/instances.ts";
import { rReadHeadPose } from "./frustum.ts";
import { threeResources } from "./model_upload.ts";
import { dLightStyleValue } from "./frontend/refdef.ts";
import { playerSkinsBind } from "./frontend/player_skin.ts";

interface Tables extends SceneTables {
  particles: ParticlePools;
  world: WorldVisibility;
  lightmaps: LightmapChanges;
}

function newParticlePools(limit: number): ParticlePools {
  return {
    position: new Float32Array(limit * 3),
    color: new Uint8Array(limit * 4),
    count: 0,
  };
}

const tables: Tables = {
  particles: newParticlePools(0),
  world: { surfaceVisible: new Uint8Array(0) },
  instances: newInstanceTable(INSTANCE_CAPACITY),
  lightmaps: { rects: new Int32Array(0), dirty: new Uint8Array(0) },
  styles: dLightStyleValue,
};

export const threeScene: Scene = {
  resources: threeResources,
  tables,
  readHeadPose: rReadHeadPose,
};

// the instance fill makes the player skins with these
playerSkinsBind(threeResources);

/**
 * Sizes the world's visibility for a map of `numsurfaces` surfaces
 * (glBuildLightmaps). Allocates only when the map has more surfaces than any
 * before it.
 */
export function rSceneSizeWorld(numsurfaces: number): void {
  if (tables.world.surfaceVisible.length >= numsurfaces) return;
  tables.world = { surfaceVisible: new Uint8Array(numsurfaces) };
}

/**
 * Sizes the lightmaps' changes for a map of `pages` lightmap pages
 * (glBuildLightmaps, once every surface is placed). Allocates only when the
 * map has more pages than any before it.
 */
export function rSceneSizeLightmaps(pages: number): void {
  if (tables.lightmaps.dirty.length >= pages) return;
  tables.lightmaps = {
    rects: new Int32Array(pages * 4),
    dirty: new Uint8Array(pages),
  };
}

/**
 * Sizes the particle pools for `limit` particles (rInit, after -particles is
 * read). Allocates only when the limit changes; returns whether it did, so the
 * draw drops buffers that wrapped the old arrays.
 */
export function rSceneSizeParticles(limit: number): boolean {
  if (tables.particles.color.length === limit * 4) return false;
  tables.particles = newParticlePools(limit);
  return true;
}
