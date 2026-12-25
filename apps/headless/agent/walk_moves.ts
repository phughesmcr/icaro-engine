// Origin: Icaro
// The moves a walk graph links (walk_grid.ts, step 2): whether the player can
// walk, swim or jump from one node to another.

import { STEPSIZE } from "../../../src/sim/limits.ts";
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
} from "../../../src/sim/model/bspfile.ts";
import { playerMaxs, playerMins } from "../../../src/sim/pmove/pmove_state.ts";
import type { NavExit, NavTeleporter } from "./walk_entities.ts";
import {
  NAV_LINK_DROP,
  NAV_LINK_EXIT,
  NAV_LINK_JUMP,
  NAV_LINK_MOVER,
  NAV_LINK_SLIME,
  NAV_LINK_SWIM,
} from "./walk_graph.ts";
import { FLOOR_Z } from "./walk_samples.ts";
import {
  CLIP_MOVER,
  isLiquid,
  navTrace,
  navTraceShared,
  type NavTraceWorld,
  pointContents0,
} from "./walk_traces.ts";

const SUBSTEP = 16; // longest walk simulation step

/** What walk returns when a teleporter takes the player */
export const WALK_TELEPORTED = -2;

/** A trigger a walk can pass through: an exit, or a teleporter that leads to a node */
export interface NavTrigger {
  /** its index in NavGraph.ents */
  readonly ent: number;
  readonly rec: NavExit | NavTeleporter;
}

/** The moves between a graph's nodes. Each returns link flags, or -1 if it fails */
export interface NavMoves {
  /** the trigger walk() last touched */
  touched: NavTrigger | null;
  walk(a: number, b: number, movers: boolean, maxdrop: number): number;
  swim(a: number, b: number): number;
  jump(a: number, b: number): number;
}

