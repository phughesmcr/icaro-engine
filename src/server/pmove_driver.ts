// Origin: QW/server/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; FTEQW engine/server/sv_user.c
/**
 * The server's side of the one pmove:
 * its own move state, and the physents a pmove step moves against.
 */

import { type Edict, prEdictNum, prEdictToProg } from "../vm/edict_mem.ts";
import { prGlobalStruct, prGlobalVector, qcvm } from "../vm/progs.ts";
import {
  BUTTON_JUMP,
  createMovevars,
  createPlayerMove,
  MAX_PHYSENTS,
  type Movevars,
  type PlayerMove,
  PM_MOVETYPE_WALK,
  pmClearPhysents,
  pmGetOnGround,
  pmGetOnLadder,
  pmGetWaterLevel,
  pmGetWaterType,
} from "../sim/pmove/pmove_state.ts";
import { pmTestPlayerPosition } from "../sim/pmove/pmove.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../vm/opcodes.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import {
  FL_JUMPRELEASED,
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import { prExtfields } from "../vm/edict.ts";
import { prExtfuncs } from "../vm/progs_init.ts";
import type { Client } from "./state.ts";
import { sv, svs } from "./state.ts";
import { pmAddWorldPhysents } from "../sim/pmove/physents.ts";
import { svPortalTurnNote } from "./teleport.ts";

/** The server's pmove state, owned here and bound for each move */
export const svPmove: PlayerMove = createPlayerMove();
svPmove.portalTransform = svPortalTransform;
/** The server's movevars, filled for each move (svFillMovevars) */
export const svMovevars: Movevars = createMovevars();

/**
 * Fills state's physents for player's next step of `frametime` seconds: the
 * world as physent 0, then the solid edicts near the player
 * (physents.ts pmAddWorldPhysents), each with its edict number as info.
 * @see QW/server/sv_user.c AddLinksToPmove
 */
export function svBuildPhysents(
  state: PlayerMove,
  player: Edict,
  frametime: number,
  maxvelocity: number,
): void {
  const world = state.physents[0];
  world.model = sv.worldmodel;
  world.origin.fill(0);
  world.info = 0;
  world.contents = 0;
  world.isportal = false;
  state.numphysent = 1;

  pmAddWorldPhysents(
    state,
    sv.world,
    player,
    player.v.absmin,
    player.v.absmax,
    frametime,
    maxvelocity,
    svs.maxclients,
    1,
  );
}

/**
 * pmove's portal transform on the server: the portal's QuakeC
 * camera_transform, with self the portal, parm0 the origin and parm1 the
 * view angles, and v_forward, v_right and v_up the three directions. It
 * returns the moved origin, and leaves the directions turned in the same
 * globals. False, and nothing run, for a portal with no callback.
 * @see FTEQW engine/common/pmove.c PM_PortalTransform
 */
function svPortalTransform(
  info: number,
  org: Float32Array,
  angles: Float32Array,
  a: Float32Array,
  b: Float32Array,
  c: Float32Array,
): boolean {
  const field = prExtfields.camera_transform;
  if (field < 0 || info < 1 || info >= sv.numEdicts) return false;
  const portal = prEdictNum(info);
  if (portal.free) return false;
  const fn = portal._fieldAccessor.getInt32(field);
  // PR_ExecuteProgram stops the server for a bad function
  if (fn <= 0 || fn >= qcvm.prFunctions.length) return false;
  const g = prGlobalStruct();
  const self = g.self;
  try {
    g.self = prEdictToProg(portal);
    prGlobalVector(OFS_PARM0).set(org);
    prGlobalVector(OFS_PARM1).set(angles);
    g.v_forward = a;
    g.v_right = b;
    g.v_up = c;
    prExecuteProgram(fn);
    org.set(prGlobalVector(OFS_RETURN));
    a.set(g.v_forward);
    b.set(g.v_right);
    c.set(g.v_up);
  } finally {
    g.self = self;
  }
  return true;
}

/**
 * Whether ent's step runs pmove: a WALK player of any box, no
 * .customphysics, not paused by .pausetime, in a progs with neither
 * SV_PlayerPhysics (NetQuake's path, with the function in place of
 * SV_ClientThink) nor SV_RunClientCommand (qc_overrides.ts).
 * Tested before PlayerPreThink and again after it.
 */
