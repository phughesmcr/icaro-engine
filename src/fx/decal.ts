// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/**
 * Clipped decals: the marks a `type decal` effect leaves, cut from the
 * surfaces of the world or a brush entity. No renderer code: the renderer
 * draws the pool (src/render/particles/script_draw.ts).
 */

import { Cvar } from "../console/cvar_registry.ts";
import type { Entity } from "../sim/entity_types.ts";
import { d8to24table } from "../platform/vid_state.ts";
import { type Model, surfaceVertex } from "../sim/model/types.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
} from "../sim/model/types_brush.ts";
import {
  addColourVariation,
  applyRamp,
  type ParticleType,
  pscriptEnterRunList,
} from "./particle_type.ts";

/**
 * 1 marks only surfaces that face the impact, and doesn't fade a mark with
 * depth
 * @see Quakespasm-Spiked Quake/r_part_fte.c r_decal_noperpendicular
 */
export const r_decal_noperpendicular = new Cvar("r_decal_noperpendicular", "1");

/**
 * In triangles; a new size takes hold at the next mark
 * @see Quakespasm-Spiked Quake/r_part_fte.c r_part_maxdecals
 */
export const r_part_maxdecals = new Cvar("r_part_maxdecals", "8192");
/** @see Quakespasm-Spiked Quake/r_part_fte.c MAX_DECALS */
const MAX_DECALS = 1 << 18;

/** The pool's arrays, for `size` triangles */
function pool(size: number) {
  return {
    capacity: size,
    /** relative to the entity's origin, where there is one */
    vertex: new Float32Array(size * 9),
    texcoord: new Float32Array(size * 6),
    /** each corner's share of the alpha */
    fade: new Float32Array(size * 3),
    /** sRGB colour and alpha, 0 to 1 */
    rgba: new Float32Array(size * 4),
    die: new Float64Array(size),
    type: new Array<ParticleType | null>(size).fill(null),
    /** the brush entity it is on, or null for the world */
    entity: new Array<Entity | null>(size).fill(null),
  };
}

/** The live decals, a triangle each, in no order */
export const decals = { count: 0, ...pool(8192) };

/** The next decals to give up when the pool is full */
let recycle = 0;

/** Makes the pool anew if r_part_maxdecals isn't what it was made for */
function sizePool(): void {
  const wanted = Math.trunc(r_part_maxdecals.value);
  const size = Math.max(1, Math.min(wanted, MAX_DECALS));
  if (size === decals.capacity) return;
  Object.assign(decals, pool(size));
  decals.count = 0;
  recycle = 0;
}

export function pscriptClearDecals(): void {
  decals.count = 0;
  decals.type.fill(null);
  decals.entity.fill(null);
  recycle = 0;
}

const MAX_FRAGMENT_VERTS = 128 * 3;
/** A polygon being clipped, and where it is clipped to */
const _polys = [
  new Float32Array(MAX_FRAGMENT_VERTS * 3),
  new Float32Array(MAX_FRAGMENT_VERTS * 3),
];
const _sides = new Float32Array(MAX_FRAGMENT_VERTS);

/** The mark being cut: its box, its texture and who it is on */
const _mark = {
  type: null as ParticleType | null,
  entity: null as Entity | null,
  center: new Float32Array(3),
  normal: new Float32Array(3),
  tangent1: new Float32Array(3),
  tangent2: new Float32Array(3),
  /** half the box's side */
  radius: 0,
  scale0: 0,
  scale1: 0,
  scale2: 0,
  bias1: 0,
  bias2: 0,
  time: 0,
};

/**
 * What of the polygon is on the near side of a face of the mark's box; the
 * face is `sign * axis`.
 * @see Quakespasm-Spiked Quake/r_part_fte.c Fragment_ClipPolyToPlane
 */
function clip(
  input: Float32Array,
  output: Float32Array,
  count: number,
  axis: Float32Array,
  sign: number,
): number {
  const epsilon = 1 / 32;
  const c = _mark.center;
  const x = axis[0] * sign, y = axis[1] * sign, z = axis[2] * sign;
  const dist = c[0] * x + c[1] * y + c[2] * z - _mark.radius;
  for (let i = 0; i < count; i++) {
    _sides[i] = input[i * 3] * x + input[i * 3 + 1] * y +
      input[i * 3 + 2] * z - dist;
  }
  let out = 0;
  for (let i = 0; i < count && out < MAX_FRAGMENT_VERTS - 1; i++) {
    const next = (i + 1) % count;
    const d = _sides[i], e = _sides[next];
    const o = i * 3;
    if (d >= -epsilon) {
      for (let j = 0; j < 3; j++) output[out * 3 + j] = input[o + j];
      out++;
    }
    // the edge crosses the face, with neither end on it
    if (d > epsilon && e < -epsilon || d < -epsilon && e > epsilon) {
      const f = d / (d - e);
      for (let j = 0; j < 3; j++) {
        output[out * 3 + j] = input[o + j] +
          (input[next * 3 + j] - input[o + j]) * f;
      }
      out++;
    }
  }
  return out;
}

