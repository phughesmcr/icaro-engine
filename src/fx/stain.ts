// Origin: FTEQW engine/client/r_surf.c; FTEQW engine/common/q1bsp.c
// Lightmap stains: marks that darken a surface's light and fade away. QSS
// compiles them out, so this follows FTE. A stain is an RGB multiplier a luxel
// (255 leaves the light alone), kept in `stainMaps` from the surface's first
// one. The renderer multiplies its lightmaps by it and takes the surfaces that
// changed from `stainChangedSurfaces`.

import { Cvar } from "../console/cvar_registry.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { angleVectors } from "../sim/mathlib.ts";
import type { Entity } from "../sim/entity_types.ts";
import { type Model } from "../sim/model/types.ts";
import {
  SURF_DRAWBACKGROUND,
  SURF_DRAWSKY,
  SURF_DRAWSPRITE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  type SurfaceTable,
} from "../sim/model/types_brush.ts";

/** How dark a stain gets, 0 (none at all) to 1. @see FTEQW engine/client/renderer.c r_stains */
export const r_stains = new Cvar("r_stains", "0", true);
/** Seconds between fades. @see FTEQW engine/client/renderer.c r_stainfadetime */
export const r_stainfadetime = new Cvar("r_stainfadetime", "1");
/** What a fade gives back, of 255. @see FTEQW engine/client/renderer.c r_stainfadeammount */
export const r_stainfadeammount = new Cvar("r_stainfadeammount", "1");
/** Whether, and how widely, blood particles stain. @see FTEQW engine/client/renderer.c r_bloodstains */
export const r_bloodstains = new Cvar("r_bloodstains", "1", true);

/** The map the stains are on: the surface numbers below are its */
let surfaces: SurfaceTable | null = null;
/** The stain of each surface that has had one */
export const stainMaps: Map<number, Uint8Array> = new Map();
/** Surfaces with a stain still fading */
const stained: number[] = [];
/** Surfaces whose stains the renderer has yet to put in its lightmaps */
export const stainChangedSurfaces: number[] = [];
let fadeClock = 0;

export function stainRegisterCvars(): void {
  cvarRegisterVariable(r_stains);
  cvarRegisterVariable(r_stainfadetime);
  cvarRegisterVariable(r_stainfadeammount);
  cvarRegisterVariable(r_bloodstains);
}

function markChanged(table: SurfaceTable, surf: number): void {
  if (table.stainChanged[surf] !== 0) return;
  table.stainChanged[surf] = 1;
  stainChangedSurfaces.push(surf);
}

// the stain being added: its radius, where, and what it adds to each channel
let radius = 0;
let floor = 0;
const at = new Float32Array(3);
const tint = new Float32Array(3);

/** @see FTEQW engine/client/r_surf.c Surf_StainSurf */
function stainSurface(world: Model, table: SurfaceTable, surf: number): void {
  const normal = world.planes!.normal; // a map with surfaces has both
  const texinfo = world.texinfo!.vecs;
  const n = table.plane[surf] * 3;
  const nx = normal[n], ny = normal[n + 1], nz = normal[n + 2];
  let dist = at[0] * nx + at[1] * ny + at[2] * nz -
    world.planes!.dist[table.plane[surf]];
  const rad = radius - Math.abs(dist);
  if (rad < 0) return;

  const x = at[0] - nx * dist;
  const y = at[1] - ny * dist;
  const z = at[2] - nz * dist;
  const vecs = table.lmvecs ?? texinfo;
  const u = (table.lmvecs !== null ? surf : table.texinfo[surf]) * 8;
  const v = u + 4;
  const localS = x * vecs[u] + y * vecs[u + 1] + z * vecs[u + 2] + vecs[u + 3] -
    table.texturemins[surf * 2];
  const localT = x * vecs[v] + y * vecs[v + 1] + z * vecs[v + 2] + vecs[v + 3] -
    table.texturemins[surf * 2 + 1];
  // world units a texel, as FTE has them (mod_lightscale_broken 0)
  const sunits = 1 / Math.hypot(vecs[u], vecs[u + 1], vecs[u + 2]);
  const tunits = 1 / Math.hypot(vecs[v], vecs[v + 1], vecs[v + 2]);

  const shift = table.lmshift[surf];
  const smax = (table.extents[surf * 2] >> shift) + 1;
  const tmax = (table.extents[surf * 2 + 1] >> shift) + 1;
  const step = 1 << shift;
  let map = stainMaps.get(surf);
  for (let t = 0, i = 0; t < tmax; t++) {
    const td = Math.abs((localT - t * step) * tunits) | 0;
    for (let s = 0; s < smax; s++, i += 3) {
      const sd = Math.abs((localS - s * step) * sunits) | 0;
      dist = sd > td ? sd + (td >> 1) : td + (sd >> 1);
      if (dist >= rad) continue;
      if (map === undefined) {
        map = new Uint8Array(smax * tmax * 3).fill(255);
        stainMaps.set(surf, map);
      }
      const amount = rad - dist;
      for (let c = 0; c < 3; c++) {
        const value = map[i + c] + amount * tint[c];
        map[i + c] = value < floor ? floor : value > 255 ? 255 : value;
      }
      if (table.stained[surf] === 0) {
        table.stained[surf] = 1;
        stained.push(surf);
      }
      markChanged(table, surf);
    }
  }
}

