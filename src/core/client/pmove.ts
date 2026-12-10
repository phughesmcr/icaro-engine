// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c
// Shared player movement physics for client-side prediction
// This code runs identically on both client and server

import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";

import {
  angleVectors,
  crossProduct,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorLength,
  vectorMA,
  vectorNormalize,
  vectorScale,
  vectorSubtract,
} from "../common/mathlib.ts";
import type { Vec3Read, Vec3Write } from "../common/mathlib.ts";
import type { model_t } from "../model/mod_types.ts";
import {
  CONTENTS_CURRENT_0,
  CONTENTS_CURRENT_DOWN,
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SKY,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../model/bspfile.ts";
import { brushBlocks } from "../common/engine_defs.ts";

// Movement constants
const STEPSIZE = 18;
const BUTTON_JUMP = 2;
const STOP_EPSILON = 0.1;
const MAX_CLIP_PLANES = 5;
const DIST_EPSILON = 0.03125; // 1/32 epsilon for floating point

// Player bounds
export const player_mins = new Float32Array([-16, -16, -24]);
export const player_maxs = new Float32Array([16, 16, 32]);

// Cached buffers to avoid per-call allocations (Golden Rule #4)
const _nq_ladder_ahead = new Float32Array(3);
const _pm_flymove_original_velocity = new Float32Array(3);
const _pm_flymove_primal_velocity = new Float32Array(3);
const _pm_flymove_end = new Float32Array(3);
const _pm_flymove_dir = new Float32Array(3);
const _pm_flymove_planes: Float32Array[] = [];
for (let i = 0; i < MAX_CLIP_PLANES; i++) {
  _pm_flymove_planes[i] = new Float32Array(3);
}

// PM_RecursiveHullCheck's `mid` is recursive: one scratch vector per depth
const _pm_hullmid_pool: Float32Array[] = [];
const _pm_testpos_mins = new Float32Array(3);
const _pm_testpos_maxs = new Float32Array(3);
const _pm_testpos_test = new Float32Array(3);
const _pm_move_mins = new Float32Array(3);
const _pm_move_maxs = new Float32Array(3);
const _pm_move_offset = new Float32Array(3);
const _pm_move_start_l = new Float32Array(3);
const _pm_move_end_l = new Float32Array(3);
const _pm_friction_start = new Float32Array(3);
const _pm_friction_stop = new Float32Array(3);
const _pm_watermove_wishvel = new Float32Array(3);
const _pm_watermove_wishdir = new Float32Array(3);
const _pm_watermove_dest = new Float32Array(3);
const _pm_watermove_start = new Float32Array(3);
const _pm_groundmove_dest = new Float32Array(3);
const _pm_groundmove_original = new Float32Array(3);
const _pm_groundmove_originalvel = new Float32Array(3);
const _pm_groundmove_down = new Float32Array(3);
const _pm_groundmove_downvel = new Float32Array(3);
const _pm_groundmove_up = new Float32Array(3);
const _pm_airmove_wishvel = new Float32Array(3);
const _pm_airmove_wishdir = new Float32Array(3);
const _pm_catpos_point = new Float32Array(3);
const _pm_waterjump_flatforward = new Float32Array(3);
const _pm_waterjump_spot = new Float32Array(3);
const _pm_nudge_base = new Float32Array(3);
const _pm_nudge_sign = [0, -1, 1];
const _pm_spectator_wishvel = new Float32Array(3);
const _pm_spectator_wishdir = new Float32Array(3);

// Movement variables (sent from server, used for physics)
export const movevars = {
  gravity: 800,
  stopspeed: 100,
  maxspeed: 320,
  spectatormaxspeed: 500,
  accelerate: 10,
  airaccelerate: 0.7,
  wateraccelerate: 10,
  friction: 4,
  waterfriction: 1,
  entgravity: 1.0,

  // NetQuake server values used only by the NetQuake-physics mode
  // (pmove.nqphysics). The NQ server never sends these, so they hold the
  // WinQuake cvar defaults unless _movevars carries them as optional
  // extra arguments (see CL_Movevars_f).
  edgefriction: 2, // edgefriction (sv_phys.c)
  maxvelocity: 2000, // sv_maxvelocity (sv_phys.c)
  altnoclip: 0, // sv_altnoclip (johnfitz, sv_user.c); 0 is id's noclip
  rollangle: 2, // cl_rollangle (view.c), read by V_CalcRoll in SV_ClientThink
  rollspeed: 200, // cl_rollspeed (view.c)
};

// Movetypes understood by the NetQuake-physics mode (server.h values)
export const PM_MOVETYPE_WALK = 3;
export const PM_MOVETYPE_FLY = 5;
export const PM_MOVETYPE_NOCLIP = 8;

/** QW pmplane_t: a trace's impact plane */
export interface pmplane_t {
  normal: Float32Array;
  dist: number;
}

// Trace result structure
export class pmtrace_t {
  declare allsolid: boolean; // if true, plane is not valid
  declare startsolid: boolean; // if true, the initial point was in a solid area
  declare inopen: boolean;
  declare inwater: boolean;
  declare fraction: number; // time completed, 1.0 = didn't hit anything
  declare endpos: Float32Array; // final position
  declare plane: pmplane_t; // surface normal at impact
  declare ent: number; // physents index, or -1

  constructor() {
    this.allsolid = false;
    this.startsolid = false;
    this.inopen = false;
    this.inwater = false;
    this.fraction = 1;
    this.endpos = new Float32Array(3);
    this.plane = {
      normal: new Float32Array(3),
      dist: 0,
    };
    this.ent = -1;
  }
}

// Cached pmtrace_t buffers (must be after class definition)
const _pm_move_total = new pmtrace_t();
const _pm_move_trace = new pmtrace_t();
const _pm_nq_total = new pmtrace_t();
const _pm_nq_trace = new pmtrace_t();
const _pm_point_start_l = new Float32Array(3);
const _pm_point_end_l = new Float32Array(3);

// Physics entity (world + other players/entities to collide with)
export class physent_t {
  declare origin: Float32Array;
  declare model: model_t | null; // only for bsp models
  declare mins: Float32Array; // only for non-bsp models
  declare maxs: Float32Array;
  declare info: number; // for client or server to identify
  declare contents: number; // a negative skin's contents volume, else 0

  constructor() {
    this.origin = new Float32Array(3);
    this.model = null; // BSP model for collision
    this.mins = new Float32Array(3);
    this.maxs = new Float32Array(3);
    this.info = 0;
    this.contents = 0;
  }
}

/** QW usercmd_t as pmove reads it */
export interface pm_usercmd_t {
  msec: number;
  angles: Float32Array;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  buttons: number;
}

/** QW playermove_t, plus the NetQuake-physics edict state */
export interface playermove_t {
  sequence: number;
  origin: Float32Array;
  angles: Float32Array;
  velocity: Float32Array;
  oldbuttons: number;
  waterjumptime: number;
  dead: boolean;
  spectator: boolean;
  nqphysics: boolean;
  movetype: number;
  onground: boolean;
  waterlevel: number;
  watertype: number;
  onladder: boolean;
  entangles: Float32Array;
  oldorigin: Float32Array;
  nqvalid: boolean;
  movedir: Float32Array;
  teleporttime: number;
  punchangle: Float32Array;
  numphysent: number;
  physents: physent_t[];
  cmd: pm_usercmd_t;
  numtouch: number;
  touchindex: number[];
}

// Main player move state
export const pmove: playermove_t = {
  sequence: 0,

  // Player state
  origin: new Float32Array(3),
  angles: new Float32Array(3),
  velocity: new Float32Array(3),
  oldbuttons: 0,
  waterjumptime: 0,
  dead: false,
  spectator: false,

  // NetQuake-physics mode (see PM_NQ_PlayerMove). When true, PlayerMove
  // runs one NetQuake server frame for the player instead of QW pmove.
  // These fields carry the edict state NQ keeps between frames:
  nqphysics: false,
  movetype: PM_MOVETYPE_WALK,
  onground: false, // FL_ONGROUND, in and out
  waterlevel: -1, // ent->v.waterlevel from the last SV_CheckWater; -1 = unknown
  watertype: CONTENTS_EMPTY,
  onladder: false, // as waterlevel, of which it is part
  entangles: new Float32Array(3), // ent->v.angles from the last SV_ClientThink
  oldorigin: new Float32Array(3), // ent->v.oldorigin from the last SV_CheckStuck
  nqvalid: false, // entangles and oldorigin come from a predicted step
  movedir: new Float32Array(3), // ent->v.movedir, set by QC CheckWaterJump
  teleporttime: 0, // seconds left of ent->v.teleport_time (teleport back-move lock)
  punchangle: new Float32Array(3), // ent->v.punchangle

  // World state - physics entities to collide with
  numphysent: 0,
  physents: [], // Array of physent_t, [0] is world

  // Input command
  cmd: {
    msec: 0,
    angles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
  },

  // Results
  numtouch: 0,
  touchindex: [],
};

// Initialize physents array. QW has 32; NQ maps put far more solid
// entities (monsters) in view, and CL_SetSolidEntities adds them all.
export const MAX_PHYSENTS = 128;
for (let i = 0; i < MAX_PHYSENTS; i++) {
  pmove.physents.push(new physent_t());
  pmove.touchindex.push(0);
}

// Module-level state
let onground = -1; // -1 = in air, >= 0 = entity index we're standing on
let waterlevel = 0; // 0 = not in water, 1 = feet, 2 = waist, 3 = eyes
let watertype = CONTENTS_EMPTY;
let onladder = false;
let frametime = 0;

const forward = new Float32Array(3);
const right = new Float32Array(3);
const up = new Float32Array(3);

// Export state accessors
export function PM_GetOnGround(): number {
  return onground;
}
export function PM_GetWaterLevel(): number {
  return waterlevel;
}
export function PM_GetWaterType(): number {
  return watertype;
}

/** a clipnode as the box hull's objects and mod_types.ts dclipnode_t hold it */
interface pm_clipnode_like_t {
  planenum: number;
  children: ArrayLike<number>;
}

/** a plane as the box hull's objects and mod_types.ts mplane_t hold it */
interface pm_plane_like_t {
  normal: ArrayLike<number>;
  dist: number;
  type: number;
}

/**
 * hull_t as pmove traces it: a loaded model's hull_t, or the box hull, whose
 * clipnodes and planes are plain objects.
 */
export interface pm_hull_t {
  clipnodes: pm_clipnode_like_t[] | null;
  planes: pm_plane_like_t[] | null;
  firstclipnode: number;
  lastclipnode: number;
}

/** the box hull, whose clipnodes PM_InitBoxHull rewrites */
interface pm_box_hull_t {
  clipnodes: { planenum: number; children: number[] }[];
  planes: { type: number; normal: Float32Array; dist: number }[];
  firstclipnode: number;
  lastclipnode: number;
}

// Box hull for non-BSP collision (other players)
const box_hull: pm_box_hull_t = {
  clipnodes: [],
  planes: [],
  firstclipnode: 0,
  lastclipnode: 5,
};

for (let i = 0; i < 6; i++) {
  box_hull.clipnodes.push({ planenum: i, children: [0, 0] });
  box_hull.planes.push({ type: i >> 1, normal: new Float32Array(3), dist: 0 });
  box_hull.planes[i].normal[i >> 1] = 1;
}

/**
 * Set up the planes and clipnodes so that the six floats of a bounding box
 * can just be stored out and get a proper hull_t structure.
 */
export function PM_InitBoxHull(): void {
  for (let i = 0; i < 6; i++) {
    box_hull.clipnodes[i].planenum = i;

    const side = i & 1;

    box_hull.clipnodes[i].children[side] = CONTENTS_EMPTY;
    if (i !== 5) {
      box_hull.clipnodes[i].children[side ^ 1] = i + 1;
    } else {
      box_hull.clipnodes[i].children[side ^ 1] = CONTENTS_SOLID;
    }

    box_hull.planes[i].type = i >> 1;
    box_hull.planes[i].normal.fill(0);
    box_hull.planes[i].normal[i >> 1] = 1;
  }
}

/**
 * To keep everything totally uniform, bounding boxes are turned into small
 * BSP trees instead of being compared directly.
 */
export function PM_HullForBox(mins: Vec3Read, maxs: Vec3Read): pm_box_hull_t {
  box_hull.planes[0].dist = maxs[0];
  box_hull.planes[1].dist = mins[0];
  box_hull.planes[2].dist = maxs[1];
  box_hull.planes[3].dist = mins[1];
  box_hull.planes[4].dist = maxs[2];
  box_hull.planes[5].dist = mins[2];
  box_flat.dist[0] = maxs[0];
  box_flat.dist[1] = mins[0];
  box_flat.dist[2] = maxs[1];
  box_flat.dist[3] = mins[1];
  box_flat.dist[4] = maxs[2];
  box_flat.dist[5] = mins[2];

  return box_hull;
}

// Flattened hulls
//
// Not in QW. hull.clipnodes is an array of {planenum, children} objects and
// hull.planes an array of {normal, dist, type} objects, so walking a hull
// chases two pointers per node. The first time a hull is traced through, its
// tree is copied into typed arrays indexed by node number, with the plane
// resolved. The values are the same ones, so every distance comes out bit for
// bit as before. Brush models' clipnodes and planes are not changed once
// loaded; the box hull is the exception, and PM_HullForBox writes its
// distances into box_flat directly. (world.ts does the same for the server's
// traces; pmove.ts can't import it, as the cycle it is in with cl_pred.ts
// fails with a TDZ error.)
class pm_hull_flat_t {
  declare planes: pm_plane_like_t[] | null;
  declare child0: Int32Array;
  declare child1: Int32Array;
  declare type: Int8Array;
  declare normal: Float32Array;
  declare dist: Float64Array;

  constructor(count: number) {
    this.planes = null;
    this.child0 = new Int32Array(count);
    this.child1 = new Int32Array(count);
    this.type = new Int8Array(count);
    this.normal = new Float32Array(count * 3);
    this.dist = new Float64Array(count);
  }
}

const pm_hull_flats = new WeakMap<pm_clipnode_like_t[], pm_hull_flat_t>(); // clipnodes array -> pm_hull_flat_t
const box_flat = new pm_hull_flat_t(6);
for (let i = 0; i < 6; i++) {
  box_flat.normal[i * 3 + (i >> 1)] = 1;
  box_flat.type[i] = i >> 1;
}

function pm_hull_flat(hull: pm_hull_t): pm_hull_flat_t {
  if (hull === box_hull) {
    // PM_InitBoxHull may have been run since: take its tree
    for (let i = 0; i < 6; i++) {
      box_flat.child0[i] = box_hull.clipnodes[i].children[0];
      box_flat.child1[i] = box_hull.clipnodes[i].children[1];
    }
    return box_flat;
  }

  // a traced hull has its clipnodes and planes loaded, as C assumes
  const clipnodes = hull.clipnodes!;
  let f = pm_hull_flats.get(clipnodes);
  if (
    f !== undefined && f.planes === hull.planes &&
    f.child0.length === clipnodes.length
  ) {
    return f;
  }

  const count = clipnodes.length;
  f = new pm_hull_flat_t(count);
  f.planes = hull.planes;
  for (let i = 0; i < count; i++) {
    const node = clipnodes[i];
    if (node === undefined || node === null) {
      continue; // not a node (unfilled slot); the bounds check rejects it
    }
    const plane = hull.planes![node.planenum];
    f.child0[i] = node.children[0];
    f.child1[i] = node.children[1];
    f.type[i] = plane.type;
    f.normal[i * 3] = plane.normal[0];
    f.normal[i * 3 + 1] = plane.normal[1];
    f.normal[i * 3 + 2] = plane.normal[2];
    f.dist[i] = plane.dist;
  }

  pm_hull_flats.set(clipnodes, f);
  return f;
}

// PM_HullPointContents
function pm_hull_point_contents(
  f: pm_hull_flat_t,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p: Vec3Read,
): number {
  const p0 = p[0], p1 = p[1], p2 = p[2];
  const type = f.type, dist = f.dist, normal = f.normal;

  while (num >= 0) {
    if (num < firstclipnode || num > lastclipnode) {
      console.error("PM_HullPointContents: bad node number");
      return CONTENTS_SOLID;
    }

    const t = type[num];
    let d;
    if (t === 0) {
      d = p0 - dist[num];
    } else if (t === 1) {
      d = p1 - dist[num];
    } else if (t === 2) {
      d = p2 - dist[num];
    } else {
      d = normal[num * 3] * p0 + normal[num * 3 + 1] * p1 +
        normal[num * 3 + 2] * p2 - dist[num];
    }

    if (d < 0) {
      num = f.child1[num];
    } else {
      num = f.child0[num];
    }
  }

  return num;
}

export function PM_HullPointContents(
  hull: pm_hull_t,
  num: number,
  p: Vec3Read,
): number {
  return pm_hull_point_contents(
    pm_hull_flat(hull),
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p,
  );
}

export function PM_PointContents(p: Vec3Read): number {
  if (pmove.numphysent === 0 || pmove.physents[0].model == null) {
    return CONTENTS_EMPTY;
  }

  // water, slime, lava or sky brush entities, as world.ts SV_EntityContents
  for (let i = 1; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    let contents = pe.contents;
    // brush models only, as world.ts entityContents
    if (contents >= 0 || pe.model === null) {
      continue;
    }
    if (contents <= CONTENTS_CURRENT_0 && contents >= CONTENTS_CURRENT_DOWN) {
      contents = CONTENTS_WATER;
    }
    if (contents > CONTENTS_WATER || contents < CONTENTS_SKY) {
      continue;
    }
    if (insidePhysent(pe, p, false)) {
      return contents;
    }
  }

  const hull = pmove.physents[0].model.hulls[0];
  return PM_HullPointContents(hull, hull.firstclipnode, p);
}

// PM_RecursiveHullCheck
//
// The C recurses for every branch; the cases that end in a tail call (both
// points on one side, passing the node) loop here instead.
function pm_recursive_hull_check(
  f: pm_hull_flat_t,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: pmtrace_t,
  depth: number,
): boolean {
  const type = f.type, dist = f.dist, normal = f.normal;

  while (true) {
    // check for empty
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
      return true; // empty
    }

    if (num < firstclipnode || num > lastclipnode) {
      console.error("PM_RecursiveHullCheck: bad node number");
      return true;
    }

    // find the point distances
    const ty = type[num];
    const pd = dist[num];
    let t1, t2;
    if (ty < 3) {
      t1 = p1[ty] - pd;
      t2 = p2[ty] - pd;
    } else {
      const n0 = normal[num * 3],
        n1 = normal[num * 3 + 1],
        n2 = normal[num * 3 + 2];
      t1 = n0 * p1[0] + n1 * p1[1] + n2 * p1[2] - pd;
      t2 = n0 * p2[0] + n1 * p2[1] + n2 * p2[2] - pd;
    }

    if (t1 >= 0 && t2 >= 0) {
      num = f.child0[num];
      continue;
    }
    if (t1 < 0 && t2 < 0) {
      num = f.child1[num];
      continue;
    }

    // put the crosspoint DIST_EPSILON pixels on the near side
    let frac;
    if (t1 < 0) {
      frac = (t1 + DIST_EPSILON) / (t1 - t2);
    } else {
      frac = (t1 - DIST_EPSILON) / (t1 - t2);
    }

    if (frac < 0) frac = 0;
    if (frac > 1) frac = 1;

    let midf = p1f + (p2f - p1f) * frac;
    // recursive: one scratch vector per depth
    let mid = _pm_hullmid_pool[depth];
    if (mid === undefined) {
      mid = _pm_hullmid_pool[depth] = new Float32Array(3);
    }
    mid[0] = p1[0] + frac * (p2[0] - p1[0]);
    mid[1] = p1[1] + frac * (p2[1] - p1[1]);
    mid[2] = p1[2] + frac * (p2[2] - p1[2]);

    const side = (t1 < 0) ? 1 : 0;
    const near = side === 0 ? f.child0[num] : f.child1[num];
    const far = side === 0 ? f.child1[num] : f.child0[num];

    // move up to the node
    if (
      !pm_recursive_hull_check(
        f,
        firstclipnode,
        lastclipnode,
        near,
        p1f,
        midf,
        p1,
        mid,
        trace,
        depth + 1,
      )
    ) {
      return false;
    }

    if (
      pm_hull_point_contents(f, firstclipnode, lastclipnode, far, mid) !==
        CONTENTS_SOLID
    ) {
      // go past the node
      num = far;
      p1f = midf;
      p1 = mid;
      depth++;
      continue;
    }

    if (trace.allsolid) {
      return false; // never got out of the solid area
    }

    // the other side of the node is solid, this is the impact point
    if (side === 0) {
      trace.plane.normal[0] = normal[num * 3];
      trace.plane.normal[1] = normal[num * 3 + 1];
      trace.plane.normal[2] = normal[num * 3 + 2];
      trace.plane.dist = pd;
    } else {
      // VectorSubtract( vec3_origin, plane.normal, trace.plane.normal )
      trace.plane.normal[0] = 0 - normal[num * 3];
      trace.plane.normal[1] = 0 - normal[num * 3 + 1];
      trace.plane.normal[2] = 0 - normal[num * 3 + 2];
      trace.plane.dist = -pd;
    }

    while (
      pm_hull_point_contents(
        f,
        firstclipnode,
        lastclipnode,
        firstclipnode,
        mid,
      ) === CONTENTS_SOLID
    ) {
      // shouldn't really happen, but does occasionally
      frac -= 0.1;
      if (!(frac >= 0)) {
        if (frac < 0) {
          trace.fraction = midf;
          vectorCopy(mid, trace.endpos);
          return false;
        }
        // Deviation (FTEQW's "nan in traceline"): a non-finite start or end
        // makes frac NaN, which C's frac < 0 never catches, so the loop ran
        // forever. Stop at the segment's start instead.
        trace.fraction = 0;
        vectorCopy(p1, trace.endpos);
        return false;
      }
      midf = p1f + (p2f - p1f) * frac;
      for (let i = 0; i < 3; i++) {
        mid[i] = p1[i] + frac * (p2[i] - p1[i]);
      }
    }

    trace.fraction = midf;
    vectorCopy(mid, trace.endpos);

    return false;
  }
}