/**
 * One triangle of the mark, with its own colour and life, as in QSS
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_AddDecals
 */
function addTriangle(
  poly: Float32Array,
  a: number,
  b: number,
  c: number,
): void {
  const t = _mark.type!;
  const n = decals.count++;
  pscriptEnterRunList(t, true);
  for (let i = 0; i < 3; i++) {
    const from = (i === 0 ? a : i === 1 ? b : c) * 3;
    let s = 0, u = 0, depth = 0;
    for (let j = 0; j < 3; j++) {
      const v = poly[from + j];
      decals.vertex[n * 9 + i * 3 + j] = v;
      s += (v - _mark.center[j]) * _mark.tangent1[j];
      u += (v - _mark.center[j]) * _mark.tangent2[j];
      depth += (v - _mark.center[j]) * _mark.normal[j];
    }
    decals.texcoord[n * 6 + i * 2] = s * _mark.scale1 + _mark.bias1;
    decals.texcoord[n * 6 + i * 2 + 1] = u * _mark.scale2 + _mark.bias2;
    decals.fade[n * 3 + i] = r_decal_noperpendicular.value !== 0 ?
      1 :
      1 - Math.abs(depth * _mark.scale0);
  }

  const age = t.randDie * Math.random();
  const o = n * 4;
  decals.rgba[o + 3] = (t.die !== 0 ? t.alpha + age * t.alphaChange : t.alpha) +
    t.alphaRand * Math.random();
  if (t.colorIndex >= 0) {
    const rand = t.colorRand > 0 ? Math.floor(Math.random() * t.colorRand) : 0;
    const index = t.colorIndex + rand;
    // Hexen II's transparency
    if (index > 255) decals.rgba[o + 3] /= 2;
    const rgb = d8to24table[index & 255];
    decals.rgba[o] = (rgb & 255) / 255;
    decals.rgba[o + 1] = ((rgb >>> 8) & 255) / 255;
    decals.rgba[o + 2] = ((rgb >>> 16) & 255) / 255;
  } else {
    decals.rgba.set(t.rgb, o);
  }
  addColourVariation(t, age, decals.rgba, o);
  // C: a splat's mark stays 20 s before it fades; a cdecal's fades at once
  decals.die[n] = _mark.time + t.die - age + (t.decal ? 0 : 20);
  decals.type[n] = t;
  decals.entity[n] = _mark.entity;
}

/**
 * Cuts one surface to the mark's box
 * @see Quakespasm-Spiked Quake/r_part_fte.c Q1BSP_Fragment_Surface
 */
function markSurface(model: Model, surf: number): void {
  const { flags, numedges, plane } = model.surfaces!; // it has the surface
  // water and sky take no decals
  if ((flags[surf] & (SURF_DRAWSKY | SURF_DRAWTURB)) !== 0) return;
  let count = numedges[surf];
  if (count < 3 || count > MAX_FRAGMENT_VERTS) return;
  if (r_decal_noperpendicular.value !== 0) {
    const side = (flags[surf] & SURF_PLANEBACK) !== 0 ? -1 : 1;
    const n = model.planes!.normal, p = plane[surf] * 3, m = _mark.normal;
    if (side * (n[p] * m[0] + n[p + 1] * m[1] + n[p + 2] * m[2]) > -0.5) return;
  }
  let input = _polys[0], output = _polys[1];
  const vertexes = model.vertexes!;
  for (let i = 0; i < count; i++) {
    const v = surfaceVertex(model, surf, i);
    for (let j = 0; j < 3; j++) input[i * 3 + j] = vertexes[v + j];
  }
  for (let face = 0; face < 6 && count >= 3; face++) {
    const axis = face < 2 ?
      _mark.tangent1 :
      face < 4 ?
      _mark.tangent2 :
      _mark.normal;
    count = clip(input, output, count, axis, (face & 1) === 0 ? 1 : -1);
    const swap = input;
    input = output;
    output = swap;
  }
  for (; count > 2 && decals.count < decals.capacity; count--) {
    addTriangle(input, 0, count - 2, count - 1);
  }
}

/**
 * Marks the surfaces at or below `node` (a child number: a leaf when negative)
 * @see Quakespasm-Spiked Quake/r_part_fte.c Q1BSP_ClipDecalToNodes
 */
