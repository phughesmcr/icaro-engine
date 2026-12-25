import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../support/assert.ts";
import { FZ_BoundVec } from "../support/fuzz.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../src/sim/model/bspfile.ts";
import { inLadder, svEntityContents } from "../../src/sim/world_contents.ts";
import {
  svClearWorld,
  svLinkEdict,
  svMoveInto,
  svTestEntityPosition,
} from "../../src/sim/world.ts";
import {
  svHullForBox,
  svHullPointContents,
  svInitBoxHull,
  svRecursiveHullCheck,
} from "../../src/sim/world_hull.ts";
import { svUnlinkEdict } from "../../src/sim/world_link.ts";
import {
  MOVE_MISSILE,
  MOVE_NOMONSTERS,
  MOVE_NORMAL,
  Trace,
} from "../../src/sim/trace.ts";
import { World } from "../../src/sim/world_state.ts";
import { DFunction, OP_CALL0, OP_DONE } from "../../src/vm/opcodes.ts";
import { edFree } from "../../src/vm/edict.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import {
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_CORPSE,
  SOLID_NOT,
  SOLID_PORTAL,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../../src/sim/limits.ts";
import { sv, svs } from "../../src/server/state.ts";
import {
  FL_MONSTER,
  MOVETYPE_NONE,
  MOVETYPE_PUSH,
} from "../../src/sim/edict_constants.ts";
import { serverState } from "../support/server_state.ts";
import { type Builtin, qcvm } from "../../src/vm/progs.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { mod_alias, type Model } from "../../src/sim/model/types.ts";
import type { Hull } from "../../src/sim/model/types_brush.ts";
import {
  hullModel,
  hullNode,
  makeHull,
  type PlaneFixture,
} from "../support/hull.ts";
import { zeroedGlobals } from "../support/vm_words.ts";
import { statementCode } from "../support/synthetic_progs.ts";
await import("../support/server_calls.ts");

Deno.test("SV_RecursiveHullCheck supports hulls deeper than the scratch pool", () => {
  const nodeCount = 64;
  const planes = [];
  const clipnodes = [];

  for (let i = 0; i < nodeCount; i++) {
    planes.push({
      type: 0,
      dist: 90 - i,
      normal: new Float32Array([1, 0, 0]),
    });
    clipnodes.push({
      planenum: i,
      children: new Int16Array([
        CONTENTS_EMPTY,
        i === nodeCount - 1 ? CONTENTS_SOLID : i + 1,
      ]),
    });
  }

  const hull = makeHull({
    firstclipnode: 0,
    lastclipnode: nodeCount - 1,
    clipnodes: clipnodes,
    planes: planes,
  });
  const start = new Float32Array([100, 0, 0]);
  const end = new Float32Array([-100, 0, 0]);
  const trace = newTrace(end);

  const clear = svRecursiveHullCheck(
    hull,
    hull.firstclipnode,
    0,
    1,
    start,
    end,
    trace,
  );

  if (clear !== false) {
    throw new Error("expected the trace to hit the final solid leaf");
  }
  if (trace.allsolid !== false) {
    throw new Error("expected the trace to pass through empty space");
  }
  if (trace.inopen !== true || trace.startsolid !== false) {
    throw new Error("expected an open-to-solid trace");
  }
  assertNear(trace.endpos[0], 27.03125, 0.00001, "impact position");
  assertNear(trace.fraction, 0.36484375, 0.00001, "impact fraction");
  assertNear(trace.plane.normal[0], 1, 0.00001, "impact plane normal");
  assertNear(trace.plane.dist, 27, 0.00001, "impact plane distance");
});

// Reference: the walk as the C has it, a node object at a time. The walk over
// HullTree's arrays must give bit-identical traces.
const REF_DIST_EPSILON = 0.03125;

function refPointContents(hull: Hull, num: number, p: Float32Array): number {
  while (num >= 0) {
    const node = hullNode(hull, num);
    const plane = node.plane;
    let d;
    if (plane.type < 3) {
      d = p[plane.type] - plane.dist;
    } else {
      d = (plane.normal[0] * p[0] + plane.normal[1] * p[1] +
        plane.normal[2] * p[2]) - plane.dist;
    }
    num = d < 0 ? node.children[1] : node.children[0];
  }

  return num;
}