export function PM_RecursiveHullCheck(
  hull: pm_hull_t,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: pmtrace_t,
): boolean {
  return pm_recursive_hull_check(
    pm_hull_flat(hull),
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p1f,
    p2f,
    p1,
    p2,
    trace,
    0,
  );
}

/** Whether a point, or the player's box at `pos`, is inside `pe` */
function insidePhysent(
  pe: physent_t,
  pos: Vec3Read,
  playerBox: boolean,
): boolean {
  let hull;
  if (pe.model != null) {
    hull = pe.model.hulls[playerBox ? 1 : 0];
  } else {
    vectorSubtract(
      pe.mins,
      playerBox ? player_maxs : vec3Origin,
      _pm_testpos_mins,
    );
    vectorSubtract(
      pe.maxs,
      playerBox ? player_mins : vec3Origin,
      _pm_testpos_maxs,
    );
    hull = PM_HullForBox(_pm_testpos_mins, _pm_testpos_maxs);
  }

  vectorSubtract(pos, pe.origin, _pm_testpos_test);
  return PM_HullPointContents(hull, hull.firstclipnode, _pm_testpos_test) ===
    CONTENTS_SOLID;
}

/** Returns false if the given player position is not valid (in solid) */
export function PM_TestPlayerPosition(pos: Vec3Read): boolean {
  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // get the clipping hull
    let hull;
    if (pe.model != null) {
      hull = pe.model.hulls[1]; // hull 1 is player-sized
    } else {
      vectorSubtract(pe.mins, player_maxs, _pm_testpos_mins);
      vectorSubtract(pe.maxs, player_mins, _pm_testpos_maxs);
      hull = PM_HullForBox(_pm_testpos_mins, _pm_testpos_maxs);
    }

    vectorSubtract(pos, pe.origin, _pm_testpos_test);

    if (
      PM_HullPointContents(hull, hull.firstclipnode, _pm_testpos_test) ===
        CONTENTS_SOLID
    ) {
      return false;
    }
  }

  return true;
}

