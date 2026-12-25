// PM_* player movement and hull traces (pmove.ts, from QW's pmove.c and
// pmovetst.c). The random-hull tests check the flat clipnode walk (hull.ts)
// against the walk as the C has it, through pmRecursiveHullCheck and the
// server's svRecursiveHullCheck (world.ts), which are one walk with the two
// hooks: chase.ts uses the PM hooks where chase.c used the SV walk. The
// random hulls only have in-range nodes, so the one known difference (SV
// Sys_Errors on a bad node, PM logs and goes on) is not exercised.

import { assert, assertEqual, assertNear } from "../../support/assert.ts";
import { FZ_BoundVec } from "../../support/fuzz.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import {
  BUTTON_JUMP,
  createMovevars,
  createPlayerMove,
  type Movevars,
  movevars as boundVars,
  type PlayerMove,
  PM_MOVETYPE_FLY,
  PM_MOVETYPE_WALK,
  pmBind,
  pmGetOnGround,
  pmGetOnLadder,
  pmGetWaterLevel,
  pmGetWaterType,
  pmove as boundMove,
  PmTrace,
  type PortalTransformFn,
} from "../../../src/sim/pmove/pmove_state.ts";
import { playerMove, pmPlayerMove } from "../../../src/sim/pmove/pmove.ts";
import {
  pmHullForBox,
  pmHullPointContents,
  pmInitBoxHull,
  pmRecursiveHullCheck,
} from "../../../src/sim/pmove/pmove_hull.ts";
import { nudgePosition } from "../../../src/sim/pmove/pmove_position.ts";
import {
  axialPlane,
  hullModel,
  hullNode,
  makeHull,
  type PlaneFixture,
  portalWorld,
} from "../../support/hull.ts";
import type { HullTrace } from "../../../src/sim/hull.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import { Hull } from "../../../src/sim/model/types_brush.ts";
import { angleVectors } from "../../../src/sim/mathlib.ts";
import { nqAccelerate, nqFriction } from "../../../src/sim/nq_move.ts";

// The move state these tests trace through, as one side would own it
const pmove = createPlayerMove();

const { svRecursiveHullCheck } = await import("../../../src/sim/world_hull.ts");
const { Trace } = await import("../../../src/sim/trace.ts");

// first in the file: nothing has run pmInitBoxHull or pmoveInit yet
Deno.test("the box hull is built at load, before pmoveInit", () => {
  // unbuilt, each child is node 0, and a trace against a box loops for ever
  const box = pmHullForBox([-16, -16, -24], [16, 16, 32]);
  for (let i = 0; i < 6; i++) {
    assertEqual(hullNode(box, i).children[i & 1], CONTENTS_EMPTY, `node ${i}`);
    assertEqual(
      hullNode(box, i).children[(i & 1) ^ 1],
      i < 5 ? i + 1 : CONTENTS_SOLID,
      `node ${i}`,
    );
  }
});

Deno.test("PM_PlayerMove keeps backed-up fraction aligned with endpos", () => {
  // The root divides on X. Each child then collides at a slightly different
  // Y plane, forcing the recursive trace to back its impact point out of solid.
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, 2]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [
      {
        type: 0,
        dist: 0,
        normal: new Float32Array([1, 0, 0]),
      },
      {
        type: 1,
        dist: Math.fround(-9.3),
        normal: new Float32Array([0, 1, 0]),
      },
      {
        type: 1,
        dist: Math.fround(-9.43125),
        normal: new Float32Array([0, 1, 0]),
      },
    ],
  });

  const pe = pmove.physents[0];
  const oldNumPhysent = pmove.numphysent;
  const oldModel = pe.model;
  const oldOrigin = pe.origin.slice();

  try {
    pmove.numphysent = 1;
    pe.origin.fill(0);
    pe.model = hullModel([new Hull(), hull]);

    const start = new Float32Array([1, 10, 0]);
    const end = new Float32Array([-0.01, -10, 0]);
    const trace = pmPlayerMove(pmove, start, end);

    if (trace.startsolid === true || trace.allsolid === true) {
      throw new Error("expected an ordinary empty-to-solid trace");
    }

    assertNear(
      trace.fraction,
      0.9618316608252936,
      0.000001,
      "backed-up fraction",
    );

    for (let i = 0; i < 3; i++) {
      const implied = start[i] + trace.fraction * (end[i] - start[i]);
      assertNear(
        trace.endpos[i],
        implied,
        0.000001,
        `fraction/endpos axis ${i}`,
      );
    }

    if (
      pmHullPointContents(hull, hull.firstclipnode, trace.endpos) !==
        CONTENTS_EMPTY
    ) {
      throw new Error("backed-up end position remained solid");
    }
  } finally {
    pmove.numphysent = oldNumPhysent;
    pe.model = oldModel;
    pe.origin.set(oldOrigin);
  }
});

// the walk as the C has it, a node object at a time
function ref_contents(hull: Hull, num: number, p: Float32Array): number {
  while (num >= 0) {
    const node = hullNode(hull, num);
    const plane = node.plane;
    let d;
    if (plane.type < 3) {
      d = p[plane.type] - plane.dist;
    } else {
      d = plane.normal[0] * p[0] + plane.normal[1] * p[1] +
        plane.normal[2] * p[2] - plane.dist;
    }
    num = node.children[d < 0 ? 1 : 0];
  }
  return num;
}

function make_hull(rnd: () => number): Hull {
  const nplanes = 12;
  const planes: PlaneFixture[] = [];
  for (let i = 0; i < nplanes; i++) {
    const type = i % 6;
    const normal = new Float32Array(3);
    if (type < 3) normal[type] = 1;
    else for (let k = 0; k < 3; k++) normal[k] = rnd() * 2 - 1;
    planes.push({ normal, dist: (rnd() - 0.5) * 400, type });
  }
  const count = 40;
  const leaves = [CONTENTS_EMPTY, CONTENTS_SOLID, CONTENTS_WATER];
  const clipnodes: { planenum: number; children: Int16Array }[] = [];
  for (let i = 0; i < count; i++) {
    const kid = () =>
      i * 2 + 2 < count && rnd() < 0.7 ?
        i + 1 + Math.floor(rnd() * (count - i - 1)) :
        leaves[Math.floor(rnd() * 3)];
    clipnodes.push({
      planenum: Math.floor(rnd() * nplanes),
      children: new Int16Array([kid(), kid()]),
    });
  }
  return makeHull({
    firstclipnode: 0,
    lastclipnode: count - 1,
    clipnodes,
    planes,
  });
}

Deno.test("PM_HullPointContents matches the C's walk on random hulls", () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const p = new Float32Array(3);

  for (let h = 0; h < 20; h++) {
    const hull = make_hull(rnd);
    for (let n = 0; n < 300; n++) {
      for (let k = 0; k < 3; k++) p[k] = (rnd() - 0.5) * 600;
      const a = pmHullPointContents(hull, 0, p);
      const b = ref_contents(hull, 0, p);
      if (a !== b) {
        throw new Error(`hull ${h} point ${n}: expected ${b}, got ${a}`);
      }
    }
  }
});

function reset(trace: HullTrace, allsolid: boolean, end: Float32Array): void {
  trace.allsolid = allsolid;
  trace.startsolid = false;
  trace.inopen = false;
  trace.inwater = false;
  trace.fraction = 1;
  trace.endpos[0] = end[0];
  trace.endpos[1] = end[1];
  trace.endpos[2] = end[2];
  trace.plane.normal[0] = 0;
  trace.plane.normal[1] = 0;
  trace.plane.normal[2] = 0;
  trace.plane.dist = 0;
}

const FIELDS = [
  "allsolid",
  "startsolid",
  "inopen",
  "inwater",
  "fraction",
] as const;

