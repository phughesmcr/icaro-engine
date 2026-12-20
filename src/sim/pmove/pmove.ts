// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// Shared player movement physics for client-side prediction
// This code runs identically on both client and server

import {
  angleVectors,
  crossProduct,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorAngles,
  vectorCopy,
  vectorLength,
  vectorMA,
  vectorNormalize,
  vectorScale,
  vectorSubtract,
} from "../mathlib.ts";
import type { Vec3Read, Vec3Write } from "../mathlib.ts";
import {
  capAcceleratedSpeed,
  nqAccelerate,
  nqAirAccelerate,
  nqDropPunchAngle,
  nqFriction,
  nqFrictionProbe,
  nqNoclipMove,
  nqWaterMove,
  nqWishVelocity,
} from "../nq_move.ts";
import { nqFlyMove, type NqMover } from "../nq_phys.ts";
import { NQFIX_MAXVELOCITY_LENGTH } from "../phys_cvars.ts";
import { Hull, HullTree, type Model } from "../model/types.ts";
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
import { brushBlocks, PITCH, ROLL, STEPSIZE, YAW } from "../limits.ts";
import { clampVelocity } from "../check_velocity.ts";
import { portalCSG } from "../portal.ts";

// Movement constants
export const BUTTON_JUMP = 2;
/**
 * `.pmove_flags`, where runstandardplayerphysics (#347) keeps an edict's
 * state: the jump is still held from the last move, and the move was on a
 * ladder
 * @see Quakespasm-Spiked Quake/pmove.h PMF_JUMP_HELD
 */
export const PMF_JUMP_HELD = 1;
export const PMF_LADDER = 2;
const STOP_EPSILON = 0.1;
const MAX_CLIP_PLANES = 5;
const DIST_EPSILON = 0.03125; // 1/32 epsilon for floating point

// Player bounds
/** @see QW/client/pmove.c player_mins */
export const playerMins = new Float32Array([-16, -16, -24]);
/** @see QW/client/pmove.c player_maxs */
export const playerMaxs = new Float32Array([16, 16, 32]);

// Cached buffers to avoid per-call allocations (Golden Rule #4)
const _nqLadderAhead = new Float32Array(3);
const _pmFlymoveOriginalVelocity = new Float32Array(3);
const _pmFlymovePrimalVelocity = new Float32Array(3);
const _pmFlymoveEnd = new Float32Array(3);
const _pmFlymoveDir = new Float32Array(3);
const _pmFlymovePlanes: Float32Array[] = [];
for (let i = 0; i < MAX_CLIP_PLANES; i++) {
  _pmFlymovePlanes[i] = new Float32Array(3);
}

// pmRecursiveHullCheck's `mid` is recursive: one scratch vector per depth
const _pmHullmidPool: Float32Array[] = [];
const _pmTestposMins = new Float32Array(3);
const _pmTestposMaxs = new Float32Array(3);
const _pmTestposTest = new Float32Array(3);
const _pmMoveMins = new Float32Array(3);
const _pmMoveMaxs = new Float32Array(3);
const _pmMoveOffset = new Float32Array(3);
const _pmMoveStartL = new Float32Array(3);
const _pmMoveEndL = new Float32Array(3);
const _pmUnstickOrigin = new Float32Array(3);
const _pmUnstickDest = new Float32Array(3);
const _pmUnstickAhead = new Float32Array(3);
const _pmFrictionStart = new Float32Array(3);
const _pmFrictionStop = new Float32Array(3);
const _pmWatermoveWishvel = new Float32Array(3);
const _pmWatermoveWishdir = new Float32Array(3);
const _pmWatermoveDest = new Float32Array(3);
const _pmWatermoveStart = new Float32Array(3);
const _pmGroundmoveDest = new Float32Array(3);
const _pmGroundmoveOriginal = new Float32Array(3);
const _pmGroundmoveOriginalvel = new Float32Array(3);
const _pmGroundmoveDown = new Float32Array(3);
const _pmGroundmoveDownvel = new Float32Array(3);
const _pmGroundmoveUp = new Float32Array(3);
const _pmAirmoveWishvel = new Float32Array(3);
const _pmAirmoveWishdir = new Float32Array(3);
const _pmCatposPoint = new Float32Array(3);
const _pmWaterjumpFlatforward = new Float32Array(3);
const _pmWaterjumpSpot = new Float32Array(3);
const _pmWaterjumpSpot2 = new Float32Array(3);
const _pmNudgeBase = new Float32Array(3);
const _pmNudged = new Float32Array(3);
const _pmNudgeSign = [0, -1, 1];

// pmUnroundOrigin's steps along each axis, within half a wire step (1/16)
// of the origin received, and its candidates, nearest first
const UNROUND_CLEARANCE = 1 / 32; // SV_RecursiveHullCheck's DIST_EPSILON
const UNROUND_STEPS = [0, 1, -1, 2, -2];
const _unroundCandidates: number[][] = [];
for (const x of UNROUND_STEPS) {
  for (const y of UNROUND_STEPS) {
    for (const z of UNROUND_STEPS) {
      _unroundCandidates.push([x, y, z]);
    }
  }
}
_unroundCandidates.sort((a, b) =>
  Math.abs(a[0]) + Math.abs(a[1]) + Math.abs(a[2]) - Math.abs(b[0]) -
  Math.abs(b[1]) - Math.abs(b[2])
);
const _unroundPoint = new Float32Array(3);
const _pmSpectatorWishvel = new Float32Array(3);
const _pmSpectatorWishdir = new Float32Array(3);

/**
 * Movement variables (sent from server, used for physics); each side owns
 * one, from createMovevars
 * @see QW/client/pmove.h movevars_t
 */
export interface Movevars {
  gravity: number;
  stopspeed: number;
  maxspeed: number;
  spectatormaxspeed: number;
  accelerate: number;
  airaccelerate: number;
  wateraccelerate: number;
  friction: number;
  waterfriction: number;
  entgravity: number;
  edgefriction: number;
  maxvelocity: number;
  altnoclip: number;
  gameplayfix: number;
  bunnyspeedcap: number;
  rollangle: number;
  rollspeed: number;
  waterdrag: number;
}

/** Movevars at QW's and WinQuake's defaults, for one side to own */
export const createMovevars = (): Movevars => ({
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
  // extra arguments (see clMovevarsF).
  edgefriction: 2, // edgefriction (sv_phys.c)
  maxvelocity: 2000, // sv_maxvelocity (sv_phys.c)
  altnoclip: 0, // sv_altnoclip (johnfitz, sv_user.c); 0 is id's noclip
  // The NQFIX_* mask of the server's sv_gameplayfix_* movement options
  // (phys_cvars.ts); 0 is Quake's own physics, as a server that sends none
  gameplayfix: 0,
  bunnyspeedcap: 0, // pm_bunnyspeedcap (physics.ts); 0 is off
  rollangle: 2, // cl_rollangle (view.c), read by V_CalcRoll in SV_ClientThink
  rollspeed: 200, // cl_rollspeed (view.c)
  // id1 QuakeC WaterMove's drag per water level, for the QW arm to predict:
  // 0.8 when the server saw the progs apply it, else 0. The server's own
  // movevars keep 0, as its QuakeC has already dragged the velocity.
  waterdrag: 0,
});

// Movetypes understood by the NetQuake-physics mode (server.h values)
export const PM_MOVETYPE_WALK = 3;
export const PM_MOVETYPE_FLY = 5;
export const PM_MOVETYPE_NOCLIP = 8;

/**
 * QW pmplane_t: a trace's impact plane
 * @see QW/client/pmove.h pmplane_t
 */
interface PmPlane {
  normal: Float32Array;
  dist: number;
}

// Trace result structure
/** @see QW/client/pmove.h pmtrace_t */
export class PmTrace {
  declare allsolid: boolean; // if true, plane is not valid
  declare startsolid: boolean; // if true, the initial point was in a solid area
  declare inopen: boolean;
  declare inwater: boolean;
  declare fraction: number; // time completed, 1.0 = didn't hit anything
  declare endpos: Float32Array; // final position
  declare plane: PmPlane; // surface normal at impact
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

// Cached PmTrace buffers (must be after class definition)
const _pmMoveTotal = new PmTrace();
const _pmMoveTrace = new PmTrace();
const _pmNqTotal = new PmTrace();
const _pmNqTrace = new PmTrace();
const _pmPointStartL = new Float32Array(3);
const _pmPointEndL = new Float32Array(3);

// Physics entity (world + other players/entities to collide with)
/** @see QW/client/pmove.h physent_t */
class PhysEnt {
  declare origin: Float32Array;
  declare model: Model | null; // only for bsp models
  declare mins: Float32Array; // only for non-bsp models
  declare maxs: Float32Array;
  declare info: number; // for client or server to identify
  declare contents: number; // a negative skin's contents volume, else 0
  /**
   * FTE's SOLID_PORTAL: the physent cuts a hole in the world (physents[0])
   * and is clipped by the player's origin only, so its model or box sits
   * behind the hole. Portals come after every other physent.
   */
  declare isportal: boolean;
  /** A portal's facing (FTE's physent angles) */
  declare angles: Float32Array;
  /** A portal's hole, units square: its .impulse, as the server's */
  declare size: number;