function refHullCheck(
  hull: Hull,
  num: number,
  p1f: number,
  p2f: number,
  p1: Float32Array,
  p2: Float32Array,
  trace: Trace,
): boolean {
  if (num < 0) {
    if (num !== CONTENTS_SOLID) {
      trace.allsolid = false;
      if (num === CONTENTS_EMPTY) {
        trace.inopen = true;
      } else {
        trace.inwater = true;
      }
    } else {
      trace.startsolid = true;
    }

    return true;
  }

  const node = hullNode(hull, num);
  const plane = node.plane;
  let t1, t2;
  if (plane.type < 3) {
    t1 = p1[plane.type] - plane.dist;
    t2 = p2[plane.type] - plane.dist;
  } else {
    const n = plane.normal;
    t1 = (n[0] * p1[0] + n[1] * p1[1] + n[2] * p1[2]) - plane.dist;
    t2 = (n[0] * p2[0] + n[1] * p2[1] + n[2] * p2[2]) - plane.dist;
  }

  if (t1 >= 0 && t2 >= 0) {
    return refHullCheck(hull, node.children[0], p1f, p2f, p1, p2, trace);
  }
  if (t1 < 0 && t2 < 0) {
    return refHullCheck(hull, node.children[1], p1f, p2f, p1, p2, trace);
  }

  let frac = t1 < 0 ?
    (t1 + REF_DIST_EPSILON) / (t1 - t2) :
    (t1 - REF_DIST_EPSILON) / (t1 - t2);
  if (frac < 0) frac = 0;
  if (frac > 1) frac = 1;

  let midf = p1f + (p2f - p1f) * frac;
  const mid = new Float32Array(3);
  for (let i = 0; i < 3; i++) {
    mid[i] = p1[i] + frac * (p2[i] - p1[i]);
  }

  const side = t1 < 0 ? 1 : 0;
  if (!refHullCheck(hull, node.children[side], p1f, midf, p1, mid, trace)) {
    return false;
  }
  if (refPointContents(hull, node.children[side ^ 1], mid) !== CONTENTS_SOLID) {
    return refHullCheck(
      hull,
      node.children[side ^ 1],
      midf,
      p2f,
      mid,
      p2,
      trace,
    );
  }
  if (trace.allsolid) {
    return false;
  }

  if (!side) {
    trace.plane.normal.set(plane.normal);
    trace.plane.dist = plane.dist;
  } else {
    for (let i = 0; i < 3; i++) {
      trace.plane.normal[i] = 0 - plane.normal[i];
    }
    trace.plane.dist = -plane.dist;
  }

  while (refPointContents(hull, hull.firstclipnode, mid) === CONTENTS_SOLID) {
    frac -= 0.1;
    if (frac < 0) {
      trace.fraction = midf;
      trace.endpos.set(mid);
      return false;
    }

    midf = p1f + (p2f - p1f) * frac;
    for (let i = 0; i < 3; i++) {
      mid[i] = p1[i] + frac * (p2[i] - p1[i]);
    }
  }

  trace.fraction = midf;
  trace.endpos.set(mid);
  return false;
}

function makeRandom(seed: number): () => number {
  return function () {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// A complete binary clip tree with axial and non-axial planes and random
// empty, water and solid leaves, shaped like Mod_LoadClipnodes output
function makeRandomHull(rand: () => number, nodeCount: number): Hull {
  const leaves = [CONTENTS_EMPTY, CONTENTS_SOLID, CONTENTS_WATER];
  const planes: PlaneFixture[] = [];
  const clipnodes: { planenum: number; children: Int16Array }[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const type = Math.floor(rand() * 4) === 3 ?
      3 + Math.floor(rand() * 3) :
      Math.floor(rand() * 3);
    const normal = new Float32Array(3);
    if (type < 3) {
      normal[type] = 1;
    } else {
      const x = rand() - 0.5, y = rand() - 0.5, z = rand() - 0.5;
      const len = Math.sqrt(x * x + y * y + z * z);
      normal[0] = x / len;
      normal[1] = y / len;
      normal[2] = z / len;
    }

    planes.push({ type, dist: Math.fround((rand() - 0.5) * 200), normal });
    const children = new Int16Array(2);
    for (let s = 0; s < 2; s++) {
      const c = 2 * i + 1 + s;
      children[s] = c < nodeCount ? c : leaves[Math.floor(rand() * 3)];
    }

    clipnodes.push({ planenum: i, children });
  }

  return makeHull({
    firstclipnode: 0,
    lastclipnode: nodeCount - 1,
    clipnodes,
    planes,
  });
}

function newTrace(end: Float32Array): Trace {
  const trace = new Trace();
  trace.fraction = 1;
  trace.allsolid = true;
  trace.endpos.set(end);
  return trace;
}

function assertSameTrace(a: Trace, b: Trace, message: string): void {
  const fields = [
    "allsolid",
    "startsolid",
    "inopen",
    "inwater",
    "fraction",
  ] as const;
  for (const f of fields) {
    if (!Object.is(a[f], b[f])) {
      throw new Error(`${message}: ${f} ${a[f]} !== ${b[f]}`);
    }
  }
  for (let i = 0; i < 3; i++) {
    if (!Object.is(a.endpos[i], b.endpos[i])) {
      throw new Error(
        `${message}: endpos[${i}] ${a.endpos[i]} !== ${b.endpos[i]}`,
      );
    }
    if (!Object.is(a.plane.normal[i], b.plane.normal[i])) {
      throw new Error(`${message}: plane.normal[${i}] differs`);
    }
  }

  if (!Object.is(a.plane.dist, b.plane.dist)) {
    throw new Error(
      `${message}: plane.dist ${a.plane.dist} !== ${b.plane.dist}`,
    );
  }
}

function compareTraces(
  hull: Hull,
  rand: () => number,
  count: number,
  span: number,
  label: string,
): void {
  const start = new Float32Array(3), end = new Float32Array(3);
  for (let n = 0; n < count; n++) {
    for (let i = 0; i < 3; i++) {
      start[i] = (rand() - 0.5) * span;
      end[i] = (rand() - 0.5) * span;
    }

    const got = newTrace(end), want = newTrace(end);
    const gotClear = svRecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      start,
      end,
      got,
    );
    const wantClear = refHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      start,
      end,
      want,
    );
    if (gotClear !== wantClear) {
      throw new Error(
        `${label} trace ${n}: returned ${gotClear}, reference ${wantClear}`,
      );
    }
    assertSameTrace(got, want, `${label} trace ${n}`);
    if (
      svHullPointContents(hull, hull.firstclipnode, start) !==
        refPointContents(hull, hull.firstclipnode, start)
    ) {
      throw new Error(`${label} point ${n}: contents differ`);
    }
  }
}

