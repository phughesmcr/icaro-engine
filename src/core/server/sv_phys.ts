// Ported from: WinQuake/sv_phys.c -- server physics

import { Sys_Error } from "../../platform/sys.ts";
import { Con_DPrintf, Con_Printf } from "../common.ts";
import { cvar_t } from "../cvar.ts";
import { sv_gravity } from "../phys_cvars.ts";
import {
  AngleVectors,
  CrossProduct,
  DotProduct,
  vec3_origin,
  VectorAdd,
  VectorCopy,
  VectorMA,
  VectorScale,
  VectorSubtract,
} from "../mathlib.ts";
import "./progdefs.ts";
import { MAX_EDICTS } from "../engine_defs.ts";
import {
  EDICT_TO_PROG as _EDICT_TO_PROG,
  NEXT_EDICT,
  PR_GetString,
  PROG_TO_EDICT,
} from "../progs.ts";
import { PR_ExecuteProgram } from "../pr_exec.ts";
import { GetEdictFieldValue as _GetEdictFieldValue } from "../pr_edict.ts";
import { sv, svs } from "./server.ts";
import {
  SV_LinkEdict as _SV_LinkEdict,
  SV_Move as _SV_Move,
  SV_PointContents as _SV_PointContents,
  SV_TestEntityPosition,
} from "./world.ts";
import { SV_StartSound } from "./sv_send.ts";
import { host_state, host_timing } from "../host_state.ts";
import { qcvm } from "../progs_state.ts";
import type { edict_t } from "../progs.ts";
import type { trace_t } from "./world.ts";
import type { Vec3Read, Vec3Write } from "../mathlib.ts";

// pushmove objects do not obey gravity, and do not interact with each other or
// trigger fields, but block normal movement and push normal objects when they move.
//
// onground is set for toss objects when they come to a complete rest. it is set
// for steping or walking objects
//
// doors, plats, etc are SOLID_BSP, and MOVETYPE_PUSH
// bonus items are SOLID_TRIGGER touch, and MOVETYPE_TOSS
// corpses are SOLID_NOT and MOVETYPE_TOSS
// crates are SOLID_BBOX and MOVETYPE_TOSS
// walking monsters are SOLID_SLIDEBOX and MOVETYPE_STEP
// flying/floating monsters are SOLID_SLIDEBOX and MOVETYPE_FLY
//
// solid_edge items only clip against bsp models.

// Movetype constants (from progs.h / server.h)
export const MOVETYPE_NONE = 0;
export const MOVETYPE_ANGLENOCLIP = 1;
export const MOVETYPE_ANGLECLIP = 2;
export const MOVETYPE_WALK = 3;
export const MOVETYPE_STEP = 4;
export const MOVETYPE_FLY = 5;
export const MOVETYPE_TOSS = 6;
export const MOVETYPE_PUSH = 7;
export const MOVETYPE_NOCLIP = 8;
export const MOVETYPE_FLYMISSILE = 9;
export const MOVETYPE_BOUNCE = 10;
export const MOVETYPE_BOUNCEMISSILE = 11; // QUAKE2
export const MOVETYPE_FOLLOW = 12; // QUAKE2 - stuck to aiment entity

// Solid type constants
export const SOLID_NOT = 0;
export const SOLID_TRIGGER = 1;
export const SOLID_BBOX = 2;
export const SOLID_SLIDEBOX = 3;
export const SOLID_BSP = 4;

// Entity flags
export const FL_FLY = 1;
export const FL_SWIM = 2;
export const FL_CONVEYOR = 4;
export const FL_CLIENT = 8;
export const FL_INWATER = 16;
export const FL_MONSTER = 32;
export const FL_GODMODE = 64;
export const FL_NOTARGET = 128;
export const FL_ITEM = 256;
export const FL_ONGROUND = 512;
export const FL_PARTIALGROUND = 1024;
export const FL_WATERJUMP = 2048;
export const FL_JUMPRELEASED = 4096;

// Move type for SV_Move
export const MOVE_NORMAL = 0;
export const MOVE_NOMONSTERS = 1;
export const MOVE_MISSILE = 2;

// Contents
export const CONTENTS_EMPTY = -1;
export const CONTENTS_SOLID = -2;
export const CONTENTS_WATER = -3;
export const CONTENTS_SLIME = -4;
export const CONTENTS_LAVA = -5;
export const CONTENTS_SKY = -6;

const STOP_EPSILON = 0.1;
const MAX_CLIP_PLANES = 5;
const STEPSIZE = 18;

// Cached buffers for SV_FlyMove to avoid per-call allocations (Golden Rule #4)
const _flymove_original_velocity = new Float32Array(3);
const _flymove_primal_velocity = new Float32Array(3);
const _flymove_new_velocity = new Float32Array(3);
const _flymove_dir = new Float32Array(3);
const _flymove_end = new Float32Array(3);
const _flymove_planes: Float32Array[] = [];
for (let i = 0; i < MAX_CLIP_PLANES; i++) {
  _flymove_planes[i] = new Float32Array(3);
}

// Cached buffer for SV_PushEntity (Golden Rule #4)
const _pushentity_end = new Float32Array(3);

// Cached buffers for SV_PushMove (Golden Rule #4)
const _pushmove_mins = new Float32Array(3);
const _pushmove_maxs = new Float32Array(3);
const _pushmove_move = new Float32Array(3);
const _pushmove_entorig = new Float32Array(3);
const _pushmove_pushorig = new Float32Array(3);
// moved_from grows on demand (_movedFrom) rather than holding MAX_EDICTS
// (32000) vectors from the start
const _pushmove_moved_edict: (edict_t | null)[] = new Array(MAX_EDICTS);
const _pushmove_moved_from: Float32Array[] = [];

// moved_from[ i ], allocated on first use
function _movedFrom(moved_from: Float32Array[], i: number): Float32Array {
  while (moved_from.length <= i) {
    moved_from.push(new Float32Array(3));
  }
  return moved_from[i];
}

// Cached buffers for SV_CheckStuck (Golden Rule #4)
const _checkstuck_org = new Float32Array(3);

// Cached buffers for SV_CheckWater (Golden Rule #4)
const _checkwater_point = new Float32Array(3);

// Cached buffers for SV_WallFriction (Golden Rule #4)
const _wallfriction_forward = new Float32Array(3);
const _wallfriction_right = new Float32Array(3);
const _wallfriction_up = new Float32Array(3);
const _wallfriction_into = new Float32Array(3);
const _wallfriction_side = new Float32Array(3);

// Cached buffers for SV_TryUnstick (Golden Rule #4)
const _tryunstick_oldorg = new Float32Array(3);
const _tryunstick_dir = new Float32Array(3);
const _tryunstick_steptrace = SV_AllocStepTrace();

