// Origin: Icaro
// The traces that build a walk graph (walk_grid.ts): the player's box and
// points against a map and its brush entities.

import {
  svHullPointContents,
  svRecursiveHullCheck,
} from "../../../src/sim/world_hull.ts";
import { Trace } from "../../../src/sim/trace.ts";
import type { DModel, Model } from "../../../src/sim/model/types.ts";
import type { Hull } from "../../../src/sim/model/types_brush.ts";
import type { Vec3Read } from "../../../src/sim/mathlib.ts";
import { playerMaxs, playerMins } from "../../../src/sim/pmove/pmove_state.ts";
import {
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import type { NavEnt } from "./walk_entities.ts";

// Clip kinds
const CLIP_STATIC = 0; // blocks moves and fits (func_wall)
export const CLIP_MOVER = 1; // a floor only: ignored when a trace starts inside it

/** A brush entity's clipping hull, as the traces test it */
export interface NavClip {
  ent: number;
  kind: number;
  headnode: number;
  offset: Float32Array;
  emins: Float32Array;
  emaxs: Float32Array;
  blocksFit: boolean;
  platLow: boolean;
}

/** The clips near each square of the map, so a trace needn't test them all */
interface NavClipIndex {
  readonly x0: number;
  readonly y0: number;
  readonly w: number;
  readonly h: number;
  /** by square: indices into the clips, ascending */
  readonly cells: (readonly number[])[];
  /** every index, for a trace longer than CLIP_REACH */
  readonly all: readonly number[];
}

/** What the traces test: a map, and its clips */
export interface NavTraceWorld {
  readonly hull0: Hull;
  readonly hull1: Hull;
  readonly clips: readonly NavClip[];
  readonly index: NavClipIndex;
  /** where navTrace goes from and to: the caller sets them */
  readonly start: Float32Array;
  readonly end: Float32Array;
  /** navTrace's result */
  readonly hit: Trace;
}

const CLIP_CELL = 256; // side of an index square, units
const CLIP_REACH = 128; // the widest trace looked up; build traces cross a grid step or two

// Every NavTraceWorld shares these: a trace's result lasts until the next.
// TypeScript keeps a narrowed tr.startsolid across navTrace() calls, so a
// check after an earlier "=== true" one reads it as a plain boolean
const tr = new Trace();
const trSub = new Trace();
const tStart = new Float32Array(3);
const tEnd = new Float32Array(3);
const tStartL = new Float32Array(3);
const tEndL = new Float32Array(3);
const tPoint = new Float32Array(3);

function navClip(
  ent: number,
  rec: NavEnt,
  submodels: readonly DModel[],
  { kind, dz, blocksFit }: Pick<NavClip, "kind" | "blocksFit"> & { dz: number },
): NavClip {
  const sm = submodels[rec.model];
  const offset = new Float32Array([
    rec.origin[0],
    rec.origin[1],
    rec.origin[2] + dz,
  ]);
  // hull 1 solids grow by the player box: mins - VEC_HULL_MAX, maxs - VEC_HULL_MIN
  const emins = new Float32Array(3), emaxs = new Float32Array(3);
  for (let k = 0; k < 3; k++) {
    emins[k] = sm.mins[k] + offset[k] - playerMaxs[k] - 1;
    emaxs[k] = sm.maxs[k] + offset[k] - playerMins[k] + 1;
  }

  return {
    ent,
    kind,
    headnode: sm.headnode[1],
    offset,
    emins,
    emaxs,
    blocksFit,
    platLow: dz !== 0,
  };
}

/** The clipping hulls of the entities the player collides with */
export function navClips(
  ents: readonly NavEnt[],
  submodels: readonly DModel[],
): NavClip[] {
  const clips: NavClip[] = [];
  for (const [i, rec] of ents.entries()) {
    const mover = { kind: CLIP_MOVER, dz: 0, blocksFit: false };
    switch (rec.classname) {
      case "func_wall":
        clips.push(
          navClip(i, rec, submodels, {
            kind: CLIP_STATIC,
            dz: 0,
            blocksFit: true,
          }),
        );
        break;
      case "func_door":
      case "func_door_secret":
        clips.push(navClip(i, rec, submodels, mover));
        break;
      case "func_plat":
        clips.push(
          navClip(i, rec, submodels, mover),
          navClip(i, rec, submodels, {
            kind: CLIP_MOVER,
            dz: -rec.drop,
            blocksFit: true,
          }),
        );
        break;
    }
  }
  return clips;
}

/** Indexes clips by the CLIP_CELL squares their boxes touch */
function indexClips(
  clips: readonly NavClip[],
  mins: Vec3Read,
  maxs: Vec3Read,
): NavClipIndex {
  const x0 = Math.floor(mins[0] / CLIP_CELL);
  const y0 = Math.floor(mins[1] / CLIP_CELL);
  const w = Math.floor(maxs[0] / CLIP_CELL) - x0 + 1;
  const h = Math.floor(maxs[1] / CLIP_CELL) - y0 + 1;
  const cells = Array.from({ length: w * h }, (): number[] => []);
  for (const [i, { emins, emaxs }] of clips.entries()) {
    // CLIP_REACH wider on the low side: clipsNear looks up a trace's low corner
    const cx1 = clipCell(emaxs[0], x0, w), cy1 = clipCell(emaxs[1], y0, h);
    for (let cy = clipCell(emins[1] - CLIP_REACH, y0, h); cy <= cy1; cy++) {
      for (let cx = clipCell(emins[0] - CLIP_REACH, x0, w); cx <= cx1; cx++) {
        cells[cx + cy * w].push(i);
      }
    }
  }
  return { x0, y0, w, h, cells, all: [...clips.keys()] };
}

/** The index column (or row) of a coordinate; those outside go to the edge */
function clipCell(v: number, first: number, count: number): number {
  return Math.min(Math.max(Math.floor(v / CLIP_CELL) - first, 0), count - 1);
}

/** The clips a trace within these bounds could touch, in the clips' order */
function clipsNear(
  index: NavClipIndex,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): readonly number[] {
  if (x1 - x0 > CLIP_REACH || y1 - y0 > CLIP_REACH) return index.all;
  return index.cells[
    clipCell(x0, index.x0, index.w) + clipCell(y0, index.y0, index.h) * index.w
  ];
}

/** Sets up the traces of a map with these clips */
export function navTraceWorld(
  { hulls, mins, maxs }: Model,
  clips: readonly NavClip[],
): NavTraceWorld {
  return {
    hull0: hulls[0],
    hull1: hulls[1],
    clips,
    index: indexClips(clips, mins, maxs),
    start: tStart,
    end: tEnd,
    hit: tr,
  };
}

export function traceReset(t: Trace, end: Vec3Read): void {
  t.allsolid = true;
  t.startsolid = false;
  t.inopen = false;
  t.inwater = false;
  t.fraction = 1;
  t.endpos[0] = end[0];
  t.endpos[1] = end[1];
  t.endpos[2] = end[2];
  t.plane.normal[0] = 0;
  t.plane.normal[1] = 0;
  t.plane.normal[2] = 0;
  t.plane.dist = 0;
  t.ent = null;
}

// Player-box trace from tStart to tEnd against the world and the clips
// (movers too when movers is true). The result is in tr. Returns the index of
// the clip it stopped on, or -1 for the world. Like svMoveInto with MOVE_NOMONSTERS, but on
// submodel hulls straight from the world model, so no server is needed.
export function navTrace(world: NavTraceWorld, movers: boolean): number {
  const { hull1, clips } = world;
  traceReset(tr, tEnd);
  let hitClip = -1;
  svRecursiveHullCheck(
    hull1,
    hull1.firstclipnode,
    0,
    1,
    tStart,
    tEnd,
    tr,
  );
  if (tr.allsolid === true || tr.startsolid === true) {
    return hitClip;
  }

  const lo0 = Math.min(tStart[0], tEnd[0]),
    hi0 = Math.max(tStart[0], tEnd[0]);
  const lo1 = Math.min(tStart[1], tEnd[1]),
    hi1 = Math.max(tStart[1], tEnd[1]);
  const lo2 = Math.min(tStart[2], tEnd[2]),
    hi2 = Math.max(tStart[2], tEnd[2]);
  const near = clipsNear(world.index, lo0, hi0, lo1, hi1);
  for (let n = 0; n < near.length; n++) {
    const i = near[n];
    const c = clips[i];
    if (c.kind === CLIP_MOVER && movers !== true) {
      continue;
    }
    if (
      hi0 < c.emins[0] || lo0 > c.emaxs[0] || hi1 < c.emins[1] ||
      lo1 > c.emaxs[1] || hi2 < c.emins[2] || lo2 > c.emaxs[2]
    ) {
      continue;
    }

    for (let k = 0; k < 3; k++) {
      tStartL[k] = tStart[k] - c.offset[k];
      tEndL[k] = tEnd[k] - c.offset[k];
    }

    traceReset(trSub, tEndL);
    svRecursiveHullCheck(
      hull1,
      c.headnode,
      0,
      1,
      tStartL,
      tEndL,
      trSub,
    );
    if (trSub.startsolid === true) {
      if (c.kind === CLIP_MOVER) {
        continue; // inside a door: it will open (or is the floor of another)
      }
      tr.startsolid = true;
      tr.fraction = 0;
      tr.endpos[0] = tStart[0];
      tr.endpos[1] = tStart[1];
      tr.endpos[2] = tStart[2];
      return i;
    }

    if (trSub.fraction < tr.fraction) {
      tr.fraction = trSub.fraction;
      tr.endpos[0] = trSub.endpos[0] + c.offset[0];
      tr.endpos[1] = trSub.endpos[1] + c.offset[1];
      tr.endpos[2] = trSub.endpos[2] + c.offset[2];
      tr.plane.normal[0] = trSub.plane.normal[0];
      tr.plane.normal[1] = trSub.plane.normal[1];
      tr.plane.normal[2] = trSub.plane.normal[2];
      hitClip = i;
    }
  }

  return hitClip;
}

// True if the player box fits at p: not in the world, a func_wall or a
// lowered plat
export function navFits(world: NavTraceWorld, p: Vec3Read): boolean {
  const { hull1, clips } = world;
  if (
    svHullPointContents(hull1, hull1.firstclipnode, p) === CONTENTS_SOLID
  ) {
    return false;
  }

  const near = clipsNear(world.index, p[0], p[0], p[1], p[1]);
  for (let n = 0; n < near.length; n++) {
    const c = clips[near[n]];
    if (c.blocksFit !== true) {
      continue;
    }
    if (
      p[0] < c.emins[0] || p[0] > c.emaxs[0] || p[1] < c.emins[1] ||
      p[1] > c.emaxs[1] || p[2] < c.emins[2] || p[2] > c.emaxs[2]
    ) {
      continue;
    }
    tPoint[0] = p[0] - c.offset[0];
    tPoint[1] = p[1] - c.offset[1];
    tPoint[2] = p[2] - c.offset[2];
    if (
      svHullPointContents(hull1, c.headnode, tPoint) === CONTENTS_SOLID
    ) {
      return false;
    }
  }

  return true;
}

export function pointContents0(
  { hull0 }: NavTraceWorld,
  x: number,
  y: number,
  z: number,
): number {
  tPoint[0] = x;
  tPoint[1] = y;
  tPoint[2] = z;
  return svHullPointContents(hull0, hull0.firstclipnode, tPoint);
}

export function isLiquid(c: number): boolean {
  return c <= CONTENTS_WATER && c !== CONTENTS_SOLID;
}