Deno.test("SV_RecursiveHullCheck matches the C's walk on random hulls", () => {
  const rand = makeRandom(7);
  for (let h = 0; h < 20; h++) {
    compareTraces(makeRandomHull(rand, 63), rand, 500, 300, `hull ${h}`);
  }
});

Deno.test("SV_HullForBox traces match the C's walk for each box", () => {
  svInitBoxHull();
  const rand = makeRandom(23);
  const mins = new Float32Array(3), maxs = new Float32Array(3);
  for (let b = 0; b < 50; b++) {
    for (let i = 0; i < 3; i++) {
      mins[i] = -1 - rand() * 40;
      maxs[i] = 1 + rand() * 40;
    }

    const hull = svHullForBox(mins, maxs);
    compareTraces(hull, rand, 100, 160, `box ${b}`);
  }
});

// Save and restore every sv field a test may change (hostShutdownServer
// replaces them all).
function withSavedServer(fn: () => void): void {
  const saved = Object.assign({}, sv);
  const oldProgsSV = serverState.sv;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;

  try {
    fn();
  } finally {
    Object.assign(sv, saved);
    serverState.sv = oldProgsSV;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
  }
}

const WORLD_BOX = {
  mins: new Float32Array([-4096, -4096, -4096]),
  maxs: new Float32Array([4096, 4096, 4096]),
};

// A world with no brushes, big enough to split into area nodes
function setupWorld(numEdicts: number): Edict[] {
  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = hullModel([emptyHull, emptyHull, emptyHull], WORLD_BOX);

  sv.edicts = prAllocEdicts(numEdicts, 105);
  sv.numEdicts = numEdicts;
  sv.maxEdicts = numEdicts;
  sv.models = new Array(256).fill(null);
  sv.models[1] = worldmodel;
  sv.worldmodel = worldmodel;
  sv.time = 1;
  serverState.sv = sv;
  svClearWorld(sv.world);
  return sv.edicts;
}

function setBox(ent: Edict, origin: number[], size: number): void {
  for (let i = 0; i < 3; i++) {
    ent.v.origin[i] = origin[i];
    ent.v.mins[i] = -size;
    ent.v.maxs[i] = size;
  }
}

/** A function with no parameters or locals */
function qcFunction(firstStatement: number): DFunction {
  const f = new DFunction();
  f.firstStatement = firstStatement;
  return f;
}

// QuakeC functions 1..n that each call JS callback i, through a builtin:
// function i is "builtin_i(); done", function n + i is builtin #i.
function withTouchFunctions(callbacks: Builtin[], fn: () => void): void {
  const oldFunctions = qcvm.prFunctions;
  const oldCode = qcvm.prCode;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  const oldGlobalsFloat = qcvm.prGlobalsFloat;
  const oldGlobalsInt = qcvm.prGlobalsInt;
  const oldBuiltins = qcvm.prBuiltins;
  const oldNumBuiltins = qcvm.prNumbuiltins;

  const n = callbacks.length;
  const buffer = new ArrayBuffer(128 * 4);
  const globalsInt = new Int32Array(buffer);
  const functions = [qcFunction(0)];
  const statements = [{ op: OP_DONE, a: 0, b: 0, c: 0 }];
  const builtins: Builtin[] = [() => {}]; // 0 is never called

  for (let i = 1; i <= n; i++) {
    const global = 64 + i;
    globalsInt[global] = n + i;
    functions[i] = qcFunction(statements.length);
    statements.push({ op: OP_CALL0, a: global, b: 0, c: 0 });
    statements.push({ op: OP_DONE, a: 0, b: 0, c: 0 });
    builtins[i] = callbacks[i - 1];
  }

  for (let i = 1; i <= n; i++) {
    functions[n + i] = qcFunction(-i);
  }

  try {
    qcvm.prFunctions = functions;
    qcvm.prCode = statementCode(statements);
    qcvm.prGlobalStruct = zeroedGlobals();
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = globalsInt;
    qcvm.prBuiltins = builtins;
    qcvm.prNumbuiltins = builtins.length;
    fn();
  } finally {
    qcvm.prFunctions = oldFunctions;
    qcvm.prCode = oldCode;
    qcvm.prGlobalStruct = oldGlobalStruct;
    qcvm.prGlobalsFloat = oldGlobalsFloat;
    qcvm.prGlobalsInt = oldGlobalsInt;
    qcvm.prBuiltins = oldBuiltins;
    qcvm.prNumbuiltins = oldNumBuiltins;
  }
}