// Cached buffers for SV_WalkMove (Golden Rule #4)
const _walkmove_upmove = new Float32Array(3);
const _walkmove_downmove = new Float32Array(3);
const _walkmove_oldorg = new Float32Array(3);
const _walkmove_oldvel = new Float32Array(3);
const _walkmove_nosteporg = new Float32Array(3);
const _walkmove_nostepvel = new Float32Array(3);
// C keeps steptrace on SV_WalkMove's stack and SV_FlyMove copies the trace into
// it by value, so a second SV_FlyMove that never hits a wall leaves the first
// move's trace in place. One persistent trace_t does the same here.
const _walkmove_steptrace = SV_AllocStepTrace();

// Same shape as world.ts trace_t, written out from when this module could
// load before world.ts (an import cycle, now gone).
function SV_AllocStepTrace(): trace_t {
  return {
    allsolid: false,
    startsolid: false,
    inopen: false,
    inwater: false,
    fraction: 1.0,
    endpos: new Float32Array(3),
    plane: { normal: new Float32Array(3), dist: 0 },
    ent: null,
  };
}

// Cached buffer for SV_Physics_Toss (Golden Rule #4)
const _toss_move = new Float32Array(3);

// Cached buffers for SV_PushRotate (Golden Rule #4)
const _pushrotate_amove = new Float32Array(3);
const _pushrotate_a = new Float32Array(3);
const _pushrotate_pushorig = new Float32Array(3);
const _pushrotate_entorig = new Float32Array(3);
const _pushrotate_move = new Float32Array(3);
const _pushrotate_org = new Float32Array(3);
const _pushrotate_org2 = new Float32Array(3);
const _pushrotate_forward = new Float32Array(3);
const _pushrotate_right = new Float32Array(3);
const _pushrotate_up = new Float32Array(3);
const _pushrotate_moved_edict: (edict_t | null)[] = new Array(MAX_EDICTS);
const _pushrotate_moved_from: Float32Array[] = [];

// cvars (proper cvar_t instances, registered in sv_main.ts SV_Init)
export const sv_maxvelocity = new cvar_t("sv_maxvelocity", "2000");
// sv_gravity is defined in ../phys_cvars.ts (the client reads it too)
export { sv_gravity };
export const sv_nostep = new cvar_t("sv_nostep", "0");
export const sv_friction = new cvar_t("sv_friction", "4", false, true);
export const sv_edgefriction = new cvar_t("edgefriction", "2");
export const sv_stopspeed = new cvar_t("sv_stopspeed", "100");
export const sv_maxspeed = new cvar_t("sv_maxspeed", "320", false, true);
export const sv_accelerate = new cvar_t("sv_accelerate", "10");
export const sv_idealpitchscale = new cvar_t("sv_idealpitchscale", "0.8");
// Ironwail: when set, only the world and the clients run physics and sv.time
// stands still, freezing monsters, doors and projectiles. Default 0 (id)
export const sv_freezenonclients = new cvar_t("sv_freezenonclients", "0");

// sv and svs belong to server.ts; re-exported here for the modules that import
// them from this one. host_frametime and sv_player are host_timing's and
// host_state's (host_state.ts).
export { sv, svs } from "./server.ts";

// Re-exported for the modules that import them from this one.
export { NEXT_EDICT, PROG_TO_EDICT } from "../progs.ts";
export { PR_ExecuteProgram } from "../pr_exec.ts";
export { SV_TestEntityPosition } from "./world.ts";
export { SV_StartSound } from "./sv_send.ts";

// Call targets tests stub to run the physics over hand-built edicts and hulls
// (SV_Phys_TestHooks). In C they are plain calls; production binds them once,
// to world.ts and the progs module, here. They are private, so only
// SV_Phys_TestHooks can rebind them; sv_phys.ts, sv_move.ts and sv_user.ts call
// them through the functions below, which keep the C names and arity.
let sv_move_fn: typeof _SV_Move = _SV_Move;
let sv_linkedict_fn: typeof _SV_LinkEdict = _SV_LinkEdict;
let sv_pointcontents_fn: typeof _SV_PointContents = _SV_PointContents;
let edict_to_prog_fn: typeof _EDICT_TO_PROG = _EDICT_TO_PROG;
let getedictfieldvalue_fn: typeof _GetEdictFieldValue = _GetEdictFieldValue;

/** world.c SV_Move, through the test seam */
export function SV_Move(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: edict_t | null,
): trace_t {
  return sv_move_fn(start, mins, maxs, end, type, passedict);
}

/** world.c SV_LinkEdict, through the test seam */
export function SV_LinkEdict(ent: edict_t, touch_triggers: boolean): void {
  return sv_linkedict_fn(ent, touch_triggers);
}

/** world.c SV_PointContents, through the test seam */
export function SV_PointContents(p: Vec3Read): number {
  return sv_pointcontents_fn(p);
}

/** progs.h EDICT_TO_PROG, through the test seam */
export function EDICT_TO_PROG(e: edict_t): number {
  return edict_to_prog_fn(e);
}

/** pr_edict.c GetEdictFieldValue, through the test seam */
export function GetEdictFieldValue(
  ed: edict_t,
  field: string,
): ReturnType<typeof _GetEdictFieldValue> {
  return getedictfieldvalue_fn(ed, field);
}

/** The call targets SV_Phys_TestHooks can replace */
export interface sv_phys_hooks_t {
  SV_Move?: typeof _SV_Move;
  SV_LinkEdict?: typeof _SV_LinkEdict;
  SV_PointContents?: typeof _SV_PointContents;
  EDICT_TO_PROG?: typeof _EDICT_TO_PROG;
  GetEdictFieldValue?: typeof _GetEdictFieldValue;
}

/**
 * Test-only: replaces the named call targets above (the ones tests stub) and
 * returns the ones it replaced, for the test to pass back in its finally.
 * Production code never calls it.
 */
export function SV_Phys_TestHooks(hooks: sv_phys_hooks_t): sv_phys_hooks_t {
  const prev: sv_phys_hooks_t = {};
  if (hooks.SV_Move !== undefined) {
    prev.SV_Move = sv_move_fn;
    sv_move_fn = hooks.SV_Move;
  }
  if (hooks.SV_LinkEdict !== undefined) {
    prev.SV_LinkEdict = sv_linkedict_fn;
    sv_linkedict_fn = hooks.SV_LinkEdict;
  }
  if (hooks.SV_PointContents !== undefined) {
    prev.SV_PointContents = sv_pointcontents_fn;
    sv_pointcontents_fn = hooks.SV_PointContents;
  }
  if (hooks.EDICT_TO_PROG !== undefined) {
    prev.EDICT_TO_PROG = edict_to_prog_fn;
    edict_to_prog_fn = hooks.EDICT_TO_PROG;
  }
  if (hooks.GetEdictFieldValue !== undefined) {
    prev.GetEdictFieldValue = getedictfieldvalue_fn;
    getedictfieldvalue_fn = hooks.GetEdictFieldValue;
  }
  return prev;
}

