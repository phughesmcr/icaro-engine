// PM_RecursiveHullCheck (client, pmove.ts) and SV_RecursiveHullCheck
// (server, world.ts) must trace the same: chase.ts uses the PM walk where
// chase.c used the SV one. The random hulls only have in-range nodes, so the
// one known difference (SV Sys_Errors on a bad node, PM logs and goes on) is
// not exercised.

import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../src/core/bspfile.ts";
import { PM_RecursiveHullCheck, pmtrace_t } from "../src/core/client/pmove.ts";

const { SV_RecursiveHullCheck, trace_t } = await import(
  "../src/core/server/world.ts"
);

// same generator as tests/pmove_flat_hull_test.js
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