  constructor() {
    this.origin = new Float32Array(3);
    this.model = null; // BSP model for collision
    this.mins = new Float32Array(3);
    this.maxs = new Float32Array(3);
    this.info = 0;
    this.contents = 0;
    this.isportal = false;
    this.angles = new Float32Array(3);
    this.size = 0;
  }
}

/**
 * A side's camera_transform for its portals (FTE's QuakeC callback): moves
 * `org` from the portal whose physent info is `info` to its partner, and
 * turns `a`, `b` and `c` as directions, all in place; `angles` is the
 * player's view, for the callback to read. False, with nothing changed,
 * when the portal has none: the player is not moved through.
 *
 * It runs inside a move. It must not start another (pmMoveRunning), and it
 * must not allocate: it runs only when a trace reaches a portal.
 * @see FTEQW engine/common/pmove.c PM_PortalTransform
 */
export type PortalTransform = (
  info: number,
  org: Float32Array,
  angles: Float32Array,
  a: Float32Array,
  b: Float32Array,
  c: Float32Array,
) => boolean;

/** QW usercmd_t as pmove reads it */
export interface PmUsercmd {
  msec: number;
  angles: Float32Array;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  buttons: number;
}

/**
 * The categorize results a move keeps from one call to the next: QW
 * pmove.c's file statics, which each PlayerMove now owns
 * @see QW/client/pmove.c onground
 */
interface PmWork {
  /**
   * -1 = in air, >= 0 = entity index we're standing on
   * @see QW/client/pmove.c onground
   */
  onground: number;
  /**
   * 0 = not in water, 1 = feet, 2 = waist, 3 = eyes
   * @see QW/client/pmove.c waterlevel
   */
  waterlevel: number;
  /** @see QW/client/pmove.c watertype */
  watertype: number;
  /** A ladder at the player's feet: not in QW; the NetQuake arms' ladder test */
  onladder: boolean;
  /** @see QW/client/pmove.c frametime */
  frametime: number;
}

/**
 * QW playermove_t, plus the NetQuake-physics edict state
 * @see QW/client/pmove.h playermove_t
 */
export interface PlayerMove {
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
  nqvalid: boolean;
  movedir: Float32Array;
  teleporttime: number;
  punchangle: Float32Array;
  numphysent: number;
  physents: PhysEnt[];
  cmd: PmUsercmd;
  numtouch: number;
  touchindex: number[];
  work: PmWork;
  /**
   * The side's camera_transform, or null for a side that moves through no
   * portals; pmAddWorldPhysents lists portals only for a state that has one
   */
  portalTransform: PortalTransform | null;
  /**
   * Out: the move went through a portal, and angles are the view turned by
   * the crossing (FTE's pmove.angles), for the side to apply
   */
  crossedPortal: boolean;
}

// QW has 32 physents; NQ maps put far more solid entities (monsters) in
// view, and clSetSolidEntities adds them all.
export const MAX_PHYSENTS = 128;

/**
 * A player move state, for one side to own: the client's prediction now,
 * the server's from stage 5's pmove driver
 */
export function createPlayerMove(): PlayerMove {
  const pm: PlayerMove = {
    sequence: 0,

    // Player state
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    velocity: new Float32Array(3),
    oldbuttons: 0,
    waterjumptime: 0,
    dead: false,
    spectator: false,

    // NetQuake-physics mode (see pmNQPlayerMove). When true, PlayerMove
    // runs one NetQuake server frame for a NOCLIP or FLY player instead of
    // QW pmove; a WALK player takes QW pmove either way.
    // These fields carry the edict state NQ keeps between frames:
    nqphysics: false,
    movetype: PM_MOVETYPE_WALK,
    onground: false, // FL_ONGROUND, in and out
    waterlevel: -1, // ent->v.waterlevel from the last svCheckWater; -1 = unknown
    watertype: CONTENTS_EMPTY,
    onladder: false, // as waterlevel, of which it is part
    entangles: new Float32Array(3), // ent->v.angles from the last svClientThink
    nqvalid: false, // entangles come from a predicted step
    movedir: new Float32Array(3), // ent->v.movedir, set by QC checkWaterJump
    teleporttime: 0, // seconds left of ent->v.teleport_time (teleport back-move lock)
    punchangle: new Float32Array(3), // ent->v.punchangle

    // World state - physics entities to collide with
    numphysent: 0,
    physents: [], // Array of PhysEnt, [0] is world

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

    work: {
      onground: -1,
      waterlevel: 0,
      watertype: CONTENTS_EMPTY,
      onladder: false,
      frametime: 0,
    },

    portalTransform: null,
    crossedPortal: false,
  };
  for (let i = 0; i < MAX_PHYSENTS; i++) {
    pm.physents.push(new PhysEnt());
    pm.touchindex.push(0);
  }
  return pm;
}

/**
 * Empties pm's physents at a map change, so that none keeps a model of the
 * last map, and with it the whole map, in memory.
 */
export function pmClearPhysents(pm: PlayerMove): void {
  pm.numphysent = 0;
  for (let i = 0; i < pm.physents.length; i++) {
    pm.physents[i].model = null;
    pm.physents[i].isportal = false;
  }
}

// The move in progress. Each exported function that reads or writes the
// move state binds its caller's PlayerMove and Movevars here with pmBind on
// entry, and binds back what was there before on return, so client and
// server each own their state and never see the other's. Between calls they
// hold an idle state that no caller owns.
//
// Reentrancy: while bound, the code runs only this module and nq_phys.ts
// (through PM_NQ_MOVER), and the state's portalTransform when a trace
// reaches a portal. That runs QuakeC on the server (FTE's camera_transform),
// so a callback could reach runstandardplayerphysics (#347): it tests
// pmMoveRunning and moves nothing, and playerMove itself returns at once if
// entered again. Nothing else in a move calls an exported function of this
// module (the internal calls use the unexported functions).
let pmove: PlayerMove = createPlayerMove();
let movevars: Movevars = createMovevars();

// pmove.work, held in module variables while bound, as QW's file statics
let onground = -1;
let waterlevel = 0;
let watertype = CONTENTS_EMPTY;
let onladder = false;
let frametime = 0;
/** A walking jump that waits for the move's friction and acceleration */
let jumpPending = false;
/**
 * The bound state's first portal physent, numphysent for none. pmBind sets
 * it: only the portals after the last physent that isn't one count, so a
 * side must list its portals last.
 */
let firstPortal = 0;
/** Whether a playerMove is running (pmMoveRunning) */
let moving = false;

/** Stores the bound state's work, then binds state and vars and loads it */
function pmBind(state: PlayerMove, vars: Movevars): void {
  const work = pmove.work;
  work.onground = onground;
  work.waterlevel = waterlevel;
  work.watertype = watertype;
  work.onladder = onladder;
  work.frametime = frametime;
  pmove = state;
  movevars = vars;
  const next = state.work;
  onground = next.onground;
  waterlevel = next.waterlevel;
  watertype = next.watertype;
  onladder = next.onladder;
  frametime = next.frametime;
  let first = state.numphysent;
  while (first > 1 && state.physents[first - 1].isportal) first--;
  firstPortal = first;
}

const forward = new Float32Array(3);
const right = new Float32Array(3);
const up = new Float32Array(3);

/** The entity index the last move stood on, or -1 in the air */
export function pmGetOnGround(state: PlayerMove): number {
  return state.work.onground;
}
/** The contents at the last move's feet */
export function pmGetWaterType(state: PlayerMove): number {
  return state.work.watertype;
}
/** The water level at the last move's end: 0 to 3, as NetQuake's */
export function pmGetWaterLevel(state: PlayerMove): number {
  return state.work.waterlevel;
}
/** Whether the last QW-arm move was on a ladder */
export function pmGetOnLadder(state: PlayerMove): boolean {
  return state.work.onladder;
}

// Box hull for non-BSP collision (other players)
/** @see QW/client/pmovetst.c box_hull */
const boxHull = new Hull();
const boxTree = new HullTree(6);
boxHull.tree = boxTree;
boxHull.lastclipnode = 5;

/**
 * Set up the planes and clipnodes so that the six floats of a bounding box
 * can just be stored out and get a proper Hull structure.
 * @see QW/client/pmovetst.c PM_InitBoxHull
 */
export function pmInitBoxHull(): void {
  boxTree.setBox();
}

// Icaro: built at load as well as by pmoveInit (QW builds it only in
// Pmove_Init). Unbuilt, every child is node 0, so a trace against a box loops
// for ever: a test run alone, or a caller that hasn't run pmoveInit, hung.
pmInitBoxHull();

/**
 * To keep everything totally uniform, bounding boxes are turned into small
 * BSP trees instead of being compared directly.
 * @see QW/client/pmovetst.c PM_HullForBox
 */
export function pmHullForBox(mins: Vec3Read, maxs: Vec3Read): Hull {
  boxTree.dist[0] = maxs[0];
  boxTree.dist[1] = mins[0];
  boxTree.dist[2] = maxs[1];
  boxTree.dist[3] = mins[1];
  boxTree.dist[4] = maxs[2];
  boxTree.dist[5] = mins[2];

  return boxHull;
}

// pmHullPointContents
function pmTreePointContents(
  tree: HullTree,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p: Vec3Read,
): number {
  const p0 = p[0], p1 = p[1], p2 = p[2];
  const type = tree.type, dist = tree.dist, normal = tree.normal;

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
      num = tree.child1[num];
    } else {
      num = tree.child0[num];
    }
  }

  return num;
}

/** @see QW/client/pmovetst.c PM_HullPointContents */
export function pmHullPointContents(
  hull: Hull,
  num: number,
  p: Vec3Read,
): number {
  return pmTreePointContents(
    hull.tree!,
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p,
  );
}

/** @see QW/client/pmovetst.c PM_PointContents */
function pointContents(p: Vec3Read): number {
  if (pmove.numphysent === 0 || pmove.physents[0].model == null) {
    return CONTENTS_EMPTY;
  }

  // water, slime, lava or sky brush entities, as world.ts svEntityContents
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
  return pmHullPointContents(hull, hull.firstclipnode, p);
}

