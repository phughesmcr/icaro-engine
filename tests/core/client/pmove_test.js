// PM_* player movement and hull traces (pmove.ts, from QW's pmove.c and
// pmovetst.c). The random-hull tests check the flat clipnode walk against the
// object-tree walk it replaced, and against the server's SV_RecursiveHullCheck
// (world.ts): chase.ts uses the PM walk where chase.c used the SV one. The
// random hulls only have in-range nodes, so the one known difference (SV
// Sys_Errors on a bad node, PM logs and goes on) is not exercised.
import { assertEqual, assertNear } from "../../support/assert.js";
import { FZ_BoundVec } from "../../support/fuzz.js";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/core/model/bspfile.ts";
import {
  PM_HullForBox,
  PM_HullPointContents,
  PM_InitBoxHull,
  PM_PlayerMove,
  PM_RecursiveHullCheck,
  pmove,
  pmtrace_t,
} from "../../../src/core/client/pmove.ts";

const { SV_RecursiveHullCheck, trace_t } = await import(
  "../../../src/core/server/world.ts"
);

Deno.test("PM_PlayerMove keeps backed-up fraction aligned with endpos", () => {
  // The root divides on X. Each child then collides at a slightly different
  // Y plane, forcing the recursive trace to back its impact point out of solid.
  const hull = {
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
  };

  const pe = pmove.physents[0];
  const oldNumPhysent = pmove.numphysent;
  const oldModel = pe.model;
  const oldOrigin = pe.origin.slice();

  try {
    pmove.numphysent = 1;
    pe.origin.fill(0);
    pe.model = { hulls: [null, hull] };

    const start = new Float32Array([1, 10, 0]);
    const end = new Float32Array([-0.01, -10, 0]);
    const trace = PM_PlayerMove(start, end);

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
      PM_HullPointContents(hull, hull.firstclipnode, trace.endpos) !==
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

// the object-tree walk PM_HullPointContents flattened
function ref_contents(hull, num, p) {
  while (num >= 0) {
    const node = hull.clipnodes[num];
    const plane = hull.planes[node.planenum];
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

function make_hull(rnd) {
  const nplanes = 12;
  const planes = [];
  for (let i = 0; i < nplanes; i++) {
    const type = i % 6;
    const normal = new Float32Array(3);
    if (type < 3) normal[type] = 1;
    else for (let k = 0; k < 3; k++) normal[k] = rnd() * 2 - 1;
    planes.push({ normal, dist: (rnd() - 0.5) * 400, type });
  }
  const count = 40;
  const leaves = [CONTENTS_EMPTY, CONTENTS_SOLID, CONTENTS_WATER];
  const clipnodes = [];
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
  return { firstclipnode: 0, lastclipnode: count - 1, clipnodes, planes };
}

Deno.test("PM_HullPointContents matches the object-tree walk on random hulls", () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const p = new Float32Array(3);

  for (let h = 0; h < 20; h++) {
    const hull = make_hull(rnd);
    for (let n = 0; n < 300; n++) {
      for (let k = 0; k < 3; k++) p[k] = (rnd() - 0.5) * 600;
      const a = PM_HullPointContents(hull, 0, p);
      const b = ref_contents(hull, 0, p);
      if (a !== b) {
        throw new Error(`hull ${h} point ${n}: expected ${b}, got ${a}`);
      }
    }

    // a changed plane set for the same clipnodes must be seen
    const planes = hull.planes.map((q) => ({
      normal: q.normal,
      dist: q.dist + 37,
      type: q.type,
    }));
    const moved = { ...hull, planes };
    for (let n = 0; n < 100; n++) {
      for (let k = 0; k < 3; k++) p[k] = (rnd() - 0.5) * 600;
      if (PM_HullPointContents(moved, 0, p) !== ref_contents(moved, 0, p)) {
        throw new Error(`moved hull ${h} point ${n} differs`);
      }
    }
  }
});

function reset(trace, allsolid, end) {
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

const FIELDS = ["allsolid", "startsolid", "inopen", "inwater", "fraction"];

// pmove's trace against the server's, field by field
function sameTrace(pm, sv, where) {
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

// a box hull built the way PM_InitBoxHull builds it, as plain objects
function ref_box(mins, maxs) {
  const clipnodes = [], planes = [];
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
  return { firstclipnode: 0, lastclipnode: 5, clipnodes, planes };
}

Deno.test("PM_HullForBox traces match SV_RecursiveHullCheck on a freshly built box after the bounds change", () => {
  PM_InitBoxHull();
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const mins = new Float32Array(3), maxs = new Float32Array(3);
  const p1 = new Float32Array(3), p2 = new Float32Array(3);
  const pm = new pmtrace_t();
  const sv = new trace_t();
  let hits = 0;

  for (let b = 0; b < 50; b++) {
    // new bounds every box, so a stale distance would show
    for (let k = 0; k < 3; k++) {
      mins[k] = -10 - rnd() * 40;
      maxs[k] = 10 + rnd() * 40;
    }
    const box = PM_HullForBox(mins, maxs);
    const ref = ref_box(mins, maxs);

    for (let n = 0; n < 40; n++) {
      for (let k = 0; k < 3; k++) {
        p1[k] = (rnd() - 0.5) * 200;
        p2[k] = (rnd() - 0.5) * 200;
      }
      reset(pm, true, p2);
      reset(sv, true, p2);
      PM_RecursiveHullCheck(box, 0, 0, 1, p1, p2, pm);
      SV_RecursiveHullCheck(ref, 0, 0, 1, p1, p2, sv);
      sameTrace(pm, sv, `box ${b} trace ${n}`);
      if (sv.fraction < 1) hits++;
      if (PM_HullPointContents(box, 0, p1) !== ref_contents(ref, 0, p1)) {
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
  const pm = new pmtrace_t();
  const sv = new trace_t();
  let hits = 0, startsolid = 0, allsolid = 0, total = 0;

  for (let h = 0; h < 20; h++) {
    const hull = make_hull(rnd);
    for (let n = 0; n < 300; n++) {
      for (let k = 0; k < 3; k++) {
        p1[k] = (rnd() - 0.5) * 600;
        p2[k] = (rnd() - 0.5) * 600;
      }
      // chase.ts starts with allsolid false, SV_Move with allsolid true
      for (const start_allsolid of [false, true]) {
        reset(pm, start_allsolid, p2);
        reset(sv, start_allsolid, p2);
        const a = PM_RecursiveHullCheck(hull, 0, 0, 1, p1, p2, pm);
        const b = SV_RecursiveHullCheck(hull, 0, 0, 1, p1, p2, sv);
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
  return {
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [
      {
        planenum: 0,
        children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
      },
    ],
    planes: [{ type: 0, dist: 0, normal: new Float32Array([1, 0, 0]) }],
  };
}

Deno.test("PM_RecursiveHullCheck stops at the start for a NaN end instead of hanging", () => {
  const hull = nanTrapHull();
  const start = new Float32Array([-10, 0, 0]);
  const trace = new pmtrace_t();
  trace.allsolid = true;
  trace.fraction = 1;
  trace.endpos.fill(NaN);
  PM_RecursiveHullCheck(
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