/** Trace player from start to end, returns trace result */
export function PM_PlayerMove(start: Vec3Read, end: Vec3Read): pmtrace_t {
  const total = _pm_move_total;
  total.allsolid = false;
  total.startsolid = false;
  total.inopen = false;
  total.inwater = false;
  total.fraction = 1;
  total.ent = -1;
  total.plane.dist = 0;
  total.plane.normal[0] = 0;
  total.plane.normal[1] = 0;
  total.plane.normal[2] = 0;
  vectorCopy(end, total.endpos);

  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // get the clipping hull
    let hull;
    if (pe.model != null) {
      hull = pe.model.hulls[1];
    } else {
      vectorSubtract(pe.mins, player_maxs, _pm_move_mins);
      vectorSubtract(pe.maxs, player_mins, _pm_move_maxs);
      hull = PM_HullForBox(_pm_move_mins, _pm_move_maxs);
    }

    const offset = _pm_move_offset;
    vectorCopy(pe.origin, offset);

    const start_l = _pm_move_start_l;
    const end_l = _pm_move_end_l;
    vectorSubtract(start, offset, start_l);
    vectorSubtract(end, offset, end_l);

    // fill in a default trace
    const trace = _pm_move_trace;
    trace.allsolid = true;
    trace.startsolid = false;
    trace.inopen = false;
    trace.inwater = false;
    trace.fraction = 1;
    trace.ent = -1;
    trace.plane.dist = 0;
    trace.plane.normal[0] = 0;
    trace.plane.normal[1] = 0;
    trace.plane.normal[2] = 0;
    vectorCopy(end, trace.endpos);

    // trace a line through the apropriate clipping hull
    PM_RecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      start_l,
      end_l,
      trace,
    );

    if (trace.allsolid) {
      trace.startsolid = true;
    }
    if (trace.startsolid) {
      trace.fraction = 0;
    }

    // did we clip the move?
    if (trace.fraction < total.fraction) {
      // fix trace up by the offset
      vectorAdd(trace.endpos, offset, trace.endpos);
      total.allsolid = trace.allsolid;
      total.startsolid = trace.startsolid;
      total.inopen = trace.inopen;
      total.inwater = trace.inwater;
      total.fraction = trace.fraction;
      vectorCopy(trace.endpos, total.endpos);
      vectorCopy(trace.plane.normal, total.plane.normal);
      total.plane.dist = trace.plane.dist;
      total.ent = i;
    }
  }

  return total;
}

/** C's struct assignment ( a = b ) for pmtrace_t */
function PM_TraceCopy(src: pmtrace_t, dst: pmtrace_t): void {
  dst.allsolid = src.allsolid;
  dst.startsolid = src.startsolid;
  dst.inopen = src.inopen;
  dst.inwater = src.inwater;
  dst.fraction = src.fraction;
  vectorCopy(src.endpos, dst.endpos);
  vectorCopy(src.plane.normal, dst.plane.normal);
  dst.plane.dist = src.plane.dist;
  dst.ent = src.ent;
}

/**
 * SV_Move (WinQuake world.c) for the predicted player, over the physents:
 * physents[0] is the world, which SV_Move clips first, then
 * SV_ClipToLinks's merge. With nomonsters it is MOVE_NOMONSTERS with a point
 * (hull 0 of the BSP physents: the edge-friction probe in SV_UserFriction,
 * and QuakeC traceline ( ..., TRUE, ... )); otherwise MOVE_NORMAL with the
 * player's box (hull 1, and a box hull for every other physent).
 *
 * Unlike PM_PlayerMove, a trace that starts in solid keeps NetQuake's
 * result: SV_ClipMoveToEntity doesn't zero its fraction, so a move out of
 * solid goes through and a probe from inside a brush that never leaves it
 * reports fraction 1; and the merge takes any trace that starts in solid.
 */
export function PM_NQ_Move(
  start: Vec3Read,
  end: Vec3Read,
  nomonsters: boolean,
): pmtrace_t {
  const total = _pm_nq_total;
  total.allsolid = false;
  total.startsolid = false;
  total.inopen = false;
  total.inwater = false;
  total.fraction = 1;
  total.ent = -1;
  total.plane.dist = 0;
  total.plane.normal.fill(0);
  vectorCopy(end, total.endpos);

  let first = true;
  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // SV_HullForEntity
    let hull;
    if (pe.model != null) {
      hull = pe.model.hulls[nomonsters ? 0 : 1];
      if (hull == null) {
        continue;
      }
    } else {
      if (nomonsters) {
        continue; // MOVE_NOMONSTERS clips only SOLID_BSP
      }
      vectorSubtract(pe.mins, player_maxs, _pm_move_mins);
      vectorSubtract(pe.maxs, player_mins, _pm_move_maxs);
      hull = PM_HullForBox(_pm_move_mins, _pm_move_maxs);
    }

    // SV_ClipToLinks: might intersect, so do an exact clip
    if (first === false && total.allsolid) {
      return total;
    }

    // SV_ClipMoveToEntity
    const trace = first ? total : _pm_nq_trace;
    trace.allsolid = true;
    trace.startsolid = false;
    trace.inopen = false;
    trace.inwater = false;
    trace.fraction = 1;
    trace.ent = -1;
    trace.plane.dist = 0;
    trace.plane.normal.fill(0);
    vectorCopy(end, trace.endpos);

    vectorSubtract(start, pe.origin, _pm_point_start_l);
    vectorSubtract(end, pe.origin, _pm_point_end_l);

    PM_RecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      _pm_point_start_l,
      _pm_point_end_l,
      trace,
    );

    // fix trace up by the offset
    if (trace.fraction !== 1) {
      vectorAdd(trace.endpos, pe.origin, trace.endpos);
    }

    // did we clip the move?
    if (trace.fraction < 1 || trace.startsolid) {
      trace.ent = i;
    }

    if (first) {
      first = false; // the world's trace is SV_Move's starting clip.trace
      continue;
    }

    if (
      trace.allsolid || trace.startsolid || trace.fraction < total.fraction
    ) {
      trace.ent = i;
      const startsolid = total.startsolid;
      PM_TraceCopy(trace, total);
      if (startsolid) {
        total.startsolid = true;
      }
    }
  }

  return total;
}