// pmRecursiveHullCheck
//
// The C recurses for every branch; the cases that end in a tail call (both
// points on one side, passing the node) loop here instead.
function pmTreeHullCheck(
  tree: HullTree,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: PmTrace,
  depth: number,
): boolean {
  const type = tree.type, dist = tree.dist, normal = tree.normal;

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
      num = tree.child0[num];
      continue;
    }
    if (t1 < 0 && t2 < 0) {
      num = tree.child1[num];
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
    let mid = _pmHullmidPool[depth];
    if (mid === undefined) {
      mid = _pmHullmidPool[depth] = new Float32Array(3);
    }
    mid[0] = p1[0] + frac * (p2[0] - p1[0]);
    mid[1] = p1[1] + frac * (p2[1] - p1[1]);
    mid[2] = p1[2] + frac * (p2[2] - p1[2]);

    const side = (t1 < 0) ? 1 : 0;
    const near = side === 0 ? tree.child0[num] : tree.child1[num];
    const far = side === 0 ? tree.child1[num] : tree.child0[num];

    // move up to the node
    if (
      !pmTreeHullCheck(
        tree,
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
      pmTreePointContents(tree, firstclipnode, lastclipnode, far, mid) !==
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
      pmTreePointContents(
        tree,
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

/** @see QW/client/pmovetst.c PM_RecursiveHullCheck */
export function pmRecursiveHullCheck(
  hull: Hull,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: PmTrace,
): boolean {
  return pmTreeHullCheck(
    hull.tree!,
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
  pe: PhysEnt,
  pos: Vec3Read,
  playerBox: boolean,
): boolean {
  let hull;
  if (pe.model != null) {
    hull = pe.model.hulls[playerBox ? 1 : 0];
  } else {
    vectorSubtract(
      pe.mins,
      playerBox ? playerMaxs : vec3Origin,
      _pmTestposMins,
    );
    vectorSubtract(
      pe.maxs,
      playerBox ? playerMins : vec3Origin,
      _pmTestposMaxs,
    );
    hull = pmHullForBox(_pmTestposMins, _pmTestposMaxs);
  }

  vectorSubtract(pos, pe.origin, _pmTestposTest);
  return pmHullPointContents(hull, hull.firstclipnode, _pmTestposTest) ===
    CONTENTS_SOLID;
}

/** Whether the last testPlayerPosition passed only through a portal's hole */
let testInHole = false;

/**
 * Returns false if the given player position is not valid (in solid). A
 * position in a portal's hole is valid; one whose origin is inside a portal's
 * model or box is not, unless `ignorePortals`. Sets testInHole.
 *
 * Deviation: FTE cuts the holes out of every brush physent; here only out of
 * the world, as the server's traces do (world.ts svClipToPortals), so a door
 * in a hole still blocks.
 * @see QW/client/pmovetst.c PM_TestPlayerPosition
 * @see FTEQW engine/common/pmovetst.c PM_TestPlayerPosition
 */
function testPlayerPosition(pos: Vec3Read, ignorePortals = false): boolean {
  testInHole = false;
  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // get the clipping hull
    let hull;
    if (pe.isportal) {
      if (ignorePortals) continue;
      hull = portalHull(pe);
    } else if (pe.model != null) {
      hull = pe.model.hulls[1]; // hull 1 is player-sized
    } else {
      vectorSubtract(pe.mins, playerMaxs, _pmTestposMins);
      vectorSubtract(pe.maxs, playerMins, _pmTestposMaxs);
      hull = pmHullForBox(_pmTestposMins, _pmTestposMaxs);
    }

    vectorSubtract(pos, pe.origin, _pmTestposTest);

    if (
      pmHullPointContents(hull, hull.firstclipnode, _pmTestposTest) ===
        CONTENTS_SOLID
    ) {
      if (i === 0 && inPortalHole(pos)) {
        testInHole = true;
        continue;
      }
      return false;
    }
  }

  return true;
}

/**
 * The hull a portal physent is clipped by, with the player's origin only:
 * its model's point hull, or its box.
 *
 * Deviation: FTE grows a portal with no model by the player's box, as any
 * box, and so does the server here (world.ts svClipMoveToEntity). The
 * player then stops before the portal's plane and can't pass; FTE's comment
 * on SOLID_PORTAL says that traces against a portal are point-sized.
 */
function portalHull(pe: PhysEnt): Hull {
  if (pe.model !== null && pe.model.hulls[0] !== undefined) {
    return pe.model.hulls[0];
  }
  return pmHullForBox(pe.mins, pe.maxs);
}

const _pmHoleTrace = {
  allsolid: true,
  startsolid: true,
  fraction: 1,
  endpos: new Float32Array(3),
  plane: { normal: new Float32Array(3), dist: 0 },
};

/**
 * Whether a portal's hole takes the player's box at pos out of the world
 * @see FTEQW engine/common/pmovetst.c PM_TestPlayerPosition
 */
function inPortalHole(pos: Vec3Read): boolean {
  for (let j = firstPortal; j < pmove.numphysent; j++) {
    const pe = pmove.physents[j];
    const t = _pmHoleTrace;
    t.allsolid = true;
    t.startsolid = true;
    t.fraction = 1;
    vectorCopy(pos, t.endpos);
    portalCSG(
      pe.origin,
      pe.angles,
      pe.size,
      playerMins,
      playerMaxs,
      pos,
      pos,
      t,
      DIST_EPSILON,
    );
    if (!t.allsolid) return true;
  }
  return false;
}

/**
 * Cuts the portals' holes out of the world's trace, physents[0]'s, of the box
 * mins..maxs from start to end. Returns the physent of the portal the trace
 * now ends at, or -1.
 *
 * Deviation: FTE cuts its trace so far at each portal's turn, after the
 * other physents, so a door in a hole lets a trace through. Here the world's
 * trace is cut before any is merged, as the server's are (world.ts
 * svMoveInto).
 * @see FTEQW engine/common/pmovetst.c PM_PlayerTrace
 */
function cutPortalHoles(
  mins: Vec3Read,
  maxs: Vec3Read,
  start: Vec3Read,
  end: Vec3Read,
  trace: PmTrace,
  backoff: number,
): number {
  let hit = -1;
  for (let j = firstPortal; j < pmove.numphysent; j++) {
    const pe = pmove.physents[j];
    if (
      portalCSG(
        pe.origin,
        pe.angles,
        pe.size,
        mins,
        maxs,
        start,
        end,
        trace,
        backoff,
      )
    ) {
      hit = j;
    } else if (trace.fraction === 1 && !trace.startsolid) {
      hit = -1; // let through: it hits nothing (world.ts svClipToPortals)
    }
  }
  return hit;
}

/**
 * Trace player from start to end, returns trace result
 * @see QW/client/pmovetst.c PM_PlayerMove
 */
function tracePlayerMove(start: Vec3Read, end: Vec3Read): PmTrace {
  const total = _pmMoveTotal;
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
    if (pe.isportal) {
      hull = portalHull(pe);
    } else if (pe.model != null) {
      hull = pe.model.hulls[1];
    } else {
      vectorSubtract(pe.mins, playerMaxs, _pmMoveMins);
      vectorSubtract(pe.maxs, playerMins, _pmMoveMaxs);
      hull = pmHullForBox(_pmMoveMins, _pmMoveMaxs);
    }

    const offset = _pmMoveOffset;
    vectorCopy(pe.origin, offset);

    const startL = _pmMoveStartL;
    const endL = _pmMoveEndL;
    vectorSubtract(start, offset, startL);
    vectorSubtract(end, offset, endL);

    // fill in a default trace
    const trace = _pmMoveTrace;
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
    pmRecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      startL,
      endL,
      trace,
    );

    // don't let the world stop the player inside a portal's hole
    let hit = i;
    if (i === 0 && firstPortal < pmove.numphysent) {
      const portal = cutPortalHoles(
        playerMins,
        playerMaxs,
        startL,
        endL,
        trace,
        DIST_EPSILON,
      );
      if (portal !== -1) hit = portal;
    }

    if (trace.allsolid) {
      trace.startsolid = true;
    }
    if (pe.isportal) {
      // portals never block a trace that starts in them, which would loop
      trace.startsolid = false;
      trace.allsolid = false;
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
      total.ent = hit;
    }
  }

  return total;
}

/**
 * tracePlayerMove for a test that moves nothing: the ground, an edge, room
 * ahead. A portal it reaches is not hit: the player goes on into it (a
 * player within a unit of a floor portal's plane isn't on the ground).
 *
 * Deviation: FTE's categorize trace is PM_PlayerTracePortals, which can turn
 * the velocity and view of a player who doesn't move; here only a move that
 * goes into the portal crosses it.
 * @see FTEQW engine/common/pmove.c PM_CategorizePosition
 */
function tracePlayerProbe(start: Vec3Read, end: Vec3Read): PmTrace {
  const trace = tracePlayerMove(start, end);
  if (trace.ent < 0 || !pmove.physents[trace.ent].isportal) return trace;
  trace.allsolid = false;
  trace.startsolid = false;
  trace.fraction = 1;
  trace.ent = -1;
  vectorCopy(end, trace.endpos);
  trace.plane.normal.fill(0);
  trace.plane.dist = 0;
  return trace;
}

/** C's struct assignment ( a = b ) for pmtrace_t */
function pmTraceCopy(src: PmTrace, dst: PmTrace): void {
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

const _pmPortalFirst = new PmTrace();
const _pmPortalFrom = new Float32Array(3);
const _pmPortalRest = new Float32Array(3);
const _pmPortalOrg = new Float32Array(3);
const _pmPortalVel = new Float32Array(3);
const _pmPortalMove = new Float32Array(3);
const _pmPortalUp = new Float32Array(3);
const _pmPortalF = new Float32Array(3);
const _pmPortalR = new Float32Array(3);
const _pmPortalU = new Float32Array(3);
const _pmPortalAng = new Float32Array(3);
const _pmPortalExitF = new Float32Array(3);
const _pmPortalExitR = new Float32Array(3);
const _pmPortalExitU = new Float32Array(3);
/** pmove's gravity direction, which Quake's never changes: FTE's default */
const PORTAL_GRAVITY = new Float32Array([0, 0, -1]);

/**
 * The fraction of the move the last tracePlayerPortals went before it went
 * through a portal, or -1 if it didn't
 */
let tookPortal = -1;
/** Crossings in the bound move: a step's caller tests it for a change */
let crossings = 0;

/** Rounds each axis to the 1/8 unit, as FTE does a portal's exit */
function roundEighth(v: Float32Array): void {
  for (let i = 0; i < 3; i++) v[i] = Math.floor(v[i] * 8 + 0.5) / 8;
}

/**
 * Moves an exit origin into the hole of the portal it came out on, so the
 * box fits: inside each edge by 24 units, as the hole is cut (portal.ts).
 * That portal is the nearest whose plane is within a unit and whose centre
 * is within half its size and the entry's of the point, across (two portals
 * on one floor share a plane); entry itself only if no other is.
 *
 * Not in FTE, whose pmove holes are all 128 square: with each hole its own
 * size, a player who enters one near its edge would not fit the other at the
 * same place, and FTE refuses the crossing.
 */
function moveIntoExitHole(o: Float32Array, entry: PhysEnt): void {
  let best = -1;
  let bestDist = Infinity;
  let self = -1;
  for (let j = firstPortal; j < pmove.numphysent; j++) {
    const pe = pmove.physents[j];
    angleVectors(pe.angles, _pmPortalExitF, _pmPortalExitR, _pmPortalExitU);
    const dx = o[0] - pe.origin[0];
    const dy = o[1] - pe.origin[1];
    const dz = o[2] - pe.origin[2];
    const plane = dx * _pmPortalExitF[0] + dy * _pmPortalExitF[1] +
      dz * _pmPortalExitF[2];
    if (Math.abs(plane) > 1) continue;
    // a point a hole could have sent here: not across the map
    const reach = (pe.size + entry.size) / 2;
    const right = dx * _pmPortalExitR[0] + dy * _pmPortalExitR[1] +
      dz * _pmPortalExitR[2];
    const up = dx * _pmPortalExitU[0] + dy * _pmPortalExitU[1] +
      dz * _pmPortalExitU[2];
    if (!(Math.abs(right) <= reach && Math.abs(up) <= reach)) continue;
    if (pe === entry) {
      self = j;
      continue;
    }
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestDist) {
      best = j;
      bestDist = d;
    }
  }
  if (best === -1) best = self;
  if (best === -1) return;
  const pe = pmove.physents[best];
  // a margin over the 1/8 unit the exit is rounded to
  const limit = pe.size / 2 - 24 - 0.25;
  if (!(limit > 0)) return; // no box fits
  angleVectors(pe.angles, _pmPortalExitF, _pmPortalExitR, _pmPortalExitU);
  for (let axis = 0; axis < 2; axis++) {
    const dir = axis === 0 ? _pmPortalExitR : _pmPortalExitU;
    const off = (o[0] - pe.origin[0]) * dir[0] +
      (o[1] - pe.origin[1]) * dir[1] + (o[2] - pe.origin[2]) * dir[2];
    const by = off > limit ? limit - off : off < -limit ? -limit - off : 0;
    if (by !== 0) vectorMA(o, by, dir, o);
  }
}

/**
 * Moves org through the portal of physent pe with the rest of the move: org,
 * move and pmove's velocity and angles go into _pmPortalOrg, _pmPortalMove,
 * _pmPortalVel and _pmPortalAng. False if the portal has no transform or the
 * player doesn't fit on the far side.
 * @see FTEQW engine/common/pmove.c PM_PortalTransform
 */
function portalTransit(pe: PhysEnt, org: Vec3Read, move: Vec3Read): boolean {
  const transform = pmove.portalTransform;
  if (transform === null) return false;
  const o = _pmPortalOrg;
  vectorCopy(org, o);
  vectorCopy(pmove.velocity, _pmPortalVel);
  vectorCopy(move, _pmPortalMove);
  vectorCopy(PORTAL_GRAVITY, _pmPortalUp);
  if (
    !transform(
      pe.info,
      o,
      pmove.angles,
      _pmPortalVel,
      _pmPortalMove,
      _pmPortalUp,
    )
  ) {
    return false;
  }
  // a callback's NaN or infinity would put the player nowhere
  for (let i = 0; i < 3; i++) {
    if (
      !Number.isFinite(o[i]) || !Number.isFinite(_pmPortalVel[i]) ||
      !Number.isFinite(_pmPortalMove[i])
    ) {
      return false;
    }
  }
  moveIntoExitHole(o, pe);
  roundEighth(o);
  // the far side may be blocked: back out
  if (!testPlayerPosition(o, true)) return false;

  // floor to wall: keep enough speed to leave the portal. FTE divides by a
  // zero speed too.
  if (dotProduct(_pmPortalUp, PORTAL_GRAVITY) < 0.7) {
    const f = dotProduct(_pmPortalVel, _pmPortalVel);
    if (f < 200 * 200 && f > 0) {
      vectorScale(_pmPortalVel, 200 / Math.sqrt(f), _pmPortalVel);
    }
  }

  // the view too, from where the player comes out
  angleVectors(pmove.angles, _pmPortalF, _pmPortalR, _pmPortalU);
  vectorCopy(o, _pmPortalFrom);
  if (
    !transform(
      pe.info,
      _pmPortalFrom,
      pmove.angles,
      _pmPortalF,
      _pmPortalR,
      _pmPortalU,
    )
  ) {
    return false;
  }
  vectorAngles(_pmPortalF, _pmPortalU, _pmPortalAng);
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(_pmPortalAng[i])) return false;
  }
  return true;
}