function IS_NAN(x: number): boolean {
  return isNaN(x);
}

export function SV_CheckAllEnts(): void {
  let check;

  // see if any solid entities are inside the final position
  check = NEXT_EDICT(sv.edicts![0]);
  for (let e = 1; e < sv.num_edicts; e++, check = NEXT_EDICT(check)) {
    if (check.free) {
      continue;
    }
    if (
      check.v.movetype === MOVETYPE_PUSH ||
      check.v.movetype === MOVETYPE_NONE ||
      check.v.movetype === MOVETYPE_FOLLOW ||
      check.v.movetype === MOVETYPE_NOCLIP
    ) {
      continue;
    }

    if (SV_TestEntityPosition(check)) {
      Con_Printf("entity in invalid position\n");
    }
  }
}

export function SV_CheckVelocity(ent: edict_t): void {
  // bound velocity
  for (let i = 0; i < 3; i++) {
    if (IS_NAN(ent.v.velocity[i])) {
      Con_Printf("Got a NaN velocity on %s\n", PR_GetString(ent.v.classname));
      ent.v.velocity[i] = 0;
    }

    if (IS_NAN(ent.v.origin[i])) {
      Con_Printf("Got a NaN origin on %s\n", PR_GetString(ent.v.classname));
      ent.v.origin[i] = 0;
    }

    if (ent.v.velocity[i] > sv_maxvelocity.value) {
      ent.v.velocity[i] = sv_maxvelocity.value;
    } else if (ent.v.velocity[i] < -sv_maxvelocity.value) {
      ent.v.velocity[i] = -sv_maxvelocity.value;
    }
  }
}

/**
 * Runs thinking code if time. There is some play in the exact time the think
 * function will be called, because it is called before any movement is done
 * in a frame. Not used for pushmove objects, because they must be exact.
 * Returns false if the entity removed itself.
 */
export function SV_RunThink(ent: edict_t): boolean {
  let thinktime;

  thinktime = ent.v.nextthink;
  if (thinktime <= 0 || thinktime > sv.time + host_timing.host_frametime) {
    return true;
  }

  if (thinktime < sv.time) {
    thinktime = sv.time; // don't let things stay in the past.
  }
  // it is possible to start that way
  // by a trigger with a local time.

  // QuakeSpasm sv_phys.c SV_RunThink (johnfitz); both are floats there
  ent.oldthinktime = Math.fround(thinktime);
  ent.oldframe = ent.v.frame;

  ent.v.nextthink = 0;
  qcvm.pr_global_struct.time = thinktime;
  qcvm.pr_global_struct.self = EDICT_TO_PROG(ent);
  qcvm.pr_global_struct.other = EDICT_TO_PROG(sv.edicts![0]);
  PR_ExecuteProgram(ent.v.think);
  return !ent.free;
}

/** Two entities have touched, so run their touch functions */
export function SV_Impact(e1: edict_t, e2: edict_t): void {
  const old_self = qcvm.pr_global_struct.self;
  const old_other = qcvm.pr_global_struct.other;

  qcvm.pr_global_struct.time = sv.time;
  if (e1.v.touch && e1.v.solid !== SOLID_NOT) {
    qcvm.pr_global_struct.self = EDICT_TO_PROG(e1);
    qcvm.pr_global_struct.other = EDICT_TO_PROG(e2);
    PR_ExecuteProgram(e1.v.touch);
  }

  if (e2.v.touch && e2.v.solid !== SOLID_NOT) {
    qcvm.pr_global_struct.self = EDICT_TO_PROG(e2);
    qcvm.pr_global_struct.other = EDICT_TO_PROG(e1);
    PR_ExecuteProgram(e2.v.touch);
  }

  qcvm.pr_global_struct.self = old_self;
  qcvm.pr_global_struct.other = old_other;
}

/**
 * Slide off of the impacting object
 * returns the blocked flags (1 = floor, 2 = step / wall)
 */
export function ClipVelocity(
  _in: Vec3Read,
  normal: Vec3Read,
  out: Vec3Write,
  overbounce: number,
): number {
  let blocked = 0;

  if (normal[2] > 0) {
    blocked |= 1; // floor
  }
  if (normal[2] === 0) {
    blocked |= 2; // step
  }

  const backoff = DotProduct(_in, normal) * overbounce;

  for (let i = 0; i < 3; i++) {
    const change = normal[i] * backoff;
    out[i] = _in[i] - change;
    if (out[i] > -STOP_EPSILON && out[i] < STOP_EPSILON) {
      out[i] = 0;
    }
  }

  return blocked;
}

/**
 * The basic solid body movement clip that slides along multiple planes
 * Returns the clipflags if the velocity was modified (hit something solid)
 * 1 = floor
 * 2 = wall / step
 * 4 = dead stop
 * If steptrace is not null, the trace of any vertical wall hit will be stored
 */