function makeTrigger(
  ent: Edict,
  origin: number[],
  size: number,
  touchFunction: number,
): void {
  setBox(ent, origin, size);
  ent.v.solid = SOLID_TRIGGER;
  ent.v.touch = touchFunction;
  svLinkEdict(sv.world, ent, false);
}

Deno.test("SV_TouchLinks skips a trigger that an earlier touch removed", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const player = edicts[1];
    const a = edicts[2];
    const b = edicts[3];
    const touched: string[] = [];

    withTouchFunctions([
      () => {
        touched.push("a");
        edFree(b);
      },
      () => touched.push("b"),
    ], () => {
      makeTrigger(a, [0, 0, 0], 32, 1);
      makeTrigger(b, [0, 0, 0], 32, 2);
      setBox(player, [0, 0, 0], 16);
      player.v.solid = SOLID_SLIDEBOX;
      svLinkEdict(sv.world, player, true);
    });

    // insertLinkBefore the list head appends, so a, linked first, runs
    // first and frees b before the walk reaches it
    assert(touched.join() === "a", `touched ${touched.join()}`);
  });
});

Deno.test("SV_TouchLinks survives a touch that moves the next trigger to another area node", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const player = edicts[1];
    const a = edicts[2];
    const b = edicts[3];
    const touched: string[] = [];

    // whichever trigger runs first moves the other far away, into a
    // child area node's list. C's walk would follow it into that list
    // and never get back to this node's head.
    const moveAway = (ent: Edict) => {
      setBox(ent, [3000, 3000, 3000], 32);
      svLinkEdict(sv.world, ent, false);
    };

    withTouchFunctions([
      () => {
        touched.push("a");
        moveAway(b);
      },
      () => {
        touched.push("b");
        moveAway(a);
      },
    ], () => {
      makeTrigger(a, [0, 0, 0], 32, 1);
      makeTrigger(b, [0, 0, 0], 32, 2);
      setBox(player, [0, 0, 0], 16);
      player.v.solid = SOLID_SLIDEBOX;
      svLinkEdict(sv.world, player, true);
    });

    assert(touched.length === 1, `touched ${touched.join()}`);
  });
});

Deno.test("SV_TouchLinks keeps its list across a nested SV_TouchLinks", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const player = edicts[1];
    const a = edicts[2];
    const b = edicts[3];
    const far = edicts[4];
    const monster = edicts[5];
    const touched: string[] = [];

    withTouchFunctions([
      // a's or b's touch relinks a monster onto the far trigger, which
      // runs a nested svTouchLinks with its own list
      () => {
        touched.push("near:" + qcvm.prGlobalStruct?.self);
        if (touched.length === 1) {
          svLinkEdict(sv.world, monster, true);
        }
      },
      () => touched.push("far"),
    ], () => {
      makeTrigger(a, [0, 0, 0], 32, 1);
      makeTrigger(b, [0, 0, 0], 32, 1);
      makeTrigger(far, [3000, 3000, 3000], 32, 2);
      setBox(monster, [3000, 3000, 3000], 16);
      monster.v.solid = SOLID_SLIDEBOX;
      setBox(player, [0, 0, 0], 16);
      player.v.solid = SOLID_SLIDEBOX;
      svLinkEdict(sv.world, player, true);
    });

    assert(touched.length === 3, `touched ${touched.join()}`);
    assert(touched[1] === "far", `nested touch missing: ${touched.join()}`);
    assert(
      touched[0] !== touched[2],
      `both near triggers should run once: ${touched.join()}`,
    );
  });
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

