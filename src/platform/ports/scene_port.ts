// Origin: Icaro
// The scene port (docs/design/stage-6-contracts.md, Rendering): what the
// three.js backend draws, as numbers, typed arrays and records, with no Quake
// structs. The backend implements Scene and allocates its tables; the
// front-end and fx/ write them. Types only. Each stage 6 renderer PR adds its
// tables; until the last, the backend still reads old state for the rest.

/** Legacy particles. Allocated once, at the particle limit. */
export interface ParticlePools {
  readonly position: Float32Array; // 3 per particle
  readonly color: Uint8Array; // rgba per particle, sRGB palette bytes
  count: number;
}

/**
 * Written each view; the backend allocates them and only reads them, during
 * its draw. Scripted particles and decals are not in the port: the backend
 * reads them from fx/.
 */
export interface SceneTables {
  /** Filled by fx.step at the frame's first screen view. */
  readonly particles: ParticlePools;
}

export interface Scene {
  /** Allocated by the backend. */
  readonly tables: SceneTables;
}
