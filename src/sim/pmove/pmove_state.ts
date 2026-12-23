// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: constants, the move's state types, and the PlayerMove and Movevars bound for a move

import type { Model } from "../model/types.ts";
import { CONTENTS_EMPTY } from "../model/bspfile.ts";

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

// Player bounds
/** @see QW/client/pmove.c player_mins */
export const playerMins = new Float32Array([-16, -16, -24]);
/** @see QW/client/pmove.c player_maxs */
export const playerMaxs = new Float32Array([16, 16, 32]);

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
  /**
   * 1 when the server's progs has SV_RunClientCommand: its players fly by
   * PM_FLY and noclip by QW's spectator move (runstandardplayerphysics), so
   * the client's replay takes those arms (prediction.ts clPredictUsercmd)
   */
  programmove: number;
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
  programmove: 0,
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

// Physics entity (world + other players/entities to collide with)
/** @see QW/client/pmove.h physent_t */
export class PhysEnt {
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
export type PortalTransformFn = (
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
  /** A walking jump that waits for the move's friction and acceleration */
  jumpPending: boolean;
  /**
   * The first portal physent, numphysent for none. pmBind sets it: only the
   * portals after the last physent that isn't one count, so a side must list
   * its portals last.
   */
  firstPortal: number;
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
  /**
   * The player's box, relative to its origin: what every trace of the move
   * clips with. A side sets it before each move, from the edict's own mins
   * and maxs or the state the server sent; the standard box (playerMins,
   * playerMaxs) is Quake's. A BSP is clipped by the hull that fits its
   * width, with an offset where its mins differ from the hull's (pmove_hull.ts
   * pmHullFor), so both sides clip alike.
   * @see FTEQW engine/common/pmove.c pmove.player_mins
   * @see Quakespasm-Spiked Quake/pmove.c pmove.player_mins
   */
  mins: Float32Array;
  maxs: Float32Array;
  cmd: PmUsercmd;
  numtouch: number;
  touchindex: number[];
  work: PmWork;
  /**
   * The side's camera_transform, or null for a side that moves through no
   * portals; pmAddWorldPhysents lists portals only for a state that has one
   */
  portalTransform: PortalTransformFn | null;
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
 * the server's from its pmove driver (src/server/pmove_driver.ts)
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
    mins: new Float32Array(playerMins),
    maxs: new Float32Array(playerMaxs),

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
      jumpPending: false,
      firstPortal: 0,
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
export let pmove: PlayerMove = createPlayerMove();
export let movevars: Movevars = createMovevars();

/**
 * Binds state and vars, and sets the state's firstPortal. The move's
 * working state is read and written in pmove.work itself, so there is
 * nothing to copy in or out.
 */
export function pmBind(state: PlayerMove, vars: Movevars): void {
  pmove = state;
  movevars = vars;
  let first = state.numphysent;
  while (first > 1 && state.physents[first - 1].isportal) first--;
  state.work.firstPortal = first;
}

export const forward = new Float32Array(3);
export const right = new Float32Array(3);
export const up = new Float32Array(3);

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