export function SV_FlyMove(
  ent: edict_t,
  time: number,
  steptrace: trace_t | null,
): number {
  const numbumps = 4;

  let blocked = 0;
  // Use cached buffers instead of allocating per-call
  const original_velocity = _flymove_original_velocity;
  const primal_velocity = _flymove_primal_velocity;
  const new_velocity = _flymove_new_velocity;
  const dir = _flymove_dir;
  const end = _flymove_end;
  const planes = _flymove_planes;

  VectorCopy(ent.v.velocity, original_velocity);
  VectorCopy(ent.v.velocity, primal_velocity);
  let numplanes = 0;

  let time_left = time;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    if (
      ent.v.velocity[0] === 0 && ent.v.velocity[1] === 0 &&
      ent.v.velocity[2] === 0
    ) {
      break;
    }

    for (let i = 0; i < 3; i++) {
      end[i] = ent.v.origin[i] + time_left * ent.v.velocity[i];
    }

    const trace = SV_Move(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
    );

    if (trace.allsolid) {
      // entity is trapped in another solid
      VectorCopy(vec3_origin, ent.v.velocity);
      return 3;
    }

    if (trace.fraction > 0) {
      // actually covered some distance
      VectorCopy(trace.endpos, ent.v.origin);
      VectorCopy(ent.v.velocity, original_velocity);
      numplanes = 0;
    }

    if (trace.fraction === 1) {
      break; // moved the entire distance
    }

    if (trace.ent == null) {
      Sys_Error("SV_FlyMove: !trace.ent");
    }

    if (trace.plane.normal[2] > 0.7) {
      blocked |= 1; // floor
      if (trace.ent.v.solid === SOLID_BSP) {
        ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
        ent.v.groundentity = EDICT_TO_PROG(trace.ent);
      }
    }

    if (trace.plane.normal[2] === 0) {
      blocked |= 2; // step
      if (steptrace) {
        // save for player extrafriction (C: *steptrace = trace, a struct copy)
        steptrace.allsolid = trace.allsolid;
        steptrace.startsolid = trace.startsolid;
        steptrace.inopen = trace.inopen;
        steptrace.inwater = trace.inwater;
        steptrace.fraction = trace.fraction;
        VectorCopy(trace.endpos, steptrace.endpos);
        VectorCopy(trace.plane.normal, steptrace.plane.normal);
        steptrace.plane.dist = trace.plane.dist;
        steptrace.ent = trace.ent;
      }
    }

    // run the impact function
    SV_Impact(ent, trace.ent);
    if (ent.free) {
      break; // removed by the impact function
    }

    time_left -= time_left * trace.fraction;

    // cliped to another plane
    if (numplanes >= MAX_CLIP_PLANES) {
      // this shouldn't really happen
      VectorCopy(vec3_origin, ent.v.velocity);
      return 3;
    }

    VectorCopy(trace.plane.normal, planes[numplanes]);
    numplanes++;

    // modify original_velocity so it parallels all of the clip planes
    let i, j;
    for (i = 0; i < numplanes; i++) {
      ClipVelocity(original_velocity, planes[i], new_velocity, 1);
      for (j = 0; j < numplanes; j++) {
        if (j !== i) {
          if (DotProduct(new_velocity, planes[j]) < 0) {
            break; // not ok
          }
        }
      }

      if (j === numplanes) {
        break;
      }
    }

    if (i !== numplanes) {
      // go along this plane
      VectorCopy(new_velocity, ent.v.velocity);
    } else {
      // go along the crease
      if (numplanes !== 2) {
        VectorCopy(vec3_origin, ent.v.velocity);
        return 7;
      }

      CrossProduct(planes[0], planes[1], dir);
      const d = DotProduct(dir, ent.v.velocity);
      VectorScale(dir, d, ent.v.velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny occilations in sloping corners
    if (DotProduct(ent.v.velocity, primal_velocity) <= 0) {
      VectorCopy(vec3_origin, ent.v.velocity);
      return blocked;
    }
  }

  return blocked;
}

export function SV_AddGravity(ent: edict_t): void {
  let ent_gravity;

  const val = GetEdictFieldValue != null ?
    GetEdictFieldValue(ent, "gravity") :
    null;
  if (val != null) {
    const gravity = val.accessor.getFloat(val.ofs);
    ent_gravity = gravity !== 0 ? gravity : 1.0;
  } else {
    ent_gravity = 1.0;
  }

  ent.v.velocity[2] -= ent_gravity * sv_gravity.value *
    host_timing.host_frametime;
}

// PUSHMOVE

/** Does not change the entities velocity at all */
export function SV_PushEntity(ent: edict_t, push: Vec3Read): trace_t {
  // Use cached buffer instead of allocating per-call
  const end = _pushentity_end;

  VectorAdd(ent.v.origin, push, end);

  let trace;
  if (ent.v.movetype === MOVETYPE_FLYMISSILE) {
    trace = SV_Move(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_MISSILE,
      ent,
    );
  } else if (ent.v.solid === SOLID_TRIGGER || ent.v.solid === SOLID_NOT) {
    // only clip against bmodels
    trace = SV_Move(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NOMONSTERS,
      ent,
    );
  } else {
    trace = SV_Move(
      ent.v.origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
    );
  }

  VectorCopy(trace.endpos, ent.v.origin);
  SV_LinkEdict(ent, true);

  if (trace.ent) {
    SV_Impact(ent, trace.ent);
  }

  return trace;
}

/**
 * Handles rotating brush entities (doors, platforms with avelocity)
 * QUAKE2 feature
 */
export function SV_PushRotate(pusher: edict_t, movetime: number): void {
  // Use cached buffers instead of allocating per-call
  const amove = _pushrotate_amove;
  const a = _pushrotate_a;
  const pushorig = _pushrotate_pushorig;
  const entorig = _pushrotate_entorig;
  const move = _pushrotate_move;
  const org = _pushrotate_org;
  const org2 = _pushrotate_org2;
  const forward = _pushrotate_forward;
  const right = _pushrotate_right;
  const up = _pushrotate_up;
  const moved_edict = _pushrotate_moved_edict;
  const moved_from = _pushrotate_moved_from;
  // Clear moved_edict array for reuse (only the slots an edict can fill)
  for (let i = 0; i < sv.num_edicts; i++) {
    moved_edict[i] = null;
  }

  // If no angular velocity, just advance time
  if (
    pusher.v.avelocity[0] === 0 && pusher.v.avelocity[1] === 0 &&
    pusher.v.avelocity[2] === 0
  ) {
    pusher.v.ltime += movetime;
    return;
  }

  // Calculate angular movement
  for (let i = 0; i < 3; i++) {
    amove[i] = pusher.v.avelocity[i] * movetime;
  }

  // Build rotation matrix (negate for proper coordinate transform)
  VectorSubtract(vec3_origin, amove, a);
  AngleVectors(a, forward, right, up);

  VectorCopy(pusher.v.angles, pushorig);

  // Move the pusher to its final position
  VectorAdd(pusher.v.angles, amove, pusher.v.angles);
  pusher.v.ltime += movetime;
  SV_LinkEdict(pusher, false);

  // See if any solid entities are inside the final position
  let num_moved = 0;
  let check = NEXT_EDICT(sv.edicts![0]);
  for (let e = 1; e < sv.num_edicts; e++, check = NEXT_EDICT(check)) {
    if (check.free) {
      continue;
    }
    if (
      check.v.movetype === MOVETYPE_PUSH ||
      check.v.movetype === MOVETYPE_NONE ||
      check.v.movetype === MOVETYPE_FOLLOW ||
      check.v.movetype === MOVETYPE_NOCLIP
    ) {
      continue;
    }

    // If the entity is standing on the pusher, it will definitely be moved
    if (
      !(((check.v.flags | 0) & FL_ONGROUND) &&
        PROG_TO_EDICT(check.v.groundentity) === pusher)
    ) {
      if (
        check.v.absmin[0] >= pusher.v.absmax[0] ||
        check.v.absmin[1] >= pusher.v.absmax[1] ||
        check.v.absmin[2] >= pusher.v.absmax[2] ||
        check.v.absmax[0] <= pusher.v.absmin[0] ||
        check.v.absmax[1] <= pusher.v.absmin[1] ||
        check.v.absmax[2] <= pusher.v.absmin[2]
      ) {
        continue;
      }

      // See if the ent's bbox is inside the pusher's final position
      if (!SV_TestEntityPosition(check)) {
        continue;
      }
    }

    // Remove the onground flag for non-players
    if (check.v.movetype !== MOVETYPE_WALK) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    VectorCopy(check.v.origin, entorig);
    VectorCopy(check.v.origin, _movedFrom(moved_from, num_moved));
    moved_edict[num_moved] = check;
    num_moved++;

    // Calculate destination position by rotating around pusher origin
    VectorSubtract(check.v.origin, pusher.v.origin, org);
    org2[0] = DotProduct(org, forward);
    org2[1] = -DotProduct(org, right);
    org2[2] = DotProduct(org, up);
    VectorSubtract(org2, org, move);

    // Try moving the contacted entity. C forces the pusher back to
    // SOLID_BSP afterwards; restore its own solid instead, as in
    // SV_PushMove (Ironwail has no SV_PushRotate; same fix here).
    const solid_backup = pusher.v.solid;
    if (
      solid_backup === SOLID_BSP ||
      solid_backup === SOLID_BBOX ||
      solid_backup === SOLID_SLIDEBOX
    ) {
      pusher.v.solid = SOLID_NOT;
      SV_PushEntity(check, move);
      pusher.v.solid = solid_backup;
    }

    // If it is still inside the pusher, block
    const block = SV_TestEntityPosition(check);
    if (block) {
      // Fail the move
      if (check.v.mins[0] === check.v.maxs[0]) {
        continue;
      }
      if (check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER) {
        // Corpse
        check.v.mins[0] = check.v.mins[1] = 0;
        VectorCopy(check.v.mins, check.v.maxs);
        continue;
      }

      VectorCopy(entorig, check.v.origin);
      SV_LinkEdict(check, true);

      VectorCopy(pushorig, pusher.v.angles);
      SV_LinkEdict(pusher, false);
      pusher.v.ltime -= movetime;

      // If the pusher has a "blocked" function, call it
      if (pusher.v.blocked) {
        qcvm.pr_global_struct.self = EDICT_TO_PROG(pusher);
        qcvm.pr_global_struct.other = EDICT_TO_PROG(check);
        PR_ExecuteProgram(pusher.v.blocked);
      }

      // Move back any entities we already moved
      for (let i = 0; i < num_moved; i++) {
        VectorCopy(moved_from[i], moved_edict[i]!.v.origin);
        VectorSubtract(
          moved_edict[i]!.v.angles,
          amove,
          moved_edict[i]!.v.angles,
        );
        SV_LinkEdict(moved_edict[i]!, false);
      }
      return;
    } else {
      // Entity was successfully moved, add angular movement
      VectorAdd(check.v.angles, amove, check.v.angles);
    }
  }
}

export function SV_PushMove(pusher: edict_t, movetime: number): void {
  // Use cached buffers to avoid per-call allocations (Golden Rule #4)
  const mins = _pushmove_mins;
  const maxs = _pushmove_maxs;
  const move = _pushmove_move;
  const entorig = _pushmove_entorig;
  const pushorig = _pushmove_pushorig;
  const moved_edict = _pushmove_moved_edict;
  const moved_from = _pushmove_moved_from;

  if (
    pusher.v.velocity[0] === 0 && pusher.v.velocity[1] === 0 &&
    pusher.v.velocity[2] === 0
  ) {
    pusher.v.ltime += movetime;
    return;
  }

  for (let i = 0; i < 3; i++) {
    move[i] = pusher.v.velocity[i] * movetime;
    mins[i] = pusher.v.absmin[i] + move[i];
    maxs[i] = pusher.v.absmax[i] + move[i];
  }

  VectorCopy(pusher.v.origin, pushorig);

  // move the pusher to it's final position
  VectorAdd(pusher.v.origin, move, pusher.v.origin);
  pusher.v.ltime += movetime;
  SV_LinkEdict(pusher, false);

  // see if any solid entities are inside the final position
  let num_moved = 0;
  let check = NEXT_EDICT(sv.edicts![0]);
  for (let e = 1; e < sv.num_edicts; e++, check = NEXT_EDICT(check)) {
    if (check.free) {
      continue;
    }
    if (
      check.v.movetype === MOVETYPE_PUSH ||
      check.v.movetype === MOVETYPE_NONE ||
      check.v.movetype === MOVETYPE_FOLLOW ||
      check.v.movetype === MOVETYPE_NOCLIP
    ) {
      continue;
    }

    // if the entity is standing on the pusher, it will definately be moved
    if (
      !(((check.v.flags | 0) & FL_ONGROUND) &&
        PROG_TO_EDICT(check.v.groundentity) === pusher)
    ) {
      if (
        check.v.absmin[0] >= maxs[0] ||
        check.v.absmin[1] >= maxs[1] ||
        check.v.absmin[2] >= maxs[2] ||
        check.v.absmax[0] <= mins[0] ||
        check.v.absmax[1] <= mins[1] ||
        check.v.absmax[2] <= mins[2]
      ) {
        continue;
      }

      // see if the ent's bbox is inside the pusher's final position
      if (!SV_TestEntityPosition(check)) {
        continue;
      }
    }

    // remove the onground flag for non-players
    if (check.v.movetype !== MOVETYPE_WALK) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    VectorCopy(check.v.origin, entorig);
    VectorCopy(check.v.origin, _movedFrom(moved_from, num_moved));
    moved_edict[num_moved] = check;
    num_moved++;

    // try moving the contacted entity
    // C forces the pusher back to SOLID_BSP afterwards, so a non-solid
    // pusher turns solid. Like Ironwail (quake-info-pool qfix
    // movetype_push), restore its own solid, and only a solid pusher
    // pushes.
    const solid_backup = pusher.v.solid;
    if (
      solid_backup === SOLID_BSP ||
      solid_backup === SOLID_BBOX ||
      solid_backup === SOLID_SLIDEBOX
    ) {
      pusher.v.solid = SOLID_NOT;
      SV_PushEntity(check, move);
      pusher.v.solid = solid_backup;
    }

    // if it is still inside the pusher, block
    const block = SV_TestEntityPosition(check);
    if (block) {
      // fail the move
      if (check.v.mins[0] === check.v.maxs[0]) {
        continue;
      }
      if (check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER) {
        // corpse
        check.v.mins[0] = check.v.mins[1] = 0;
        VectorCopy(check.v.mins, check.v.maxs);
        continue;
      }

      VectorCopy(entorig, check.v.origin);
      SV_LinkEdict(check, true);

      VectorCopy(pushorig, pusher.v.origin);
      SV_LinkEdict(pusher, false);
      pusher.v.ltime -= movetime;

      // if the pusher has a "blocked" function, call it
      // otherwise, just stay in place until the obstacle is gone
      if (pusher.v.blocked) {
        qcvm.pr_global_struct.self = EDICT_TO_PROG(pusher);
        qcvm.pr_global_struct.other = EDICT_TO_PROG(check);
        PR_ExecuteProgram(pusher.v.blocked);
      }

      // move back any entities we already moved
      for (let i = 0; i < num_moved; i++) {
        VectorCopy(moved_from[i], moved_edict[i]!.v.origin);
        SV_LinkEdict(moved_edict[i]!, false);
      }

      return;
    }
  }
}

export function SV_Physics_Pusher(ent: edict_t): void {
  const oldltime = ent.v.ltime;

  const thinktime = ent.v.nextthink;
  let movetime: number;
  if (thinktime < ent.v.ltime + host_timing.host_frametime) {
    movetime = thinktime - ent.v.ltime;
    if (movetime < 0) {
      movetime = 0;
    }
  } else {
    movetime = host_timing.host_frametime;
  }

  if (movetime) {
    // Check for angular velocity (rotating doors/platforms)
    if (
      ent.v.avelocity[0] !== 0 || ent.v.avelocity[1] !== 0 ||
      ent.v.avelocity[2] !== 0
    ) {
      SV_PushRotate(ent, movetime);
    } else {
      SV_PushMove(ent, movetime); // advances ent.v.ltime if not blocked
    }
  }

  if (thinktime > oldltime && thinktime <= ent.v.ltime) {
    ent.v.nextthink = 0;
    qcvm.pr_global_struct.time = sv.time;
    qcvm.pr_global_struct.self = EDICT_TO_PROG(ent);
    qcvm.pr_global_struct.other = EDICT_TO_PROG(sv.edicts![0]);
    PR_ExecuteProgram(ent.v.think);
    if (ent.free) {
      return;
    }
  }
}

// CLIENT MOVEMENT

/**
 * This is a big hack to try and fix the rare case of getting stuck in the world
 * clipping hull.
 */
export function SV_CheckStuck(ent: edict_t): void {
  const org = _checkstuck_org;

  if (!SV_TestEntityPosition(ent)) {
    VectorCopy(ent.v.origin, ent.v.oldorigin);
    return;
  }

  VectorCopy(ent.v.origin, org);
  VectorCopy(ent.v.oldorigin, ent.v.origin);
  if (!SV_TestEntityPosition(ent)) {
    Con_DPrintf("Unstuck.\n");
    SV_LinkEdict(ent, true);
    return;
  }

  for (let z = 0; z < 18; z++) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        ent.v.origin[0] = org[0] + i;
        ent.v.origin[1] = org[1] + j;
        ent.v.origin[2] = org[2] + z;
        if (!SV_TestEntityPosition(ent)) {
          Con_DPrintf("Unstuck.\n");
          SV_LinkEdict(ent, true);
          return;
        }
      }
    }
  }

  VectorCopy(org, ent.v.origin);
  Con_DPrintf("player is stuck.\n");
}