// pmove's trace against the server's, field by field
function sameTrace(pm: HullTrace, sv: HullTrace, where: string): void {
  for (const f of FIELDS) {
    if (pm[f] !== sv[f]) {
      throw new Error(`${where}: ${f} ${pm[f]} vs ${sv[f]}`);
    }
  }
  for (let k = 0; k < 3; k++) {
    if (pm.endpos[k] !== sv.endpos[k]) {
      throw new Error(`${where}: endpos ${pm.endpos} vs ${sv.endpos}`);
    }
    if (pm.plane.normal[k] !== sv.plane.normal[k]) {
      throw new Error(`${where}: plane normal differs`);
    }
  }
  if (pm.plane.dist !== sv.plane.dist) {
    throw new Error(`${where}: plane dist differs`);
  }
}

// a box hull built the way pmInitBoxHull builds it, as plain objects
function ref_box(mins: Float32Array, maxs: Float32Array): Hull {
  const clipnodes: { planenum: number; children: number[] }[] = [];
  const planes: PlaneFixture[] = [];
  for (let i = 0; i < 6; i++) {
    const side = i & 1;
    const children = [0, 0];
    children[side] = CONTENTS_EMPTY;
    children[side ^ 1] = i !== 5 ? i + 1 : CONTENTS_SOLID;
    clipnodes.push({ planenum: i, children });
    const normal = new Float32Array(3);
    normal[i >> 1] = 1;
    planes.push({
      type: i >> 1,
      normal,
      dist: (i & 1) === 0 ? maxs[i >> 1] : mins[i >> 1],
    });
  }
  return makeHull({ firstclipnode: 0, lastclipnode: 5, clipnodes, planes });
}

Deno.test("PM_HullForBox traces match SV_RecursiveHullCheck on a freshly built box after the bounds change", () => {
  pmInitBoxHull();
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const mins = new Float32Array(3), maxs = new Float32Array(3);
  const p1 = new Float32Array(3), p2 = new Float32Array(3);
  const pm = new PmTrace();
  const sv = new Trace();
  let hits = 0;

  for (let b = 0; b < 50; b++) {
    // new bounds every box, so a stale distance would show
    for (let k = 0; k < 3; k++) {
      mins[k] = -10 - rnd() * 40;
      maxs[k] = 10 + rnd() * 40;
    }
    const box = pmHullForBox(mins, maxs);
    const ref = ref_box(mins, maxs);

    for (let n = 0; n < 40; n++) {
      for (let k = 0; k < 3; k++) {
        p1[k] = (rnd() - 0.5) * 200;
        p2[k] = (rnd() - 0.5) * 200;
      }
      reset(pm, true, p2);
      reset(sv, true, p2);
      pmRecursiveHullCheck(box, 0, 0, 1, p1, p2, pm);
      svRecursiveHullCheck(ref, 0, 0, 1, p1, p2, sv);
      sameTrace(pm, sv, `box ${b} trace ${n}`);
      if (sv.fraction < 1) hits++;
      if (pmHullPointContents(box, 0, p1) !== ref_contents(ref, 0, p1)) {
        throw new Error(`box ${b} point ${n}: contents differ`);
      }
    }
  }

  if (hits < 200) {
    throw new Error(`only ${hits} box traces hit`);
  }
});

Deno.test("PM_RecursiveHullCheck matches SV_RecursiveHullCheck on random hulls", () => {
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const p1 = new Float32Array(3);
  const p2 = new Float32Array(3);
  const pm = new PmTrace();
  const sv = new Trace();
  let hits = 0, startsolid = 0, allsolid = 0, total = 0;

  for (let h = 0; h < 20; h++) {
    const hull = make_hull(rnd);
    for (let n = 0; n < 300; n++) {
      for (let k = 0; k < 3; k++) {
        p1[k] = (rnd() - 0.5) * 600;
        p2[k] = (rnd() - 0.5) * 600;
      }
      // chase.ts starts with allsolid false, svMoveInto with allsolid true
      for (const start_allsolid of [false, true]) {
        reset(pm, start_allsolid, p2);
        reset(sv, start_allsolid, p2);
        const a = pmRecursiveHullCheck(hull, 0, 0, 1, p1, p2, pm);
        const b = svRecursiveHullCheck(hull, 0, 0, 1, p1, p2, sv);
        const where = `hull ${h} trace ${n} allsolid=${start_allsolid}`;
        if (a !== b) {
          throw new Error(`${where}: return ${a} vs ${b}`);
        }
        sameTrace(pm, sv, where);
        total++;
        if (pm.fraction < 1) hits++;
        if (pm.startsolid) startsolid++;
        if (pm.allsolid) allsolid++;
      }
    }
  }

  // the comparison must cover impacts, solid starts and all-solid traces
  if (hits < total / 10) throw new Error(`only ${hits}/${total} traces hit`);
  if (startsolid < total / 20) {
    throw new Error(`only ${startsolid}/${total} traces start solid`);
  }
  if (allsolid === 0) throw new Error("no trace stayed all solid");
});

/**
 * One plane at x = 0, solid in front and empty behind. A NaN point goes to the
 * front child at every node, so a NaN mid point is always solid here.
 */
function nanTrapHull() {
  return makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [
      {
        planenum: 0,
        children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
      },
    ],
    planes: [{ type: 0, dist: 0, normal: new Float32Array([1, 0, 0]) }],
  });
}

Deno.test("PM_RecursiveHullCheck stops at the start for a NaN end instead of hanging", () => {
  const hull = nanTrapHull();
  const start = new Float32Array([-10, 0, 0]);
  const trace = new PmTrace();
  trace.allsolid = true;
  trace.fraction = 1;
  trace.endpos.fill(NaN);
  pmRecursiveHullCheck(
    hull,
    0,
    0,
    1,
    start,
    FZ_BoundVec([NaN, 0, 0], 10000),
    trace,
  );
  assertEqual(trace.allsolid, false, "the start is in the open");
  assertEqual(trace.fraction, 0, "fraction");
  for (let i = 0; i < 3; i++) {
    assertEqual(trace.endpos[i], start[i], `endpos axis ${i} is the start`);
  }
});

Deno.test("an exact origin against an angled wall is left where it is, and one in it is nudged 1/8 out", () => {
  // solid where x + y < 0 (#1006's case: the server stops 1/32 short of the
  // wall, and the exact origin it sends needs no unrounding)
  const side = Math.SQRT1_2;
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [
      {
        planenum: 0,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [{ type: 3, dist: 0, normal: new Float32Array([side, side, 0]) }],
  });
  const pe = pmove.physents[0];
  const oldNumPhysent = pmove.numphysent;
  const oldModel = pe.model;
  const oldOrigin = pe.origin.slice();
  const oldPos = pmove.origin.slice();
  const bound = boundMove;
  const boundV = boundVars;
  pmBind(pmove, createMovevars());

  try {
    pmove.numphysent = 1;
    pe.origin.fill(0);
    pe.model = hullModel([new Hull(), hull]);

    // 1/32 in front of the plane: clear, so exactly as it was
    const near = Math.fround(1 / 32 / side / 2);
    pmove.origin.set([near, near, 0]);
    const before = pmove.origin.slice();
    nudgePosition();
    assertEqual([...pmove.origin].join(), [...before].join(), "clear: kept");

    // 0.002 inside: the first clear neighbour 1/8 away along one axis
    pmove.origin.set([-0.001, -0.001, 0]);
    nudgePosition();
    const moved = Math.abs(pmove.origin[0] + 0.001) +
      Math.abs(pmove.origin[1] + 0.001);
    assertNear(moved, 1 / 8, 1e-6, "one axis moved 1/8");
    assert((pmove.origin[0] + pmove.origin[1]) * side >= 0, "and is clear");
  } finally {
    pmove.numphysent = oldNumPhysent;
    pe.model = oldModel;
    pe.origin.set(oldOrigin);
    pmove.origin.set(oldPos);
    pmBind(bound, boundV);
  }
});