export function svPmoveEligible(ent: Edict): boolean {
  return ent.v.movetype === MOVETYPE_WALK && svPmoveMovable(ent);
}

/**
 * Whether the client can't predict ent as the server moves it: PF_NOPREDICT.
 * A WALK player moves by pmove, in its own box (the client has it from
 * svc_playerinfo); NOCLIP and FLY by NetQuake's arms, on both sides; in a
 * progs with SV_RunClientCommand all three by pmove's own arms, as
 * runstandardplayerphysics (#347) moves them, and the client's
 * clPredictUsercmd takes them under _movevars' programmove. Anything else,
 * or a guard svPmoveEligible tests, is the server's. So is any player whose
 * moves don't run as they arrive (client.move.runs), which SV_Physics moves
 * by NetQuake's walk with the frame.
 */
export function svPmoveNoPredict(client: Client, ent: Edict): boolean {
  if (!client.move.runs) return true;
  const movetype = ent.v.movetype;
  // SV_RunClientCommand: the client predicts walk, fly and noclip with
  // playerMove, as FTEQW and Quakespasm-Spiked do. The server's #347 flies by
  // PM_FLY and noclips by QW's spectator move, and the client's replay takes
  // those arms when _movevars says the progs has the function
  // (prediction.ts clPredictUsercmd).
  if (prExtfuncs.SV_RunClientCommand !== 0) {
    return movetype !== MOVETYPE_WALK && movetype !== MOVETYPE_NOCLIP &&
      movetype !== MOVETYPE_FLY;
  }
  if (
    movetype !== MOVETYPE_WALK && movetype !== MOVETYPE_NOCLIP &&
    movetype !== MOVETYPE_FLY
  ) {
    return true;
  }
  return !svPmoveMovable(ent);
}

/**
 * Sets s's box to ent's own, which a move traces with (pmove_hull.ts
 * pmHullFor). Quakespasm-Spiked and FTEQW size pmove from the entity too.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_both_pmove
 */
export function svPmoveBox(s: PlayerMove, ent: Edict): void {
  s.mins.set(ent.v.mins);
  s.maxs.set(ent.v.maxs);
}

/** svPmoveEligible's guards but the movetype */
function svPmoveMovable(ent: Edict): boolean {
  if (
    prExtfuncs.SV_PlayerPhysics !== 0 || prExtfuncs.SV_RunClientCommand !== 0
  ) {
    return false;
  }
  // .customphysics replaces the movetype's physics
  const custom = prExtfields.customphysics;
  if (custom >= 0 && ent._fieldAccessor.getInt32(custom) !== 0) return false;
  const pause = prExtfuncs.pausetime;
  if (pause >= 0 && sv.time < ent._fieldAccessor.getFloat(pause)) {
    return false;
  }
  return true;
}

// The step's state before PlayerPreThink (svPmoveSnapshot)
let _z = 0;
let _vx = 0;
let _vy = 0;
let _teleportTime = 0;
let _waterjump = 0;
let _jumpable = false;

/** The level's QuakeC water drag, once seen (svPmoveDetectDrag) */
export const svPmoveLevel = { waterdrag: false };

/** A new level's progs has not dragged yet, nor has a move met its models */
export function svPmoveNewLevel(): void {
  svPmoveLevel.waterdrag = false;
  pmClearPhysents(svPmove);
}

/** Keeps what PlayerPreThink may write and a pmove step undoes */
export function svPmoveSnapshot(ent: Edict): void {
  const flags = ent.v.flags | 0;
  const v = ent.v.velocity;
  _vx = v[0];
  _vy = v[1];
  _z = v[2];
  _teleportTime = ent.v.teleport_time;
  _waterjump = flags & FL_WATERJUMP;
  _jumpable = (flags & FL_JUMPRELEASED) !== 0 && (flags & FL_ONGROUND) !== 0;
}

/** The teleport_time svPmoveSnapshot kept, from before PlayerPreThink */
export function svPmoveSnapshotLock(): number {
  return _teleportTime;
}

/** id1 WaterMove's factor, in the float32 its QuakeC computes */
function dragScale(level: number, frametime: number): number {
  const f32 = Math.fround;
  return f32(f32(f32(0.8) * level) * f32(frametime));
}