export function SV_CheckWater(ent: edict_t): boolean {
  const point = _checkwater_point;

  point[0] = ent.v.origin[0];
  point[1] = ent.v.origin[1];
  point[2] = ent.v.origin[2] + ent.v.mins[2] + 1;

  ent.v.waterlevel = 0;
  ent.v.watertype = CONTENTS_EMPTY;
  let cont = SV_PointContents(point);
  if (cont <= CONTENTS_WATER) {
    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
    point[2] = ent.v.origin[2] + (ent.v.mins[2] + ent.v.maxs[2]) * 0.5;
    cont = SV_PointContents(point);
    if (cont <= CONTENTS_WATER) {
      ent.v.waterlevel = 2;
      point[2] = ent.v.origin[2] + ent.v.view_ofs[2];
      cont = SV_PointContents(point);
      if (cont <= CONTENTS_WATER) {
        ent.v.waterlevel = 3;
      }
    }
  }

  return ent.v.waterlevel > 1;
}

function SV_WallFriction(ent: edict_t, trace: trace_t): void {
  const forward = _wallfriction_forward;
  const right = _wallfriction_right;
  const up = _wallfriction_up;
  const into = _wallfriction_into;
  const side = _wallfriction_side;

  AngleVectors(ent.v.v_angle, forward, right, up);
  let d = DotProduct(trace.plane.normal, forward);

  d += 0.5;
  if (d >= 0) {
    return;
  }

  // cut the tangential velocity
  const i = DotProduct(trace.plane.normal, ent.v.velocity);
  VectorScale(trace.plane.normal, i, into);
  VectorSubtract(ent.v.velocity, into, side);

  ent.v.velocity[0] = side[0] * (1 + d);
  ent.v.velocity[1] = side[1] * (1 + d);
}

