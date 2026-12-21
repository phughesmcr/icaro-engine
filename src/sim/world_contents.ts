// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/world.c
// world queries: point contents, including entities that act as volumes

import { AreaNode, type World } from "./world_state.ts";
import {
  CONTENTS_CURRENT_0,
  CONTENTS_CURRENT_DOWN,
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SKY,
  CONTENTS_WATER,
} from "./model/bspfile.ts";
import { SOLID_BSP, SOLID_NOT } from "./limits.ts";
import type { Edict } from "../vm/edict_mem.ts";
import { vec3Origin, type Vec3Read } from "./mathlib.ts";
import { Trace } from "./trace.ts";
import {
  type AreaLink,
  EV_ABSMAX,
  EV_ABSMIN,
  EV_SKIN,
  EV_SOLID,
} from "./world_deps.ts";
import { svHullPointContents } from "./world_hull.ts";
import { svClipMoveToEntity } from "./world_clip.ts";

export function svPointContentsImpl(world: World, p: Vec3Read): number {
  const worldmodel = world.source.worldmodel;
  if (worldmodel === null) {
    return CONTENTS_EMPTY;
  }

  let cont = svHullPointContents(worldmodel.hulls[0], 0, p);
  if (cont <= CONTENTS_CURRENT_0 && cont >= CONTENTS_CURRENT_DOWN) {
    cont = CONTENTS_WATER;
  }
  return cont;
}

export const contentsTrace = new Trace();

/**
 * The first linked entity with a negative `skin` that a box at `origin` is
 * inside: a ladder when `ladder`, otherwise a water, slime, lava or sky volume.
 * Returns its contents (currents as water), or null.
 */
function entityContentsInNode(
  world: World,
  node: AreaNode,
  origin: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  ladder: boolean,
): number | null {
  for (
    let l: AreaLink = node.solidEdicts.next;
    l !== node.solidEdicts;
    l = l.next
  ) {
    const touch = l._owner;
    if (touch === undefined) continue;
    const tf = touch._floatView;
    // fluids come from brush models only (QSS traces MOVE_NOMONSTERS)
    if (
      tf[EV_SKIN] >= 0 || tf[EV_SOLID] === SOLID_NOT ||
      (!ladder && tf[EV_SOLID] !== SOLID_BSP)
    ) {
      continue;
    }

    let contents = tf[EV_SKIN] | 0;
    if (contents <= CONTENTS_CURRENT_0 && contents >= CONTENTS_CURRENT_DOWN) {
      contents = CONTENTS_WATER;
    }
    if (
      ladder ?
        contents !== CONTENTS_LADDER :
        contents > CONTENTS_WATER || contents < CONTENTS_SKY
    ) {
      continue;
    }

    if (
      origin[0] + mins[0] > tf[EV_ABSMAX] ||
      origin[1] + mins[1] > tf[EV_ABSMAX + 1] ||
      origin[2] + mins[2] > tf[EV_ABSMAX + 2] ||
      origin[0] + maxs[0] < tf[EV_ABSMIN] ||
      origin[1] + maxs[1] < tf[EV_ABSMIN + 1] ||
      origin[2] + maxs[2] < tf[EV_ABSMIN + 2]
    ) {
      continue;
    }

    if (
      svClipMoveToEntity(
        world,
        touch,
        origin,
        mins,
        maxs,
        origin,
        contentsTrace,
      )
        .startsolid
    ) {
      return contents;
    }
  }

  if (node.axis === -1) return null;

  let found: number | null = null;
  if (origin[node.axis] + maxs[node.axis] > node.dist) {
    found = entityContentsInNode(
      world,
      node.children[0]!,
      origin,
      mins,
      maxs,
      ladder,
    );
  }
  if (found === null && origin[node.axis] + mins[node.axis] < node.dist) {
    found = entityContentsInNode(
      world,
      node.children[1]!,
      origin,
      mins,
      maxs,
      ladder,
    );
  }
  return found;
}

/**
 * The water, slime, lava or sky volume an entity's negative `skin` makes at
 * `p`, or null. Unlike QSS, a ladder volume isn't water (as FTEQW
 * SV_CheckWater, which counts only fluids).
 * @see Quakespasm-Spiked Quake/world.c SV_PointContentsAllBsps
 */
export function svEntityContents(world: World, p: Vec3Read): number | null {
  return entityContentsInNode(
    world,
    world.areanodes[0],
    p,
    vec3Origin,
    vec3Origin,
    false,
  );
}

/** Whether `ent`'s box is inside a ladder volume (skin CONTENTS_LADDER) */
export function inLadder(world: World, ent: Edict): boolean {
  return entityContentsInNode(
    world,
    world.areanodes[0],
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    true,
  ) !== null;
}