/**
 * Slide off of the impacting object
 * returns the blocked flags (1 = floor, 2 = step / wall)
 */
function PM_ClipVelocity(
  inv: Vec3Read,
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

  const backoff = dotProduct(inv, normal) * overbounce;

  for (let i = 0; i < 3; i++) {
    const change = normal[i] * backoff;
    out[i] = inv[i] - change;
    if (out[i] > -STOP_EPSILON && out[i] < STOP_EPSILON) {
      out[i] = 0;
    }
  }

  return blocked;
}

/** The basic solid body movement clip that slides along multiple planes */
function PM_FlyMove() {
  const numbumps = 4;
  let blocked = 0;

  // Use cached buffers instead of allocating per-call
  const original_velocity = _pm_flymove_original_velocity;
  const primal_velocity = _pm_flymove_primal_velocity;
  vectorCopy(pmove.velocity, original_velocity);
  vectorCopy(pmove.velocity, primal_velocity);

  const planes = _pm_flymove_planes;
  let numplanes = 0;

  let time_left = frametime;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    const end = _pm_flymove_end;
    for (let i = 0; i < 3; i++) {
      end[i] = pmove.origin[i] + time_left * pmove.velocity[i];
    }

    const trace = PM_PlayerMove(pmove.origin, end);

    if (trace.startsolid || trace.allsolid) {
      // entity is trapped in another solid
      pmove.velocity.fill(0);
      return 3;
    }

    if (trace.fraction > 0) {
      // actually covered some distance
      vectorCopy(trace.endpos, pmove.origin);
      numplanes = 0;
    }

    if (trace.fraction === 1) {
      break; // moved the entire distance
    }

    // save entity for contact
    if (pmove.numtouch < pmove.touchindex.length) {
      pmove.touchindex[pmove.numtouch] = trace.ent;
      pmove.numtouch++;
    }

    if (trace.plane.normal[2] > 0.7) {
      blocked |= 1; // floor
    }
    if (trace.plane.normal[2] === 0) {
      blocked |= 2; // step
    }

    time_left -= time_left * trace.fraction;

    // clipped to another plane
    if (numplanes >= MAX_CLIP_PLANES) {
      // this shouldn't really happen
      pmove.velocity.fill(0);
      break;
    }

    vectorCopy(trace.plane.normal, planes[numplanes]);
    numplanes++;

    // modify original_velocity so it parallels all of the clip planes
    let i;
    for (i = 0; i < numplanes; i++) {
      PM_ClipVelocity(original_velocity, planes[i], pmove.velocity, 1);
      let j;
      for (j = 0; j < numplanes; j++) {
        if (j !== i) {
          if (dotProduct(pmove.velocity, planes[j]) < 0) {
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
    } else {
      // go along the crease
      if (numplanes !== 2) {
        pmove.velocity.fill(0);
        break;
      }
      const dir = _pm_flymove_dir;
      crossProduct(planes[0], planes[1], dir);
      const d = dotProduct(dir, pmove.velocity);
      vectorScale(dir, d, pmove.velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny oscillations in sloping corners
    if (dotProduct(pmove.velocity, primal_velocity) <= 0) {
      pmove.velocity.fill(0);
      break;
    }
  }

  if (pmove.waterjumptime > 0) {
    vectorCopy(primal_velocity, pmove.velocity);
  }

  return blocked;
}

/** Handles both ground friction and water friction */
function PM_Friction() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  const vel = pmove.velocity;

  const speed = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
  if (speed < 1) {
    vel[0] = 0;
    vel[1] = 0;
    return;
  }

  let friction = movevars.friction;

  // if the leading edge is over a dropoff, increase friction
  if (onground !== -1) {
    const start = _pm_friction_start;
    const stop = _pm_friction_stop;
    start[0] = stop[0] = pmove.origin[0] + vel[0] / speed * 16;
    start[1] = stop[1] = pmove.origin[1] + vel[1] / speed * 16;
    start[2] = pmove.origin[2] + player_mins[2];
    stop[2] = start[2] - 34;

    const trace = PM_PlayerMove(start, stop);

    if (trace.fraction === 1) {
      friction *= 2;
    }
  }

  let drop = 0;

  if (waterlevel >= 2) {
    // apply water friction
    drop += speed * movevars.waterfriction * waterlevel * frametime;
  } else if (onground !== -1) {
    // apply ground friction
    const control = speed < movevars.stopspeed ? movevars.stopspeed : speed;
    drop += control * friction * frametime;
  }

  // scale the velocity
  let newspeed = speed - drop;
  if (newspeed < 0) {
    newspeed = 0;
  }
  newspeed /= speed;

  vel[0] = vel[0] * newspeed;
  vel[1] = vel[1] * newspeed;
  vel[2] = vel[2] * newspeed;
}

function PM_Accelerate(wishdir: Vec3Read, wishspeed: number, accel: number) {
  if (pmove.dead) {
    return;
  }
  if (pmove.waterjumptime > 0) {
    return;
  }

  const currentspeed = dotProduct(pmove.velocity, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) {
    return;
  }

  let accelspeed = accel * frametime * wishspeed;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }
}

function PM_AirAccelerate(
  wishdir: Vec3Read,
  wishspeed: number,
  accel: number,
) {
  if (pmove.dead) {
    return;
  }
  if (pmove.waterjumptime > 0) {
    return;
  }

  let wishspd = wishspeed;
  if (wishspd > 30) {
    wishspd = 30;
  }

  const currentspeed = dotProduct(pmove.velocity, wishdir);
  const addspeed = wishspd - currentspeed;
  if (addspeed <= 0) {
    return;
  }

  let accelspeed = accel * wishspeed * frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }
}

function PM_WaterMove() {
  const wishvel = _pm_watermove_wishvel;

  // user intentions
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * pmove.cmd.forwardmove +
      right[i] * pmove.cmd.sidemove;
  }

  if (
    pmove.cmd.forwardmove === 0 && pmove.cmd.sidemove === 0 &&
    pmove.cmd.upmove === 0
  ) {
    wishvel[2] -= 60; // drift towards bottom
  } else {
    wishvel[2] += pmove.cmd.upmove;
  }

  const wishdir = _pm_watermove_wishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }
  wishspeed *= 0.7;

  // water acceleration
  PM_Accelerate(wishdir, wishspeed, movevars.wateraccelerate);

  // assume it is a stair or a slope, so press down from stepheight above
  const dest = _pm_watermove_dest;
  vectorMA(pmove.origin, frametime, pmove.velocity, dest);
  const start = _pm_watermove_start;
  vectorCopy(dest, start);
  start[2] += STEPSIZE + 1;

  const trace = PM_PlayerMove(start, dest);
  if (!trace.startsolid && !trace.allsolid) {
    // walked up the step
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }

  PM_FlyMove();
}

/** Player is on ground, with no upwards velocity */
function PM_GroundMove() {
  pmove.velocity[2] = 0;
  if (
    pmove.velocity[0] === 0 && pmove.velocity[1] === 0 &&
    pmove.velocity[2] === 0
  ) {
    return;
  }

  // first try just moving to the destination
  const dest = _pm_groundmove_dest;
  dest[0] = pmove.origin[0] + pmove.velocity[0] * frametime;
  dest[1] = pmove.origin[1] + pmove.velocity[1] * frametime;
  dest[2] = pmove.origin[2];

  // first try moving directly to the next spot
  let trace = PM_PlayerMove(pmove.origin, dest);
  if (trace.fraction === 1) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }

  // try sliding forward both on ground and up 16 pixels
  // take the move that goes farthest
  const original = _pm_groundmove_original;
  const originalvel = _pm_groundmove_originalvel;
  vectorCopy(pmove.origin, original);
  vectorCopy(pmove.velocity, originalvel);

  // slide move
  PM_FlyMove();

  const down = _pm_groundmove_down;
  const downvel = _pm_groundmove_downvel;
  vectorCopy(pmove.origin, down);
  vectorCopy(pmove.velocity, downvel);

  vectorCopy(original, pmove.origin);
  vectorCopy(originalvel, pmove.velocity);

  // move up a stair height
  vectorCopy(pmove.origin, dest);
  dest[2] += STEPSIZE;
  trace = PM_PlayerMove(pmove.origin, dest);
  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }

  // slide move
  PM_FlyMove();

  // press down the stepheight
  vectorCopy(pmove.origin, dest);
  dest[2] -= STEPSIZE;
  trace = PM_PlayerMove(pmove.origin, dest);
  if (trace.plane.normal[2] < 0.7) {
    // use down move
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
    return;
  }

  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }

  const upMove = _pm_groundmove_up;
  vectorCopy(pmove.origin, upMove);

  // decide which one went farther
  const downdist = (down[0] - original[0]) * (down[0] - original[0]) +
    (down[1] - original[1]) * (down[1] - original[1]);
  const updist = (upMove[0] - original[0]) * (upMove[0] - original[0]) +
    (upMove[1] - original[1]) * (upMove[1] - original[1]);

  if (downdist > updist) {
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
  } else {
    // copy z value from slide move
    pmove.velocity[2] = downvel[2];
  }
}

function PM_AirMove() {
  const fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;

  forward[2] = 0;
  right[2] = 0;
  vectorNormalize(forward);
  vectorNormalize(right);

  const wishvel = _pm_airmove_wishvel;
  for (let i = 0; i < 2; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  wishvel[2] = 0;

  const wishdir = _pm_airmove_wishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  // clamp to server defined max speed
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }

  if (onground !== -1) {
    pmove.velocity[2] = 0;
    PM_Accelerate(wishdir, wishspeed, movevars.accelerate);
    pmove.velocity[2] -= movevars.entgravity * movevars.gravity * frametime;
    PM_GroundMove();
  } else {
    // not on ground, so little effect on velocity
    PM_AirAccelerate(wishdir, wishspeed, movevars.accelerate);

    // add gravity
    pmove.velocity[2] -= movevars.entgravity * movevars.gravity * frametime;

    PM_FlyMove();
  }
}