/**
 * A world for playerMove: solid below z 0; above it, water where x > 0 and
 * air where x < 0 (hull 0), and the player hull's floor at z 24 (hull 1)
 */
function waterWorld() {
  const points = makeHull({
    firstclipnode: 0,
    lastclipnode: 1,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_WATER, CONTENTS_EMPTY]),
      },
    ],
    planes: [axialPlane(2, 0), axialPlane(0, 0)],
  });
  const player = makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [
      {
        planenum: 0,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axialPlane(2, 24)],
  });
  return hullModel([points, player]);
}

/** A QW-physics move state in waterWorld, at origin, with a command */
function worldMove(
  world: Model,
  origin: readonly number[],
  forwardmove: number,
  upmove: number,
): PlayerMove {
  const state = createPlayerMove();
  state.origin.set(origin);
  state.numphysent = 1;
  state.physents[0].model = world;
  state.cmd.msec = 20;
  state.cmd.forwardmove = forwardmove;
  state.cmd.upmove = upmove;
  return state;
}

/** What a move leaves in state, for an exact comparison */
function moveResult(state: PlayerMove): string {
  return JSON.stringify([
    Array.from(state.origin),
    Array.from(state.velocity),
    pmGetOnGround(state),
    pmGetWaterType(state),
    state.waterjumptime,
  ]);
}

Deno.test("two move states run interleaved as each runs alone", () => {
  const world = waterWorld();
  const vars = createMovevars();
  // one walks in the air side, one swims up on the water side
  const walker = () => worldMove(world, [-200, 0, 24.5], 400, 0);
  const swimmer = () => worldMove(world, [200, 0, 100], 200, 200);

  const alone = (state: PlayerMove) => {
    const results: string[] = [];
    for (let i = 0; i < 20; i++) {
      playerMove(state, vars);
      results.push(moveResult(state));
    }
    return results;
  };
  const walked = alone(walker());
  const swum = alone(swimmer());

  const a = walker();
  const b = swimmer();
  for (let i = 0; i < 20; i++) {
    playerMove(a, vars);
    assertEqual(moveResult(a), walked[i], `walker, move ${i}`);
    playerMove(b, vars);
    assertEqual(moveResult(b), swum[i], `swimmer, move ${i}`);
  }
});

Deno.test("pmGetOnGround and pmGetWaterType read the state asked for, not the last moved", () => {
  const world = waterWorld();
  const vars = createMovevars();
  const walker = worldMove(world, [-200, 0, 24.5], 400, 0);
  const swimmer = worldMove(world, [200, 0, 100], 200, 0);
  for (let i = 0; i < 5; i++) {
    playerMove(walker, vars);
    playerMove(swimmer, vars);
  }
  // the swimmer moved last
  assertEqual(pmGetOnGround(walker), 0, "the walker stands on the world");
  assertEqual(pmGetWaterType(walker), CONTENTS_EMPTY, "the walker's feet");
  assertEqual(pmGetOnGround(swimmer), -1, "the swimmer stands on nothing");
  assertEqual(pmGetWaterType(swimmer), CONTENTS_WATER, "the swimmer's feet");
  playerMove(walker, vars);
  assertEqual(pmGetWaterType(swimmer), CONTENTS_WATER, "after the walker");
  assertEqual(pmGetOnGround(walker), 0, "after its own move");
});

Deno.test("the QW arm clamps velocity to maxvelocity and clears a NaN, as svCheckVelocity", () => {
  const world = waterWorld();
  const vars = createMovevars();
  // in the air, over the air side, moving away from the water
  const state = worldMove(world, [-200, 0, 100], 0, 0);
  state.velocity[0] = -3000;
  state.velocity[1] = NaN;
  playerMove(state, vars);
  assertEqual(state.velocity[0], -vars.maxvelocity, "clamped");
  assertEqual(state.velocity[1], 0, "the NaN is cleared");
  assertEqual(state.origin[0] < -200, true, "moved");
});

Deno.test("the QW arm holds backward movement while the teleporter lock runs, and counts it down", () => {
  const world = waterWorld();
  const vars = createMovevars();
  // standing on the air side, moving backward, 50 ms of lock left
  const state = worldMove(world, [-200, 0, 24], -400, 0);
  state.teleporttime = 0.05;
  for (let i = 0; i < 3; i++) {
    playerMove(state, vars);
    assertEqual(state.velocity[0], 0, `move ${i} is locked`);
  }
  // forward is not locked
  const ahead = worldMove(world, [-200, 0, 24], 400, 0);
  ahead.teleporttime = 0.05;
  playerMove(ahead, vars);
  assertEqual(ahead.velocity[0] > 0, true, "forward moves");
  assertEqual(state.teleporttime, 0, "the lock ran out over three 20 ms moves");
  playerMove(state, vars);
  assertEqual(state.velocity[0] < 0, true, "the next move goes back");
});

/**
 * A ladder world: floor at z 0 and a wall at x 0 (the player hull's at z 24
 * and x -16), with a ladder volume, physent 1, in front of the wall
 */
function ladderWorld(state: PlayerMove): void {
  const hull = (floor: number, wall: number) =>
    makeHull({
      firstclipnode: 0,
      lastclipnode: 1,
      clipnodes: [
        { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
        {
          planenum: 1,
          children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
        },
      ],
      planes: [axialPlane(2, floor), axialPlane(0, wall)],
    });
  state.numphysent = 2;
  state.physents[0].model = hullModel([hull(0, 0), hull(24, -16)]);
  const ladder = state.physents[1];
  ladder.model = null;
  ladder.origin.fill(0);
  ladder.mins.set([-64, -64, 0]);
  ladder.maxs.set([0, 64, 200]);
  ladder.contents = CONTENTS_LADDER;
}

/**
 * A floor under z -8 and a wall's corner: solid where y < 1200 and x < 1600,
 * in the player's hull (lq_e1m2's corner by door 12)
 */
function cornerWorld() {
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
      { planenum: 1, children: new Int16Array([CONTENTS_EMPTY, 2]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axialPlane(2, -8), axialPlane(1, 1200), axialPlane(0, 1600)],
  });
  return hullModel([hull, hull]);
}

/**
 * A floor at z -8 and a wall whose face, y 1200, looks to -y: a point on the
 * plane is in the wall (a plane's front child), as on lq_e1m1's y 1624 face
 */
function northWallWorld() {
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 1,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
      },
    ],
    planes: [axialPlane(2, -8), axialPlane(1, 1200)],
  });
  return hullModel([hull, hull]);
}

/**
 * A floor under z -8 and, from x 100 on, a 16-unit step whose top is z 8,
 * in the player's hull
 */
function stepWorld() {
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
      { planenum: 1, children: new Int16Array([2, CONTENTS_EMPTY]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axialPlane(2, -8), axialPlane(0, 100), axialPlane(2, 8)],
  });
  return hullModel([hull, hull]);
}

/** A PM_FLY move state in world: FLY on pmove's own arm, as #347 runs it */
function flyMove(
  world: Model,
  origin: number[],
  forwardmove: number,
  upmove: number,
): PlayerMove {
  const state = worldMove(world, origin, forwardmove, upmove);
  state.movetype = PM_MOVETYPE_FLY;
  state.nqphysics = false;
  return state;
}

Deno.test("PM_FLY steps up onto a step it flies into", () => {
  const state = flyMove(stepWorld(), [40, 0, -7.969], 320, 0);
  const vars = createMovevars();
  for (let i = 0; i < 30; i++) playerMove(state, vars);
  assert(state.origin[0] > 110, "flew on: x " + state.origin[0]);
  assert(state.origin[2] >= 8, "up the step: z " + state.origin[2]);
});

