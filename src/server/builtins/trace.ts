// Origin: WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
// Trace builtins: traceline, tracetoss, aim and pointcontents, and the globals a trace sets.

import { DAMAGE_AIM } from "../../sim/edict_constants.ts";
import { MOVE_NORMAL, Trace } from "../../sim/trace.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  angleVectors,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorNormalize,
  vectorScale,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { conDPrintf, conWarning } from "../../console/print.ts";
import {
  type Edict,
  prEdictNum,
  prEdicts,
  prEdictToProg,
  prGlobalEdict,
  prNumForEdict,
} from "../../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
} from "../../vm/progs.ts";
import { prExtfields } from "../../vm/edict.ts";
import { svAntilagMoveInto, svAntilagOrigin } from "../antilag.ts";
import { svCheckVelocity } from "../../sim/check_velocity.ts";
import { svMoveInto, svPointContents } from "../../sim/world.ts";
import { sv_aim } from "../../sim/server_cvars.ts";
import { sv_gravity, sv_maxvelocity } from "../../sim/phys_cvars.ts";
import { teamplay } from "../../sim/rules_cvars.ts";
import { svServer } from "../state.ts";

/**
 * Writes new values for v_forward, v_up, and v_right based on angles
 * makevectors(vector)
 * @see WinQuake/pr_cmds.c PF_makevectors
 */
export function pfMakevectors(): void {
  const ang = prGlobalVector(OFS_PARM0);
  const globals = prGlobalStruct();
  const forward = globals.v_forward;
  const right = globals.v_right;
  const up = globals.v_up;
  angleVectors(ang, forward, right, up);
}

let tracelineTrace: Trace | null = null; // pfTraceline's scratch Trace, made on first use

// Reused by the builtins, which QuakeC calls many times a frame. None of these
// builtins runs QuakeC while its scratch is live.
const aimStart = new Float32Array(3);
const aimDir = new Float32Array(3);

const aimEnd = new Float32Array(3);
const aimBestdir = new Float32Array(3);

// pfAim's traces: each is read before the next and no QuakeC runs between
const aimTrace = new Trace();

// read before the builtin returns, with no QuakeC in between
const tossTrace = new Trace();

/** Drops the scratch traces' edicts for a new map (see svClearBuiltinScratch) */
export function svClearTraceScratch(): void {
  if (tracelineTrace !== null) tracelineTrace.ent = null;
  aimTrace.ent = null;
  tossTrace.ent = null;
}

// Deliberate deviation from id, taken from Ironwail/QuakeSpasm: some progs.dat
// pass NaN vectors, which would poison the trace. Zero them in place (G_VECTOR
// is a view on the globals), warning when developer is set.
function prZeroNaNTrace(v1: Float32Array, v2: Float32Array, ent: Edict): void {
  const v1nan = Number.isNaN(v1[0]) || Number.isNaN(v1[1]) ||
    Number.isNaN(v1[2]);
  const v2nan = Number.isNaN(v2[0]) || Number.isNaN(v2[1]) ||
    Number.isNaN(v2[2]);
  if (v1nan || v2nan) {
    conDPrintf(
      "NAN in traceline:\nv1(" + v1[0].toFixed(6) + " " + v1[1].toFixed(6) +
        " " + v1[2].toFixed(6) +
        ") v2(" + v2[0].toFixed(6) + " " + v2[1].toFixed(6) + " " +
        v2[2].toFixed(6) +
        ")\nentity " + prNumForEdict(ent) + "\n",
    );
    if (v1nan) {
      v1[0] = v1[1] = v1[2] = 0;
    }
    if (v2nan) {
      v2[0] = v2[1] = v2[2] = 0;
    }
  }
}

/**
 * Used for use tracing and shot targeting
 *
 * traceline (vector1, vector2, tryents, ignore)
 * @see WinQuake/pr_cmds.c PF_traceline
 */
export function pfTraceline(): void {
  const v1 = prGlobalVector(OFS_PARM0);
  const v2 = prGlobalVector(OFS_PARM1);
  const nomonsters = prGlobalFloat(OFS_PARM2) | 0;
  const ent = prGlobalEdict(OFS_PARM3);

  prZeroNaNTrace(v1, v2, ent);

  // the trace is copied into the globals below, before any other svMoveInto or
  // QuakeC, so one scratch trace_t serves every traceline
  if (tracelineTrace === null) {
    tracelineTrace = new Trace();
  }
  // Not in C: a player's shots find the others where its frame drew them
  // (antilag.ts)
  const trace = svAntilagMoveInto(
    v1,
    vec3Origin,
    vec3Origin,
    v2,
    nomonsters,
    ent,
    tracelineTrace,
  );

  prSetTraceGlobals(trace);
}

/**
 * void(vector v1, vector mins, vector maxs, vector v2, float nomonsters,
 * entity ignore) tracebox = #90. As there, and unlike traceline, it is not
 * lag compensated (antilag.ts).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_tracebox
 */
export function pfTracebox(): void {
  const v1 = prGlobalVector(OFS_PARM0);
  const v2 = prGlobalVector(OFS_PARM3);
  const ent = prGlobalEdict(OFS_PARM5);
  prZeroNaNTrace(v1, v2, ent);
  if (tracelineTrace === null) {
    tracelineTrace = new Trace();
  }
  prSetTraceGlobals(
    svMoveInto(
      svServer().world,
      v1,
      prGlobalVector(OFS_PARM1),
      prGlobalVector(OFS_PARM2),
      v2,
      prGlobalFloat(OFS_PARM4) | 0,
      ent,
      tracelineTrace,
    ),
  );
}