/**
 * Player has come to a dead stop, possibly due to the problem with limited
 * float precision at some angle joins in the BSP hull.
 *
 * Try fixing by pushing one pixel in each direction.
 *
 * This is a hack, but in the interest of good gameplay...
 */
export function SV_TryUnstick(ent: edict_t, oldvel: Vec3Read): number {
  const oldorg = _tryunstick_oldorg;
  const dir = _tryunstick_dir;
  const steptrace = _tryunstick_steptrace;

  VectorCopy(ent.v.origin, oldorg);
  VectorCopy(vec3_origin, dir);

  for (let i = 0; i < 8; i++) {
    // try pushing a little in an axial direction
    switch (i) {
      case 0:
        dir[0] = 2;
        dir[1] = 0;
        break;
      case 1:
        dir[0] = 0;
        dir[1] = 2;
        break;
      case 2:
        dir[0] = -2;
        dir[1] = 0;
        break;
      case 3:
        dir[0] = 0;
        dir[1] = -2;
        break;
      case 4:
        dir[0] = 2;
        dir[1] = 2;
        break;
      case 5:
        dir[0] = -2;
        dir[1] = 2;
        break;
      case 6:
        dir[0] = 2;
        dir[1] = -2;
        break;
      case 7:
        dir[0] = -2;
        dir[1] = -2;
        break;
    }

    SV_PushEntity(ent, dir);

    // retry the original move
    ent.v.velocity[0] = oldvel[0];
    ent.v.velocity[1] = oldvel[1];
    ent.v.velocity[2] = 0;
    const clip = SV_FlyMove(ent, 0.1, steptrace);

    if (
      Math.abs(oldorg[1] - ent.v.origin[1]) > 4 ||
      Math.abs(oldorg[0] - ent.v.origin[0]) > 4
    ) {
      return clip;
    }

    // go back to the original pos and try again
    VectorCopy(oldorg, ent.v.origin);
  }

  VectorCopy(vec3_origin, ent.v.velocity);
  return 7; // still not moving
}