function PM_CatagorizePosition() {
  const point = _pm_catpos_point;

  // if the player hull point one unit down is solid, the player is on ground

  // see if standing on something solid
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];
  point[2] = pmove.origin[2] - 1;

  if (pmove.velocity[2] > 180) {
    onground = -1;
  } else {
    const tr = PM_PlayerMove(pmove.origin, point);
    if (tr.plane.normal[2] < 0.7) {
      onground = -1; // too steep
    } else {
      onground = tr.ent;
    }

    if (onground !== -1) {
      pmove.waterjumptime = 0;
      if (!tr.startsolid && !tr.allsolid) {
        vectorCopy(tr.endpos, pmove.origin);
      }
    }

    // standing on an entity other than the world
    if (tr.ent > 0) {
      if (pmove.numtouch < pmove.touchindex.length) {
        pmove.touchindex[pmove.numtouch] = tr.ent;
        pmove.numtouch++;
      }
    }
  }

  // get waterlevel
  waterlevel = 0;
  watertype = CONTENTS_EMPTY;

  point[2] = pmove.origin[2] + player_mins[2] + 1;
  let cont = PM_PointContents(point);

  if (cont <= CONTENTS_WATER) {
    watertype = cont;
    waterlevel = 1;
    point[2] = pmove.origin[2] + (player_mins[2] + player_maxs[2]) * 0.5;
    cont = PM_PointContents(point);
    if (cont <= CONTENTS_WATER) {
      waterlevel = 2;
      point[2] = pmove.origin[2] + 22;
      cont = PM_PointContents(point);
      if (cont <= CONTENTS_WATER) {
        waterlevel = 3;
      }
    }
  }
}

function JumpButton() {
  if (pmove.dead) {
    pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
    return;
  }

  if (pmove.waterjumptime > 0) {
    pmove.waterjumptime -= frametime;
    if (pmove.waterjumptime < 0) {
      pmove.waterjumptime = 0;
    }
    return;
  }

  if (waterlevel >= 2) {
    // swimming, not jumping
    onground = -1;

    if (watertype === CONTENTS_WATER) {
      pmove.velocity[2] = 100;
    } else if (watertype === CONTENTS_SLIME) {
      pmove.velocity[2] = 80;
    } else {
      pmove.velocity[2] = 50;
    }
    return;
  }

  if (onground === -1) {
    return; // in air, so no effect
  }

  if (pmove.oldbuttons & BUTTON_JUMP) {
    return; // don't pogo stick
  }

  onground = -1;
  pmove.velocity[2] += 270;

  pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
}

function CheckWaterJump() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  // don't hop out if we just jumped in
  if (pmove.velocity[2] < -180) {
    return;
  }

  // see if near an edge
  const flatforward = _pm_waterjump_flatforward;
  flatforward[0] = forward[0];
  flatforward[1] = forward[1];
  flatforward[2] = 0;
  vectorNormalize(flatforward);

  const spot = _pm_waterjump_spot;
  vectorMA(pmove.origin, 24, flatforward, spot);
  spot[2] += 8;
  let cont = PM_PointContents(spot);
  if (cont !== CONTENTS_SOLID) {
    return;
  }

  spot[2] += 24;
  cont = PM_PointContents(spot);
  if (cont !== CONTENTS_EMPTY) {
    return;
  }

  // jump out of water
  vectorScale(flatforward, 50, pmove.velocity);
  pmove.velocity[2] = 310;
  pmove.waterjumptime = 2; // safety net
  pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
}

/**
 * If pmove.origin is in a solid position,
 * try nudging slightly on all axis to
 * allow for the cut precision of the net coordinates
 */
function NudgePosition() {
  const base = _pm_nudge_base;
  vectorCopy(pmove.origin, base);

  for (let i = 0; i < 3; i++) {
    pmove.origin[i] = Math.floor(pmove.origin[i] * 8) * 0.125;
  }

  const sign = _pm_nudge_sign;

  for (let z = 0; z <= 2; z++) {
    for (let x = 0; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        pmove.origin[0] = base[0] + (sign[x] * 1.0 / 8);
        pmove.origin[1] = base[1] + (sign[y] * 1.0 / 8);
        pmove.origin[2] = base[2] + (sign[z] * 1.0 / 8);
        if (PM_TestPlayerPosition(pmove.origin)) {
          return;
        }
      }
    }
  }

  vectorCopy(base, pmove.origin);
}

function SpectatorMove() {
  // friction
  const speed = vectorLength(pmove.velocity);
  if (speed < 1) {
    pmove.velocity.fill(0);
  } else {
    const friction = movevars.friction * 1.5; // extra friction
    const control = speed < movevars.stopspeed ? movevars.stopspeed : speed;
    const drop = control * friction * frametime;

    // scale the velocity
    let newspeed = speed - drop;
    if (newspeed < 0) {
      newspeed = 0;
    }
    newspeed /= speed;

    vectorScale(pmove.velocity, newspeed, pmove.velocity);
  }

  // accelerate
  const fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;

  vectorNormalize(forward);
  vectorNormalize(right);

  const wishvel = _pm_spectator_wishvel;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  wishvel[2] += pmove.cmd.upmove;

  const wishdir = _pm_spectator_wishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  // clamp to server defined max speed
  if (wishspeed > movevars.spectatormaxspeed) {
    vectorScale(wishvel, movevars.spectatormaxspeed / wishspeed, wishvel);
    wishspeed = movevars.spectatormaxspeed;
  }

  const currentspeed = dotProduct(pmove.velocity, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) {
    return;
  }

  let accelspeed = movevars.accelerate * frametime * wishspeed;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }

  // move
  vectorMA(pmove.origin, frametime, pmove.velocity, pmove.origin);
}

// NETQUAKE PHYSICS MODE
//
// The Icaro server simulates players with NetQuake physics (sv_user.ts /
// sv_phys.ts, ported from WinQuake sv_user.c / sv_phys.c) plus the id1
// QuakeC PlayerPreThink, not with QuakeWorld pmove. When pmove.nqphysics is
// set, PlayerMove runs this client-side copy of one NetQuake server frame
// for the player, so prediction agrees with the server:
//
// 	SV_ClientThink    friction / acceleration, using last frame's
// 	                  FL_ONGROUND and waterlevel
// 	PlayerPreThink    QC WaterMove damping, CheckWaterJump, PlayerJump
// 	SV_Physics_Client SV_CheckVelocity, SV_CheckWater, SV_AddGravity,
// 	                  SV_CheckStuck, SV_WalkMove (or fly / noclip)
//
// Traces go through PM_NQ_Move, which keeps SV_Move's results for a trace
// that starts in solid. The QuakeC parts round each operation to float32,
// as the QC VM does.
//
// What still cannot match client-side is listed in PM_NQ_PlayerMove.

const PITCH = 0;
const YAW = 1;
const ROLL = 2;

const _nq_wishvel = new Float32Array(3);
const _nq_wishdir = new Float32Array(3);
const _nq_start = new Float32Array(3);
const _nq_stop = new Float32Array(3);
const _nq_point = new Float32Array(3);
const _nq_flatforward = new Float32Array(3);
const _nq_planes: Float32Array[] = [];
for (let i = 0; i < MAX_CLIP_PLANES; i++) {
  _nq_planes[i] = new Float32Array(3);
}
const _nq_original_velocity = new Float32Array(3);
const _nq_primal_velocity = new Float32Array(3);
const _nq_new_velocity = new Float32Array(3);
const _nq_end = new Float32Array(3);
const _nq_dir = new Float32Array(3);
const _nq_steptrace_normal = new Float32Array(3); // steptrace.plane.normal in SV_WalkMove
const _nq_oldorg = new Float32Array(3);
const _nq_oldvel = new Float32Array(3);
const _nq_nosteporg = new Float32Array(3);
const _nq_nostepvel = new Float32Array(3);
const _nq_upmove = new Float32Array(3);
const _nq_downmove = new Float32Array(3);
const _nq_unstick_oldorg = new Float32Array(3);
const _nq_unstick_dir = new Float32Array(3);
const _nq_airaccel_wishvel = new Float32Array(3);
const _nq_stuck_org = new Float32Array(3);
const _nq_into = new Float32Array(3);
const _nq_side = new Float32Array(3);

/**
 * V_CalcRoll (WinQuake view.c), which SV_ClientThink uses to roll the
 * player's angles by up to 4 * cl_rollangle while strafing. The roll
 * tilts the right vector, so it changes strafe acceleration slightly.
 */
function PM_NQ_CalcRoll(angles: Vec3Read, velocity: Vec3Read): number {
  angleVectors(angles, forward, right, up);
  let side = dotProduct(velocity, right);
  const sign = side < 0 ? -1 : 1;
  side = Math.abs(side);

  const value = movevars.rollangle;
  if (side < movevars.rollspeed) {
    side = side * value / movevars.rollspeed;
  } else {
    side = value;
  }

  return side * sign;
}

/**
 * SV_UserFriction (WinQuake sv_user.c). Unlike PM_Friction: 2D speed,
 * edge probe is a point trace through hull 0, edge factor is the
 * edgefriction cvar, no water branch (SV_WaterMove has its own).
 */
function PM_NQ_UserFriction() {
  const vel = pmove.velocity;

  const speed = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1]);
  if (speed === 0) {
    return;
  }

  // if the leading edge is over a dropoff, increase friction
  const start = _nq_start;
  const stop = _nq_stop;
  start[0] = stop[0] = pmove.origin[0] + vel[0] / speed * 16;
  start[1] = stop[1] = pmove.origin[1] + vel[1] / speed * 16;
  start[2] = pmove.origin[2] + player_mins[2];
  stop[2] = start[2] - 34;

  const trace = PM_NQ_Move(start, stop, true);

  let friction;
  if (trace.fraction === 1) {
    friction = movevars.friction * movevars.edgefriction;
  } else {
    friction = movevars.friction;
  }

  // apply friction
  const control = speed < movevars.stopspeed ? movevars.stopspeed : speed;
  let newspeed = speed - frametime * control * friction;

  if (newspeed < 0) {
    newspeed = 0;
  }
  newspeed /= speed;

  vel[0] = vel[0] * newspeed;
  vel[1] = vel[1] * newspeed;
  vel[2] = vel[2] * newspeed;
}