Deno.test("PM_FLY hovers over the ground, isn't pulled onto it, and doesn't jump", () => {
  const state = flyMove(stepWorld(), [40, 0, -7.5], 0, 0);
  state.cmd.buttons = BUTTON_JUMP;
  const vars = createMovevars();
  for (let i = 0; i < 5; i++) playerMove(state, vars);
  assertEqual(state.origin[2], -7.5, "hovers");
  assertEqual(state.velocity[2], 0, "no jump");

  // a walk is pulled onto the floor, and jumps
  const walk = worldMove(stepWorld(), [40, 0, -7.5], 0, 0);
  walk.cmd.buttons = BUTTON_JUMP;
  playerMove(walk, vars);
  assert(walk.velocity[2] > 0, "a walk jumps: " + walk.velocity[2]);
});

Deno.test("a player held into a wall isn't moved along it by the snap", () => {
  // the wire rounds y onto the wall's plane, in the wall, so the snap's nudge
  // backs a 1/8 off it, where a trace into the wall moves a little but gets
  // no further than the player was: the snap isn't kept, and x stays off the
  // grid (lq_e1m1 at x 960.031, where the grid is flush with a wall across)
  const state = worldMove(
    northWallWorld(),
    [1500.031, 1199.969, -7.969],
    320,
    0,
  );
  state.angles.set([0, 90, 0]);
  state.cmd.angles.set([0, 90, 0]);
  const vars = createMovevars();
  for (let i = 0; i < 5; i++) playerMove(state, vars);
  assertNear(state.origin[0], 1500.031, 0.0001, "x");
  assertNear(state.origin[1], 1199.969, 0.0001, "y");
});

Deno.test("a walk 0.001 into a wall's corner starts from the wire's origin, clear of it, and goes on", () => {
  // lq_e1m2: moves left the player 0.001 inside the corner's x, 1/32 in
  // front of its face; walking into the face (-y) stopped it for good
  const state = worldMove(cornerWorld(), [1599.999, 1200.031, -7.969], 320, 0);
  state.angles.set([0, 270, 0]); // forward is read before the command's
  state.cmd.angles.set([0, 270, 0]);
  const vars = createMovevars();
  for (let i = 0; i < 10; i++) playerMove(state, vars);
  assert(state.origin[1] < 1190, "walked on: y " + state.origin[1]);
});

Deno.test("a player overlapping a wall's corner by up to 2 units walks straight at the wall's face and goes on, as SV_TryUnstick frees them", () => {
  // lq_e1m2 by door 12: x 1598 to 1599.9, walking -y into the face at y 1200
  for (const x of [1599.9, 1599.5, 1599, 1598.5, 1598]) {
    const state = worldMove(cornerWorld(), [x, 1240, -7.969], 320, 0);
    state.angles.set([0, 270, 0]);
    state.cmd.angles.set([0, 270, 0]);
    const vars = createMovevars();
    for (let i = 0; i < 40; i++) playerMove(state, vars);
    assert(state.origin[1] < 1100, `x ${x}: stopped at y ${state.origin[1]}`);
    assert(state.origin[2] >= -8, "z: " + state.origin[2]);
  }
});

/** Solid where y < 1200 or x < 1600, above a floor under z -8: an inside corner */
function insideCornerWorld() {
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
      { planenum: 1, children: new Int16Array([2, CONTENTS_SOLID]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axialPlane(2, -8), axialPlane(1, 1200), axialPlane(0, 1600)],
  });
  return hullModel([hull, hull]);
}

Deno.test("SV_TryUnstick frees a player from rest at any step length and wish speed, and doesn't move one held into a wall", () => {
  const walk = (
    world: Model,
    origin: readonly number[],
    yaw: number,
    msec: number,
    speed: number,
    seconds: number,
  ) => {
    const state = worldMove(world, origin, speed, 0);
    state.cmd.msec = msec;
    state.angles.set([0, yaw, 0]);
    state.cmd.angles.set([0, yaw, 0]);
    const vars = createMovevars();
    const trail: number[] = [];
    for (let i = 0; i < seconds * 1000 / msec; i++) {
      playerMove(state, vars);
      trail.push(state.origin[0], state.origin[1]);
    }
    return trail;
  };
  for (const overlap of [0.001, 1 / 16, 1, 1.9]) {
    for (const speed of [320, 160, 80]) {
      for (const msec of [4, 7, 14, 20]) {
        const at = `overlap ${overlap}, wish ${speed}, ${msec} ms`;
        const trail = walk(
          cornerWorld(),
          [1600 - overlap, 1240, -7.969],
          270,
          msec,
          speed,
          3,
        );
        const y = trail[trail.length - 1];
        assert(y < 1190, at + ": stopped at y " + y);
      }
    }
  }
  // held into a flat wall (y 1200, solid ahead), and into an inside corner
  // (walked into from 1.4 away): still, not jittering, at every speed
  for (const speed of [320, 160, 80]) {
    for (const msec of [4, 7, 14, 20]) {
      for (
        const [world, origin, yaw] of [
          [northWallWorld(), [1500, 1199.969, -7.969], 90],
          [insideCornerWorld(), [1601, 1201, -7.969], 225],
        ] as const
      ) {
        const trail = walk(world, origin, yaw, msec, speed, 2);
        const end = trail.length - 2;
        const settled = trail[end] - trail[end - 40] +
          trail[end + 1] - trail[end - 39];
        assertNear(settled, 0, 1e-6, `held at ${speed}, ${msec} ms: jitters`);
        assert(
          Math.hypot(trail[end] - origin[0], trail[end + 1] - origin[1]) < 1.5,
          `held at ${speed}, ${msec} ms: moved`,
        );
      }
    }
  }
});

Deno.test("a player held into a wall isn't snapped flush against it or onto the floor", () => {
  // each step starts still (the clip zeroes the velocity into the wall) and
  // its walk is blocked; the snap doesn't free it, so it isn't kept. Wall face
  // y 1200, the player 1/32 in front of it and above the floor
  const state = worldMove(cornerWorld(), [1500.376, 1200.031, -7.969], 320, 0);
  state.angles.set([0, 270, 0]);
  state.cmd.angles.set([0, 270, 0]);
  const vars = createMovevars();
  for (let i = 0; i < 5; i++) playerMove(state, vars);
  assertNear(state.origin[0], 1500.376, 0.001, "x");
  assertNear(state.origin[1], 1200.031, 0.001, "y: off the wall");
  assertNear(state.origin[2], -7.969, 0.001, "z: above the floor");
});

Deno.test("a walk step moves from the origin as it was unless it starts still and stuck", () => {
  // in the air, in open space: moving, or still, it isn't snapped
  const step = (vx: number) => {
    const state = worldMove(cornerWorld(), [2000.3, 1500.3, 500.3], 0, 0);
    state.velocity.set([vx, 0, 0]);
    playerMove(state, createMovevars());
    return state.origin;
  };
  assertNear(step(10)[0], 2000.5, 0.001, "moving: x unsnapped");
  assertNear(step(10)[1], 1500.3, 0.001, "moving: y unsnapped");
  assertNear(step(0)[0], 2000.3, 0.001, "still: x unsnapped");
  assertNear(step(0)[1], 1500.3, 0.001, "still: y unsnapped");
});

Deno.test("a still player who has stood by a wall walks along it", () => {
  // lq_e1m1 by its start (batch 5): snapped flush against the wall's face and
  // onto the floor, walking along the wall stopped dead at a seam. Wall face
  // y 1200 here; the player 1/32 in front of it and above the floor
  const state = worldMove(cornerWorld(), [1500.376, 1200.031, -7.969], 0, 0);
  state.cmd.forwardmove = 320;
  state.angles.set([0, 0, 0]);
  state.cmd.angles.set([0, 0, 0]);
  playerMove(state, createMovevars());
  assertNear(state.origin[1], 1200.031, 0.001, "y: left off the wall");
  assertNear(state.origin[2], -7.969, 0.001, "z: left above the floor");
  assert(state.origin[0] > 1500.5, "walked on: x " + state.origin[0]);
});

