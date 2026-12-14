// Origin: Icaro
// The three.js backend's Scene (src/platform/ports/scene_port.ts) and the
// tables it allocates (docs/design/stage-6-contracts.md, Tables written each
// view). The texture and mesh resources (model_upload.ts), the particle
// pools, the world's visibility, the instances and readHeadPose so
// far; each later stage 6
// PR adds its own.

import type {
  ParticlePools,
  Scene,
  SceneTables,
  WorldVisibility,
} from "../platform/ports/scene_port.ts";
import { INSTANCE_CAPACITY, newInstanceTable } from "./frontend/instances.ts";
import { rReadHeadPose } from "./frustum.ts";
import { threeResources } from "./model_upload.ts";

interface Tables extends SceneTables {
  particles: ParticlePools;
  world: WorldVisibility;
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
};

export const threeScene: Scene = {
  resources: threeResources,
  tables,
  readHeadPose: rReadHeadPose,
};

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
 * Sizes the particle pools for `limit` particles (rInit, after -particles is
 * read). Allocates only when the limit changes; returns whether it did, so the
 * draw drops buffers that wrapped the old arrays.
 */
export function rSceneSizeParticles(limit: number): boolean {
  if (tables.particles.color.length === limit * 4) return false;
  tables.particles = newParticlePools(limit);
  return true;
}