/**
 * SV_WaterMove (WinQuake sv_user.c): full-pitch v_angle, sv_friction
 * water drag, sv_accelerate. No step press-down (that is QW pmove only).
 */
function PM_NQ_WaterMove() {
  const wishvel = _nq_wishvel;

  // user intentions
  angleVectors(pmove.angles, forward, right, up);

  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * pmove.cmd.forwardmove +
      right[i] * pmove.cmd.sidemove;
  }

  // sv_user.ts SV_WaterMove: climbing
  if (onladder) {
    wishvel[2] *= 1 + Math.abs(wishvel[2] / 200) * 9;
    if (pmove.cmd.buttons & BUTTON_JUMP) {
      wishvel[2] += 400;
    }
  }

  if (
    pmove.cmd.forwardmove === 0 && pmove.cmd.sidemove === 0 &&
    pmove.cmd.upmove === 0 && !onladder
  ) {
    wishvel[2] -= 60; // drift towards bottom
  } else {
    wishvel[2] += pmove.cmd.upmove;
  }

  let wishspeed = vectorLength(wishvel);
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }
  wishspeed *= 0.7;

  // water friction
  const vel = pmove.velocity;
  const speed = vectorLength(vel);
  let newspeed;
  if (speed !== 0) {
    newspeed = speed - frametime * speed * movevars.friction;
    if (newspeed < 0) {
      newspeed = 0;
    }
    vectorScale(vel, newspeed / speed, vel);
  } else {
    newspeed = 0;
  }

  // water acceleration
  if (wishspeed === 0) {
    return;
  }

  const addspeed = wishspeed - newspeed;
  if (addspeed <= 0) {
    return;
  }

  vectorNormalize(wishvel);
  let accelspeed = movevars.accelerate * wishspeed * frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    vel[i] += accelspeed * wishvel[i];
  }
}

/**
 * SV_AirMove (WinQuake sv_user.c). The wish direction comes from
 * ent->v.angles, whose pitch is -v_angle/3. Z is zeroed afterwards and the
 * vector is not renormalised, so looking up or down slows the player.
 */
/**
 * SV_AirAccelerate (WinQuake sv_user.c): the direction is the capped wishvel
 * normalised again (not the wishdir SV_AirMove made before capping, which
 * can differ in the last float bit), capped at 30, scaled by the full
 * wishspeed.
 */
function PM_NQ_AirAccelerate(wishveloc: Vec3Read, wishspeed: number) {
  const wishvel = _nq_airaccel_wishvel;
  vectorCopy(wishveloc, wishvel);

  let wishspd = vectorNormalize(wishvel);
  if (wishspd > 30) {
    wishspd = 30;
  }
  const currentspeed = dotProduct(pmove.velocity, wishvel);
  const addspeed = wishspd - currentspeed;
  if (addspeed <= 0) {
    return;
  }
  let accelspeed = movevars.accelerate * wishspeed * frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishvel[i];
  }
}

function PM_NQ_AirMove() {
  angleVectors(pmove.entangles, forward, right, up);

  let fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;

  // hack to not let you back into teleporter (sv.time < teleport_time)
  if (pmove.teleporttime > 0 && fmove < 0) {
    fmove = 0;
  }

  const wishvel = _nq_wishvel;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }

  if (pmove.movetype !== PM_MOVETYPE_WALK) {
    wishvel[2] = pmove.cmd.upmove;
  } else {
    wishvel[2] = 0;
  }

  const wishdir = _nq_wishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }

  if (pmove.movetype === PM_MOVETYPE_NOCLIP) {
    // noclip
    vectorCopy(wishvel, pmove.velocity);
  } else if (pmove.onground) {
    PM_NQ_UserFriction();
    PM_Accelerate(wishdir, wishspeed, movevars.accelerate); // SV_Accelerate
  } else {
    // not on ground, so little effect on velocity
    PM_NQ_AirAccelerate(wishvel, wishspeed);
  }
}

/**
 * SV_NoclipMove (johnfitz, FitzQuake/Ironwail sv_user.c), used when the
 * server's sv_altnoclip is set: fly where v_angle points, upmove doubled,
 * capped at sv_maxspeed.
 */
function PM_NQ_NoclipMove() {
  angleVectors(pmove.angles, forward, right, up);

  const velocity = pmove.velocity;
  const fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;
  velocity[0] = forward[0] * fmove + right[0] * smove;
  velocity[1] = forward[1] * fmove + right[1] * smove;
  velocity[2] = forward[2] * fmove + right[2] * smove;
  velocity[2] += pmove.cmd.upmove * 2; // doubled to match running speed

  if (vectorLength(velocity) > movevars.maxspeed) {
    vectorNormalize(velocity);
    vectorScale(velocity, movevars.maxspeed, velocity);
  }
}

/**
 * SV_ClientThink (WinQuake sv_user.c). pmove.angles is v_angle (the
 * quantised angles the server read from clc_move).
 */
function PM_NQ_ClientThink() {
  // DropPunchAngle. The start value is the punchangle of the last
  // svc_clientdata; the QC may set a new one later, which is not predicted.
  const punch = pmove.punchangle;
  let punchlen = vectorNormalize(punch);
  punchlen -= 10 * frametime;
  if (punchlen < 0) {
    punchlen = 0;
  }
  vectorScale(punch, punchlen, punch);

  // show 1/3 the pitch angle and all the roll angle, of v_angle +
  // punchangle (a float32 vector in SV_ClientThink, so the sum is rounded
  // before the divide). V_CalcRoll reads ent->v.angles as the last frame
  // left them.
  const angles = pmove.entangles;
  const pitch = -Math.fround(pmove.angles[PITCH] + punch[PITCH]) / 3;
  const yaw = pmove.angles[YAW] + punch[YAW];
  if (pmove.nqvalid !== true) {
    // no NQ step has run from this state: last frame's angles are not
    // known, so this frame's stand in for them
    angles[PITCH] = pitch;
    angles[YAW] = yaw;
    angles[ROLL] = 0;
  }
  angles[ROLL] = PM_NQ_CalcRoll(angles, pmove.velocity) * 4;
  angles[PITCH] = pitch;
  angles[YAW] = yaw;

  // FL_WATERJUMP is pmove.waterjumptime > 0; it counts down the two
  // seconds the QC sets in ent->v.teleport_time.
  if (pmove.waterjumptime > 0) {
    // SV_WaterJump
    // SV_WaterJump ends it once sv.time > teleport_time. At exactly 0 the
    // flag would still be set, but waterjumptime > 0 stands for the flag,
    // and the server's float32 teleport_time of a sv.time the client
    // doesn't know blurs that boundary anyway.
    pmove.waterjumptime -= frametime;
    if (pmove.waterjumptime <= 0 || waterlevel === 0) {
      pmove.waterjumptime = 0;
      pmove.teleporttime = 0; // SV_WaterJump clears teleport_time
    }
    pmove.velocity[0] = pmove.movedir[0];
    pmove.velocity[1] = pmove.movedir[1];
    return;
  }

  // walk
  // johnfitz -- alternate noclip
  if (pmove.movetype === PM_MOVETYPE_NOCLIP && movevars.altnoclip !== 0) {
    PM_NQ_NoclipMove();
    return;
  }

  if (
    (waterlevel >= 2 || onladder) && pmove.movetype !== PM_MOVETYPE_NOCLIP
  ) {
    PM_NQ_WaterMove();
    return;
  }

  PM_NQ_AirMove();
}

/**
 * id1 QuakeC CheckWaterJump (client.qc), called from PlayerPreThink when
 * waterlevel == 2. Uses two traceline ( ..., TRUE, ... ) point traces where
 * QW pmove uses point contents. The QC's normalize ( v_forward ) discards
 * its result (so in id1's, LibreQuake's and the rerelease's progs.dat), so
 * the probe reaches 24 * cos ( pitch ) units, not 24. Each QC operation
 * rounds to float32.
 */
function PM_NQ_CheckWaterJump() {
  // makevectors ( self.angles ); v_forward_z = 0
  angleVectors(pmove.entangles, forward, right, up);
  const flat = _nq_flatforward;
  flat[0] = forward[0];
  flat[1] = forward[1];
  flat[2] = 0;

  const start = _nq_start;
  const end = _nq_stop;
  vectorCopy(pmove.origin, start);
  start[2] += 8;
  for (let i = 0; i < 3; i++) {
    end[i] = start[i] + Math.fround(flat[i] * 24);
  }

  let trace = PM_NQ_Move(start, end, true);
  if (Math.fround(trace.fraction) < 1) {
    // solid at waist
    start[2] = Math.fround(start[2] + player_maxs[2]) - 8;
    for (let i = 0; i < 3; i++) {
      end[i] = start[i] + Math.fround(flat[i] * 24);
    }
    vectorScale(trace.plane.normal, -50, pmove.movedir);
    trace = PM_NQ_Move(start, end, true);
    if (Math.fround(trace.fraction) === 1) {
      // open at eye level
      pmove.waterjumptime = 2; // FL_WATERJUMP
      pmove.teleporttime = 2; // teleport_time = time + 2
      pmove.velocity[2] = 225;
      pmove.oldbuttons |= BUTTON_JUMP; // clear FL_JUMPRELEASED
    }
  }
}

/**
 * id1 QuakeC PlayerJump (client.qc). Runs after SV_ClientThink, so the jump
 * frame gets ground friction and acceleration before the +270.
 * FL_JUMPRELEASED is !( pmove.oldbuttons & BUTTON_JUMP ).
 */
