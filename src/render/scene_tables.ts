// Origin: Icaro
// The three.js backend's Scene (src/platform/ports/scene_port.ts) and the
// tables it allocates (docs/design/stage-6-contracts.md, Tables written each
// view). The texture resources (model_upload.ts) and the particle pools so
// far; each later stage 6 PR adds its own.

import type {
  ParticlePools,
  Scene,
  SceneTables,
} from "../platform/ports/scene_port.ts";
import { threeTextureResources } from "./model_upload.ts";

interface Tables extends SceneTables {
  particles: ParticlePools;
}

function newParticlePools(limit: number): ParticlePools {
  return {
    position: new Float32Array(limit * 3),
    color: new Uint8Array(limit * 4),
    count: 0,
  };
}

const tables: Tables = { particles: newParticlePools(0) };

export const threeScene: Scene = { resources: threeTextureResources, tables };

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