Deno.test("a still player in the floor (a plat's push) is nudged 1/8 up, not sideways, from the exact origin", () => {
  // standing still, so the step starts from the server's origin; open floor,
  // away from the wall. Floor top: z -8. The exact origin is nudged, not
  // rounded first: x and y stay where they were
  for (const z of [-8 - 1 / 16, -8 - 1 / 32, -8 - 0.01]) {
    const state = worldMove(cornerWorld(), [2000.3, 1500.2, z], 0, 0);
    playerMove(state, createMovevars());
    assertEqual(state.origin[0], Math.fround(2000.3), "x: " + z);
    assertEqual(state.origin[1], Math.fround(1500.2), "y: " + z);
    assert(
      state.origin[2] >= -8 && state.origin[2] < -7.9,
      "up out of the floor: " + z + " to " + state.origin[2],
    );
  }
});

Deno.test("NetQuake's fly arm moves from the origin as it was, as its server does", () => {
  // open space, above the floor and in front of the wall
  const state = worldMove(cornerWorld(), [2000.3, 1500.3, 500.3], 0, 0);
  state.nqphysics = true;
  state.movetype = PM_MOVETYPE_FLY;
  state.velocity.set([10, 0, 0]);
  playerMove(state, createMovevars());
  assertNear(state.origin[0], 2000.5, 0.001, "x, unsnapped");
  assertNear(state.origin[1], 1500.3, 0.001, "y, unsnapped");
});

Deno.test("a WALK player takes pmove's arm with nqphysics set; only NOCLIP and FLY take NetQuake's", () => {
  const fall = (movetype: number) => {
    const state = worldMove(cornerWorld(), [2000, 1500, 500], 0, 0);
    state.nqphysics = true;
    state.movetype = movetype;
    playerMove(state, createMovevars());
    return state.velocity[2];
  };
  assert(fall(PM_MOVETYPE_WALK) < 0, "WALK falls, by pmove's gravity");
  assertEqual(fall(PM_MOVETYPE_FLY), 0, "FLY doesn't");
});

Deno.test("NetQuake's fly arm grounds a player on a box physent, as the server does a client", () => {
  const state = worldMove(cornerWorld(), [2000, 1500, 500], 0, 0);
  state.nqphysics = true;
  state.movetype = PM_MOVETYPE_FLY;
  state.cmd.msec = 100;
  state.velocity.set([0, 0, -1000]);
  state.numphysent = 2;
  const box = state.physents[1];
  box.model = null;
  box.origin.set([2000, 1500, 430]);
  box.mins.set([-32, -32, -20]);
  box.maxs.set([32, 32, 20]);
  box.contents = CONTENTS_SOLID;
  playerMove(state, createMovevars());
  assertNear(state.origin[2], 474, 1, "it stopped on the box's top");
  assert(pmGetOnGround(state) !== -1, "on the ground");
});

/** A brush whose volume is everything below z 300 */
function ladderWater() {
  return makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [
      {
        planenum: 0,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [{ type: 2, dist: 300, normal: new Float32Array([0, 0, 1]) }],
  });
}

/** A player in the air at the ladder, facing the wall, after one move */
function ladderMove(
  nq: boolean,
  ladder: boolean,
  upmove: number,
  z = 100,
  side = 0,
  flooded = false,
): PlayerMove {
  const state = createPlayerMove();
  state.origin.set([-30, 0, z]);
  state.velocity[1] = side;
  state.onground = z === 24;
  ladderWorld(state);
  if (flooded) {
    // a water volume over the whole ladder, physent 2
    const water = state.physents[2];
    water.model = hullModel([ladderWater(), ladderWater()]);
    water.origin.fill(0);
    water.contents = CONTENTS_WATER;
    state.numphysent = 3;
  }
  if (!ladder) state.numphysent = 1;
  state.nqphysics = nq;
  state.cmd.msec = 20;
  state.cmd.upmove = upmove;
  playerMove(state, createMovevars());
  return state;
}

Deno.test("the QW arm climbs a ladder with NetQuake's velocity and no gravity", () => {
  assertEqual(
    ladderMove(false, false, 0).velocity[2] < 0,
    true,
    "no ladder: falls",
  );
  const held = ladderMove(false, true, 0);
  assertEqual(held.velocity[2], 0, "on the ladder: holds");
  assertEqual(pmGetOnLadder(held), true, "on the ladder");
  const flooded = ladderMove(false, true, 0, 100, 0, true);
  assertEqual(pmGetOnLadder(flooded), false, "a flooded ladder is water");
  const qw = ladderMove(false, true, 200);
  assertEqual(qw.velocity[2] > 0, true, "climbs");
  // the NetQuake walk arm's velocity, before it was removed
  assertEqual(Array.from(qw.velocity).join(), "0,0,28", "as the NQ arm");
  assertEqual(qw.origin[2] > 100, true, "moved up");
  // standing at its foot, sliding sideways: NetQuake's friction only
  const foot = ladderMove(false, true, 0, 24, 100);
  assertEqual(foot.velocity[1] < 100, true, "slowed");
  assertEqual(
    Array.from(foot.velocity).join(),
    "0,92,0",
    "at the foot, as the NQ arm",
  );
});

Deno.test("the QW arm drags velocity at the start's water level when movevars.waterdrag is set, outside a water jump", () => {
  const world = waterWorld();
  const swim = (drag: number, vx: number, waterjumptime: number) => {
    const vars = createMovevars();
    vars.waterdrag = drag;
    const state = worldMove(world, [200, 0, 100], 0, 0);
    state.velocity[0] = vx;
    state.waterjumptime = waterjumptime;
    playerMove(state, vars);
    return Array.from(state.velocity).join();
  };
  // fully under water: level 3, a 20 ms move
  const scale = Math.fround(
    Math.fround(Math.fround(0.8) * 3) * Math.fround(0.02),
  );
  const dragged = Math.fround(100 - Math.fround(scale * 100));
  assertEqual(swim(0.8, 100, 0), swim(0, dragged, 0), "dragged first");
  assertEqual(swim(0.8, 100, 0) !== swim(0, 100, 0), true, "the drag shows");
  assertEqual(swim(0.8, 100, 1), swim(0, 100, 1), "not in a water jump");
});

Deno.test("pm_bunnyspeedcap stops air strafing from gaining speed on the QW arm, and keeps a faster velocity", () => {
  // open space, no physents: air moves only
  const air = (cap: number, vx: number) => {
    const state = createPlayerMove();
    state.cmd.msec = 20;
    state.velocity.set([vx, 0, 0]);
    state.cmd.forwardmove = 400;
    const vars = createMovevars();
    vars.bunnyspeedcap = cap;
    for (let i = 0; i < 20; i++) {
      // look across the velocity each move, as an air strafe turns
      const v = state.velocity;
      const yaw = Math.atan2(v[1], v[0]) * 180 / Math.PI + 90;
      state.angles[1] = yaw;
      state.cmd.angles[1] = yaw;
      playerMove(state, vars);
    }
    return Math.hypot(state.velocity[0], state.velocity[1]);
  };
  assert(air(0, 320) > 330, "uncapped: strafing gains, " + air(0, 320));
  assertNear(air(1, 320), 320, 1e-3, "capped at sv_maxspeed");
  assert(air(1, 600) <= 600 + 1e-3, "a faster velocity isn't raised");
  assert(air(1, 600) > 590, "nor cut: " + air(1, 600));
});

/**
 * NetQuake's landing frame with the jump held: SV_ClientThink's ground
 * friction and acceleration, then PlayerPreThink's jump. The speed along x.
 */
function nqLandingJumpSpeed(
  vx: number,
  forwardmove: number,
  vars: Movevars,
): number {
  const dt = 0.02;
  const velocity = new Float32Array([vx, 0, 0]);
  const speed = Math.abs(vx);
  nqFriction(
    velocity,
    speed,
    false,
    vars.friction,
    vars.edgefriction,
    vars.stopspeed,
    dt,
  );
  const wishspeed = Math.min(Math.abs(forwardmove), vars.maxspeed);
  nqAccelerate(velocity, [1, 0, 0], wishspeed, vars.accelerate, dt);
  return velocity[0];
}