/** What FTE leaves unstained: sky, liquids and the like. */
const UNSTAINABLE = SURF_DRAWSKY | SURF_DRAWSPRITE | SURF_DRAWTURB |
  SURF_DRAWTILED | SURF_DRAWBACKGROUND;

/**
 * Stains the surfaces at or below `node` (a child number: a leaf when negative)
 * @see FTEQW engine/common/q1bsp.c Q1BSP_StainNode_r
 */
function stainNode(world: Model, table: SurfaceTable, node: number): void {
  if (node < 0) return;
  const nodes = world.nodes!; // addStain checked
  const n = nodes.normal;
  const dist = at[0] * n[node * 3] + at[1] * n[node * 3 + 1] +
    at[2] * n[node * 3 + 2] - nodes.dist[node];
  if (dist > radius) {
    stainNode(world, table, nodes.children[node * 2]);
    return;
  }
  if (dist < -radius) {
    stainNode(world, table, nodes.children[node * 2 + 1]);
    return;
  }
  const first = nodes.firstsurface[node];
  const end = first + nodes.numsurfaces[node];
  for (let i = first; i < end; i++) {
    if ((table.flags[i] & UNSTAINABLE) === 0) stainSurface(world, table, i);
  }
  stainNode(world, table, nodes.children[node * 2]);
  stainNode(world, table, nodes.children[node * 2 + 1]);
}

const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);

/**
 * Stains the surfaces within `rad` of `org`, in the world and the map's own
 * brush entities among `brushes`. Each luxel's multiplier moves by `red`,
 * `green` and `blue` for each unit it is inside the radius.
 * @see FTEQW engine/client/r_surf.c Surf_AddStain
 */
export function addStain(
  world: Model,
  org: ArrayLike<number>,
  red: number,
  green: number,
  blue: number,
  rad: number,
  brushes: readonly Entity[],
  brushCount: number,
): void {
  const strength = Math.min(r_stains.value, 1);
  const table = world.surfaces;
  if (!(strength > 0) || world.nodes === null || table === null) return;
  if (table !== surfaces) {
    wipeStains();
    surfaces = table;
  }
  radius = rad;
  floor = 255 - strength * 255;
  tint[0] = red;
  tint[1] = green;
  tint[2] = blue;
  at[0] = org[0];
  at[1] = org[1];
  at[2] = org[2];
  stainNode(world, table, 0);

  for (let i = 0; i < brushCount; i++) {
    const ent = brushes[i];
    const model = ent.model;
    if (model == null || model.surfaces !== table) continue;
    const x = org[0] - ent.origin[0];
    const y = org[1] - ent.origin[1];
    const z = org[2] - ent.origin[2];
    at[0] = x;
    at[1] = y;
    at[2] = z;
    if (ent.angles[0] !== 0 || ent.angles[1] !== 0 || ent.angles[2] !== 0) {
      angleVectors(ent.angles, _forward, _right, _up);
      at[0] = x * _forward[0] + y * _forward[1] + z * _forward[2];
      at[1] = -(x * _right[0] + y * _right[1] + z * _right[2]);
      at[2] = x * _up[0] + y * _up[1] + z * _up[2];
    }
    stainNode(world, table, model.hulls[0].firstclipnode);
  }
}

/**
 * Fades every stain a step each `r_stainfadetime`. `r_stains 0` takes them
 * all off, where FTE only stops drawing and fading them.
 * @see FTEQW engine/client/r_surf.c Surf_LessenStains
 */
export function lessenStains(frametime: number): void {
  if (stained.length === 0 || surfaces === null) return;
  const off = !(r_stains.value > 0);
  let amount = 255;
  if (!off) {
    amount = r_stainfadeammount.value;
    if (!(amount > 0)) return;
    fadeClock += frametime;
    if (fadeClock < r_stainfadetime.value) return;
    fadeClock = Math.max(0, fadeClock - r_stainfadetime.value);
  }
  const limit = 255 - amount;
  let kept = 0;
  for (let n = 0; n < stained.length; n++) {
    const surf = stained[n];
    const map = stainMaps.get(surf)!;
    let left = false;
    for (let i = 0; i < map.length; i++) {
      if (map[i] < limit) {
        map[i] += amount;
        left = true;
      } else {
        map[i] = 255;
      }
    }
    surfaces.stained[surf] = left ? 1 : 0;
    if (left) stained[kept++] = surf;
    markChanged(surfaces, surf);
  }
  stained.length = kept;
}

/**
 * Forgets every stain: the lightmaps of a new map are built without them.
 * @see FTEQW engine/client/r_surf.c Surf_WipeStains
 */
export function wipeStains(): void {
  if (surfaces !== null) {
    surfaces.stained.fill(0);
    surfaces.stainChanged.fill(0);
    surfaces = null;
  }
  stainMaps.clear();
  stained.length = 0;
  stainChangedSurfaces.length = 0;
  fadeClock = 0;
}