/**
 * tracePlayerMove for a move the player makes: if it reaches a portal, the
 * rest of the move goes on from the far side, and velocity and the view are
 * turned. Sets tookPortal; pmove.crossedPortal and crossings count the
 * crossing.
 *
 * Deviation: FTE takes a crossing at a fraction of 0 as none, and goes on
 * with the clip planes it had.
 * @see FTEQW engine/common/pmove.c PM_PlayerTracePortals
 */
function tracePlayerPortals(start: Vec3Read, end: Vec3Read): PmTrace {
  tookPortal = -1;
  const trace = tracePlayerMove(start, end);
  if (trace.ent < 0 || !pmove.physents[trace.ent].isportal) return trace;

  // the transform runs QuakeC, and the exit trace reuses tracePlayerMove's
  const first = _pmPortalFirst;
  pmTraceCopy(trace, first);
  vectorSubtract(end, first.endpos, _pmPortalRest);
  if (!portalTransit(pmove.physents[first.ent], first.endpos, _pmPortalRest)) {
    return first;
  }

  // follow the portal: start again from the far side
  vectorCopy(_pmPortalOrg, _pmPortalFrom);
  vectorAdd(_pmPortalFrom, _pmPortalMove, _pmPortalMove);
  const exit = tracePlayerMove(_pmPortalFrom, _pmPortalMove);
  // Not in FTE, and defensive: the exit point fits, so the trace from it
  // starts in solid only on a plane's edge; a crossing that can't move the
  // player isn't one
  if (exit.startsolid) return first;
  roundEighth(exit.endpos);
  if (!testPlayerPosition(exit.endpos)) return first;
  tookPortal = first.fraction;
  crossings++;
  pmove.crossedPortal = true;
  vectorCopy(_pmPortalAng, pmove.angles);
  vectorCopy(_pmPortalVel, pmove.velocity);
  return exit;
}

/**
 * SV_Move (WinQuake world.c) for the predicted player, over the physents:
 * physents[0] is the world, which svMove clips first, then
 * svClipToLinks's merge. With nomonsters it is MOVE_NOMONSTERS with a point
 * (hull 0 of the BSP physents: the edge-friction probe in svUserFriction,
 * and QuakeC traceline ( ..., TRUE, ... )); otherwise MOVE_NORMAL with the
 * player's box (hull 1, and a box hull for every other physent).
 *
 * Unlike pmPlayerMove, a trace that starts in solid keeps NetQuake's
 * result: svClipMoveToEntity doesn't zero its fraction, so a move out of
 * solid goes through and a probe from inside a brush that never leaves it
 * reports fraction 1; and the merge takes any trace that starts in solid.
 *
 * Portals are svMoveInto's: their holes, the trace's own box square, are cut
 * out of the world's trace before any other physent, and they are clipped
 * last (as they come), whatever nomonsters says. Nothing moves through
 * them: the server moves objects through no portal yet (docs/wiki/server.md).
 */
function nqTraceMove(
  start: Vec3Read,
  end: Vec3Read,
  nomonsters: boolean,
): PmTrace {
  const total = _pmNqTotal;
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

    // svHullForEntity
    let hull;
    if (pe.isportal) {
      hull = portalHull(pe);
    } else if (pe.model != null) {
      hull = pe.model.hulls[nomonsters ? 0 : 1];
      if (hull == null) {
        continue;
      }
    } else {
      if (nomonsters) {
        continue; // MOVE_NOMONSTERS clips only SOLID_BSP
      }
      vectorSubtract(pe.mins, playerMaxs, _pmMoveMins);
      vectorSubtract(pe.maxs, playerMins, _pmMoveMaxs);
      hull = pmHullForBox(_pmMoveMins, _pmMoveMaxs);
    }

    // svClipToLinks: might intersect, so do an exact clip
    if (first === false && total.allsolid) {
      return total;
    }

    // svClipMoveToEntity
    const trace = first ? total : _pmNqTrace;
    trace.allsolid = true;
    trace.startsolid = false;
    trace.inopen = false;
    trace.inwater = false;
    trace.fraction = 1;
    trace.ent = -1;
    trace.plane.dist = 0;
    trace.plane.normal.fill(0);
    vectorCopy(end, trace.endpos);

    vectorSubtract(start, pe.origin, _pmPointStartL);
    vectorSubtract(end, pe.origin, _pmPointEndL);

    pmRecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      _pmPointStartL,
      _pmPointEndL,
      trace,
    );

    // fix trace up by the offset
    if (trace.fraction !== 1) {
      vectorAdd(trace.endpos, pe.origin, trace.endpos);
    }

    if (pe.isportal) {
      trace.startsolid = false; // as svClipMoveToEntity
      trace.allsolid = false;
    }

    // did we clip the move?
    if (trace.fraction < 1 || trace.startsolid) {
      trace.ent = i;
    }

    if (first && firstPortal < pmove.numphysent) {
      const portal = cutPortalHoles(
        nomonsters ? vec3Origin : playerMins,
        nomonsters ? vec3Origin : playerMaxs,
        start,
        end,
        trace,
        0,
      );
      if (portal !== -1) trace.ent = portal;
      else if (trace.fraction === 1 && !trace.startsolid) trace.ent = -1;
    }

    if (first) {
      first = false; // the world's trace is svMove's starting clip.trace
      continue;
    }

    if (
      trace.allsolid || trace.startsolid || trace.fraction < total.fraction
    ) {
      trace.ent = i;
      const startsolid = total.startsolid;
      pmTraceCopy(trace, total);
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
 * @see QW/client/pmove.c PM_ClipVelocity
 */
function pmClipVelocity(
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

/**
 * The basic solid body movement clip that slides along multiple planes
 * @see QW/client/pmove.c PM_FlyMove
 */
function pmFlyMove() {
  const numbumps = 4;
  let blocked = 0;

  // Use cached buffers instead of allocating per-call
  const originalVelocity = _pmFlymoveOriginalVelocity;
  const primalVelocity = _pmFlymovePrimalVelocity;
  vectorCopy(pmove.velocity, originalVelocity);
  vectorCopy(pmove.velocity, primalVelocity);

  const planes = _pmFlymovePlanes;
  let numplanes = 0;

  let timeLeft = frametime;

  for (let bumpcount = 0; bumpcount < numbumps; bumpcount++) {
    const end = _pmFlymoveEnd;
    for (let i = 0; i < 3; i++) {
      end[i] = pmove.origin[i] + timeLeft * pmove.velocity[i];
    }

    const trace = tracePlayerPortals(pmove.origin, end);
    const crossed = tookPortal >= 0;
    if (crossed) {
      // made progress, but through a portal: the rest of the move is the
      // exit trace's, with the turned velocity
      timeLeft -= timeLeft * tookPortal;
      vectorCopy(pmove.velocity, primalVelocity);
      vectorCopy(pmove.velocity, originalVelocity);
      numplanes = 0;
    }

    if (trace.startsolid || trace.allsolid) {
      // entity is trapped in another solid
      pmove.velocity.fill(0);
      return 3;
    }

    if (trace.fraction > 0 || crossed) {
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

    timeLeft -= timeLeft * trace.fraction;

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
      pmClipVelocity(originalVelocity, planes[i], pmove.velocity, 1);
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
      const dir = _pmFlymoveDir;
      crossProduct(planes[0], planes[1], dir);
      // Deviation: QW doesn't normalise it, so a crease at 135 degrees halves
      // the velocity along it each frame and a player hangs there.
      // DarkPlaces' SV_FlyMove normalises.
      vectorNormalize(dir);
      const d = dotProduct(dir, pmove.velocity);
      vectorScale(dir, d, pmove.velocity);
    }

    // if original velocity is against the original velocity, stop dead
    // to avoid tiny oscillations in sloping corners
    if (dotProduct(pmove.velocity, primalVelocity) <= 0) {
      pmove.velocity.fill(0);
      break;
    }
  }

  if (pmove.waterjumptime > 0) {
    vectorCopy(primalVelocity, pmove.velocity);
  }

  return blocked;
}

/**
 * Handles both ground friction and water friction
 * @see QW/client/pmove.c PM_Friction
 */
function pmFriction() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  const vel = pmove.velocity;

  const speed = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
  if (speed < 1) {
    vel[0] = 0;
    vel[1] = 0;
    if (pmFlying()) {
      vel[2] = 0;
    }
    return;
  }

  let friction = movevars.friction;

  // if the leading edge is over a dropoff, increase friction. Deviation: QW
  // traces the player's box, which starts below the floor of its own hull
  // and so almost never finds a ledge, and doubles friction whatever
  // edgefriction says. This is NetQuake's SV_UserFriction (a point trace, the
  // cvar's value) with Quakespasm-Spiked's rule that a trace starting inside
  // solid isn't a ledge; NetQuake looks at the fraction alone.
  if (onground !== -1 && movevars.edgefriction !== 1) {
    const start = _pmFrictionStart;
    const stop = _pmFrictionStop;
    start[0] = stop[0] = pmove.origin[0] + vel[0] / speed * 16;
    start[1] = stop[1] = pmove.origin[1] + vel[1] / speed * 16;
    start[2] = pmove.origin[2] + playerMins[2];
    stop[2] = start[2] - 34;

    const trace = nqTraceMove(start, stop, true);

    if (trace.fraction === 1 && !trace.startsolid) {
      friction *= movevars.edgefriction;
    }
  }

  let drop = 0;

  if (waterlevel >= 2) {
    // apply water friction, even if in fly mode
    drop += speed * movevars.waterfriction * waterlevel * frametime;
  } else if (pmFlying()) {
    // Quakespasm-Spiked's fly friction
    drop += speed * PM_FLYFRICTION * frametime;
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

/** @see QW/client/pmove.c PM_Accelerate */
function pmAccelerate(wishdir: Vec3Read, wishspeed: number, accel: number) {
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

/** @see QW/client/pmove.c PM_AirAccelerate */
function pmAirAccelerate(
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

  const oldx = pmove.velocity[0];
  const oldy = pmove.velocity[1];
  for (let i = 0; i < 3; i++) {
    pmove.velocity[i] += accelspeed * wishdir[i];
  }
  // pm_bunnyspeedcap, as Quakespasm-Spiked caps QuakeWorld's air control
  if (movevars.bunnyspeedcap > 0) {
    capAcceleratedSpeed(
      pmove.velocity,
      oldx,
      oldy,
      movevars.maxspeed * movevars.bunnyspeedcap,
    );
  }
}

/** @see QW/client/pmove.c PM_WaterMove */
function pmWaterMove() {
  const wishvel = _pmWatermoveWishvel;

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

  const wishdir = _pmWatermoveWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }
  wishspeed *= 0.7;

  // water acceleration
  pmAccelerate(wishdir, wishspeed, movevars.wateraccelerate);

  pmStepOrFlyMove();
}

/**
 * NetQuake's ladder: SV_WaterMove's ladder arm (nq_move.ts nqWaterMove) for
 * the velocity, then the water move's step and fly move, with no gravity.
 * Deviation: QW has no ladders. The branch sits where QSS's PM_LadderMove
 * does, but keeps NetQuake's wish velocity and friction, so a ladder feels as
 * it does on the server's NetQuake physics.
 * @see Quakespasm-Spiked Quake/pmove.c PM_LadderMove
 */
function pmLadderMove() {
  nqWaterMove(
    pmove.velocity,
    pmove.angles,
    pmove.cmd.forwardmove,
    pmove.cmd.sidemove,
    pmove.cmd.upmove,
    true,
    (pmove.cmd.buttons & BUTTON_JUMP) !== 0,
    movevars.maxspeed,
    movevars.friction,
    movevars.accelerate,
    frametime,
  );
  pmStepOrFlyMove();
}

/** The end of QW's PM_WaterMove: a step up if one fits, else the fly move */
function pmStepOrFlyMove() {
  // assume it is a stair or a slope, so press down from stepheight above
  const dest = _pmWatermoveDest;
  vectorMA(pmove.origin, frametime, pmove.velocity, dest);
  const start = _pmWatermoveStart;
  vectorCopy(dest, start);
  start[2] += STEPSIZE + 1;

  const trace = tracePlayerMove(start, dest);
  if (!trace.startsolid && !trace.allsolid) {
    // walked up the step
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }

  pmFlyMove();
}

/** SV_TryUnstick's pushes, in x and y */
const PM_UNSTICK_DIRS = [
  2,
  0,
  0,
  2,
  -2,
  0,
  0,
  -2,
  2,
  2,
  -2,
  2,
  2,
  -2,
  -2,
  -2,
];

/**
 * A player who has come to a dead stop is pushed 2 units in each of eight
 * directions, and takes the first from which the move goes on; otherwise stays
 * where it was, stopped. Returns whether it freed the player.
 * Deviation: NetQuake's test for going on is more than 4 units on an axis from
 * where the player was, in 0.1 s, which needs a velocity over 40 units a
 * second; a player starting from rest has one step's acceleration, which is
 * less on a short step or a half-tilted stick, and stayed stuck. Here the
 * retry has to end half of the move asked for ahead of where the player was
 * (|velocity| * 0.1, along the original direction), up to NetQuake's 4 units,
 * so a push away from the wall doesn't count and the test is the same at a
 * walk's speed.
 * @see WinQuake/sv_phys.c SV_TryUnstick
 */
function pmTryUnstick(oldvel: Vec3Read): boolean {
  const oldorg = _pmUnstickOrigin;
  const dest = _pmUnstickDest;
  vectorCopy(pmove.origin, oldorg);
  const savedFrametime = frametime;
  const speed = Math.sqrt(oldvel[0] * oldvel[0] + oldvel[1] * oldvel[1]);
  const dirx = oldvel[0] / speed;
  const diry = oldvel[1] / speed;
  const reach = Math.min(4, speed * 0.05);

  const ahead = _pmUnstickAhead;
  for (let i = 0; i < 8; i++) {
    // try pushing a little in an axial direction (SV_PushEntity)
    dest[0] = oldorg[0] + PM_UNSTICK_DIRS[i * 2];
    dest[1] = oldorg[1] + PM_UNSTICK_DIRS[i * 2 + 1];
    dest[2] = oldorg[2];

    // Deviation: one straight trace of the retry's length from the pushed
    // spot tells whether the retry could get anywhere; the push and the
    // slide of a full move are run only for a spot that passes. NetQuake runs
    // all eight, which cost a blocked step about three times what it did
    // before the unstick.
    ahead[0] = dest[0] + oldvel[0] * 0.1;
    ahead[1] = dest[1] + oldvel[1] * 0.1;
    ahead[2] = dest[2];
    const t = tracePlayerProbe(dest, ahead);
    if (
      t.startsolid || t.allsolid ||
      (t.endpos[0] - oldorg[0]) * dirx + (t.endpos[1] - oldorg[1]) * diry <=
        reach
    ) {
      continue;
    }

    vectorCopy(tracePlayerMove(oldorg, dest).endpos, pmove.origin);

    // retry the original move
    pmove.velocity[0] = oldvel[0];
    pmove.velocity[1] = oldvel[1];
    pmove.velocity[2] = 0;
    frametime = 0.1;
    const before = crossings;
    pmFlyMove();
    frametime = savedFrametime;
    if (crossings !== before) return true; // through a portal

    if (
      (pmove.origin[0] - oldorg[0]) * dirx +
          (pmove.origin[1] - oldorg[1]) * diry > reach
    ) {
      return true; // unstuck
    }

    // go back to the original pos and try again
    vectorCopy(oldorg, pmove.origin);
  }

  pmove.velocity.fill(0); // still not moving
  return false;
}

/**
 * Player is on ground, with no upwards velocity.
 * Deviation from QW, as NetQuake: a walk blocked dead (the slide and the step
 * up both go nowhere) tries SV_TryUnstick's eight 2-unit nudges (pmTryUnstick),
 * where QW's "retry the move with nudges" is a comment with no code. So a
 * player who overlaps a wall's corner by up to 2 units and walks straight into
 * the wall's face (lq_e1m2 by door 12, x 1598 to 1599.9 walking -y) walks on.
 * @see QW/client/pmove.c PM_GroundMove
 * @see WinQuake/sv_phys.c SV_TryUnstick
 */
function pmGroundMove() {
  pmove.velocity[2] = 0;
  if (
    pmove.velocity[0] === 0 && pmove.velocity[1] === 0 &&
    pmove.velocity[2] === 0
  ) {
    return;
  }

  // first try just moving to the destination
  const dest = _pmGroundmoveDest;
  dest[0] = pmove.origin[0] + pmove.velocity[0] * frametime;
  dest[1] = pmove.origin[1] + pmove.velocity[1] * frametime;
  dest[2] = pmove.origin[2];

  // first try moving directly to the next spot
  let trace = tracePlayerPortals(pmove.origin, dest);
  if (trace.fraction === 1 || tookPortal >= 0) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }

  // try sliding forward both on ground and up 16 pixels
  // take the move that goes farthest
  const original = _pmGroundmoveOriginal;
  const originalvel = _pmGroundmoveOriginalvel;
  vectorCopy(pmove.origin, original);
  vectorCopy(pmove.velocity, originalvel);

  // slide move. Deviation: a move through a portal is taken as it is, here
  // and at each step below; FTE goes on to compare it with the step up, and
  // can keep the view and velocity of a crossing it then undoes.
  const before = crossings;
  pmFlyMove();
  if (crossings !== before) return;

  const down = _pmGroundmoveDown;
  const downvel = _pmGroundmoveDownvel;
  vectorCopy(pmove.origin, down);
  vectorCopy(pmove.velocity, downvel);

  vectorCopy(original, pmove.origin);
  vectorCopy(originalvel, pmove.velocity);

  // move up a stair height
  vectorCopy(pmove.origin, dest);
  dest[2] += STEPSIZE;
  trace = tracePlayerPortals(pmove.origin, dest);
  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }
  if (crossings !== before) return;

  // slide move
  const clip = pmFlyMove();
  if (crossings !== before) return;
  let unstuck = false;

  // Deviation: QW's retry with nudges is a comment with no code; this is
  // NetQuake's. A step up that made no progress is stuck, possibly on the
  // limited precision of the hull's planes.
  if (
    clip !== 0 &&
    Math.abs(original[0] - pmove.origin[0]) < DIST_EPSILON &&
    Math.abs(original[1] - pmove.origin[1]) < DIST_EPSILON
  ) {
    unstuck = pmTryUnstick(originalvel);
    if (crossings !== before) return;
  }

  // press down the stepheight. After an unstick, NetQuake's pushes down by
  // gravity's velocity as well (oldvel[2] * host_frametime), which reaches a
  // floor the player stands 1/32 above; without it the push finds nothing
  // and the walk without the step is used.
  vectorCopy(pmove.origin, dest);
  dest[2] -= STEPSIZE;
  if (unstuck) {
    dest[2] -= movevars.entgravity * movevars.gravity * frametime;
  }
  trace = tracePlayerPortals(pmove.origin, dest);
  if (crossings !== before) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }
  if (trace.plane.normal[2] < 0.7) {
    // use down move
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
    return;
  }

  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }

  const upMove = _pmGroundmoveUp;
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