Deno.test("SV_RecursiveHullCheck stops at the start for a NaN end instead of hanging", () => {
  const hull = nanTrapHull();
  const start = new Float32Array([-10, 0, 0]);
  const trace = new Trace();
  trace.allsolid = true;
  trace.fraction = 1;
  trace.endpos.fill(NaN);
  svRecursiveHullCheck(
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

// A point trace along +x from the origin
function traceAlongX(passedict: Edict | null = null): Trace {
  const zero = new Float32Array(3);
  return svMoveInto(
    sv.world,
    zero,
    zero,
    zero,
    new Float32Array([200, 0, 0]),
    0, // MOVE_NORMAL
    passedict,
    new Trace(),
  );
}

// Edict 1 as a SOLID_BSP entity at x = 100, spanning 0..64 on x
function setupBspEntity(movetype: number, model: Model | null): Edict {
  const edicts = setupWorld(4);
  const ent = edicts[1];
  ent.v.origin.set([100, 0, 0]);
  ent.v.mins.set([0, -64, -64]);
  ent.v.maxs.set([64, 64, 64]);
  ent.v.solid = SOLID_BSP;
  ent.v.movetype = movetype;
  ent.v.modelindex = 2;
  sv.models[2] = model;
  svLinkEdict(sv.world, ent, false);
  return ent;
}

// A brush model whose hulls are solid for x >= 0
function halfSpaceModel(): Model {
  const hull = nanTrapHull();
  return hullModel([hull, hull, hull]);
}

Deno.test("a SOLID_BSP entity that is not MOVETYPE_PUSH still clips with its brush hulls", () => {
  withSavedServer(() => {
    for (const movetype of [MOVETYPE_PUSH, MOVETYPE_NONE]) {
      const ent = setupBspEntity(movetype, halfSpaceModel());
      const trace = traceAlongX();
      assert(trace.ent === ent, `movetype ${movetype}: hits the entity`);
      assertNear(
        trace.endpos[0],
        100,
        0.1,
        `movetype ${movetype}: stops at its face`,
      );
    }
  });
});

Deno.test("a SOLID_BSP entity with no brush model clips as its box", () => {
  withSavedServer(() => {
    for (const model of [null, hullModel([], { type: mod_alias })]) {
      const ent = setupBspEntity(MOVETYPE_PUSH, model);
      const trace = traceAlongX();
      const name = model === null ? "no model" : "an alias model";
      assert(trace.ent === ent, `${name}: hits the entity`);
      assertNear(trace.endpos[0], 100, 0.1, `${name}: stops at its box`);
    }
  });
});

// As Quakespasm-Spiked and FTEQW; id's has no SOLID_CORPSE
Deno.test("slideboxes and corpses pass through a corpse, boxes don't", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const corpse = edicts[1];
    const mover = edicts[2];
    setBox(corpse, [108, 0, 0], 8);
    corpse.v.solid = SOLID_CORPSE;
    svLinkEdict(sv.world, corpse, false);

    for (
      const [solid, hit] of [[SOLID_SLIDEBOX, false], [SOLID_CORPSE, false], [
        SOLID_BBOX,
        true,
      ]] as const
    ) {
      mover.v.solid = solid;
      assertEqual(traceAlongX(mover).ent === corpse, hit, `solid ${solid}`);
    }

    // and a corpse passes through a slidebox
    corpse.v.solid = SOLID_SLIDEBOX;
    mover.v.solid = SOLID_CORPSE;
    assertEqual(traceAlongX(mover).ent, null, "corpse through slidebox");
  });
});

Deno.test("a trace that ignores the world passes entities with no owner", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const ent = edicts[1];
    setBox(ent, [108, 0, 0], 8);
    ent.v.solid = SOLID_BBOX;
    svLinkEdict(sv.world, ent, false);

    assertEqual(traceAlongX(edicts[0]).ent, null, "owner is the world");
    ent.v.owner = edicts[2].index;
    assert(traceAlongX(edicts[0]).ent === ent, "an owned entity is hit");
    assert(traceAlongX().ent === ent, "nothing ignored: hit");
  });
});

Deno.test("a solid made a trigger without relinking is skipped by traces", () => {
  withSavedServer(() => {
    const ent = setupWorld(4)[1];
    setBox(ent, [108, 0, 0], 8);
    ent.v.solid = SOLID_BBOX;
    svLinkEdict(sv.world, ent, false);
    assert(traceAlongX().ent === ent, "linked as a solid: hit");

    // QuakeC sets solid without setorigin: still in the solid list
    ent.v.solid = SOLID_TRIGGER;
    const trace = traceAlongX();
    assertEqual(trace.ent, null, "a trigger now: passed through");
    assertEqual(trace.fraction, 1, "fraction");
  });
});

Deno.test("an entity with a water, ladder or sky skin is moved through; a clip or solid skin blocks", () => {
  withSavedServer(() => {
    const ent = setupBspEntity(MOVETYPE_PUSH, halfSpaceModel());
    for (const skin of [-1, -3, -6, -16]) {
      ent.v.skin = skin;
      assertEqual(traceAlongX().ent, null, `skin ${skin}`);
    }
    for (const skin of [0, 2, -2, -8]) {
      ent.v.skin = skin;
      assert(traceAlongX().ent === ent, `skin ${skin}`);
    }
  });
});

Deno.test("SV_EntityContents gives a skin volume's contents inside its brushes only", () => {
  withSavedServer(() => {
    const model = halfSpaceModel();
    const ent = setupBspEntity(MOVETYPE_PUSH, model);
    const inside = new Float32Array([120, 0, 0]);
    const outside = new Float32Array([50, 0, 0]);
    assertEqual(svEntityContents(sv.world, inside), null, "a plain brush");

    ent.v.skin = -4;
    assertEqual(svEntityContents(sv.world, inside), -4, "slime");
    assertEqual(svEntityContents(sv.world, outside), null, "outside");

    ent.v.skin = -9; // a current is water
    assertEqual(svEntityContents(sv.world, inside), CONTENTS_WATER, "current");

    ent.v.skin = -16; // a ladder is not a fluid
    assertEqual(svEntityContents(sv.world, inside), null, "ladder");
    model.hulls[1].clipMins.set([-16, -16, -24]); // a player's hull
    const player = sv.edicts?.[2];
    assertExists(player);
    player.v.origin.set([110, 0, 0]);
    player.v.mins.set([-16, -16, -24]);
    player.v.maxs.set([16, 16, 32]);
    assert(inLadder(sv.world, player), "inside the ladder");
    player.v.origin.set([20, 0, 0]);
    assert(!inLadder(sv.world, player), "the box is clear of it");
  });
});