// the trace_ globals of traceline, tracebox and tracetoss
function prSetTraceGlobals(trace: Trace): void {
  const globals = prGlobalStruct();
  globals.trace_allsolid = trace.allsolid ? 1 : 0;
  globals.trace_startsolid = trace.startsolid ? 1 : 0;
  globals.trace_fraction = trace.fraction;
  vectorCopy(trace.endpos, globals.trace_endpos);
  vectorCopy(trace.plane.normal, globals.trace_plane_normal);
  globals.trace_plane_dist = trace.plane.dist;
  if (trace.ent != null) {
    globals.trace_ent = prEdictToProg(trace.ent);
  } else {
    globals.trace_ent = prEdictToProg(
      prEdicts()[0],
    );
  }
  globals.trace_inopen = trace.inopen ? 1 : 0;
  globals.trace_inwater = trace.inwater ? 1 : 0;
}

/**
 * void(entity ent, entity ignore) tracetoss = #64: follows the entity's toss
 * path for up to ten seconds, to the first hit that isn't `ignore`, and
 * leaves the last move in the trace_ globals, with a fraction of 0. As
 * there, the path starts from the velocity before svCheckVelocity.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_TraceToss
 */
export function pfTracetoss(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  if (ent === prEdicts()[0]) {
    conWarning("tracetoss: can not use world entity\n");
  }
  const ignore = prGlobalEdict(OFS_PARM1);

  const own = prExtfields.gravity >= 0 ?
    ent._fieldAccessor.getFloat(prExtfields.gravity) :
    0;
  const gravity = (own !== 0 ? own : 1) * sv_gravity.value * 0.05;
  const origin = new Float32Array(ent.v.origin);
  const velocity = new Float32Array(ent.v.velocity);
  const move = new Float32Array(3);
  const end = new Float32Array(3);
  svCheckVelocity(ent);

  const trace = tossTrace;
  for (let i = 0; i < 200; i++) {
    velocity[2] -= gravity;
    vectorScale(velocity, 0.05, move);
    vectorAdd(origin, move, end);
    svMoveInto(
      svServer().world,
      origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
      trace,
    );
    vectorCopy(trace.endpos, origin);
    if (trace.fraction < 1 && trace.ent !== null && trace.ent !== ignore) break;

    const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
    if (speed > sv_maxvelocity.value) {
      vectorScale(velocity, sv_maxvelocity.value / speed, velocity);
    }
  }

  trace.fraction = 0;
  prSetTraceGlobals(trace);
}

/** @see WinQuake/pr_cmds.c PF_aim */
export function pfAim(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  const teamplayValue = teamplay.value;
  // speed = G_FLOAT( OFS_PARM1 ); // not used in original C

  const start = aimStart;
  const dir = aimDir;
  const end = aimEnd;
  const bestdir = aimBestdir;

  vectorCopy(ent.v.origin, start);
  start[2] += 20;

  // try sending a trace straight
  const globals = prGlobalStruct();
  vectorCopy(globals.v_forward, dir);
  vectorMA(start, 2048, dir, end);
  // Not in C: a player's aim, like its traceline, finds the others where its
  // frame drew them (antilag.ts)
  const tr = svAntilagMoveInto(
    start,
    vec3Origin,
    vec3Origin,
    end,
    MOVE_NORMAL,
    ent,
    aimTrace,
  );
  if (
    tr.ent && tr.ent.v.takedamage === DAMAGE_AIM &&
    (teamplayValue === 0 || ent.v.team <= 0 || ent.v.team !== tr.ent.v.team)
  ) {
    const ret = prGlobalVector(OFS_RETURN);
    vectorCopy(globals.v_forward, ret);
    return;
  }

  // try all possible entities
  vectorCopy(dir, bestdir);
  let bestdist = sv_aim.value;
  let bestent = null;

  for (let i = 1; i < svServer().numEdicts; i++) {
    const check = prEdictNum(i);
    if (check.v.takedamage !== DAMAGE_AIM) {
      continue;
    }
    if (check === ent) {
      continue;
    }
    if (teamplayValue !== 0 && ent.v.team > 0 && ent.v.team === check.v.team) {
      continue; // don't aim at teammate
    }

    const origin = svAntilagOrigin(check, ent);
    for (let j = 0; j < 3; j++) {
      end[j] = origin[j] + 0.5 * (check.v.mins[j] + check.v.maxs[j]);
    }
    vectorSubtract(end, start, dir);
    vectorNormalize(dir);
    const dist = dotProduct(dir, globals.v_forward);
    if (dist < bestdist) {
      continue; // too far to turn
    }
    const tr2 = svAntilagMoveInto(
      start,
      vec3Origin,
      vec3Origin,
      end,
      MOVE_NORMAL,
      ent,
      aimTrace,
    );
    if (tr2.ent === check) {
      // can shoot at this one
      bestdist = dist;
      bestent = check;
    }
  }

  const ret = prGlobalVector(OFS_RETURN);
  if (bestent != null) {
    vectorSubtract(svAntilagOrigin(bestent, ent), ent.v.origin, dir);
    const dist = dotProduct(dir, globals.v_forward);
    vectorScale(globals.v_forward, dist, end);
    end[2] = dir[2];
    vectorNormalize(end);
    vectorCopy(end, ret);
  } else {
    vectorCopy(bestdir, ret);
  }
}

/** @see WinQuake/pr_cmds.c PF_pointcontents */
export function pfPointcontents(): void {
  const v = prGlobalVector(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, svPointContents(svServer().world, v));
}