/**
 * After any step's PlayerPreThink: notes the level's progs dragging velocity
 * in water as id1's WaterMove does, when both horizontal components are
 * exactly what it leaves and were not both zero. Once seen it stays on for
 * the level. velocity_z is not compared: swimming up overwrites it.
 */
export function svPmoveDetectDrag(ent: Edict, frametime: number): void {
  if (svPmoveLevel.waterdrag) return;
  const level = ent.v.waterlevel;
  if (!(level > 0) || _waterjump !== 0 || (_vx === 0 && _vy === 0)) return;
  const f32 = Math.fround;
  const scale = dragScale(level, frametime);
  const v = ent.v.velocity;
  if (
    v[0] === f32(_vx - f32(scale * _vx)) && v[1] === f32(_vy - f32(scale * _vy))
  ) {
    svPmoveLevel.waterdrag = true;
  }
}

/**
 * Undoes id1's two jump writes in PlayerPreThink, so playerMove does the
 * jump, and puts teleport_time and FL_WATERJUMP back. Returns the step's
 * oldbuttons: client.pmove.jumpHeld, with the jump bit set when a mod jumped
 * faster than 180 on its own, so a held button does not jump again.
 * @see FTEQW engine/server/sv_user.c SV_RunCmd
 */
export function svPmoveUndoJumps(
  ent: Edict,
  jumpHeld: number,
  frametime: number,
): number {
  const f32 = Math.fround;
  const v = ent.v.velocity;
  const flags = ent.v.flags | 0;
  const level = ent.v.waterlevel;
  // b: the velocity_z id1's WaterMove left, before either jump
  const b = svPmoveLevel.waterdrag && level > 0 && _waterjump === 0 ?
    f32(_z - f32(dragScale(level, frametime) * _z)) :
    _z;
  let held = jumpHeld;
  if (v[2] === 225 && ent.v.teleport_time !== _teleportTime) {
    v[2] = b; // CheckWaterJump: playerMove does its own
  } else if (_jumpable && (flags & FL_JUMPRELEASED) === 0) {
    if (v[2] === f32(b + 270)) {
      v[2] = b; // PlayerJump's 270: playerMove jumps
    } else if (v[2] === f32(_z + 270)) {
      v[2] = _z;
    } else if (v[2] > b) {
      // the mod's own jump speed, which it keeps
      if (v[2] > 180) held |= BUTTON_JUMP;
      else v[2] -= 270;
    }
  }
  ent.v.teleport_time = _teleportTime;
  ent.v.flags = (flags & ~FL_WATERJUMP) | _waterjump;
  return held;
}

/**
 * Fills svPmove for ent's step from the edict, the command and the client's
 * own pmove state, and svMovevars' player gravity
 */
export function svPmoveFill(
  client: Client,
  ent: Edict,
  msec: number,
  buttons: number,
  oldbuttons: number,
): void {
  const s = svPmove;
  s.origin.set(ent.v.origin);
  s.velocity.set(ent.v.velocity);
  s.angles.set(ent.v.v_angle);
  s.cmd.angles.set(ent.v.v_angle);
  const cmd = client.cmd;
  s.cmd.msec = msec;
  s.cmd.forwardmove = cmd.forwardmove;
  s.cmd.sidemove = cmd.sidemove;
  s.cmd.upmove = cmd.upmove;
  s.cmd.buttons = buttons; // the command's, never .button2
  s.oldbuttons = oldbuttons;
  s.waterjumptime = client.pmove.waterJumpTime;
  const lock = ent.v.teleport_time - sv.time;
  s.teleporttime = lock > 0 ? lock : 0;
  s.dead = ent.v.health <= 0;
  s.spectator = false;
  s.nqphysics = false;
  s.movetype = PM_MOVETYPE_WALK;
  svPmoveBox(s, ent);
  svMovevars.entgravity = svPlayerGravity(ent);
}

/** ent's .gravity, 0 (or no such field) meaning 1, as svAddGravity reads it */
export function svPlayerGravity(ent: Edict): number {
  const field = prExtfields.gravity;
  const gravity = field >= 0 ? ent._fieldAccessor.getFloat(field) : 0;
  return gravity !== 0 ? gravity : 1;
}