Deno.test("a SOLID_BSPTRIGGER is touched only inside its brushes and blocks nothing", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const trigger = edicts[2];
    const player = edicts[1];
    // solid for x >= 0 of the model, so the near half of its box is empty
    const model = halfSpaceModel();
    model.hulls[1].clipMins.fill(-16);
    sv.models[2] = model;
    let touched = 0;

    withTouchFunctions([() => touched++], () => {
      makeTrigger(trigger, [100, 0, 0], 64, 1);
      trigger.v.modelindex = 2;
      trigger.v.solid = SOLID_BSPTRIGGER;
      svLinkEdict(sv.world, trigger, false);
      player.v.solid = SOLID_SLIDEBOX;

      setBox(player, [60, 0, 0], 16);
      svLinkEdict(sv.world, player, true);
      assertEqual(touched, 0, "in the box, outside the brushes");

      setBox(player, [110, 0, 0], 16);
      svLinkEdict(sv.world, player, true);
      assertEqual(touched, 1, "inside the brushes");
    });
    player.v.solid = SOLID_NOT; // or the trace stops at the player
    svLinkEdict(sv.world, player, false);
    assertEqual(traceAlongX().ent, null, "not clipped against");
  });
});

// id's SV_ClipToLinks lets a box that starts inside an entity replace the hit
// it already has, so a corpse caught in a door forgot the floor; DarkPlaces'
// Collision_CombineTraces keeps the nearer hit and ORs the flags
Deno.test("a trace that starts inside an entity keeps a nearer hit, whichever is clipped first", () => {
  withSavedServer(() => {
    for (const doorFirst of [true, false]) {
      const edicts = setupWorld(8);
      edicts[0].v.modelindex = 1;
      edicts[0].v.solid = SOLID_BSP;
      const mover = edicts[1];
      setBox(mover, [0, 0, 0], 8);
      mover.v.solid = SOLID_SLIDEBOX;
      const door = edicts[2];
      const floor = edicts[3];
      setBox(door, [4, 0, 0], 4);
      setBox(floor, [100, 0, 0], 8);
      floor.v.solid = SOLID_BBOX;
      door.v.solid = SOLID_BSP; // a brush entity, here clipped as its box
      door.v.movetype = MOVETYPE_PUSH;
      for (const e of doorFirst ? [door, floor] : [floor, door]) {
        svLinkEdict(sv.world, e, false);
      }
      const name = doorFirst ? "door linked first" : "floor linked first";
      const start = new Float32Array(3);
      const end = new Float32Array([200, 0, 0]);
      const trace = svMoveInto(
        sv.world,
        start,
        mover.v.mins,
        mover.v.maxs,
        end,
        0,
        mover,
        new Trace(),
      );
      assert(trace.ent === floor, `${name}: the floor`);
      assertNear(trace.fraction, 0.42, 0.002, `${name}: fraction`);
      assertNear(trace.endpos[0], 84, 0.1, `${name}: endpos`);
      assertEqual(trace.plane.normal[0], -1, `${name}: the floor's plane`);
      assert(trace.startsolid, `${name}: still starts inside the door`);

      // and out of the door and away from the floor, nothing stops it
      const away = svMoveInto(
        sv.world,
        start,
        mover.v.mins,
        mover.v.maxs,
        new Float32Array([-50, 0, 0]),
        0,
        mover,
        new Trace(),
      );
      assertEqual(away.fraction, 1, `${name}: free to leave`);
      assert(away.ent === door, `${name}: the door, as it starts inside it`);
      assert(away.startsolid, `${name}: startsolid`);
    }
  });
});

// id's replacement stays for boxes: a rocket fired point-blank starts inside
// the monster's MOVE_MISSILE-expanded box, and the trace that names the monster
// is what makes SV_Impact a direct hit
Deno.test("a missile that starts inside a monster's box still touches it with a wall just past", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    edicts[0].v.modelindex = 1;
    edicts[0].v.solid = SOLID_BSP;
    const missile = edicts[1];
    const monster = edicts[2];
    const wall = edicts[3];
    setBox(missile, [10, 0, 0], 1);
    missile.v.solid = SOLID_BBOX;
    setBox(monster, [0, 0, 0], 16);
    monster.v.solid = SOLID_SLIDEBOX;
    monster.v.flags = FL_MONSTER;
    setBox(wall, [40, 0, 0], 4);
    wall.v.solid = SOLID_BBOX;
    for (const e of [wall, monster]) svLinkEdict(sv.world, e, false);
    const trace = svMoveInto(
      sv.world,
      missile.v.origin,
      missile.v.mins,
      missile.v.maxs,
      new Float32Array([110, 0, 0]),
      MOVE_MISSILE,
      missile,
      new Trace(),
    );
    assert(trace.startsolid, "starts inside the expanded box");
    assert(trace.ent === monster, "names the monster, as id's does");
  });
});