/**
 * Whether this move is Quakespasm-Spiked's PM_FLY: a FLY player on pmove's
 * own arm, which only runstandardplayerphysics (#347) runs. A FLY player
 * on a pmove step takes NetQuake's arm (pmNQPlayerMove) instead.
 */
function pmFlying(): boolean {
  return pmove.movetype === PM_MOVETYPE_FLY;
}

/**
 * Quakespasm-Spiked's fly friction, its pm_flyfriction cvar's default.
 * Deviation: a constant, since the movevars don't carry it.
 */
const PM_FLYFRICTION = 4;

/** Up from the floor that a step's top must face (QSS MIN_STEP_NORMAL) */
const MIN_STEP_NORMAL = 0.7;

const _pmFlyWishvel = new Float32Array(3);
const _pmFlyWishdir = new Float32Array(3);
const _pmStepOriginal = new Float32Array(3);
const _pmStepOriginalvel = new Float32Array(3);
const _pmStepDown = new Float32Array(3);
const _pmStepDownvel = new Float32Array(3);
const _pmStepDest = new Float32Array(3);

/**
 * PM_FLY's move: the command's full view direction and its up move, with
 * no gravity, accelerated as on the ground, then a step-slide.
 * @see Quakespasm-Spiked Quake/pmove.c PM_FlyMove
 */
function pmFlyModeMove() {
  const fmove = pmove.cmd.forwardmove;
  const smove = pmove.cmd.sidemove;
  const wishvel = _pmFlyWishvel;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  // QSS adds -upmove along gravitydir, which is straight down
  wishvel[2] += pmove.cmd.upmove;

  const wishdir = _pmFlyWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }

  pmAccelerate(wishdir, wishspeed, movevars.accelerate);
  pmStepSlideMove();
}

/**
 * Slides along what it hits, and on a wall or step tries the move again a
 * step higher, keeping whichever went further level. Its in_air false arm,
 * with pm_stepdown off (QSS's default), which PM_FLY alone runs here.
 * @see Quakespasm-Spiked Quake/pmove.c PM_StepSlideMove
 */
function pmStepSlideMove() {
  const original = _pmStepOriginal;
  const originalvel = _pmStepOriginalvel;
  vectorCopy(pmove.origin, original);
  vectorCopy(pmove.velocity, originalvel);

  const before = crossings;
  const blocked = pmFlyMove();
  if (blocked === 0 || crossings !== before) {
    return; // moved the entire distance, or through a portal (pmGroundMove)
  }

  const down = _pmStepDown;
  const downvel = _pmStepDownvel;
  vectorCopy(pmove.origin, down);
  vectorCopy(pmove.velocity, downvel);
  vectorCopy(original, pmove.origin);
  vectorCopy(originalvel, pmove.velocity);

  // move up a stair height
  const dest = _pmStepDest;
  vectorCopy(pmove.origin, dest);
  dest[2] += STEPSIZE;
  let trace = tracePlayerPortals(pmove.origin, dest);
  if (!trace.startsolid && !trace.allsolid) {
    vectorCopy(trace.endpos, pmove.origin);
  }
  if (crossings !== before) return;

  pmFlyMove();
  if (crossings !== before) return;

  // press down the stepheight
  vectorCopy(pmove.origin, dest);
  dest[2] -= STEPSIZE;
  trace = tracePlayerPortals(pmove.origin, dest);
  if (crossings !== before) {
    vectorCopy(trace.endpos, pmove.origin);
    return;
  }
  let useDown = trace.fraction !== 1 &&
    trace.plane.normal[2] < MIN_STEP_NORMAL;
  if (!useDown) {
    if (!trace.startsolid && !trace.allsolid) {
      vectorCopy(trace.endpos, pmove.origin);
    }
    if (pmove.origin[2] < original[2]) {
      useDown = true;
    }
  }

  if (!useDown) {
    // decide which one went further level
    const dx = down[0] - original[0];
    const dy = down[1] - original[1];
    const ux = pmove.origin[0] - original[0];
    const uy = pmove.origin[1] - original[1];
    useDown = dx * dx + dy * dy >= ux * ux + uy * uy;
  }

  if (useDown) {
    vectorCopy(down, pmove.origin);
    vectorCopy(downvel, pmove.velocity);
    return;
  }

  // copy z value from slide move
  pmove.velocity[2] = downvel[2];

  if (onground === -1 && waterlevel < 2 && (blocked & 2) !== 0) {
    // in pm_airstep mode, walking up a 16 unit high step kills 16% of
    // horizontal velocity
    const scale = 1 - 0.01 * (pmove.origin[2] - original[2]);
    pmove.velocity[0] *= scale;
    pmove.velocity[1] *= scale;
  }
}