/**
 * Writes svPmove's move back to ent and client, before any link or touch:
 * origin and velocity, the ground (FL_ONGROUND and groundentity from the
 * ground physent's edict; left as it was in the air), the water level and
 * type, and .oldorigin where the box is clear (not just through a portal's
 * hole), for svCheckStuck. A move through a portal turns .v_angle as it
 * turned the view (FTE's pmove.angles), unless .fixangle is set.
 *
 * The turn is numbered for the client (teleport.ts svPortalTurnNote): moves
 * it made before it turned its own view are turned by it.
 * A client's
 * water jump (FL_WATERJUMP while it runs), jump held and ladder are its own;
 * an edict with no client (a #347 bot) keeps its water jump in
 * teleport_time, as Quakespasm-Spiked does.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_both_pmove
 */
export function svPmoveWriteBack(client: Client | null, ent: Edict): void {
  const s = svPmove;
  ent.v.origin.set(s.origin);
  ent.v.velocity.set(s.velocity);
  let flags = ent.v.flags | 0;
  const ground = pmGetOnGround(s);
  if (ground !== -1) {
    flags |= FL_ONGROUND;
    ent.v.groundentity = prEdictToProg(prEdictNum(s.physents[ground].info));
  } else {
    flags &= ~FL_ONGROUND;
  }
  if (client !== null) {
    client.pmove.waterJumpTime = s.waterjumptime;
    flags = s.waterjumptime > 0 ? flags | FL_WATERJUMP : flags & ~FL_WATERJUMP;
    client.pmove.jumpHeld = s.oldbuttons & BUTTON_JUMP;
    client.pmove.onladder = pmGetOnLadder(s);
  } else {
    ent.v.teleport_time = s.waterjumptime > 0 ? sv.time + s.waterjumptime : 0;
  }
  ent.v.flags = flags;
  ent.v.waterlevel = pmGetWaterLevel(s);
  ent.v.watertype = pmGetWaterType(s);
  if (pmTestPlayerPosition(s, s.origin, true)) ent.v.oldorigin.set(s.origin);
  // FTE: not over a turn QuakeC set (a teleport's) this frame. Not in FTE:
  // the turn is numbered for the client (teleport.ts), and the move's next
  // steps go on with it (client_move.ts svRunMoveSteps)
  if (s.crossedPortal && ent.v.fixangle === 0) {
    if (client !== null) {
      svPortalTurnNote(client, client.move.sequence, ent.v.v_angle, s.angles);
      client.teleport.portalStepTurned = true;
    }
    ent.v.v_angle.set(s.angles);
  }
}

// The edicts each running move's solid touches go to, a frame per move
// (svPmovePushTouches): a touch that runs #347 on another edict pushes its
// own frame and leaves this one alone. Moves deeper than TOUCH_DEPTH touch
// nothing.
const TOUCH_DEPTH = 8;
const _touched = new Int32Array((MAX_PHYSENTS + 1) * TOUCH_DEPTH);
let _touchTop = 0;

/**
 * Keeps the distinct edicts svPmove's move touched, in order, the world
 * included, before anything else can move: the list repeats, and keeps the
 * step-up attempt that lost, as in QW. Returns the frame, for
 * svPmoveTouchCount, svPmoveTouched and svPmovePopTouches.
 */
export function svPmovePushTouches(): number {
  const frame = _touchTop;
  if (frame + MAX_PHYSENTS + 1 > _touched.length) return -1; // too deep
  const s = svPmove;
  let n = 0;
  for (let i = 0; i < s.numtouch; i++) {
    const info = s.physents[s.touchindex[i]].info;
    let seen = false;
    for (let j = 0; j < n && !seen; j++) {
      seen = _touched[frame + 1 + j] === info;
    }
    if (!seen && n < MAX_PHYSENTS) _touched[frame + 1 + n++] = info;
  }
  _touched[frame] = n;
  _touchTop = frame + 1 + n;
  return frame;
}

/** How many edicts the frame holds */
export function svPmoveTouchCount(frame: number): number {
  return frame >= 0 ? _touched[frame] : 0;
}

/** The frame's i'th edict number */
export function svPmoveTouched(frame: number, i: number): number {
  return _touched[frame + 1 + i];
}

/** Ends the frame, and any left above it */
export function svPmovePopTouches(frame: number): void {
  if (frame >= 0) _touchTop = frame;
}
