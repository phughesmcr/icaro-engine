// Origin: Icaro
// The scripted particle effects the client runs (fx/particle_script.ts).
// client/ may not import fx/, so src/wire/client_calls.ts fills this record.

import type {
  pscriptEmit,
  pscriptInit,
  pscriptModelEffects,
  pscriptPrecacheEffect,
  pscriptRunEffect,
  pscriptRunParticle,
  pscriptTrail,
} from "../fx/particle_script.ts";

export interface ClientEffects {
  pscriptEmit: typeof pscriptEmit;
  pscriptInit: typeof pscriptInit;
  pscriptModelEffects: typeof pscriptModelEffects;
  pscriptPrecacheEffect: typeof pscriptPrecacheEffect;
  pscriptRunEffect: typeof pscriptRunEffect;
  pscriptRunParticle: typeof pscriptRunParticle;
  pscriptTrail: typeof pscriptTrail;
}

function unwired(name: string): never {
  throw new Error(`${name}: the client's effect calls are not wired`);
}

export const clientEffects: ClientEffects = {
  pscriptEmit: () => unwired("pscriptEmit"),
  pscriptInit: () => unwired("pscriptInit"),
  pscriptModelEffects: () => unwired("pscriptModelEffects"),
  pscriptPrecacheEffect: () => unwired("pscriptPrecacheEffect"),
  pscriptRunEffect: () => unwired("pscriptRunEffect"),
  pscriptRunParticle: () => unwired("pscriptRunParticle"),
  pscriptTrail: () => unwired("pscriptTrail"),
};

/** Fills clientEffects; the wiring calls it (src/wire/client_calls.ts). */
export function clientEffectsInstall(calls: ClientEffects): void {
  Object.assign(clientEffects, calls);
}
