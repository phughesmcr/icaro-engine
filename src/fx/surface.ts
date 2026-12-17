// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/**
 * Surface emitters: rain and snow that fall from every surface whose texture
 * has an effect, named `tex_<texture>` or by the worldspawn's
 * `_texpart_<texture>` key. No renderer code: the renderer runs them once a
 * frame (src/render/particles/script_draw.ts), after it has marked what it sees.
 */

import { Cvar } from "../console/cvar_registry.ts";
import { comParse } from "../util/tokenize.ts";
import { createParseState } from "../util/tokenize_state.ts";
import { conDPrintf } from "../console/print.ts";
import type { Entity } from "../sim/entity_types.ts";
import { angleVectors } from "../sim/mathlib.ts";
import { CONTENTS_SOLID } from "../sim/model/bspfile.ts";
import { modPointContents } from "../sim/model/load.ts";
import {
  mod_brush,
  type Model,
  SURF_PLANEBACK,
  surfaceVertex,
} from "../sim/model/types.ts";
import { cl, clEntities } from "../client/session.ts";
import type { ParticleType } from "./particle_type.ts";
import {
  particles,
  pscriptFindParticleType,
  pscriptPrecacheEffect,
  pscriptRunType,
  pscriptTypesVersion,
} from "./particle_script.ts";

/** @see Quakespasm-Spiked Quake/r_part_fte.c r_part_rain */
export const r_part_rain = new Cvar("r_part_rain", "1");
/** @see Quakespasm-Spiked Quake/r_part_fte.c r_part_rain_quantity */
export const r_part_rain_quantity = new Cvar("r_part_rain_quantity", "1");

/**
 * The emitting triangles of a brush model, index by index
 * @see Quakespasm-Spiked Quake/r_part_fte.c skytris_t
 */
interface Emitters {
  /** a corner and the two edges from it */
  readonly corners: Float32Array;
  /** twice the triangle's, as QSS counts it */
  readonly area: Float32Array;
  /** numbers in the model's surfaces */
  readonly surfaces: Int32Array;
  readonly types: readonly ParticleType[];
  /** when each next emits, by the model's clock */
  readonly next: Float64Array;
  time: number;
}

const emitters = new Map<Model, Emitters>();
let builtWorld: Model | null = null;
let builtVersion = -1;

const MAX_SURFACE_VERTS = 64;

/** The effects the worldspawn's `texpart_` keys give textures */
function worldspawnEffects(entities: string | null): Map<string, string> {
  const effects = new Map<string, string>();
  const state = createParseState();
  let data = comParse(entities, state);
  if (data === null || state.comToken[0] !== "{") return effects;
  while ((data = comParse(data, state)) !== null && state.comToken !== "}") {
    const key = state.comToken.replace(/^_/, "").trimEnd().toLowerCase();
    data = comParse(data, state);
    if (data === null) break;
    if (key.startsWith("texpart_")) effects.set(key.slice(8), state.comToken);
  }
  return effects;
}

/**
 * The model's emitting triangles, or null where no texture has an effect
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_EmitSkyEffectTris
 */
function modelEmitters(model: Model): Emitters | null {
  const named = worldspawnEffects(model.entities);
  const byTexture = new Map<string, ParticleType>();
  for (const texture of model.textures ?? []) {
    if (texture === null) continue;
    const name = texture.name.toLowerCase();
    const effect = named.get(name);
    let type: ParticleType | null = null;
    if (effect !== undefined) {
      // its config loads if it must, and then everything is built again
      pscriptPrecacheEffect(effect);
      type = pscriptFindParticleType(effect);
    }
    type ??= pscriptFindParticleType(`tex_${name}`);
    if (type !== null) byTexture.set(name, type);
  }
  if (byTexture.size === 0) return null;

  const corners: number[] = [];
  const area: number[] = [];
  const surfaces: number[] = [];
  const types: ParticleType[] = [];
  const end = model.firstmodelsurface + model.nummodelsurfaces;
  for (let i = model.firstmodelsurface; i < end; i++) {
    const texinfo = model.surfaces!.texinfo[i];
    const name = model.texinfo!.texture[texinfo]?.name.toLowerCase();
    const type = name === undefined ? undefined : byTexture.get(name);
    if (type === undefined) continue;
    const numedges = model.surfaces!.numedges[i];
    if (numedges >= MAX_SURFACE_VERTS) {
      conDPrintf("Too many verts on sky surface\n");
      continue;
    }
    const verts = model.vertexes!;
    for (let v = 2; v < numedges; v++) {
      const o = surfaceVertex(model, i, 0);
      const a = surfaceVertex(model, i, v - 1);
      const b = surfaceVertex(model, i, v);
      const ox = verts[o], oy = verts[o + 1], oz = verts[o + 2];
      const ax = verts[a] - ox, ay = verts[a + 1] - oy, az = verts[a + 2] - oz;
      const bx = verts[b] - ox, by = verts[b + 1] - oy, bz = verts[b + 2] - oz;
      const size = Math.hypot(
        ay * bz - az * by,
        az * bx - ax * bz,
        ax * by - ay * bx,
      );
      if (!(size > 0)) continue;
      corners.push(ox, oy, oz, ax, ay, az, bx, by, bz);
      area.push(size);
      surfaces.push(i);
      types.push(type);
    }
  }
  if (area.length === 0) return null;
  return {
    corners: new Float32Array(corners),
    area: new Float32Array(area),
    surfaces: new Int32Array(surfaces),
    types,
    next: new Float64Array(area.length),
    time: 0,
  };
}