Deno.test("a jump takes the landing frame's ground friction and acceleration first, as NetQuake does", () => {
  const land = (vx: number, forwardmove: number) => {
    const state = worldMove(stepWorld(), [40, 0, -7.969], forwardmove, 0);
    state.cmd.buttons = BUTTON_JUMP;
    state.velocity.set([vx, 0, 0]);
    const vars = createMovevars();
    playerMove(state, vars);
    assertEqual(pmGetOnGround(state), -1, "jumped");
    assertNear(state.velocity[2], 270 - 800 * 0.02, 1e-3, "jump height");
    return [state.velocity[0], nqLandingJumpSpeed(vx, forwardmove, vars)];
  };
  for (const [vx, fwd] of [[320, 0], [320, 400], [600, 400], [600, 0]]) {
    const [got, nq] = land(vx, fwd);
    assertNear(got, nq, 1e-2, `${vx} at ${fwd}: ${got} vs NetQuake ${nq}`);
  }
});

/**
 * A floor whose surface is z -32 under hull 0 (a point) and z -8 under hull 1
 * (the player), ending at a ledge: x 100 for the point, 116 for the player,
 * whose hull the map's compiler grows 16 units
 */
function ledgeWorld() {
  const hull = (edge: number, floor: number) =>
    makeHull({
      firstclipnode: 0,
      lastclipnode: 1,
      clipnodes: [
        { planenum: 0, children: new Int16Array([CONTENTS_EMPTY, 1]) },
        {
          planenum: 1,
          children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
        },
      ],
      planes: [axialPlane(0, edge), axialPlane(2, floor)],
    });
  return hullModel([hull(100, -32), hull(116, -8)]);
}

Deno.test("friction over a ledge is the edgefriction cvar's, from a point trace ahead of the player", () => {
  const slide = (x: number, edgefriction: number) => {
    const state = worldMove(ledgeWorld(), [x, 0, -7.969], 0, 0);
    state.velocity.set([320, 0, 0]);
    const vars = createMovevars();
    vars.edgefriction = edgefriction;
    playerMove(state, vars);
    const expected = new Float32Array([320, 0, 0]);
    nqFriction(
      expected,
      320,
      x > 84,
      vars.friction,
      edgefriction,
      vars.stopspeed,
      0.02,
    );
    return [state.velocity[0], expected[0]];
  };
  // the probe is 16 ahead: past the point hull's ledge from x 84 on
  for (const [x, edge] of [[90, 4], [90, 0.5], [50, 4], [50, 0.5]]) {
    const [got, nq] = slide(x, edge);
    assertNear(got, nq, 1e-2, `x ${x}, edgefriction ${edge}: ${got} vs ${nq}`);
  }
});

/**
 * Water up to z 70 over the whole world, and a slab of a ledge 4 units thick
 * (x 10 to 14) below z `top`, in the world or as a brush entity
 */
function ledgeWaterWorld(
  top: number,
  asEntity: boolean,
): { world: Model; ent: Model | null } {
  const world = makeHull({
    firstclipnode: 0,
    lastclipnode: 3,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, 2]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_WATER]),
      },
      { planenum: 2, children: new Int16Array([3, 1]) },
      { planenum: 3, children: new Int16Array([1, CONTENTS_SOLID]) },
    ],
    planes: [
      axialPlane(0, 14),
      axialPlane(2, 70),
      axialPlane(0, 10),
      axialPlane(2, top),
    ],
  });
  const waterOnly = makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [
      {
        planenum: 0,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_WATER]),
      },
    ],
    planes: [axialPlane(2, 70)],
  });
  const slab = makeHull({
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([CONTENTS_EMPTY, 1]) },
      { planenum: 1, children: new Int16Array([2, CONTENTS_EMPTY]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axialPlane(0, 14), axialPlane(0, 10), axialPlane(2, top)],
  });
  return asEntity ?
    { world: hullModel([waterOnly, waterOnly]), ent: hullModel([slab, slab]) } :
    { world: hullModel([world, world]), ent: null };
}

Deno.test("a swimmer climbs out onto a thin ledge, in the world or a brush entity", () => {
  const swim = (top: number, asEntity: boolean) => {
    const { world, ent } = ledgeWaterWorld(top, asEntity);
    const state = worldMove(world, [0, 0, 60], 320, 0);
    if (ent !== null) {
      state.numphysent = 2;
      const pe = state.physents[1];
      pe.model = ent;
      pe.origin.fill(0);
      pe.contents = 0;
    }
    playerMove(state, createMovevars());
    return state.waterjumptime > 0;
  };
  // the ledge's top is at z 80, 12 above the water's surface at z 70
  assertEqual(swim(80, false), true, "a thin ledge in the world");
  assertEqual(
    swim(80, true),
    true,
    "a thin brush entity: door, lift, func_wall",
  );
  // a wall at the eyes' height isn't a ledge
  assertEqual(swim(200, false), false, "a wall: world");
  assertEqual(swim(200, true), false, "a wall: entity");
});