function PM_NQ_PlayerJump() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  if (waterlevel >= 2) {
    if (watertype === CONTENTS_WATER) {
      pmove.velocity[2] = 100;
    } else if (watertype === CONTENTS_SLIME) {
      pmove.velocity[2] = 80;
    } else {
      pmove.velocity[2] = 50;
    }
    return;
  }

  if (!pmove.onground) {
    return;
  }

  if (pmove.oldbuttons & BUTTON_JUMP) {
    return; // don't pogo stick
  }

  pmove.oldbuttons |= BUTTON_JUMP;
  pmove.onground = false; // don't stairwalk
  pmove.velocity[2] += 270;
}

/**
 * SV_CheckWater (WinQuake sv_phys.c). Currents count as water, as in
 * SV_PointContents. Returns true when waterlevel > 1.
 */
function PM_NQ_CheckWater(yaw: number) {
  onladder = ladderAheadOfPlayer(yaw);

  const point = _nq_point;
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];
  point[2] = pmove.origin[2] + player_mins[2] + 1;

  waterlevel = 0;
  watertype = CONTENTS_EMPTY;

  let cont = PM_NQ_PointContents(point);
  if (cont <= CONTENTS_WATER) {
    watertype = cont;
    waterlevel = 1;
    point[2] = pmove.origin[2] + (player_mins[2] + player_maxs[2]) * 0.5;
    cont = PM_NQ_PointContents(point);
    if (cont <= CONTENTS_WATER) {
      waterlevel = 2;
      point[2] = pmove.origin[2] + 22; // view_ofs
      cont = PM_NQ_PointContents(point);
      if (cont <= CONTENTS_WATER) {
        waterlevel = 3;
      }
    }
  }

  return waterlevel > 1;
}

/**
 * sv_phys.ts ladderAhead: in a ladder volume with something solid just
 * ahead of the facing `yaw`.
 */
function ladderAheadOfPlayer(yaw: number): boolean {
  let inside = false;
  for (let i = 1; i < pmove.numphysent && !inside; i++) {
    const pe = pmove.physents[i];
    inside = pe.contents === CONTENTS_LADDER &&
      insidePhysent(pe, pmove.origin, true);
  }
  if (!inside) {
    return false;
  }

  const ahead = _nq_ladder_ahead;
  vectorCopy(pmove.origin, ahead);
  ahead[0] += 24 * Math.cos((Math.PI / 180) * yaw);
  ahead[1] += 24 * Math.sin((Math.PI / 180) * yaw);
  return PM_NQ_Move(pmove.origin, ahead, false).fraction < 1;
}

// SV_PointContents (WinQuake world.c): world hull 0, currents become water
function PM_NQ_PointContents(p: Vec3Read): number {
  const cont = PM_PointContents(p);
  if (cont <= CONTENTS_CURRENT_0 && cont >= CONTENTS_CURRENT_DOWN) {
    return CONTENTS_WATER;
  }
  return cont;
}

/**
 * SV_FlyMove (WinQuake sv_phys.c). Differs from PM_FlyMove: only allsolid
 * traps, original_velocity is refreshed after progress, a floor hit on a BSP
 * physent sets FL_ONGROUND, and the last vertical-plane hit is saved for
 * SV_WallFriction when savestep is true.
 */
function PM_NQ_FlyMove(time: number, savestep: boolean): number {
  const numbumps = 4;
  let blocked = 0;

  const original_velocity = _nq_original_velocity;
  const primal_velocity = _nq_primal_velocity;
  const new_velocity = _nq_new_velocity;
  const planes = _nq_planes;
  const end = _nq_end;
  vectorCopy(pmove.velocity, original_velocity);
  vectorCopy(pmove.velocity, primal_velocity);
  let numplanes = 0;

  let time_left = time;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    if (
      pmove.velocity[0] === 0 && pmove.velocity[1] === 0 &&
      pmove.velocity[2] === 0
    ) {
      break;
    }

    for (let i = 0; i < 3; i++) {
      end[i] = pmove.origin[i] + time_left * pmove.velocity[i];
    }

    const trace = PM_NQ_Move(pmove.origin, end, false);

    if (trace.allsolid) {
      // entity is trapped in another solid
      pmove.velocity.fill(0);
      return 3;
    }

    if (trace.fraction > 0) {
      // actually covered some distance
      vectorCopy(trace.endpos, pmove.origin);
      vectorCopy(pmove.velocity, original_velocity);
      numplanes = 0;
    }

    if (trace.fraction === 1) {
      break; // moved the entire distance
    }

    if (trace.plane.normal[2] > 0.7) {
      blocked |= 1; // floor
      // only SOLID_BSP ground counts: world and brush physents,
      // not other players (SOLID_SLIDEBOX) or box physents
      if (trace.ent >= 0 && pmove.physents[trace.ent].model != null) {
        pmove.onground = true;
      }
    }
    if (trace.plane.normal[2] === 0) {
      blocked |= 2; // step
      if (savestep) {
        vectorCopy(trace.plane.normal, _nq_steptrace_normal);
      }
    }

    time_left -= time_left * trace.fraction;

    // cliped to another plane
    if (numplanes >= MAX_CLIP_PLANES) {
      // this shouldn't really happen
      pmove.velocity.fill(0);
      return 3;
    }

    vectorCopy(trace.plane.normal, planes[numplanes]);
    numplanes++;

    // modify original_velocity so it parallels all of the clip planes
    let i;
    for (i = 0; i < numplanes; i++) {
      PM_ClipVelocity(original_velocity, planes[i], new_velocity, 1);
      let j;
      for (j = 0; j < numplanes; j++) {
        if (j !== i) {
          if (dotProduct(new_velocity, planes[j]) < 0) {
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
      vectorCopy(new_velocity, pmove.velocity);
    } else {
      // go along the crease
      if (numplanes !== 2) {
        pmove.velocity.fill(0);
        return 7;
      }
      crossProduct(planes[0], planes[1], _nq_dir);
      const d = dotProduct(_nq_dir, pmove.velocity);
      vectorScale(_nq_dir, d, pmove.velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny occilations in sloping corners
    if (dotProduct(pmove.velocity, primal_velocity) <= 0) {
      pmove.velocity.fill(0);
      return blocked;
    }
  }

  return blocked;
}

/**
 * SV_PushEntity (WinQuake sv_phys.c) for the player: trace the hull by
 * push and take the end position, even when the trace starts in solid.
 */
function PM_NQ_PushEntity(push: Vec3Read): pmtrace_t {
  vectorAdd(pmove.origin, push, _nq_end);
  const trace = PM_NQ_Move(pmove.origin, _nq_end, false);
  vectorCopy(trace.endpos, pmove.origin);
  return trace;
}

/**
 * SV_WallFriction (WinQuake sv_phys.c): extra friction when running into
 * a wall, based on the full-pitch view angle.
 */
function PM_NQ_WallFriction() {
  angleVectors(pmove.angles, forward, right, up);
  let d = dotProduct(_nq_steptrace_normal, forward);

  d += 0.5;
  if (d >= 0) {
    return;
  }

  // cut the tangential velocity
  const i = dotProduct(_nq_steptrace_normal, pmove.velocity);
  vectorScale(_nq_steptrace_normal, i, _nq_into);
  vectorSubtract(pmove.velocity, _nq_into, _nq_side);

  pmove.velocity[0] = _nq_side[0] * (1 + d);
  pmove.velocity[1] = _nq_side[1] * (1 + d);
}

/** SV_TryUnstick (WinQuake sv_phys.c) */
function PM_NQ_TryUnstick(oldvel: Vec3Read): number {
  const oldorg = _nq_unstick_oldorg;
  const dir = _nq_unstick_dir;
  vectorCopy(pmove.origin, oldorg);
  dir.fill(0);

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

    PM_NQ_PushEntity(dir);

    // retry the original move
    pmove.velocity[0] = oldvel[0];
    pmove.velocity[1] = oldvel[1];
    pmove.velocity[2] = 0;
    const clip = PM_NQ_FlyMove(0.1, false); // C passes its own steptrace

    if (
      Math.abs(oldorg[1] - pmove.origin[1]) > 4 ||
      Math.abs(oldorg[0] - pmove.origin[0]) > 4
    ) {
      return clip;
    }

    // go back to the original pos and try again
    vectorCopy(oldorg, pmove.origin);
  }

  pmove.velocity.fill(0);
  return 7; // still not moving
}

/**
 * SV_CheckStuck (WinQuake sv_phys.c): a player in solid goes back to
 * ent->v.oldorigin, the last origin this found clear, or else to the first
 * clear spot up to 17 units above and 1 to the side. SV_TestEntityPosition
 * is PM_TestPlayerPosition here.
 */
function PM_NQ_CheckStuck() {
  if (PM_TestPlayerPosition(pmove.origin)) {
    vectorCopy(pmove.origin, pmove.oldorigin);
    return;
  }

  const org = _nq_stuck_org;
  vectorCopy(pmove.origin, org);
  vectorCopy(pmove.oldorigin, pmove.origin);
  if (PM_TestPlayerPosition(pmove.origin)) {
    return; // Unstuck.
  }

  for (let z = 0; z < 18; z++) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        pmove.origin[0] = org[0] + i;
        pmove.origin[1] = org[1] + j;
        pmove.origin[2] = org[2] + z;
        if (PM_TestPlayerPosition(pmove.origin)) {
          return; // Unstuck.
        }
      }
    }
  }

  vectorCopy(org, pmove.origin); // player is stuck.
}