/** @see QW/client/pmove.c PM_AirMove */
function pmAirMove() {
  let fmove = pmove.cmd.forwardmove;
  // Deviation: QW has no teleporter lock. NetQuake ignores backward movement
  // while sv.time < teleport_time, outside water (WinQuake/sv_user.c
  // SV_AirMove); the swim and ladder moves don't take it.
  if (pmove.teleporttime > 0 && fmove < 0) {
    fmove = 0;
  }
  const smove = pmove.cmd.sidemove;

  forward[2] = 0;
  right[2] = 0;
  vectorNormalize(forward);
  vectorNormalize(right);

  const wishvel = _pmAirmoveWishvel;
  for (let i = 0; i < 2; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  wishvel[2] = 0;

  const wishdir = _pmAirmoveWishdir;
  vectorCopy(wishvel, wishdir);
  let wishspeed = vectorNormalize(wishdir);

  // clamp to server defined max speed
  if (wishspeed > movevars.maxspeed) {
    vectorScale(wishvel, movevars.maxspeed / wishspeed, wishvel);
    wishspeed = movevars.maxspeed;
  }

  if (onground !== -1) {
    pmove.velocity[2] = 0;
    pmAccelerate(wishdir, wishspeed, movevars.accelerate);
    if (jumpPending) {
      // every test in jumpButton held when jumpPending was set
      jumpPending = false;
      jumpButton();
      checkVelocity();
    }
    pmove.velocity[2] -= movevars.entgravity * movevars.gravity * frametime;
    if (onground === -1) {
      pmFlyMove();
    } else {
      pmGroundMove();
    }
  } else {
    // not on ground, so little effect on velocity
    pmAirAccelerate(wishdir, wishspeed, movevars.accelerate);

    // add gravity
    pmove.velocity[2] -= movevars.entgravity * movevars.gravity * frametime;

    pmFlyMove();
  }
}

/** @see QW/client/pmove.c PM_CatagorizePosition */
function pmCatagorizePosition() {
  const point = _pmCatposPoint;

  // if the player hull point one unit down is solid, the player is on ground

  // see if standing on something solid
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];
  point[2] = pmove.origin[2] - 1;

  if (pmove.velocity[2] > 180) {
    onground = -1;
  } else {
    const tr = tracePlayerProbe(pmove.origin, point);
    if (tr.plane.normal[2] < 0.7) {
      onground = -1; // too steep
    } else {
      onground = tr.ent;
    }

    if (onground !== -1) {
      pmove.waterjumptime = 0;
      // PM_FLY isn't pulled onto the ground (QSS PM_CategorizePosition)
      if (!tr.startsolid && !tr.allsolid && !pmFlying()) {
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

  pmWaterLevel();
}

/** The water half of pmCatagorizePosition: waterlevel and watertype */
function pmWaterLevel() {
  const point = _pmCatposPoint;
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];

  // get waterlevel
  waterlevel = 0;
  watertype = CONTENTS_EMPTY;

  point[2] = pmove.origin[2] + playerMins[2] + 1;
  let cont = pointContents(point);

  if (cont <= CONTENTS_WATER) {
    watertype = cont;
    waterlevel = 1;
    point[2] = pmove.origin[2] + (playerMins[2] + playerMaxs[2]) * 0.5;
    cont = pointContents(point);
    if (cont <= CONTENTS_WATER) {
      waterlevel = 2;
      point[2] = pmove.origin[2] + 22;
      cont = pointContents(point);
      if (cont <= CONTENTS_WATER) {
        waterlevel = 3;
      }
    }
  }
}

/**
 * NetQuake's velocity clamp (svCheckVelocity's, on the movevars), with
 * QuakeSpasm's NaN checks and without the per-frame print: both arms run it after the jumps, as svPhysicsClient
 * runs it after PlayerPreThink's
 * @see WinQuake/sv_phys.c SV_CheckVelocity
 */
function checkVelocity(): void {
  clampVelocity(
    pmove.velocity,
    pmove.origin,
    movevars.maxvelocity,
    (movevars.gameplayfix & NQFIX_MAXVELOCITY_LENGTH) !== 0,
  );
}

/** @see QW/client/pmove.c JumpButton */
function jumpButton() {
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

/** @see QW/client/pmove.c CheckWaterJump */
function checkWaterJump() {
  if (pmove.waterjumptime > 0) {
    return;
  }

  // don't hop out if we just jumped in
  if (pmove.velocity[2] < -180) {
    return;
  }

  // see if near an edge
  const flatforward = _pmWaterjumpFlatforward;
  flatforward[0] = forward[0];
  flatforward[1] = forward[1];
  flatforward[2] = 0;
  vectorNormalize(flatforward);

  // Deviation: QW tests two points with pointContents, which skips solid
  // brush entities and misses a ledge thinner than 8 units. As id1's
  // CheckWaterJump (client.qc) and Quakespasm-Spiked's PM_CheckWaterJump, two
  // lines through the brushes of any entity: a wall at the waist, open at the
  // eyes. (QSS tries the waist again 2 units up, to cover NetQuake's order of
  // checks and water level; this code has one order.)
  const spot = _pmWaterjumpSpot;
  const spot2 = _pmWaterjumpSpot2;
  vectorCopy(pmove.origin, spot);
  spot[2] += 8;
  vectorMA(spot, 24, flatforward, spot2);
  if (nqTraceMove(spot, spot2, true).fraction === 1) {
    return;
  }

  spot[2] += 24;
  spot2[2] += 24;
  if (nqTraceMove(spot, spot2, true).fraction !== 1) {
    return;
  }

  // jump out of water
  vectorScale(flatforward, 50, pmove.velocity);
  pmove.velocity[2] = 310;
  pmove.waterjumptime = 2; // safety net
  pmove.oldbuttons |= BUTTON_JUMP; // don't jump again until released
}

/**
 * Without snap, as QW: the origin if it is clear, else the first of its
 * neighbours 1/8 away along each axis that is; the origin as it was if none
 * is. With snap, the same around the origin the wire would send, rounded to
 * the nearest 1/8 unit (msgWriteCoord's rounding), as Quakespasm-Spiked's
 * PM_NudgePosition does for 1/8-unit coordinates (Icaro's wire).
 * Deviation: QW's snap is overwritten before it is tested, so QW moves from
 * the origin as it was. pmove's own arm snaps a step that starts still and in
 * a solid (stillAndStuck: the wire rounded a player into a plat's floor),
 * rounding the height up (snapUp) so that it never sets the player flush on a
 * floor it was above. Quakespasm-Spiked snaps every step, which loses a
 * step's motion under 1/16 unit on an axis (a slight heading, a slow walk),
 * and snapping every still step left a player flush against a wall they had
 * stood by, to stick walking along it. A player clear of solid but held by a
 * corner's rounding is freed by pmTryUnstick in pmGroundMove instead. Its
 * further axial and step-up tries are not ported.
 * @see QW/client/pmove.c NudgePosition
 * @see Quakespasm-Spiked Quake/pmove.c PM_NudgePosition
 */
/**
 * f as the wire sends it: rounded to the nearest 1/8 unit, halves away from
 * zero, as msgWriteCoord's Q_rint
 * @see Quakespasm-Spiked Quake/pmove.c PM_NudgePosition
 */
export function pmWireCoord(f: number): number {
  const x = f * 8;
  return Math.trunc(x > 0 ? x + 0.5 : x - 0.5) / 8;
}

const STUCK_NONE = 0;
const STUCK_SOLID = 1; // in a solid: the wire rounded it into a plat's floor

/**
 * Whether a step that starts still is in a solid, for nudgePosition's snap.
 * Icaro's own test: snapping every still step set a player who had stood by
 * a wall flush against it and the floor, and they stuck walking along it.
 */
function stillAndStuck(): number {
  const v = pmove.velocity;
  if (v[0] !== 0 || v[1] !== 0 || v[2] !== 0) {
    return STUCK_NONE;
  }
  if (!testPlayerPosition(pmove.origin)) {
    return STUCK_SOLID;
  }
  return STUCK_NONE;
}

/**
 * f rounded up to the 1/8 unit: the snap's height, so that it never sets the
 * player flush on a floor it was above (a flush contact stops a walk at a
 * floor's seam)
 */
function snapUp(f: number): number {
  return Math.ceil(f * 8) / 8;
}

function nudgePosition(snap: boolean) {
  const base = _pmNudgeBase;
  vectorCopy(pmove.origin, base);

  const nudged = _pmNudged;
  for (let i = 0; i < 3; i++) {
    nudged[i] = snap ?
      (i === 2 ? snapUp(base[i]) : pmWireCoord(base[i])) :
      base[i];
  }

  const sign = _pmNudgeSign;

  for (let z = 0; z <= 2; z++) {
    for (let x = 0; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        pmove.origin[0] = nudged[0] + (sign[x] * 1.0 / 8);
        pmove.origin[1] = nudged[1] + (sign[y] * 1.0 / 8);
        pmove.origin[2] = nudged[2] + (sign[z] * 1.0 / 8);
        if (testPlayerPosition(pmove.origin)) {
          return;
        }
      }
    }
  }

  vectorCopy(base, pmove.origin);
}

/**
 * Whether the player's box at pos, and moved UNROUND_CLEARANCE either way
 * along each axis, is out of solid. Leaves pos as it was.
 */
function clearOfSolid(pos: Float32Array): boolean {
  if (!testPlayerPosition(pos)) {
    return false;
  }

  for (let i = 0; i < 3; i++) {
    const at = pos[i];
    pos[i] = at - UNROUND_CLEARANCE;
    const below = testPlayerPosition(pos);
    pos[i] = at + UNROUND_CLEARANCE;
    const above = testPlayerPosition(pos);
    pos[i] = at;
    if (!below || !above) {
      return false;
    }
  }

  return true;
}

/**
 * Moves an origin received on the wire, rounded to 1/8 unit, off the
 * surfaces the rounding put it in or against. The server's own origin stops
 * 1/32 short of them: replayed from the rounded one, a move can start inside
 * an angled wall, or too near it to slide along, and stick where the server's
 * didn't. Takes the nearest point within the rounding (1/16 along each axis)
 * that is clear, over the physents; leaves the origin if none is.
 * The client unrounds only for NetQuake's fly arm: pmove's own walk starts
 * from the rounded origin on both sides (nudgePosition), and this would
 * move it off.
 */
function unroundOrigin(origin: Float32Array): void {
  for (let i = 0; i < _unroundCandidates.length; i++) {
    const step = _unroundCandidates[i];
    for (let j = 0; j < 3; j++) {
      _unroundPoint[j] = origin[j] + step[j] * UNROUND_CLEARANCE;
    }
    if (clearOfSolid(_unroundPoint)) {
      origin.set(_unroundPoint);
      return;
    }
  }
}

/** @see QW/client/pmove.c SpectatorMove */
function spectatorMove() {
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

  const wishvel = _pmSpectatorWishvel;
  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }
  wishvel[2] += pmove.cmd.upmove;

  const wishdir = _pmSpectatorWishdir;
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
// The Icaro server simulates players with NetQuake physics (client_think.ts /
// physics.ts, ported from WinQuake sv_user.c / sv_phys.c) plus the id1
// QuakeC PlayerPreThink, for a NOCLIP or FLY player; a WALK player moves by
// pmove on both sides (the server's pmove step). When pmove.nqphysics is
// set for one of those, PlayerMove runs this client-side copy of one
// NetQuake server frame for the player, so prediction agrees with the
// server:
//
// 	svClientThink    friction / acceleration, using last frame's
// 	                  FL_ONGROUND and waterlevel
// 	PlayerPreThink    QC WaterMove damping, checkWaterJump, PlayerJump
// 	svPhysicsClient svCheckVelocity, svCheckWater, then fly or noclip
//
// Traces go through nqTraceMove, which keeps svMove's results for a trace
// that starts in solid. The QuakeC parts round each operation to float32,
// as the QC VM does.
//
// What still cannot match client-side is listed in pmNQPlayerMove.

const _nqWishvel = new Float32Array(3);
const _nqWishdir = new Float32Array(3);
const _nqStart = new Float32Array(3);
const _nqStop = new Float32Array(3);
const _nqPoint = new Float32Array(3);
const _nqFlatforward = new Float32Array(3);
const _nqEnd = new Float32Array(3);

/**
 * V_CalcRoll (WinQuake view.c), which SV_ClientThink uses to roll the
 * player's angles by up to 4 * cl_rollangle while strafing. The roll
 * tilts the right vector, so it changes strafe acceleration slightly.
 */
function pmNQCalcRoll(angles: Vec3Read, velocity: Vec3Read): number {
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
 * SV_UserFriction (WinQuake sv_user.c), with nq_move.ts's kernels. Unlike
 * PM_Friction: 2D speed, edge probe is a point trace through hull 0, edge
 * factor is the edgefriction cvar, no water branch (svWaterMove has its own).
 */
function pmNQUserFriction() {
  const start = _nqStart;
  const stop = _nqStop;
  const speed = nqFrictionProbe(
    pmove.origin,
    pmove.velocity,
    playerMins[2],
    start,
    stop,
  );
  if (speed === 0) {
    return;
  }

  const trace = nqTraceMove(start, stop, true);

  nqFriction(
    pmove.velocity,
    speed,
    trace.fraction === 1,
    movevars.friction,
    movevars.edgefriction,
    movevars.stopspeed,
    frametime,
  );
}

/**
 * SV_AirMove (WinQuake sv_user.c), with nq_move.ts's kernels. The wish
 * direction comes from ent->v.angles, whose pitch is -v_angle/3.
 */
function pmNQAirMove() {
  const wishvel = _nqWishvel;
  const wishdir = _nqWishdir;
  // pm_bunnyspeedcap (nq_move.ts capAcceleratedSpeed)
  const speedcap = movevars.bunnyspeedcap > 0 ?
    movevars.maxspeed * movevars.bunnyspeedcap :
    Infinity;
  const wishspeed = nqWishVelocity(
    pmove.entangles,
    pmove.cmd.forwardmove,
    pmove.cmd.sidemove,
    pmove.cmd.upmove,
    pmove.teleporttime > 0, // sv.time < teleport_time
    pmove.movetype === PM_MOVETYPE_WALK,
    movevars.maxspeed,
    wishvel,
    wishdir,
  );

  if (pmove.movetype === PM_MOVETYPE_NOCLIP) {
    // noclip
    vectorCopy(wishvel, pmove.velocity);
  } else if (pmove.onground) {
    pmNQUserFriction();
    nqAccelerate(
      pmove.velocity,
      wishdir,
      wishspeed,
      movevars.accelerate,
      frametime,
    );
  } else {
    // not on ground, so little effect on velocity
    nqAirAccelerate(
      pmove.velocity,
      wishvel,
      wishspeed,
      movevars.accelerate,
      frametime,
      speedcap,
    );
  }
}

/**
 * SV_ClientThink (WinQuake sv_user.c). pmove.angles is v_angle (the
 * quantised angles the server read from clc_move).
 */
function pmNQClientThink() {
  // DropPunchAngle. The start value is the punchangle of the last
  // svc_clientdata; the QC may set a new one later, which is not predicted.
  const punch = pmove.punchangle;
  nqDropPunchAngle(punch, frametime);

  // show 1/3 the pitch angle and all the roll angle, of v_angle +
  // punchangle (a float32 vector in svClientThink, so the sum is rounded
  // before the divide). vCalcRoll reads ent->v.angles as the last frame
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
  angles[ROLL] = pmNQCalcRoll(angles, pmove.velocity) * 4;
  angles[PITCH] = pitch;
  angles[YAW] = yaw;

  // FL_WATERJUMP is pmove.waterjumptime > 0; it counts down the two
  // seconds the QC sets in ent->v.teleport_time.
  if (pmove.waterjumptime > 0) {
    // svWaterJump
    // svWaterJump ends it once sv.time > teleport_time. At exactly 0 the
    // flag would still be set, but waterjumptime > 0 stands for the flag,
    // and the server's float32 teleport_time of a sv.time the client
    // doesn't know blurs that boundary anyway.
    pmove.waterjumptime -= frametime;
    if (pmove.waterjumptime <= 0 || waterlevel === 0) {
      pmove.waterjumptime = 0;
      pmove.teleporttime = 0; // svWaterJump clears teleport_time
    }
    pmove.velocity[0] = pmove.movedir[0];
    pmove.velocity[1] = pmove.movedir[1];
    return;
  }

  // walk
  // johnfitz -- alternate noclip
  if (pmove.movetype === PM_MOVETYPE_NOCLIP && movevars.altnoclip !== 0) {
    // SV_NoclipMove (johnfitz): v_angle is pmove.angles
    nqNoclipMove(
      pmove.velocity,
      pmove.angles,
      pmove.cmd.forwardmove,
      pmove.cmd.sidemove,
      pmove.cmd.upmove,
      movevars.maxspeed,
    );
    return;
  }

  if (
    (waterlevel >= 2 || onladder) && pmove.movetype !== PM_MOVETYPE_NOCLIP
  ) {
    // SV_WaterMove: full-pitch v_angle (pmove.angles)
    nqWaterMove(
      pmove.velocity,
      pmove.angles,
      pmove.cmd.forwardmove,
      pmove.cmd.sidemove,
      pmove.cmd.upmove,
      onladder,
      (pmove.cmd.buttons & BUTTON_JUMP) !== 0,
      movevars.maxspeed,
      movevars.friction,
      movevars.accelerate,
      frametime,
    );
    return;
  }

  pmNQAirMove();
}

/**
 * id1 QuakeC CheckWaterJump (client.qc), called from PlayerPreThink when
 * waterlevel == 2. Uses two traceline ( ..., TRUE, ... ) point traces where
 * QW pmove uses point contents. The QC's normalize ( v_forward ) discards
 * its result (so in id1's, LibreQuake's and the rerelease's progs.dat), so
 * the probe reaches 24 * cos ( pitch ) units, not 24. Each QC operation
 * rounds to float32.
 */
function pmNQCheckWaterJump() {
  // makevectors ( self.angles ); v_forward_z = 0
  angleVectors(pmove.entangles, forward, right, up);
  const flat = _nqFlatforward;
  flat[0] = forward[0];
  flat[1] = forward[1];
  flat[2] = 0;

  const start = _nqStart;
  const end = _nqStop;
  vectorCopy(pmove.origin, start);
  start[2] += 8;
  for (let i = 0; i < 3; i++) {
    end[i] = start[i] + Math.fround(flat[i] * 24);
  }

  let trace = nqTraceMove(start, end, true);
  if (Math.fround(trace.fraction) < 1) {
    // solid at waist
    start[2] = Math.fround(start[2] + playerMaxs[2]) - 8;
    for (let i = 0; i < 3; i++) {
      end[i] = start[i] + Math.fround(flat[i] * 24);
    }
    vectorScale(trace.plane.normal, -50, pmove.movedir);
    trace = nqTraceMove(start, end, true);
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
 * id1 QuakeC PlayerJump (client.qc). Runs after svClientThink, so the jump
 * frame gets ground friction and acceleration before the +270.
 * FL_JUMPRELEASED is !( pmove.oldbuttons & BUTTON_JUMP ).
 */
function pmNQPlayerJump() {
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
 * svPointContents. Returns true when waterlevel > 1.
 */
function pmNQCheckWater(yaw: number) {
  onladder = ladderAheadOfPlayer(yaw);

  const point = _nqPoint;
  point[0] = pmove.origin[0];
  point[1] = pmove.origin[1];
  point[2] = pmove.origin[2] + playerMins[2] + 1;

  waterlevel = 0;
  watertype = CONTENTS_EMPTY;

  let cont = pmNQPointContents(point);
  if (cont <= CONTENTS_WATER) {
    watertype = cont;
    waterlevel = 1;
    point[2] = pmove.origin[2] + (playerMins[2] + playerMaxs[2]) * 0.5;
    cont = pmNQPointContents(point);
    if (cont <= CONTENTS_WATER) {
      waterlevel = 2;
      point[2] = pmove.origin[2] + 22; // view_ofs
      cont = pmNQPointContents(point);
      if (cont <= CONTENTS_WATER) {
        waterlevel = 3;
      }
    }
  }

  return waterlevel > 1;
}

/**
 * physics.ts ladderAhead: in a ladder volume with something solid just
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

  const ahead = _nqLadderAhead;
  vectorCopy(pmove.origin, ahead);
  ahead[0] += 24 * Math.cos((Math.PI / 180) * yaw);
  ahead[1] += 24 * Math.sin((Math.PI / 180) * yaw);
  return nqTraceMove(pmove.origin, ahead, false).fraction < 1;
}

// SV_PointContents (WinQuake world.c): world hull 0, currents become water
function pmNQPointContents(p: Vec3Read): number {
  const cont = pointContents(p);
  if (cont <= CONTENTS_CURRENT_0 && cont >= CONTENTS_CURRENT_DOWN) {
    return CONTENTS_WATER;
  }
  return cont;
}

/**
 * SV_PushEntity (WinQuake sv_phys.c) for the player: trace the hull by
 * push and take the end position, even when the trace starts in solid.
 */
function pmNQPushEntity(push: Vec3Read): PmTrace {
  vectorAdd(pmove.origin, push, _nqEnd);
  const trace = nqTraceMove(pmove.origin, _nqEnd, false);
  vectorCopy(trace.endpos, pmove.origin);
  return trace;
}

/**
 * What SV_FlyMove (nq_phys.ts nqFlyMove) does with the predicted player:
 * trace the physents (nqTraceMove), ground on a brush physent, and run no
 * touch or impact functions, which the client doesn't have
 */
const PM_NQ_MOVER: NqMover<null, PmTrace> = {
  trace(_self, start, end) {
    return nqTraceMove(start, end, false);
  },
  push(_self, push) {
    return pmNQPushEntity(push);
  },
  hit(_self, trace) {
    // any physent is ground, as in QW: this arm moves only the player (a
    // non-WALK movetype, the client has no monsters), and the server grounds
    // a client on any solid entity whatever its movetype (svMover.hit)
    if (trace.plane.normal[2] > 0.7 && trace.ent >= 0) {
      pmove.onground = true;
    }
  },
  impact() {
    return true;
  },
  onGround() {
    return pmove.onground;
  },
  leaveGround() {
    pmove.onground = false;
  },
  waterlevel() {
    return waterlevel;
  },
  canStep() {
    // only nqWalkMove asks, and a WALK player takes pmove's arm
    return false;
  },
  land() {
    // only nqWalkMove's step-up calls it, which doesn't run here
  },
};

/**
 * One NetQuake server frame for a NOCLIP or FLY player, in server order
 * (Host_ServerFrame: svRunClients, then svPhysics). In: pmove.origin,
 * velocity, angles (v_angle), cmd, onground, waterlevel / watertype (-1 =
 * recompute), entangles, nqvalid, movedir, waterjumptime, oldbuttons,
 * movetype. Out: the same fields.
 *
 * Also in/out: teleporttime (seconds of teleport_time left) and punchangle.
 * They come from svc_playerinfo PF_TELEPORT and svc_clientdata, and tick down
 * here as they do on the server.
 *
 * entangles (ent->v.angles, which vCalcRoll reads) is never sent: it is
 * carried from the last predicted step, and until one has run (nqvalid
 * false) this frame's angles stand in for it.
 *
 * nudgePosition runs first, as in QW pmove: PROTOCOL_ICARO sends origins in
 * eighths, and the rounding can leave a player that the server has clear
 * just inside a wall.
 *
 * Not modelled, because the client is never told the inputs:
 * 	- QC changes after the last update: to punchangle, teleport_time,
 * 	  velocity, or pausetime (PlayerPreThink stops the player while
 * 	  time < pausetime)
 * 	- fixangle: the server sends it as svc_setangle, which sets the view
 * 	  angles the next commands carry; nothing is predicted for it
 * 	- PlayerPreThink in noclip: checkWaterJump and PlayerJump read a
 * 	  waterlevel svCheckWater no longer updates there, and the server
 * 	  doesn't send it
 * 	- touch / impact functions, triggers
 * 	- dead players: clPredictMove does not predict them
 * 	- a progs.dat whose PlayerPreThink isn't id1's: this models id1's
 * 	  WaterMove drag, checkWaterJump and PlayerJump
 */
function pmNQPlayerMove() {
  if (pmove.movetype === PM_MOVETYPE_NOCLIP) {
    // svAirMove sets velocity to wishvel; svPhysicsClient then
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
    pmNQClientThink();
    vectorMA(pmove.origin, frametime, pmove.velocity, pmove.origin);
    pmove.nqvalid = true;
    onground = pmove.onground ? 0 : -1;
    return;
  }

  nudgePosition(false); // NetQuake's server doesn't snap

  // v_angle is the command's angles
  vectorCopy(pmove.cmd.angles, pmove.angles);

  // last frame's svCheckWater result
  if (pmove.waterlevel < 0) {
    pmNQCheckWater(pmove.angles[YAW]);
  } else {
    waterlevel = pmove.waterlevel;
    watertype = pmove.watertype;
    onladder = pmove.onladder;
  }

  // svRunClients -> svClientThink
  pmNQClientThink();

  // svPhysicsClient -> QC PlayerPreThink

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
    pmNQCheckWaterJump();
  }

  if (pmove.cmd.buttons & BUTTON_JUMP) {
    pmNQPlayerJump();
  } else {
    pmove.oldbuttons &= ~BUTTON_JUMP; // FL_JUMPRELEASED
  }

  // svPhysicsClient

  checkVelocity();

  // MOVETYPE_FLY: SV_FlyMove
  nqFlyMove(
    PM_NQ_MOVER,
    null,
    pmove.origin,
    pmove.velocity,
    frametime,
    null,
  );

  pmove.waterlevel = waterlevel;
  pmove.onladder = onladder;
  pmove.watertype = watertype;
  pmove.nqvalid = true;
  onground = pmove.onground ? 0 : -1;
}

/**
 * Best guess at FL_ONGROUND for a state the server did not report it for
 * (other players): standing on a BSP physent within one unit, and not
 * moving up fast (the pmCatagorizePosition test).
 */
function nqCheckGround(
  origin: Vec3Read,
  velocity: Vec3Read,
): boolean {
  if (velocity[2] > 180) {
    return false;
  }

  _nqPoint[0] = origin[0];
  _nqPoint[1] = origin[1];
  _nqPoint[2] = origin[2] - 1;

  const tr = tracePlayerProbe(origin, _nqPoint);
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
 * @see QW/client/pmove.c PlayerMove
 */
function runPlayerMove(): void {
  frametime = pmove.cmd.msec * 0.001;
  pmove.numtouch = 0;
  pmove.crossedPortal = false;

  // a WALK player takes pmove's arm, as the server's pmove step runs it
  if (
    pmove.nqphysics === true && pmove.spectator !== true &&
    pmove.movetype !== PM_MOVETYPE_WALK
  ) {
    pmNQPlayerMove();
    countTeleportLock();
    return;
  }

  angleVectors(pmove.angles, forward, right, up);

  if (pmove.spectator) {
    spectatorMove();
    return;
  }

  // a step that starts still and in a solid moves from the wire's origin
  // (a plat's push rounded the player into its floor)
  const stuck = stillAndStuck();
  nudgePosition(stuck !== STUCK_NONE);

  // take angles directly from command
  vectorCopy(pmove.cmd.angles, pmove.angles);

  // Deviation: id1's PlayerPreThink drags velocity in water (QuakeC
  // WaterMove) before the server's move reads it; the client never runs
  // PreThink, so it drags here, at the start origin's water level
  if (movevars.waterdrag > 0 && !(pmove.waterjumptime > 0)) {
    pmWaterLevel();
    if (waterlevel !== 0) {
      const scale = Math.fround(
        Math.fround(Math.fround(movevars.waterdrag) * waterlevel) *
          Math.fround(frametime),
      );
      for (let i = 0; i < 3; i++) {
        pmove.velocity[i] -= Math.fround(scale * pmove.velocity[i]);
      }
    }
  }

  // set onground, watertype, and waterlevel
  pmCatagorizePosition();
  // Deviation: QW has no ladders. As QSS's PM_CatagorizePosition, out of deep
  // water; the test is NetQuake's (physics.ts ladderAhead), from the
  // command's yaw, which the server's pmove step passes as well
  onladder = waterlevel < 2 && ladderAheadOfPlayer(pmove.angles[YAW]);

  // PM_FLY neither water jumps nor jumps, nor lets go of a held jump
  // (Quakespasm-Spiked PM_PlayerMove, PM_CheckJump)
  const fly = pmFlying();
  if (waterlevel === 2 && !fly) {
    checkWaterJump();
  }

  if (pmove.velocity[2] < 0) {
    pmove.waterjumptime = 0;
  }

  jumpPending = false;
  if (fly) {
    // no jump
  } else if (pmove.cmd.buttons & BUTTON_JUMP) {
    // Deviation: a jump from the ground waits for the move's friction and
    // acceleration, as NetQuake's SV_ClientThink runs them before
    // PlayerPreThink's jump, so a bunny hop loses its speed to friction on
    // the landing frame. QW jumps first. Swimming, ladders and water jumps
    // keep QW's order.
    jumpPending = !pmove.dead && !(pmove.waterjumptime > 0) &&
      waterlevel < 2 && onground !== -1 && !onladder &&
      !(pmove.oldbuttons & BUTTON_JUMP);
    if (!jumpPending) {
      jumpButton();
    }
  } else {
    pmove.oldbuttons &= ~BUTTON_JUMP;
  }

  // Deviation: QW's PlayerMove has no clamp; the server's NetQuake physics
  // does, so a jump or a push past sv_maxvelocity predicts as it runs
  checkVelocity();

  // a ladder takes NetQuake's friction, in pmLadderMove; PM_FLY flies past
  // one, as Quakespasm-Spiked's does
  if (!onladder || fly) {
    pmFriction();
  }

  if (waterlevel >= 2) {
    pmWaterMove();
  } else if (fly) {
    pmFlyModeMove();
  } else if (onladder) {
    pmLadderMove();
  } else {
    pmAirMove();
  }

  // set onground, watertype, and waterlevel for final spot
  pmCatagorizePosition();
  countTeleportLock();
}

/** Counts the teleporter's back-move lock down by the move's length */
function countTeleportLock(): void {
  // sv.time advances by one frame; teleport_time stays put
  if (pmove.teleporttime > 0) {
    pmove.teleporttime -= frametime;
    if (pmove.teleporttime < 0) {
      pmove.teleporttime = 0;
    }
  }
}

/** @see QW/client/pmove.c Pmove_Init */
export function pmoveInit(): void {
  pmInitBoxHull();
}

// Entry points: each binds its caller's state for the call (pmBind, above)
// and binds back the previous one on return. Calls inside this module use
// the unexported functions they wrap.

/**
 * Runs one move of state with vars (runPlayerMove). Entered again from inside
 * a move (a portal's camera_transform), it moves nothing.
 */
export function playerMove(state: PlayerMove, vars: Movevars): void {
  if (moving) return;
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, vars);
  moving = true;
  try {
    runPlayerMove();
  } finally {
    moving = false;
    pmBind(prevState, prevVars);
  }
}

/**
 * Whether a playerMove is running: a portal's camera_transform is QuakeC run
 * from inside one, and must not start another (#347)
 */
export function pmMoveRunning(): boolean {
  return moving;
}

/** Traces the player hull through state's physents (tracePlayerMove) */
export function pmPlayerMove(
  state: PlayerMove,
  start: Vec3Read,
  end: Vec3Read,
): PmTrace {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    return tracePlayerMove(start, end);
  } finally {
    pmBind(prevState, prevVars);
  }
}

/**
 * Whether the player hull fits at pos among state's physents. With
 * `outsideHoles`, a box that fits only through a portal's hole doesn't: the
 * wall is there once the portal closes (FTE's safeorigin).
 * @see FTEQW engine/common/pmovetst.c PM_TestPlayerPosition
 */
export function pmTestPlayerPosition(
  state: PlayerMove,
  pos: Vec3Read,
  outsideHoles = false,
): boolean {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    return testPlayerPosition(pos) && !(outsideHoles && testInHole);
  } finally {
    pmBind(prevState, prevVars);
  }
}

/** Unrounds a wire origin against state's physents (unroundOrigin) */
export function pmUnroundOrigin(
  state: PlayerMove,
  origin: Float32Array,
): void {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    unroundOrigin(origin);
  } finally {
    pmBind(prevState, prevVars);
  }
}

/** FL_ONGROUND's guess over state's physents (nqCheckGround) */
export function pmNQCheckGround(
  state: PlayerMove,
  origin: Vec3Read,
  velocity: Vec3Read,
): boolean {
  const prevState = pmove;
  const prevVars = movevars;
  pmBind(state, prevVars);
  try {
    return nqCheckGround(origin, velocity);
  } finally {
    pmBind(prevState, prevVars);
  }
}
