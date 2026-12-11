// Origin: FTEQW engine/client/r_surf.c; FTEQW engine/common/q1bsp.c
// Lightmap stains: marks that darken a surface's light and fade away. QSS
// compiles them out, so this follows FTE. A stain is an RGB multiplier a luxel
// (255 leaves the light alone), kept on the surface from its first one. The
// renderer multiplies its lightmaps by it and takes the surfaces that changed
// from `stainChangedSurfaces`.

import { Cvar } from "../console/cvar_registry.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { angleVectors, dotProduct } from "../common/mathlib.ts";
import type { Entity } from "../common/engine_defs.ts";
import {
  type mnode_t,
  type model_t,
  type msurface_t,
  SURF_DRAWBACKGROUND,
  SURF_DRAWSKY,
  SURF_DRAWSPRITE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
} from "../model/mod_types.ts";

/** How dark a stain gets, 0 (none at all) to 1. @see FTEQW engine/client/renderer.c r_stains */
export const r_stains = new Cvar("r_stains", "0", true);
/** Seconds between fades. @see FTEQW engine/client/renderer.c r_stainfadetime */
export const r_stainfadetime = new Cvar("r_stainfadetime", "1");
/** What a fade gives back, of 255. @see FTEQW engine/client/renderer.c r_stainfadeammount */
export const r_stainfadeammount = new Cvar("r_stainfadeammount", "1");
/** Whether, and how widely, blood particles stain. @see FTEQW engine/client/renderer.c r_bloodstains */
export const r_bloodstains = new Cvar("r_bloodstains", "1", true);

/** Surfaces with a stain still fading */
const stained: msurface_t[] = [];
/** Surfaces whose stains the renderer has yet to put in its lightmaps */
export const stainChangedSurfaces: msurface_t[] = [];
let fadeClock = 0;

export function stainRegisterCvars(): void {
  cvarRegisterVariable(r_stains);
  cvarRegisterVariable(r_stainfadetime);
  cvarRegisterVariable(r_stainfadeammount);
  cvarRegisterVariable(r_bloodstains);
}

function markChanged(surf: msurface_t): void {
  if (surf.stainChanged) return;
  surf.stainChanged = true;
  stainChangedSurfaces.push(surf);
}

// the stain being added: its radius, where, and what it adds to each channel
let radius = 0;
let floor = 0;
const at = new Float32Array(3);
const tint = new Float32Array(3);

/** @see FTEQW engine/client/r_surf.c Surf_StainSurf */
function stainSurface(surf: msurface_t): void {
  const tex = surf.texinfo;
  const plane = surf.plane;
  if (tex === null || plane === null) return;
  let dist = dotProduct(at, plane.normal) - plane.dist;
  const rad = radius - Math.abs(dist);
  if (rad < 0) return;

  const n = plane.normal;
  const x = at[0] - n[0] * dist;
  const y = at[1] - n[1] * dist;
  const z = at[2] - n[2] * dist;
  const vecs = surf.lmvecs ?? tex.vecs;
  const u = vecs[0];
  const v = vecs[1];
  const localS = x * u[0] + y * u[1] + z * u[2] + u[3] - surf.texturemins[0];
  const localT = x * v[0] + y * v[1] + z * v[2] + v[3] - surf.texturemins[1];
  // world units a texel, as FTE has them (mod_lightscale_broken 0)
  const sunits = 1 / Math.hypot(u[0], u[1], u[2]);
  const tunits = 1 / Math.hypot(v[0], v[1], v[2]);

  const smax = (surf.extents[0] >> surf.lmshift) + 1;
  const tmax = (surf.extents[1] >> surf.lmshift) + 1;
  const step = 1 << surf.lmshift;
  let map = surf.stain;
  for (let t = 0, i = 0; t < tmax; t++) {
    const td = Math.abs((localT - t * step) * tunits) | 0;
    for (let s = 0; s < smax; s++, i += 3) {
      const sd = Math.abs((localS - s * step) * sunits) | 0;
      dist = sd > td ? sd + (td >> 1) : td + (sd >> 1);
      if (dist >= rad) continue;
      if (map === null) {
        map = surf.stain = new Uint8Array(smax * tmax * 3).fill(255);
      }
      const amount = rad - dist;
      for (let c = 0; c < 3; c++) {
        const value = map[i + c] + amount * tint[c];
        map[i + c] = value < floor ? floor : value > 255 ? 255 : value;
      }
      if (!surf.stained) {
        surf.stained = true;
        stained.push(surf);
      }
      markChanged(surf);
    }
  }
}

/** What FTE leaves unstained: sky, liquids and the like. */
const UNSTAINABLE = SURF_DRAWSKY | SURF_DRAWSPRITE | SURF_DRAWTURB |
  SURF_DRAWTILED | SURF_DRAWBACKGROUND;

/** @see FTEQW engine/common/q1bsp.c Q1BSP_StainNode_r */
function stainNode(world: model_t, node: mnode_t): void {
  if (node.contents < 0) return;
  const plane = node.plane!;
  const dist = dotProduct(at, plane.normal) - plane.dist;
  if (dist > radius) {
    stainNode(world, node.children[0] as mnode_t);
    return;
  }
  if (dist < -radius) {
    stainNode(world, node.children[1] as mnode_t);
    return;
  }
  for (let i = 0; i < node.numsurfaces; i++) {
    const surf = world.surfaces![node.firstsurface + i];
    if ((surf.flags & UNSTAINABLE) === 0) stainSurface(surf);
  }
  stainNode(world, node.children[0] as mnode_t);
  stainNode(world, node.children[1] as mnode_t);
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
  world: model_t,
  org: ArrayLike<number>,
  red: number,
  green: number,
  blue: number,
  rad: number,
  brushes: readonly Entity[],
  brushCount: number,
): void {
  const strength = Math.min(r_stains.value, 1);
  if (!(strength > 0) || world.nodes === null) return;
  radius = rad;
  floor = 255 - strength * 255;
  tint[0] = red;
  tint[1] = green;
  tint[2] = blue;
  at[0] = org[0];
  at[1] = org[1];
  at[2] = org[2];
  stainNode(world, world.nodes[0]);

  for (let i = 0; i < brushCount; i++) {
    const ent = brushes[i];
    const model = ent.model;
    if (model == null || model.surfaces !== world.surfaces) continue;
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
    stainNode(world, model.nodes![model.hulls[0].firstclipnode]);
  }
}

/**
 * Fades every stain a step each `r_stainfadetime`. `r_stains 0` takes them
 * all off, where FTE only stops drawing and fading them.
 * @see FTEQW engine/client/r_surf.c Surf_LessenStains
 */
export function lessenStains(frametime: number): void {
  if (stained.length === 0) return;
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
    const map = surf.stain!;
    let left = false;
    for (let i = 0; i < map.length; i++) {
      if (map[i] < limit) {
        map[i] += amount;
        left = true;
      } else {
        map[i] = 255;
      }
    }
    surf.stained = left;
    if (left) stained[kept++] = surf;
    markChanged(surf);
  }
  stained.length = kept;
}

/**
 * Forgets every stain: the lightmaps of a new map are built without them.
 * @see FTEQW engine/client/r_surf.c Surf_WipeStains
 */
export function wipeStains(): void {
  for (let n = 0; n < stained.length; n++) {
    stained[n].stain!.fill(255);
    stained[n].stained = false;
  }
  for (let n = 0; n < stainChangedSurfaces.length; n++) {
    stainChangedSurfaces[n].stainChanged = false;
  }
  stained.length = 0;
  stainChangedSurfaces.length = 0;
  fadeClock = 0;
}