/** SV_WalkMove (WinQuake sv_phys.c) */
function PM_NQ_WalkMove() {
  const oldorg = _nq_oldorg;
  const oldvel = _nq_oldvel;

  // C leaves steptrace uninitialised; the server port zeroes it, and a
  // FlyMove trapped in solid returns 2 in its flags without writing it
  _nq_steptrace_normal.fill(0);

  // do a regular slide move unless it looks like you ran into a step
  const oldonground = pmove.onground;
  pmove.onground = false;

  vectorCopy(pmove.origin, oldorg);
  vectorCopy(pmove.velocity, oldvel);

  let clip = PM_NQ_FlyMove(frametime, true);

  if (!(clip & 2)) {
    return; // move didn't block on a step
  }

  if (!oldonground && waterlevel === 0) {
    return; // don't stair up while jumping
  }

  if (pmove.movetype !== PM_MOVETYPE_WALK) {
    return; // gibbed by a trigger
  }

  // sv_nostep is not known client-side; it defaults to 0

  if (pmove.waterjumptime > 0) {
    return; // FL_WATERJUMP
  }

  vectorCopy(pmove.origin, _nq_nosteporg);
  vectorCopy(pmove.velocity, _nq_nostepvel);

  // try moving up and forward to go up a step
  vectorCopy(oldorg, pmove.origin); // back to start pos

  _nq_upmove.fill(0);
  _nq_downmove.fill(0);
  _nq_upmove[2] = STEPSIZE;
  _nq_downmove[2] = -STEPSIZE + oldvel[2] * frametime;

  // move up
  PM_NQ_PushEntity(_nq_upmove);

  // move forward
  pmove.velocity[0] = oldvel[0];
  pmove.velocity[1] = oldvel[1];
  pmove.velocity[2] = 0;
  clip = PM_NQ_FlyMove(frametime, true);

  // check for stuckness, possibly due to the limited precision of floats
  // in the clipping hulls
  if (clip !== 0) {
    if (
      Math.abs(oldorg[1] - pmove.origin[1]) < 0.03125 &&
      Math.abs(oldorg[0] - pmove.origin[0]) < 0.03125
    ) {
      // stepping up didn't make any progress
      clip = PM_NQ_TryUnstick(oldvel);
    }
  }

  // extra friction based on view angle
  if (clip & 2) {
    PM_NQ_WallFriction();
  }

  // move down
  const downtrace = PM_NQ_PushEntity(_nq_downmove);

  if (downtrace.plane.normal[2] > 0.7) {
    // The C sets FL_ONGROUND here only if the *player* is SOLID_BSP,
    // which a player never is, so a step-up leaves the flag as the
    // fly moves left it.
  } else {
    // if the push down didn't end up on good ground, use the move without
    // the step up.  This happens near wall / slope combinations, and can
    // cause the player to hop up higher on a slope too steep to climb
    vectorCopy(_nq_nosteporg, pmove.origin);
    vectorCopy(_nq_nostepvel, pmove.velocity);
  }
}

/**
 * One NetQuake server frame for the player, in server order (Host_ServerFrame:
 * SV_RunClients, then SV_Physics). In: pmove.origin, velocity, angles (v_angle),
 * cmd, onground, waterlevel / watertype (-1 = recompute), entangles,
 * oldorigin, nqvalid, movedir, waterjumptime, oldbuttons, movetype. Out: the
 * same fields.
 *
 * Also in/out: teleporttime (seconds of teleport_time left) and punchangle.
 * They come from svc_playerinfo PF_TELEPORT and svc_clientdata, and tick down
 * here as they do on the server.
 *
 * entangles (ent->v.angles, which V_CalcRoll reads) and oldorigin (which
 * SV_CheckStuck goes back to) are never sent: they are carried from the
 * last predicted step, and until one has run (nqvalid false) this frame's
 * angles and the current origin stand in for them.
 *
 * NudgePosition runs first, as in QW pmove: PROTOCOL_ICARO sends origins in
 * eighths, and the rounding can leave a player that the server has clear
 * just inside a wall.
 *
 * Not modelled, because the client is never told the inputs:
 * 	- QC changes after the last update: to punchangle, teleport_time,
 * 	  velocity, or pausetime (PlayerPreThink stops the player while
 * 	  time < pausetime)
 * 	- fixangle: the server sends it as svc_setangle, which sets the view
 * 	  angles the next commands carry; nothing is predicted for it
 * 	- PlayerPreThink in noclip: CheckWaterJump and PlayerJump read a
 * 	  waterlevel SV_CheckWater no longer updates there, and the server
 * 	  doesn't send it
 * 	- sv_nostep (a server cvar _movevars doesn't carry; taken as 0)
 * 	- touch / impact functions, triggers
 * 	- dead players: CL_PredictMove does not predict them
 * 	- a progs.dat whose PlayerPreThink isn't id1's: this models id1's
 * 	  WaterMove drag, CheckWaterJump and PlayerJump
 */
function PM_NQ_PlayerMove() {
  if (pmove.movetype === PM_MOVETYPE_NOCLIP) {
    // SV_AirMove sets velocity to wishvel; SV_Physics_Client then
    // moves without clipping
    vectorCopy(pmove.cmd.angles, pmove.angles);
    if (pmove.waterlevel < 0) {
      waterlevel = 0;
      watertype = CONTENTS_EMPTY;
    } else {
      waterlevel = pmove.waterlevel;
      watertype = pmove.watertype;
    }
    onladder = false;
    PM_NQ_ClientThink();
    vectorMA(pmove.origin, frametime, pmove.velocity, pmove.origin);
    pmove.nqvalid = true;
    onground = pmove.onground ? 0 : -1;
    return;
  }

  NudgePosition();

  // v_angle is the command's angles
  vectorCopy(pmove.cmd.angles, pmove.angles);

  // last frame's SV_CheckWater result
  if (pmove.waterlevel < 0) {
    PM_NQ_CheckWater(pmove.angles[YAW]);
  } else {
    waterlevel = pmove.waterlevel;
    watertype = pmove.watertype;
    onladder = pmove.onladder;
  }

  if (pmove.nqvalid !== true) {
    vectorCopy(pmove.origin, pmove.oldorigin);
  }

  // SV_RunClients -> SV_ClientThink
  PM_NQ_ClientThink();

  // SV_Physics_Client -> QC PlayerPreThink

  // QC WaterMove: extra water drag,
  // self.velocity = self.velocity - 0.8*self.waterlevel*frametime*self.velocity
  if (waterlevel !== 0 && !(pmove.waterjumptime > 0)) {
    const scale = Math.fround(
      Math.fround(Math.fround(0.8) * waterlevel) * Math.fround(frametime),
    );
    for (let i = 0; i < 3; i++) {
      pmove.velocity[i] -= Math.fround(scale * pmove.velocity[i]);
    }
  }

  if (waterlevel === 2) {
    PM_NQ_CheckWaterJump();
  }

  if (pmove.cmd.buttons & BUTTON_JUMP) {
    PM_NQ_PlayerJump();
  } else {
    pmove.oldbuttons &= ~BUTTON_JUMP; // FL_JUMPRELEASED
  }

  // SV_Physics_Client

  // SV_CheckVelocity (QuakeSpasm's NaN checks, without the per-frame print)
  for (let i = 0; i < 3; i++) {
    if (Number.isNaN(pmove.velocity[i])) {
      pmove.velocity[i] = 0;
    }
    if (Number.isNaN(pmove.origin[i])) {
      pmove.origin[i] = 0;
    }
    if (pmove.velocity[i] > movevars.maxvelocity) {
      pmove.velocity[i] = movevars.maxvelocity;
    } else if (pmove.velocity[i] < -movevars.maxvelocity) {
      pmove.velocity[i] = -movevars.maxvelocity;
    }
  }

  if (pmove.movetype === PM_MOVETYPE_FLY) {
    PM_NQ_FlyMove(frametime, false);
  } else {
    // MOVETYPE_WALK
    if (
      !PM_NQ_CheckWater(pmove.entangles[YAW]) && !(pmove.waterjumptime > 0) &&
      !onladder
    ) {
      pmove.velocity[2] -= movevars.entgravity * movevars.gravity * frametime; // SV_AddGravity
    }

    PM_NQ_CheckStuck();
    PM_NQ_WalkMove();
  }

  pmove.waterlevel = waterlevel;
  pmove.onladder = onladder;
  pmove.watertype = watertype;
  pmove.nqvalid = true;
  onground = pmove.onground ? 0 : -1;
}

/**
 * Best guess at FL_ONGROUND for a state the server did not report it for
 * (other players): standing on a BSP physent within one unit, and not
 * moving up fast (the PM_CatagorizePosition test).
 */
export function PM_NQ_CheckGround(
  origin: Vec3Read,
  velocity: Vec3Read,
): boolean {
  if (velocity[2] > 180) {
    return false;
  }

  _nq_point[0] = origin[0];
  _nq_point[1] = origin[1];
  _nq_point[2] = origin[2] - 1;

  const tr = PM_PlayerMove(origin, _nq_point);
  if (tr.fraction === 1 || tr.plane.normal[2] < 0.7) {
    return false;
  }

  return tr.ent >= 0 && pmove.physents[tr.ent].model != null;
}

/**
 * Returns with origin, angles, and velocity modified in place.
 *
 * Numtouch and touchindex[] will be set if any of the physents
 * were contacted during the move.
 */
export function PlayerMove(): void {
  frametime = pmove.cmd.msec * 0.001;
  pmove.numtouch = 0;

  if (pmove.nqphysics === true && pmove.spectator !== true) {
    PM_NQ_PlayerMove();
    // sv.time advances by one frame; teleport_time stays put
    if (pmove.teleporttime > 0) {
      pmove.teleporttime -= frametime;
      if (pmove.teleporttime < 0) {
        pmove.teleporttime = 0;
      }
    }
    return;
  }

  angleVectors(pmove.angles, forward, right, up);

  if (pmove.spectator) {
    SpectatorMove();
    return;
  }

  NudgePosition();

  // take angles directly from command
  vectorCopy(pmove.cmd.angles, pmove.angles);

  // set onground, watertype, and waterlevel
  PM_CatagorizePosition();

  if (waterlevel === 2) {
    CheckWaterJump();
  }

  if (pmove.velocity[2] < 0) {
    pmove.waterjumptime = 0;
  }

  if (pmove.cmd.buttons & BUTTON_JUMP) {
    JumpButton();
  } else {
    pmove.oldbuttons &= ~BUTTON_JUMP;
  }

  PM_Friction();

  if (waterlevel >= 2) {
    PM_WaterMove();
  } else {
    PM_AirMove();
  }

  // set onground, watertype, and waterlevel for final spot
  PM_CatagorizePosition();
}

export function Pmove_Init(): void {
  PM_InitBoxHull();
}

INPUT_RegisterPort({ movevars });