/** Only used by players */
export function SV_WalkMove(ent: edict_t): void {
  const upmove = _walkmove_upmove;
  const downmove = _walkmove_downmove;
  const oldorg = _walkmove_oldorg;
  const oldvel = _walkmove_oldvel;
  const nosteporg = _walkmove_nosteporg;
  const nostepvel = _walkmove_nostepvel;
  const steptrace = _walkmove_steptrace;

  // C leaves the stack struct uninitialised; a zero normal is the defined
  // stand-in and makes SV_WallFriction a no-op if no wall was ever hit.
  steptrace.plane.normal[0] = 0;
  steptrace.plane.normal[1] = 0;
  steptrace.plane.normal[2] = 0;

  // do a regular slide move unless it looks like you ran into a step
  const oldonground = (ent.v.flags | 0) & FL_ONGROUND;
  ent.v.flags = (ent.v.flags | 0) & ~FL_ONGROUND;

  VectorCopy(ent.v.origin, oldorg);
  VectorCopy(ent.v.velocity, oldvel);

  let clip = SV_FlyMove(ent, host_timing.host_frametime, steptrace);

  if (!(clip & 2)) {
    return; // move didn't block on a step
  }

  if (!oldonground && ent.v.waterlevel === 0) {
    return; // don't stair up while jumping
  }

  if (ent.v.movetype !== MOVETYPE_WALK) {
    return; // gibbed by a trigger
  }

  if (sv_nostep.value) {
    return;
  }

  if ((host_state.sv_player!.v.flags | 0) & FL_WATERJUMP) {
    return;
  }

  VectorCopy(ent.v.origin, nosteporg);
  VectorCopy(ent.v.velocity, nostepvel);

  // try moving up and forward to go up a step
  VectorCopy(oldorg, ent.v.origin); // back to start pos

  VectorCopy(vec3_origin, upmove);
  VectorCopy(vec3_origin, downmove);
  upmove[2] = STEPSIZE;
  downmove[2] = -STEPSIZE + oldvel[2] * host_timing.host_frametime;

  // move up
  SV_PushEntity(ent, upmove); // FIXME: don't link?

  // move forward
  ent.v.velocity[0] = oldvel[0];
  ent.v.velocity[1] = oldvel[1];
  ent.v.velocity[2] = 0;
  clip = SV_FlyMove(ent, host_timing.host_frametime, steptrace);

  // check for stuckness, possibly due to the limited precision of floats
  // in the clipping hulls
  if (clip) {
    if (
      Math.abs(oldorg[1] - ent.v.origin[1]) < 0.03125 &&
      Math.abs(oldorg[0] - ent.v.origin[0]) < 0.03125
    ) {
      // stepping up didn't make any progress
      clip = SV_TryUnstick(ent, oldvel);
    }
  }

  // extra friction based on view angle
  if (clip & 2) {
    SV_WallFriction(ent, steptrace);
  }

  // move down
  const downtrace = SV_PushEntity(ent, downmove); // FIXME: don't link?

  if (downtrace.plane.normal[2] > 0.7) {
    if (ent.v.solid === SOLID_BSP) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = EDICT_TO_PROG(downtrace.ent!);
    }
  } else {
    // if the push down didn't end up on good ground, use the move without
    // the step up. This happens near wall / slope combinations, and can
    // cause the player to hop up higher on a slope too steep to climb
    VectorCopy(nosteporg, ent.v.origin);
    VectorCopy(nostepvel, ent.v.velocity);
  }
}

/** Player character actions */
export function SV_Physics_Client(ent: edict_t, num: number): void {
  if (!svs.clients![num - 1].active) {
    return; // unconnected slot
  }

  // call standard client pre-think
  qcvm.pr_global_struct.time = sv.time;
  qcvm.pr_global_struct.self = EDICT_TO_PROG(ent);
  PR_ExecuteProgram(qcvm.pr_global_struct.PlayerPreThink);

  // do a move
  SV_CheckVelocity(ent);

  // decide which move function to call
  switch (ent.v.movetype | 0) {
    case MOVETYPE_NONE:
      if (!SV_RunThink(ent)) {
        return;
      }
      break;

    case MOVETYPE_WALK:
      if (!SV_RunThink(ent)) {
        return;
      }
      if (!SV_CheckWater(ent) && !((ent.v.flags | 0) & FL_WATERJUMP)) {
        SV_AddGravity(ent);
      }
      SV_CheckStuck(ent);
      SV_WalkMove(ent);
      break;

    case MOVETYPE_TOSS:
    case MOVETYPE_BOUNCE:
      SV_Physics_Toss(ent);
      break;

    case MOVETYPE_FLY:
      if (!SV_RunThink(ent)) {
        return;
      }
      SV_FlyMove(ent, host_timing.host_frametime, null);
      break;

    case MOVETYPE_NOCLIP:
      if (!SV_RunThink(ent)) {
        return;
      }
      VectorMA(
        ent.v.origin,
        host_timing.host_frametime,
        ent.v.velocity,
        ent.v.origin,
      );
      break;

    default:
      Sys_Error("SV_Physics_client: bad movetype " + (ent.v.movetype | 0));
  }

  // call standard player post-think
  SV_LinkEdict(ent, true);

  const wasunderwater = ent.v.waterlevel >= 3;

  qcvm.pr_global_struct.time = sv.time;
  qcvm.pr_global_struct.self = EDICT_TO_PROG(ent);
  PR_ExecuteProgram(qcvm.pr_global_struct.PlayerPostThink);

  // Ironwail: a mod that raises waterlevel to 3 in PlayerPostThink (a liquid
  // made of a brush entity) gets the client's underwater warp and sound
  const forceunderwater = !wasunderwater && ent.v.waterlevel >= 3;
  if (forceunderwater !== ent.forcewater) {
    ent.forcewater = forceunderwater;
    ent.sendforcewater = true;
  }
}

/** Non moving objects can only think */
export function SV_Physics_None(ent: edict_t): void {
  // regular thinking
  SV_RunThink(ent);
}

/** Entities that are "stuck" to another entity (QUAKE2 feature) */
export function SV_Physics_Follow(ent: edict_t): void {
  // regular thinking
  SV_RunThink(ent);

  // Follow the aiment: origin = aiment.origin + v_angle (v_angle used as offset)
  const aiment = PROG_TO_EDICT(ent.v.aiment);
  if (aiment != null) {
    VectorAdd(aiment.v.origin, ent.v.v_angle, ent.v.origin);
  }

  SV_LinkEdict(ent, true);
}

/** A moving object that doesn't obey physics */
export function SV_Physics_Noclip(ent: edict_t): void {
  // regular thinking
  if (!SV_RunThink(ent)) {
    return;
  }

  VectorMA(
    ent.v.angles,
    host_timing.host_frametime,
    ent.v.avelocity,
    ent.v.angles,
  );
  VectorMA(
    ent.v.origin,
    host_timing.host_frametime,
    ent.v.velocity,
    ent.v.origin,
  );

  SV_LinkEdict(ent, false);
}

// TOSS / BOUNCE