Deno.test("svTestEntityPosition: an item or a corpse is not stuck in a player or a monster, a monster is", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    edicts[0].v.modelindex = 1;
    edicts[0].v.solid = SOLID_BSP;
    const player = edicts[1];
    const other = edicts[2];
    setBox(player, [0, 0, 0], 16);
    player.v.solid = SOLID_SLIDEBOX;
    svLinkEdict(sv.world, player, false);
    setBox(other, [4, 0, 0], 8);
    svLinkEdict(sv.world, other, false);

    for (
      const [solid, name, stuck] of [
        [SOLID_SLIDEBOX, "SOLID_SLIDEBOX", true],
        [SOLID_BBOX, "SOLID_BBOX", true],
        [SOLID_TRIGGER, "SOLID_TRIGGER", false],
        [SOLID_NOT, "SOLID_NOT", false],
      ] as const
    ) {
      other.v.solid = solid;
      assertEqual(svTestEntityPosition(sv.world, other) !== null, stuck, name);
    }
  });
});

Deno.test("two worlds link their own edicts: a trace in one never meets the other's", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const other = new World({
      worldmodel: sv.worldmodel,
      edicts: prAllocEdicts(4, 105),
      numEdicts: 4,
      model: (i) => sv.models[i],
      time: 1,
    });
    svClearWorld(other);

    const ent = edicts[1];
    setBox(ent, [100, 0, 0], 16);
    ent.v.solid = SOLID_SLIDEBOX;
    svLinkEdict(sv.world, ent, false);

    const zero = new Float32Array(3);
    const end = new Float32Array([200, 0, 0]);
    const here = svMoveInto(
      sv.world,
      zero,
      zero,
      zero,
      end,
      0,
      null,
      new Trace(),
    );
    assertEqual(here.ent, ent, "the server's world meets it");
    const there = svMoveInto(
      other,
      zero,
      zero,
      zero,
      end,
      0,
      null,
      new Trace(),
    );
    assertEqual(there.ent, null, "the other world doesn't");
    assertEqual(there.fraction, 1, "and the move runs its length");
    assertEqual(
      svEntityContents(other, new Float32Array([100, 0, 0])),
      null,
      "its area queries find nothing either",
    );
  });
});

/**
 * A world solid from x 128 on (hull 0; hull 1 from 112), with edict 1 a
 * portal on the wall's face, facing -x, its box just behind the face
 * (FTEQW's SOLID_PORTAL)
 */
function setupPortalWall(impulse = 128) {
  const wall = (dist: number, clipMins: Float32Array) =>
    makeHull({
      firstclipnode: 0,
      lastclipnode: 0,
      clipnodes: [
        {
          planenum: 0,
          children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
        },
      ],
      planes: [{ type: 0, dist, normal: new Float32Array([1, 0, 0]) }],
      clipMins,
    });
  const edicts = setupWorld(4);
  const worldmodel = hullModel([
    wall(128, new Float32Array(3)),
    wall(112, new Float32Array([-16, -16, -24])),
    wall(96, new Float32Array([-32, -32, -24])),
  ], WORLD_BOX);
  sv.models[1] = worldmodel;
  sv.worldmodel = worldmodel;
  edicts[0].v.solid = SOLID_BSP;
  edicts[0].v.modelindex = 1;
  svClearWorld(sv.world);
  const portal = edicts[1];
  portal.v.origin.set([128, 0, 0]);
  portal.v.angles.set([0, 180, 0]);
  portal.v.mins.set([0, -32, -32]);
  portal.v.maxs.set([8, 32, 32]);
  portal.v.solid = SOLID_PORTAL;
  portal.v.impulse = impulse;
  svLinkEdict(sv.world, portal, false);
  return { world: edicts[0], portal, box: edicts[2], block: edicts[3] };
}

function traceAt(
  y: number,
  type: number,
  passedict: Edict | null = null,
): Trace {
  const zero = new Float32Array(3);
  return svMoveInto(
    sv.world,
    new Float32Array([0, y, 0]),
    zero,
    zero,
    new Float32Array([200, y, 0]),
    type,
    passedict,
    new Trace(),
  );
}

Deno.test("a trace into a wall passes into a portal's hole and hits the portal", () => {
  withSavedServer(() => {
    const { world, portal } = setupPortalWall();
    for (const type of [MOVE_NORMAL, MOVE_NOMONSTERS]) {
      const trace = traceAt(0, type);
      assert(trace.ent === portal, `type ${type}: names the portal`);
      assertNear(trace.endpos[0], 128, 0.1, `type ${type}: at its face`);
      assert(!trace.startsolid && !trace.allsolid, `type ${type}: clear`);
    }

    // beside the hole, where a box would not fit, the wall still stops it
    const beside = traceAt(50, MOVE_NORMAL);
    assert(beside.ent === world, "beside the hole: the wall");
    assertNear(beside.endpos[0], 128, 0.1, "beside the hole: at the wall");

    svUnlinkEdict(portal);
    assert(traceAt(0, MOVE_NORMAL).ent === world, "unlinked: the wall");
  });
});

Deno.test("a portal with no size cuts no hole", () => {
  withSavedServer(() => {
    const { world } = setupPortalWall(0);
    assert(traceAt(0, MOVE_NORMAL).ent === world, "the wall stops it");
  });
});