/**
 * Finds the emitting surfaces of every brush model the level precached
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RecalculateSkyTris
 */
function rebuild(world: Model): void {
  builtWorld = world;
  builtVersion = pscriptTypesVersion();
  emitters.clear();
  for (const model of [world, ...cl.modelPrecache]) {
    if (model === null || model === undefined || emitters.has(model)) continue;
    if (model.type !== mod_brush) continue;
    const found = modelEmitters(model);
    if (found !== null) emitters.set(model, found);
  }
}

const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);
const _local = new Float32Array(3);
const _org = new Float32Array(3);
const _dir = new Float32Array(3);

/** `v` as the entity whose axes were last taken has it, as QSS turns it */
function turn(v: Float32Array, out: Float32Array): void {
  out[0] = v[0] * _forward[0] + v[1] * _forward[1] + v[2] * _forward[2];
  out[1] = -(v[0] * _right[0] + v[1] * _right[1] + v[2] * _right[2]);
  out[2] = v[0] * _up[0] + v[1] * _up[1] + v[2] * _up[2];
}

function distance(a: Float32Array, b: Float32Array): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** One drop from triangle `k`, if it is near enough to an eye */
function drop(
  world: Model,
  from: Emitters,
  k: number,
  ent: Entity,
  time: number,
  vieworg: Float32Array,
  skyorg: Float32Array | null,
): void {
  const x = Math.random() * Math.random();
  const y = Math.random() * (1 - x);
  const c = from.corners;
  for (let j = 0; j < 3; j++) {
    _local[j] = c[k * 9 + j] + x * c[k * 9 + 3 + j] + y * c[k * 9 + 6 + j];
  }
  turn(_local, _org);
  for (let j = 0; j < 3; j++) _org[j] += ent.origin[j];
  let far = distance(_org, vieworg);
  if (skyorg !== null) far = Math.min(far, distance(_org, skyorg));
  if (far > (1024 + 512) * Math.random()) return;

  const model = ent.model!; // the one `from` was made for
  const surface = from.surfaces[k];
  const side = (model.surfaces!.flags[surface] & SURF_PLANEBACK) !== 0 ? -1 : 1;
  const plane = model.surfaces!.plane[surface];
  for (let j = 0; j < 3; j++) {
    _local[j] = side * model.planes!.normal[plane * 3 + j];
  }
  turn(_local, _dir);
  for (let j = 0; j < 3; j++) _org[j] += 0.5 * _dir[j];
  if (modPointContents(_org, world) === CONTENTS_SOLID) return;
  pscriptRunType(_org, _dir, 1, from.types[k], time);
}

/**
 * Emits what the surfaces owe for `frametime`. The world's emit only while
 * they are seen: those with `framecount` for their `visframe`, or
 * `skyframecount` if a skyroom was drawn, from `skyorg`.
 *
 * Deliberate deviation: QSS moves particles in the first view drawn, so with a
 * skyroom on screen only the surfaces its camera sees rain, and the sky
 * outside stops. Here those of both views do.
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_AddRainParticles
 */
export function runSurfaceEmitters(
  world: Model,
  frametime: number,
  time: number,
  framecount: number,
  vieworg: Float32Array,
  skyframecount = -1,
  skyorg: Float32Array | null = null,
): void {
  if (world !== builtWorld || pscriptTypesVersion() !== builtVersion) {
    rebuild(world);
  }
  const quantity = r_part_rain_quantity.value;
  if (r_part_rain.value === 0 || !(quantity > 0) || emitters.size === 0) {
    return;
  }

  models: for (let i = 0; i < cl.numEntities; i++) {
    const ent = clEntities[i];
    const model = ent.model;
    const from = model === null ? undefined : emitters.get(model);
    if (from === undefined) continue;
    angleVectors(ent.angles, _forward, _right, _up);
    from.time += frametime;
    for (let k = 0; k < from.next.length; k++) {
      // no surface but the world's is ever marked as seen
      const visframe = world.surfaces!.visframe[from.surfaces[k]];
      if (i === 0 && visframe !== framecount && visframe !== skyframecount) {
        from.next[k] = from.time;
        continue;
      }
      const rate = from.area[k] * quantity * from.types[k].rainFrequency;
      if (!(rate > 0)) continue;
      while (from.next[k] < from.time) {
        const { count, capacity } = particles;
        // no pool yet: the first drop makes it
        if (capacity !== 0 && count >= capacity) continue models;
        from.next[k] += 10000 / rate;
        drop(world, from, k, ent, time, vieworg, skyorg);
      }
    }
  }
}
