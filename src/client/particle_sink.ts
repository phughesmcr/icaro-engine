// Origin: Icaro
// The particle effects the client spawns while parsing and relinking
// (r_part.c's R_* spawners). client/ may not import fx/, so the interface is
// here, on the consumer's side; the browser's compose installs fx's
// implementation (docs/design/stage-6-contracts.md, Particles).

import type { Entity } from "../sim/entity_types.ts";

/** Effects the client spawns while parsing and relinking (r_part.c). */
export interface ParticleSink {
  runParticleEffect(
    org: Float32Array,
    dir: Float32Array,
    color: number,
    count: number,
  ): void;
  rocketTrail(start: Float32Array, end: Float32Array, type: number): void;
  entityParticles(ent: Entity): void;
  particleExplosion(org: Float32Array): void;
  particleExplosion2(
    org: Float32Array,
    colorStart: number,
    colorLength: number,
  ): void;
  blobExplosion(org: Float32Array): void;
  lavaSplash(org: Float32Array): void;
  teleportSplash(org: Float32Array): void;
  /** DarkPlaces rain or snow in a box (particle_script.ts) */
  particleWeather(
    mins: Float32Array,
    maxs: Float32Array,
    dir: Float32Array,
    count: number,
    colour: number,
    effect: "rain" | "snow",
  ): void;
  clear(): void; // rClearParticles
}