Deno.test("a player in air pressed into a 135-degree corner falls at gravity's pace, not half of it each frame", () => {
  // two vertical walls, x 0 and the one through x + y = 0: their normals are
  // 45 degrees apart, so the crease is a vertical line
  const s = Math.SQRT1_2;
  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: 1,
    clipnodes: [
      { planenum: 0, children: new Int16Array([1, CONTENTS_SOLID]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [{ normal: [1, 0, 0] }, { normal: [s, s, 0] }],
  });
  const state = worldMove(hullModel([hull, hull]), [4, 1, 1000], 0, 0);
  const vars = createMovevars();
  const frames = 10;
  for (let i = 0; i < frames; i++) {
    state.velocity[0] = -100;
    state.velocity[1] = -30;
    playerMove(state, vars);
  }
  const free = -vars.gravity * 0.02 * frames;
  assertNear(state.velocity[2], free, 1, "vz " + state.velocity[2]);
});

/** A portal: `size` is its hole's, `partner` the other end's number */
interface PortalFixture {
  origin: number[];
  angles: number[];
  size: number;
  partner: number;
}

/** The pair, each its hole's size square: the floor's may be smaller */
function portalPair(floorSize = 128): PortalFixture[] {
  return [
    { origin: [-256, 0, 0], angles: [-90, 0, 0], size: floorSize, partner: 1 },
    { origin: [192, 0, 64], angles: [0, 0, 0], size: 128, partner: 0 },
  ];
}

/** Two portals in the floor, 444 apart: they share a plane */
function floorPair(): PortalFixture[] {
  return [
    { origin: [-256, 0, 0], angles: [-90, 0, 0], size: 128, partner: 1 },
    { origin: [-700, 0, 0], angles: [-90, 0, 0], size: 128, partner: 0 },
  ];
}

/**
 * camera_transform for the pair, as portal QuakeC has it: in through one, out
 * of the other's front, half a turn about the portals' up
 */
function portalPairTransform(portals: PortalFixture[]): PortalTransformFn {
  const basis = (p: PortalFixture) => {
    const f = new Float32Array(3), r = new Float32Array(3);
    const u = new Float32Array(3);
    angleVectors(new Float32Array(p.angles), f, r, u);
    return [f, r, u];
  };
  return (info, org, _angles, a, b, c) => {
    const from = portals[info], to = portals[from.partner];
    const [ff, fr, fu] = basis(from);
    const [tf, tr, tu] = basis(to);
    const turn = (v: Float32Array, point: boolean) => {
      const o = point ? from.origin : [0, 0, 0];
      const d = [v[0] - o[0], v[1] - o[1], v[2] - o[2]];
      const dot = (x: Float32Array) => d[0] * x[0] + d[1] * x[1] + d[2] * x[2];
      const lf = -dot(ff), lr = -dot(fr), lu = dot(fu);
      const t = point ? to.origin : [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        v[k] = t[k] + lf * tf[k] + lr * tr[k] + lu * tu[k];
      }
    };
    turn(org, true);
    turn(a, false);
    turn(b, false);
    turn(c, false);
    return true;
  };
}

type BoxFixture = [origin: number[], mins: number[], maxs: number[]];

/**
 * A walker in portalWorld with the pair as physents, after boxes: portals
 * last, as the sides add them
 */
function portalMoveState(
  origin: number[],
  angles: number[],
  forwardmove: number,
  portals = portalPair(),
  boxes: BoxFixture[] = [],
): PlayerMove {
  const state = worldMove(portalWorld(), origin, forwardmove, 0);
  state.portalTransform = portalPairTransform(portals);
  for (let i = 0; i < boxes.length; i++) {
    const pe = state.physents[1 + i];
    pe.model = null;
    pe.isportal = false;
    pe.info = 10 + i;
    pe.contents = 0;
    pe.origin.set(boxes[i][0]);
    pe.mins.set(boxes[i][1]);
    pe.maxs.set(boxes[i][2]);
  }
  const first = 1 + boxes.length;
  state.numphysent = first + portals.length;
  for (let i = 0; i < portals.length; i++) {
    const p = portals[i];
    const pe = state.physents[first + i];
    const half = p.size / 2;
    pe.model = null;
    pe.isportal = true;
    pe.info = i;
    pe.contents = 0;
    pe.size = p.size;
    pe.origin.set(p.origin);
    pe.angles.set(p.angles);
    // a portal's box is thin along its normal and its hole's size across
    if (p.angles[0] === -90) {
      pe.mins.set([-half, -half, -8]);
      pe.maxs.set([half, half, 0]);
    } else {
      pe.mins.set([-8, -half, -half]);
      pe.maxs.set([0, half, half]);
    }
  }
  state.cmd.angles.set(angles);
  state.angles.set(angles);
  return state;
}

/** Runs moves until done( state ) or 200 moves; the moves taken */
function runUntil(
  state: PlayerMove,
  done: (state: PlayerMove) => boolean,
  eachMove?: (state: PlayerMove) => void,
): number {
  const vars = createMovevars();
  for (let n = 0; n < 200; n++) {
    playerMove(state, vars);
    if (done(state)) return n + 1;
    if (eachMove !== undefined) eachMove(state);
  }
  throw new Error(`never got there: ${Array.from(state.origin)}`);
}

/** Moves until the player stands still for 5 moves */
function runUntilStill(state: PlayerMove): void {
  let still = 0;
  runUntil(state, () => still > 5, (s) => {
    const speed = Math.abs(s.velocity[0]) + Math.abs(s.velocity[1]);
    still = speed < 1e-3 ? still + 1 : 0;
  });
}

Deno.test("a player falling into a floor portal leaves the wall portal moving out of it", () => {
  // looking down, the top of the view towards the floor portal's up
  const state = portalMoveState([-256, 0, 80], [90, 180, 0], 0);
  state.velocity.set([0, 0, -300]);
  runUntil(state, (s) => s.origin[0] > 0);
  assert(state.crossedPortal, "crossed");
  assert(state.origin[0] >= 192, `out of the wall: ${state.origin}`);
  assertNear(state.origin[1], 0, 1 / 8, "y");
  assertNear(state.origin[2], 64, 4, "at the portal's height");
  assert(state.velocity[0] > 290, `moving out: ${state.velocity}`);
  assertNear(state.velocity[1], 0, 1e-3, "no sideways speed");
  assertNear(state.angles[0], 0, 1e-3, "level");
  assertNear(state.angles[2], 0, 1e-3, "upright");
  assertNear(Math.cos(state.angles[1] * Math.PI / 180), 1, 1e-6, "facing +x");

  // and on out into the room, away from the wall
  runUntil(state, (s) => s.origin[0] > 260);
  assert(!state.crossedPortal, "one crossing");
});

Deno.test("a player walking into a wall portal comes up out of the floor portal", () => {
  const state = portalMoveState([260, 0, 24], [0, 180, 0], 320);
  runUntil(state, (s) => s.origin[0] < 0);
  assert(state.crossedPortal, "crossed");
  // 40 below the wall portal's centre is along the floor portal's down,
  // moved into its hole (the box fits 39.75 from the centre)
  assertNear(state.origin[0], -216.25, 1 / 8, "x");
  assertNear(state.origin[1], 0, 1 / 8, "y");
  assert(state.origin[2] < 30, `just out of the floor: ${state.origin}`);
  assert(state.velocity[2] >= 200, `moving up: ${state.velocity}`);
  assertNear(state.angles[0], -90, 1e-3, "looking up");
});

Deno.test("a slow player out of a floor portal leaves it at 200 at least", () => {
  // walking at 100 into the wall, which turns them to the floor's up
  const state = portalMoveState([240, 0, 24], [0, 180, 0], 100);
  runUntil(state, (s) => s.origin[0] < 0);
  assertNear(state.velocity[2], 200, 0.01, `up at 200: ${state.velocity}`);
});

Deno.test("a player entering a wall portal off centre comes out of the floor portal's hole", () => {
  for (const floorSize of [128, 96]) {
    for (const y of [30, -30]) {
      const label = `hole ${floorSize}, y ${y}`;
      const state = portalMoveState(
        [260, y, 24],
        [0, 180, 0],
        320,
        portalPair(floorSize),
      );
      runUntil(state, (s) => s.origin[0] < 0);
      // the half turn mirrors right; a smaller hole moves them in
      const limit = floorSize / 2 - 24;
      const want = Math.max(-limit, Math.min(limit, -y));
      assertNear(state.origin[1], want, 0.25, `${label}: y ${state.origin}`);
      assert(
        Math.abs(state.origin[0] + 256) <= limit,
        `${label}: in the hole ${state.origin}`,
      );
      assert(state.velocity[2] >= 200, `${label}: moving up ${state.velocity}`);
    }
  }
});

Deno.test("a wall with a portal in it still stops a player beside the hole", () => {
  // the hole reaches 40 from the centre, with the box inside it by 24
  for (const y of [100, -100, 48]) {
    const state = portalMoveState([260, y, 24], [0, 180, 0], 320);
    runUntilStill(state);
    assertNear(state.origin[0], 208, 0.1, `against the wall at y ${y}`);
    assert(!state.crossedPortal, "no crossing");
  }
});

Deno.test("a player stopped at a portal with no transform goes no further", () => {
  const state = portalMoveState([260, 0, 24], [0, 180, 0], 320);
  state.portalTransform = null;
  runUntilStill(state);
  // into the hole, as far as the portal itself
  assertNear(state.origin[0], 192, 0.1, `at the portal: ${state.origin}`);
});

Deno.test("a box over the far portal keeps a player from crossing", () => {
  // a door shut over the floor portal
  const door: BoxFixture = [[-256, 0, 0], [-64, -64, 0], [64, 64, 8]];
  const state = portalMoveState(
    [260, 0, 24],
    [0, 180, 0],
    320,
    portalPair(),
    [door],
  );
  runUntilStill(state);
  // into the near hole, as far as the portal
  assertNear(state.origin[0], 192, 0.1, `at the portal: ${state.origin}`);
  assert(!state.crossedPortal, "no crossing");
});

Deno.test("a player falls through either of two portals in one floor to the other", () => {
  const portals = floorPair();
  for (const [from, to] of [[0, 1], [1, 0]]) {
    const [x, y] = portals[from].origin;
    const state = portalMoveState([x, y, 80], [90, 0, 0], 0, portals);
    state.velocity.set([0, 0, -300]);
    let moves = 0;
    runUntil(state, (s) => s.crossedPortal || ++moves > 50);
    assert(state.crossedPortal, `crossed from ${from}`);
    assertNear(state.origin[0], portals[to].origin[0], 1, `out of ${to}`);
    assert(state.velocity[2] > 250, `moving up: ${state.velocity}`);
  }
});

Deno.test("a player out of a portal isn't moved into a far one on the exit's plane", () => {
  const portals = [
    ...floorPair(),
    // a portal set 4 higher, on the plane the exit is put on
    { origin: [-1200, 0, 4], angles: [-90, 0, 0], size: 128, partner: 2 },
  ];
  const state = portalMoveState([-256, 30, 80], [90, 0, 0], 0, portals);
  // a transform that puts them out 4 above the exit portal's plane
  const pair = portalPairTransform(portals);
  state.portalTransform = (info, org, angles, a, b, c) => {
    pair(info, org, angles, a, b, c);
    org[2] += 4;
    return true;
  };
  state.velocity.set([0, 0, -300]);
  let moves = 0;
  runUntil(state, (s) => s.crossedPortal || ++moves > 50);
  assert(state.crossedPortal, "crossed");
  assertNear(state.origin[0], -700, 1, `out of the partner: ${state.origin}`);
  assertNear(state.origin[1], -30, 1, "y, mirrored");
});

Deno.test("a player standing half in a wall portal stands on the floor beside the hole", () => {
  // FTE's hole, whatever .impulse says, would let them sink into the floor
  const state = portalMoveState([200, 0, 24], [0, 180, 0], 0);
  const vars = createMovevars();
  for (let n = 0; n < 30; n++) playerMove(state, vars);
  assertEqual([...state.origin].join(), "200,0,24", "where they stood");
  assert(pmGetOnGround(state) >= 0, "on the ground");
});

Deno.test("a player over a floor portal isn't on the ground", () => {
  const vars = createMovevars();
  const beside = portalMoveState([-100, 0, 24], [0, 0, 0], 0);
  playerMove(beside, vars);
  assert(pmGetOnGround(beside) >= 0, "beside the hole: on the floor");

  const over = portalMoveState([-256, 0, 24], [90, 0, 0], 0);
  playerMove(over, vars);
  assertEqual(pmGetOnGround(over), -1, "over the hole: in the air");
  assert(over.velocity[2] < 0, `falling: ${over.velocity}`);

  // nor on the portal itself, down in its hole: they fall through
  const inHole = portalMoveState([-256, 0, 0.5], [90, 0, 0], 0);
  playerMove(inHole, vars);
  assertEqual(pmGetOnGround(inHole), -1, "in the hole: in the air");
  runUntil(inHole, (s) => s.origin[0] > 0);
});

/** A world whose hulls 0, 1 and 2 are floors at the given heights, with solid below */
function floorHulls(z0: number, z1: number, z2: number): Model {
  const floor = (z: number) =>
    makeHull({
      firstclipnode: 0,
      lastclipnode: 0,
      clipnodes: [{
        planenum: 0,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      }],
      planes: [{ type: 2, dist: z, normal: new Float32Array([0, 0, 1]) }],
    });
  return hullModel([floor(z0), floor(z1), floor(z2)]);
}

/** A world whose hulls 0, 1 and 2 are walls at the given x, with solid beyond */
function wallHulls(x0: number, x1: number, x2: number): Model {
  const wall = (x: number) =>
    makeHull({
      firstclipnode: 0,
      lastclipnode: 0,
      clipnodes: [{
        planenum: 0,
        children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
      }],
      planes: [{ type: 0, dist: x, normal: new Float32Array([1, 0, 0]) }],
    });
  return hullModel([wall(x0), wall(x1), wall(x2)]);
}

/** Where a player of box (mins, maxs) walking +x from the origin stops, in world */
function wallStop(world: Model, mins: number[], maxs: number[]): number {
  const state = createPlayerMove();
  state.numphysent = 1;
  state.physents[0].model = world;
  state.mins.set(mins);
  state.maxs.set(maxs);
  const trace = pmPlayerMove(state, [0, 0, 0], [200, 0, 0]);
  return trace.endpos[0];
}

Deno.test("a player's box clips the world with the hull that fits its width, offset by where its mins differ", () => {
  const world = wallHulls(100, 84, 68);
  const std = [-16, -16, -24];
  assertNear(wallStop(world, std, [16, 16, 32]), 84, 0.1, "standard: hull 1");
  assertNear(wallStop(world, std, [16, 16, 12]), 84, 0.1, "crouched: hull 1");
  assertNear(
    wallStop(world, [-32, -32, -24], [32, 32, 32]),
    68,
    0.1,
    "64 wide: hull 2",
  );
  assertNear(
    wallStop(world, [-16, -16, -24], [17, 16, 32]),
    52,
    0.1,
    "33 wide: hull 2, offset 16",
  );
  assertNear(
    wallStop(world, [0, 0, 0], [0, 0, 0]),
    100,
    0.1,
    "a point: hull 0",
  );
  // narrower, mins -8: the hull's left edge is the box's, so the point is 8 on
  assertNear(
    wallStop(world, [-8, -8, -24], [8, 8, 8]),
    76,
    0.1,
    "16 wide: hull 1, offset",
  );
});

Deno.test("a player's box falls to the floor of the hull that fits it", () => {
  const settle = (mins: number[], maxs: number[]) => {
    const state = worldMove(floorHulls(0, 0, 10), [0, 0, 60], 0, 0);
    state.mins.set(mins);
    state.maxs.set(maxs);
    const vars = createMovevars();
    for (let i = 0; i < 100; i++) playerMove(state, vars);
    return state.origin[2];
  };
  assertNear(settle([-16, -16, -24], [16, 16, 32]), 0, 0.1, "standard");
  assertNear(
    settle([-32, -32, -24], [32, 32, 32]),
    10,
    0.1,
    "64 wide, hull 2's floor",
  );
  // mins 8 above the hull's: the box stands 8 lower on the same floor
  assertNear(settle([-16, -16, -16], [16, 16, 16]), -8, 0.1, "mins z -16");
});

Deno.test("a player's box is grown into other players' boxes, not the standard one", () => {
  const stop = (mins: number[], maxs: number[]) => {
    const state = createPlayerMove();
    state.numphysent = 2;
    state.physents[0].model = wallHulls(1e6, 1e6, 1e6);
    const other = state.physents[1];
    other.model = null;
    other.origin.set([100, 0, 0]);
    other.mins.set([-16, -16, -24]);
    other.maxs.set([16, 16, 32]);
    other.contents = 0;
    other.isportal = false;
    state.mins.set(mins);
    state.maxs.set(maxs);
    return pmPlayerMove(state, [0, 0, 0], [200, 0, 0]).endpos[0];
  };
  assertNear(stop([-16, -16, -24], [16, 16, 32]), 68, 0.1, "standard");
  assertNear(stop([-8, -8, -24], [8, 8, 8]), 76, 0.1, "16 wide");
  assertNear(stop([-32, -32, -24], [32, 32, 32]), 52, 0.1, "64 wide");
});

Deno.test("the water checks and the ground probe use the player's box", () => {
  const level = (mins: number[], maxs: number[]) => {
    // water above z 0 in the world's hull 0, nothing else solid
    const water = makeHull({
      firstclipnode: 0,
      lastclipnode: 0,
      clipnodes: [{
        planenum: 0,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_WATER]),
      }],
      planes: [{ type: 2, dist: 0, normal: new Float32Array([0, 0, 1]) }],
    });
    const state = worldMove(hullModel([water, water, water]), [0, 0, 20], 0, 0);
    state.mins.set(mins);
    state.maxs.set(maxs);
    state.cmd.msec = 1;
    playerMove(state, createMovevars());
    return pmGetWaterLevel(state);
  };
  // feet at z -4 (mins -24): wet; with mins -16 they are dry
  assertEqual(
    level([-16, -16, -16], [16, 16, 32]) < level([-16, -16, -24], [16, 16, 32]),
    true,
    "feet",
  );
});