export function createMoves(
  world: NavTraceWorld,
  nodePos: Float32Array,
  triggers: readonly NavTrigger[],
  jumpHeight: number,
): NavMoves {
  const { clips } = world;
  // TypeScript keeps a narrowed tr.startsolid across navTrace() calls, so a
  // check after an earlier "=== true" one reads it as a plain boolean
  const { start: tStart, end: tEnd, hit: tr } = navTraceShared;
  const moves: NavMoves = { touched: null, walk, swim, jump };
  const pa = new Float32Array(3);

  // Simulated walk from node a to node b: link flags, -1 if it fails, or
  // WALK_TELEPORTED if it touches a teleporter (moves.touched) on the way.
  // movers false walks as if every door and plat had moved away; maxdrop is
  // the longest fall allowed.
  function walk(
    a: number,
    b: number,
    movers: boolean,
    maxdrop: number,
  ): number {
    const ax = nodePos[a * 3],
      ay = nodePos[a * 3 + 1],
      az = nodePos[a * 3 + 2];
    const bx = nodePos[b * 3],
      by = nodePos[b * 3 + 1],
      bz = nodePos[b * 3 + 2];
    const dx = bx - ax, dy = by - ay;
    const steps = Math.ceil(Math.sqrt(dx * dx + dy * dy) / SUBSTEP);
    let flags = 0;
    moves.touched = null;
    pa[0] = ax;
    pa[1] = ay;
    pa[2] = az;
    for (let s = 1; s <= steps; s++) {
      const tx = ax + dx * s / steps, ty = ay + dy * s / steps;

      // step up
      tStart[0] = pa[0];
      tStart[1] = pa[1];
      tStart[2] = pa[2];
      tEnd[0] = pa[0];
      tEnd[1] = pa[1];
      tEnd[2] = pa[2] + STEPSIZE;
      navTrace(world, false);
      if (tr.startsolid === true) {
        return -1;
      }
      const uz = tr.endpos[2];

      // move
      tStart[2] = uz;
      tEnd[0] = tx;
      tEnd[1] = ty;
      tEnd[2] = uz;
      navTrace(world, false);
      if (tr.startsolid || tr.fraction < 1) {
        return -1;
      }

      // settle down, as far as a drop allows
      tStart[0] = tx;
      tStart[1] = ty;
      tEnd[2] = uz - STEPSIZE - maxdrop;
      const hitClip = navTrace(world, movers);
      if (
        tr.startsolid || tr.fraction === 1 ||
        tr.plane.normal[2] <= FLOOR_Z
      ) {
        return -1;
      }

      const nz = tr.endpos[2];

      // triggers touched on the way (falling through one, too)
      const x0 = Math.min(pa[0], tx) + playerMins[0],
        x1 = Math.max(pa[0], tx) + playerMaxs[0];
      const y0 = Math.min(pa[1], ty) + playerMins[1],
        y1 = Math.max(pa[1], ty) + playerMaxs[1];
      for (const trigger of triggers) {
        const { classname, mins, maxs } = trigger.rec;
        if (
          x1 < mins[0] || x0 > maxs[0] || y1 < mins[1] ||
          y0 > maxs[1] || uz + playerMaxs[2] < mins[2] ||
          nz + playerMins[2] > maxs[2]
        ) {
          continue;
        }
        moves.touched = trigger;
        if (classname === "trigger_teleport") {
          return WALK_TELEPORTED; // the caller links to the destination
        }
        flags |= NAV_LINK_EXIT;
      }

      if (pa[2] - nz > STEPSIZE) {
        flags |= NAV_LINK_DROP;
      }
      if (
        hitClip !== -1 && clips[hitClip].kind === CLIP_MOVER
      ) {
        flags |= NAV_LINK_MOVER;
      }
      const fc = pointContents0(world, tx, ty, nz - 23);
      if (fc === CONTENTS_LAVA) {
        return -1;
      }
      if (fc === CONTENTS_SLIME) {
        flags |= NAV_LINK_SLIME;
      }
      pa[0] = tx;
      pa[1] = ty;
      pa[2] = nz;
    }

    if (Math.abs(pa[2] - bz) > 1) {
      return -1;
    }
    return flags;
  }

  // Swim up from node a (origin in liquid) to the higher node b: the
  // column above a is open and liquid up to near b's floor, so the player
  // can swim up and climb out (a water jump, sv_user.c / CheckWaterJump);
  // then the move across at b's height is clear. Link flags, or -1
  function swim(a: number, b: number): number {
    const ax = nodePos[a * 3],
      ay = nodePos[a * 3 + 1],
      az = nodePos[a * 3 + 2];
    const bx = nodePos[b * 3],
      by = nodePos[b * 3 + 1],
      bz = nodePos[b * 3 + 2];
    if (
      bz <= az || isLiquid(pointContents0(world, ax, ay, bz - 24 - 16)) !== true
    ) {
      return -1;
    }
    tStart[0] = ax;
    tStart[1] = ay;
    tStart[2] = az;
    tEnd[0] = ax;
    tEnd[1] = ay;
    tEnd[2] = bz;
    navTrace(world, false);
    if (tr.startsolid === true || tr.fraction < 1) {
      return -1;
    }
    tStart[2] = bz;
    tEnd[0] = bx;
    tEnd[1] = by;
    navTrace(world, false);
    if (tr.startsolid || tr.fraction < 1) {
      return -1;
    }
    return NAV_LINK_SWIM;
  }

  // Jump from node a to neighbour b: straight up jumpHeight units, across at
  // that height, then down onto b (sv_user.c jump velocity 270 with
  // sv_gravity 800 peaks near 45). Covers ledges and short gaps. Where
  // the ceiling is low, crossing just above b's height is tried too.
  // Link flags, or -1
  function jump(a: number, b: number): number {
    const az = nodePos[a * 3 + 2], bz = nodePos[b * 3 + 2];
    if (bz > az + jumpHeight - 2) {
      return -1;
    }
    if (jumpAt(a, b, az + jumpHeight) === true) {
      return jumpTrig(a, b, az + jumpHeight) === true ? -1 : NAV_LINK_JUMP;
    }
    if (bz + 1 > az && jumpAt(a, b, bz + 1) === true) {
      return jumpTrig(a, b, bz + 1) === true ? -1 : NAV_LINK_JUMP;
    }
    return -1;
  }

  // Whether a jump's box (up to top) touches a teleporter or exit trigger:
  // such jumps aren't linked, as walk() alone handles those triggers
  function jumpTrig(a: number, b: number, top: number): boolean {
    const ax = nodePos[a * 3], ay = nodePos[a * 3 + 1];
    const bx = nodePos[b * 3], by = nodePos[b * 3 + 1];
    const z0 = Math.min(nodePos[a * 3 + 2], nodePos[b * 3 + 2]) +
      playerMins[2];
    const z1 = top + playerMaxs[2];
    const x0 = Math.min(ax, bx) + playerMins[0],
      x1 = Math.max(ax, bx) + playerMaxs[0];
    const y0 = Math.min(ay, by) + playerMins[1],
      y1 = Math.max(ay, by) + playerMaxs[1];
    for (const { rec: { mins, maxs } } of triggers) {
      if (
        x1 < mins[0] || x0 > maxs[0] || y1 < mins[1] ||
        y0 > maxs[1] || z1 < mins[2] || z0 > maxs[2]
      ) {
        continue;
      }
      return true;
    }

    return false;
  }

  function jumpAt(a: number, b: number, top: number): boolean {
    const ax = nodePos[a * 3],
      ay = nodePos[a * 3 + 1],
      az = nodePos[a * 3 + 2];
    const bx = nodePos[b * 3],
      by = nodePos[b * 3 + 1],
      bz = nodePos[b * 3 + 2];
    tStart[0] = ax;
    tStart[1] = ay;
    tStart[2] = az;
    tEnd[0] = ax;
    tEnd[1] = ay;
    tEnd[2] = top;
    navTrace(world, false);
    if (tr.startsolid === true || tr.fraction < 1) {
      return false;
    }
    tStart[2] = top;
    tEnd[0] = bx;
    tEnd[1] = by;
    navTrace(world, false);
    if (tr.startsolid || tr.fraction < 1) {
      return false;
    }
    tStart[0] = bx;
    tStart[1] = by;
    tEnd[2] = bz - 1;
    navTrace(world, true);
    return !tr.startsolid && tr.fraction < 1 &&
      Math.abs(tr.endpos[2] - bz) <= 1;
  }

  return moves;
}