export function SV_CheckWaterTransition(ent: edict_t): void {
  const cont = SV_PointContents(ent.v.origin);

  if (ent.v.watertype === 0) {
    // just spawned here (watertype not yet initialized)
    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
    return;
  }

  if (cont <= CONTENTS_WATER) {
    if (ent.v.watertype === CONTENTS_EMPTY) {
      // just crossed into water
      SV_StartSound(ent, 0, "misc/h2ohit1.wav", 255, 1);
    }

    ent.v.watertype = cont;
    ent.v.waterlevel = 1;
  } else {
    if (ent.v.watertype !== CONTENTS_EMPTY) {
      // just crossed into water
      SV_StartSound(ent, 0, "misc/h2ohit1.wav", 255, 1);
    }

    ent.v.watertype = CONTENTS_EMPTY;
    ent.v.waterlevel = cont;
  }
}

/** Toss, bounce, and fly movement. When onground, do nothing. */
export function SV_Physics_Toss(ent: edict_t): void {
  const move = _toss_move;

  // regular thinking
  if (!SV_RunThink(ent)) {
    return;
  }

  // if onground, return without moving
  if (((ent.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  SV_CheckVelocity(ent);

  // add gravity
  if (
    ent.v.movetype !== MOVETYPE_FLY &&
    ent.v.movetype !== MOVETYPE_FLYMISSILE
  ) {
    SV_AddGravity(ent);
  }

  // move angles
  VectorMA(
    ent.v.angles,
    host_timing.host_frametime,
    ent.v.avelocity,
    ent.v.angles,
  );

  // move origin
  VectorScale(ent.v.velocity, host_timing.host_frametime, move);
  const trace = SV_PushEntity(ent, move);
  if (trace.fraction === 1) {
    return;
  }
  if (ent.free) {
    return;
  }

  let backoff;
  if (ent.v.movetype === MOVETYPE_BOUNCE) {
    backoff = 1.5;
  } else {
    backoff = 1;
  }

  ClipVelocity(ent.v.velocity, trace.plane.normal, ent.v.velocity, backoff);

  // stop if on ground
  if (trace.plane.normal[2] > 0.7) {
    if (ent.v.velocity[2] < 60 || ent.v.movetype !== MOVETYPE_BOUNCE) {
      ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
      ent.v.groundentity = EDICT_TO_PROG(trace.ent!);
      VectorCopy(vec3_origin, ent.v.velocity);
      VectorCopy(vec3_origin, ent.v.avelocity);
    }
  }

  // check for in water
  SV_CheckWaterTransition(ent);
}

// STEPPING MOVEMENT

/**
 * QuakeSpasm sv_phys.c SV_Physics (johnfitz, also Ironwail): marks an entity
 * whose time to nextthink the client should be told for lerp timing, because
 * the interval isn't the 0.1 s the client assumes. The interval is measured
 * in 1/255 s; 25 and 26 are close enough to 0.1 not to send. sv_main.ts sends
 * it (ICARO_EXT_LERPFINISH).
 */
function SV_SetSendInterval(ent: edict_t): void {
  ent.sendinterval = false;
  if (
    !ent.free && ent.v.nextthink > sv.time &&
    (ent.v.movetype === MOVETYPE_STEP || ent.v.movetype === MOVETYPE_WALK ||
      ent.v.frame !== ent.oldframe)
  ) {
    // C: float subtraction and product, then Q_rint
    const x = Math.fround(
      Math.fround(ent.v.nextthink - ent.oldthinktime) * 255,
    );
    const q = (x > 0 ? x + 0.5 : x - 0.5) | 0;
    if (q >= 0 && q < 256 && q !== 25 && q !== 26) {
      ent.sendinterval = true;
    }
  }
}

/**
 * Monsters freefall when they don't have a ground entity, otherwise
 * all movement is done with discrete steps.
 *
 * This is also used for objects that have become still on the ground, but
 * will fall if the floor is pulled out from under them.
 */
export function SV_Physics_Step(ent: edict_t): void {
  let hitsound;

  // freefall if not onground
  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    if (ent.v.velocity[2] < sv_gravity.value * -0.1) {
      hitsound = true;
    } else {
      hitsound = false;
    }

    SV_AddGravity(ent);
    SV_CheckVelocity(ent);
    SV_FlyMove(ent, host_timing.host_frametime, null);
    SV_LinkEdict(ent, true);

    if ((ent.v.flags | 0) & FL_ONGROUND) {
      // just hit ground
      if (hitsound) {
        SV_StartSound(ent, 0, "demon/dland2.wav", 255, 1);
      }
    }
  }

  // regular thinking
  SV_RunThink(ent);

  SV_CheckWaterTransition(ent);
}

export function SV_Physics(): void {
  // let the progs know that a new frame has started
  qcvm.pr_global_struct.self = EDICT_TO_PROG(sv.edicts![0]);
  qcvm.pr_global_struct.other = EDICT_TO_PROG(sv.edicts![0]);
  qcvm.pr_global_struct.time = sv.time;
  PR_ExecuteProgram(qcvm.pr_global_struct.StartFrame);

  // treat each object in turn
  //
  // Ironwail: sv_freezenonclients runs physics on the world and clients only
  const entity_cap = sv_freezenonclients.value !== 0 ?
    svs.maxclients + 1 :
    sv.num_edicts;

  let ent = sv.edicts![0];
  for (let i = 0; i < entity_cap; i++, ent = NEXT_EDICT(ent)) {
    if (ent.free) {
      continue;
    }

    if (qcvm.pr_global_struct.force_retouch) {
      SV_LinkEdict(ent, true); // force retouch even for stationary
    }

    if (i > 0 && i <= svs.maxclients) {
      SV_Physics_Client(ent, i);
    } else if (ent.v.movetype === MOVETYPE_PUSH) {
      SV_Physics_Pusher(ent);
    } else if (ent.v.movetype === MOVETYPE_NONE) {
      SV_Physics_None(ent);
    } else if (ent.v.movetype === MOVETYPE_FOLLOW) {
      SV_Physics_Follow(ent);
    } else if (ent.v.movetype === MOVETYPE_NOCLIP) {
      SV_Physics_Noclip(ent);
    } else if (ent.v.movetype === MOVETYPE_STEP) {
      SV_Physics_Step(ent);
    } else if (
      ent.v.movetype === MOVETYPE_TOSS ||
      ent.v.movetype === MOVETYPE_BOUNCE ||
      ent.v.movetype === MOVETYPE_BOUNCEMISSILE ||
      ent.v.movetype === MOVETYPE_FLY ||
      ent.v.movetype === MOVETYPE_FLYMISSILE
    ) {
      SV_Physics_Toss(ent);
    } else {
      Sys_Error("SV_Physics: bad movetype " + (ent.v.movetype | 0));
    }

    SV_SetSendInterval(ent);
  }

  if (qcvm.pr_global_struct.force_retouch) {
    qcvm.pr_global_struct.force_retouch--;
  }

  if (sv_freezenonclients.value === 0) {
    sv.time += host_timing.host_frametime;
  }
}