Deno.test("a box half in a portal's hole is not stuck in the wall", () => {
  withSavedServer(() => {
    for (const impulse of [128, 0]) {
      const { world, box } = setupPortalWall(impulse);
      box.v.origin.set([120, 0, 0]);
      box.v.mins.set([-16, -16, -24]);
      box.v.maxs.set([16, 16, 32]);
      box.v.solid = SOLID_SLIDEBOX;
      svLinkEdict(sv.world, box, false);
      const stuck = svTestEntityPosition(sv.world, box);
      if (impulse === 0) {
        assert(stuck === world, "no hole: stuck in the wall");
      } else {
        assert(stuck === null, `in the hole: not stuck (${stuck?.index})`);
      }
    }
  });
});

Deno.test("a portal is skipped once made something else without relinking", () => {
  withSavedServer(() => {
    const { world, portal } = setupPortalWall();
    portal.v.solid = SOLID_NOT;
    assert(traceAt(0, MOVE_NORMAL).ent === world, "the wall stops it");
  });
});

Deno.test("a portal's brushes are clipped by a box trace's origin only", () => {
  withSavedServer(() => {
    for (const solid of [SOLID_PORTAL, SOLID_BSP]) {
      const edicts = setupWorld(4);
      const ent = edicts[1];
      ent.v.origin.set([150, 0, 0]);
      ent.v.mins.set([0, -64, -64]);
      ent.v.maxs.set([64, 64, 64]);
      ent.v.solid = solid;
      ent.v.modelindex = 2;
      sv.models[2] = halfSpaceModel();
      svLinkEdict(sv.world, ent, false);
      const trace = svMoveInto(
        sv.world,
        new Float32Array([0, 0, 0]),
        new Float32Array([-16, -16, -16]),
        new Float32Array([16, 16, 16]),
        new Float32Array([200, 0, 0]),
        MOVE_NORMAL,
        null,
        new Trace(),
      );
      assert(trace.ent === ent, `solid ${solid}: hits it`);
      // the fixture's hulls aren't grown for a box, so a box clips 16 past
      const at = solid === SOLID_PORTAL ? 150 : 166;
      assertNear(trace.endpos[0], at, 0.1, `solid ${solid}: where`);
    }
  });
});

Deno.test("an entity in a portal's hole still blocks a trace", () => {
  withSavedServer(() => {
    const { box, block } = setupPortalWall();
    block.v.origin.set([112, 50, 0]);
    block.v.mins.set([-8, -8, -8]);
    block.v.maxs.set([8, 8, 8]);
    block.v.solid = SOLID_BBOX;
    svLinkEdict(sv.world, block, false);
    box.v.mins.set([-16, -16, -24]);
    box.v.maxs.set([16, 16, 32]);
    box.v.solid = SOLID_SLIDEBOX;
    // from inside the wall, in the hole, sideways into the block
    for (const x of [111.9, 120]) {
      box.v.origin.set([x, 0, 0]);
      svLinkEdict(sv.world, box, false);
      const trace = svMoveInto(
        sv.world,
        box.v.origin,
        box.v.mins,
        box.v.maxs,
        new Float32Array([x, 40, 0]),
        MOVE_NORMAL,
        box,
        new Trace(),
      );
      assert(trace.ent === block, `x ${x}: the block (${trace.ent?.index})`);
      assertNear(trace.endpos[1], 26, 0.1, `x ${x}: at the block`);
    }
  });
});

Deno.test("a point trace crosses a portal's plane, or ends in its hole", () => {
  withSavedServer(() => {
    const { portal } = setupPortalWall();
    portal.v.mins.fill(0);
    portal.v.maxs.fill(0);
    svLinkEdict(sv.world, portal, false);
    const crossing = traceAt(0, MOVE_NORMAL);
    assert(crossing.ent === portal, "crossing: the portal");
    assertNear(crossing.endpos[0], 128.125, 0.01, "crossing: just behind");

    // into the hole, short of the plane: nothing stops it
    const zero = new Float32Array(3);
    const short = svMoveInto(
      sv.world,
      new Float32Array([0, 0, 0]),
      zero,
      zero,
      new Float32Array([128.1, 0, 0]),
      MOVE_NORMAL,
      null,
      new Trace(),
    );
    assertEqual(short.fraction, 1, "short: the whole way");
    assert(short.ent === null, `short: hits nothing (${short.ent?.index})`);
  });
});

Deno.test("a box in a portal's hole stops at its side", () => {
  withSavedServer(() => {
    const { world } = setupPortalWall();
    const trace = svMoveInto(
      sv.world,
      new Float32Array([120, 0, 0]),
      new Float32Array([-16, -16, -24]),
      new Float32Array([16, 16, 32]),
      new Float32Array([120, 100, 0]),
      MOVE_NORMAL,
      null,
      new Trace(),
    );
    // the hole's side, 24 in from its edge, is the box's 16 and 8 to spare
    assert(trace.ent === world, "the wall");
    assert(!trace.startsolid && !trace.allsolid, "not stuck");
    assertNear(trace.endpos[1], 40, 0.01, "at the side");
    assertNear(trace.plane.normal[1], -1, 1e-6, "facing back");
  });
});