function markNode(model: Model, node: number): void {
  if (node < 0) return;
  const nodes = model.nodes!; // pscriptClipDecal checked
  const n = nodes.normal;
  const c = _mark.center;
  const dist = c[0] * n[node * 3] + c[1] * n[node * 3 + 1] +
    c[2] * n[node * 3 + 2] - nodes.dist[node];
  const near = dist <= _mark.radius && dist >= -_mark.radius;
  if (near) {
    const first = nodes.firstsurface[node];
    const end = first + nodes.numsurfaces[node];
    for (let i = first; i < end; i++) markSurface(model, i);
  }
  if (near || dist > 0) markNode(model, nodes.children[node * 2]);
  if (near || dist < 0) markNode(model, nodes.children[node * 2 + 1]);
}

/**
 * Marks the surfaces of `model` in a box of side `size` about `center`, in the
 * model's own space. `normal` points into the surface hit, and the tangents,
 * at right angles to it and each other, are the texture's axes. `anyCell`
 * picks one of the type's `texCount` pictures.
 * @see Quakespasm-Spiked Quake/r_part_fte.c Mod_ClipDecal
 */
export function pscriptClipDecal(
  t: ParticleType,
  model: Model,
  entity: Entity | null,
  center: Float32Array,
  normal: Float32Array,
  tangent1: Float32Array,
  tangent2: Float32Array,
  size: number,
  time: number,
  anyCell = true,
): void {
  sizePool();
  if (!(size > 0) || model.nodes === null) return;
  // QSS drops a rotated entity's mark when it comes to draw it
  const angles = entity?.angles;
  if (
    angles !== undefined &&
    (angles[0] !== 0 || angles[1] !== 0 || angles[2] !== 0)
  ) {
    return;
  }
  _mark.type = t;
  _mark.entity = entity;
  _mark.center.set(center);
  _mark.normal.set(normal);
  _mark.tangent1.set(tangent1);
  _mark.tangent2.set(tangent2);
  _mark.radius = size / 2;
  _mark.scale0 = 2 / size;
  _mark.scale1 = (t.s2 - t.s1) / size;
  _mark.scale2 = (t.t2 - t.t1) / size;
  _mark.bias1 = t.s1 + (t.s2 - t.s1) / 2;
  _mark.bias2 = t.t1 + (t.t2 - t.t1) / 2;
  if (anyCell && t.texCount > 1) {
    _mark.bias1 += t.texStride * Math.floor(Math.random() * t.texCount);
  }
  _mark.time = time;
  markNode(model, model.hulls[0].firstclipnode);
}

function remove(n: number): void {
  const last = --decals.count;
  if (n !== last) {
    decals.vertex.copyWithin(n * 9, last * 9, last * 9 + 9);
    decals.texcoord.copyWithin(n * 6, last * 6, last * 6 + 6);
    decals.fade.copyWithin(n * 3, last * 3, last * 3 + 3);
    decals.rgba.copyWithin(n * 4, last * 4, last * 4 + 4);
    decals.die[n] = decals.die[last];
    decals.type[n] = decals.type[last];
    decals.entity[n] = decals.entity[last];
  }
  decals.type[last] = null;
  decals.entity[last] = null;
}

/** Decals don't shrink or grow, but a ramp writes a size */
const _scale = new Float32Array(1);

/**
 * Fades the decals by `frametime` and drops the dead, and those on an entity
 * that has turned.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticleTypes
 */
export function pscriptUpdateDecals(frametime: number, time: number): void {
  if (frametime <= 0) return;
  // a full pool gives up some, so that new ones show
  if (decals.count >= decals.capacity) {
    for (let i = 0; i < 256; i++) {
      decals.die[recycle] = -1;
      recycle = (recycle + 1) % decals.capacity;
    }
  }
  for (let n = decals.count - 1; n >= 0; n--) {
    const t = decals.type[n]!;
    const angles = decals.entity[n]?.angles;
    if (
      decals.die[n] < time || angles !== undefined &&
        (angles[0] !== 0 || angles[1] !== 0 || angles[2] !== 0)
    ) {
      remove(n);
      continue;
    }
    if (decals.die[n] - time > t.die) continue;
    if (t.rampMode !== "none" && t.die > 0) {
      const left = decals.die[n] - time;
      applyRamp(t, left, frametime, decals.rgba, n * 4, _scale, 0);
    } else {
      if (time < decals.die[n] - t.die + t.rgbChangeTime) {
        decals.rgba[n * 4] += t.rgbChange[0] * frametime;
        decals.rgba[n * 4 + 1] += t.rgbChange[1] * frametime;
        decals.rgba[n * 4 + 2] += t.rgbChange[2] * frametime;
      }
      decals.rgba[n * 4 + 3] += t.alphaChange * frametime;
    }
  }
}
