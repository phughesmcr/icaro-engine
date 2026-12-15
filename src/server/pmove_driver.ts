// Origin: QW/server/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; FTEQW engine/server/sv_user.c
/**
 * The server's side of the one pmove (docs/design/stage-5-pmove-protocol.md):
 * its own move state, and the physents a pmove step moves against.
 */

import type { Edict } from "../vm/progs.ts";
import {
  BUTTON_JUMP,
  createMovevars,
  createPlayerMove,
  MAX_PHYSENTS,
  type Movevars,
  playerMaxs,
  playerMins,
  type PlayerMove,
  PM_MOVETYPE_WALK,
  pmGetOnGround,
  pmGetOnLadder,
  pmGetWaterLevel,
  pmGetWaterType,
  pmTestPlayerPosition,
} from "../sim/pmove/pmove.ts";
import {
  FL_JUMPRELEASED,
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import { prEdictNum, prEdictToProg } from "../vm/progs.ts";
import { prExtfields, prExtfuncs } from "../vm/edict.ts";
import { qcvm } from "../vm/progs_state.ts";
import { edHasPhysics } from "../vm/handlers.ts";
import type { Client } from "./state.ts";
import type { AreaNode } from "../sim/world_state.ts";
import { AREA_NODES } from "../sim/world_state.ts";
import { MAX_EDICTS } from "../sim/limits.ts";
import { PS_BOX, PS_BSP } from "../net/protocol/protocol_defs.ts";
import type { Link } from "../sim/link.ts";
import { sv, svs } from "./state.ts";
import { svPhysentSolid } from "./entity_delta.ts";

/** The server's pmove state, owned here and bound for each move */
export const svPmove: PlayerMove = createPlayerMove();
/** The server's movevars, filled for each move (svFillMovevars) */
export const svMovevars: Movevars = createMovevars();

/** An area link with its edict, as world.ts svLinkEdict sets it */
interface AreaLink extends Link {
  _owner?: Edict;
}

// The walk's scratch: the nodes still to visit, and the solid edicts found
const _nodes: AreaNode[] = new Array(AREA_NODES * 2);
const _near: (Edict | null)[] = new Array(MAX_EDICTS).fill(null);
const _mins = new Float32Array(3);
const _maxs = new Float32Array(3);

/**
 * The contents a negative skin gives a brush or box: water, ladder and the
 * like; 0 for a solid. As the client reads the skin byte (prediction.ts
 * skinContents).
 */
function skinContents(skin: number): number {
  return skin < 0 ? skin | 0 : 0;
}

/**
 * Fills state's physents for player's next step of `frametime` seconds: the
 * world as physent 0, then each solid edict near the player, brushes before
 * boxes, up to MAX_PHYSENTS. Near is the player's box grown by 256 units, or
 * by the furthest sv_maxvelocity reaches in the step if that is more. Each
 * physent's info is its edict number. The test of which edicts count is
 * svPhysentSolid, the one the client's prediction gets its solids from, and
 * a dead player is left out, as the client leaves out PF_DEAD.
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
  state.numphysent = 1;

  const grow = Math.max(256, maxvelocity * frametime + 56);
  const absmin = player.v.absmin;
  const absmax = player.v.absmax;
  for (let i = 0; i < 3; i++) {
    _mins[i] = absmin[i] - grow;
    _maxs[i] = absmax[i] + grow;
  }

  // the solid edicts in the area nodes the box overlaps
  let near = 0;
  let top = 0;
  _nodes[top++] = sv.world.areanodes[0];
  while (top > 0) {
    const node = _nodes[--top];
    for (
      let l: AreaLink = node.solidEdicts.next;
      l !== node.solidEdicts;
      l = l.next
    ) {
      const touch = l._owner;
      if (touch === undefined || touch === player || touch.free) continue;
      const tmin = touch.v.absmin;
      const tmax = touch.v.absmax;
      if (
        _mins[0] > tmax[0] || _mins[1] > tmax[1] || _mins[2] > tmax[2] ||
        _maxs[0] < tmin[0] || _maxs[1] < tmin[1] || _maxs[2] < tmin[2]
      ) {
        continue;
      }
      if (near < _near.length) _near[near++] = touch;
    }
    if (node.axis === -1) continue;
    if (_maxs[node.axis] > node.dist) _nodes[top++] = node.children[0]!;
    if (_mins[node.axis] < node.dist) _nodes[top++] = node.children[1]!;
  }

  // brushes first, then boxes, as the client adds them
  for (let pass = 0; pass < 2; pass++) {
    const want = pass === 0 ? PS_BSP : PS_BOX;
    for (let i = 0; i < near; i++) {
      const ent = _near[i]!;
      if (svPhysentSolid(ent, player) !== want) continue;
      if (ent.index <= svs.maxclients && ent.v.health <= 0) continue;
      if (state.numphysent >= MAX_PHYSENTS) return;
      const pe = state.physents[state.numphysent];
      if (want === PS_BSP) {
        const index = ent.v.modelindex | 0;
        const model = index >= 0 && index < sv.models.length ?
          sv.models[index] :
          null;
        if (model === null || model.hulls.length < 2) continue;
        const hull = model.hulls[1];
        if (hull.firstclipnode === 0 && !model.clipbox) continue;
        pe.model = model;
      } else {
        pe.model = null;
        pe.mins.set(ent.v.mins);
        pe.maxs.set(ent.v.maxs);
      }
      pe.origin.set(ent.v.origin);
      pe.info = ent.index;
      pe.contents = skinContents(ent.v.skin);
      state.numphysent++;
    }
  }
  for (let i = 0; i < near; i++) _near[i] = null;
}

/**
 * Whether ent's step runs pmove: a WALK player with the standard hull, no
 * .customphysics or TS physics handler, not paused by .pausetime, in a progs
 * with neither SV_PlayerPhysics (NetQuake's path, with the function in
 * place of SV_ClientThink) nor SV_RunClientCommand (qc_overrides.ts).
 * Tested before PlayerPreThink and again after it.
 */
export function svPmoveEligible(ent: Edict): boolean {
  return ent.v.movetype === MOVETYPE_WALK && svPmoveMovable(ent);
}

/**
 * Whether the client can't predict ent as the server moves it: PF_NOPREDICT.
 * A WALK player moves by pmove; NOCLIP and FLY by NetQuake's arms, on both
 * sides; anything else, or a guard svPmoveEligible tests, is the server's.
 * So is any player whose moves don't run as they arrive (client.runsMoves),
 * which SV_Physics moves by NetQuake's walk with the frame.
 * @see docs/design/stage-5-pmove-protocol.md Client prediction and the wire
 */
export function svPmoveNoPredict(client: Client, ent: Edict): boolean {
  if (!client.runsMoves) return true;
  const movetype = ent.v.movetype;
  // SV_RunClientCommand: the client predicts the walk with playerMove, as
  // FTEQW and Quakespasm-Spiked do, in the hull it traces. Deviation: they
  // predict fly and noclip too; the server's #347 has no fly, and its noclip
  // is QW's spectator move where the client's is NetQuake's.
  if (prExtfuncs.SV_RunClientCommand !== 0) {
    return movetype !== MOVETYPE_WALK || !svStandardHull(ent);
  }
  if (
    movetype !== MOVETYPE_WALK && movetype !== MOVETYPE_NOCLIP &&
    movetype !== MOVETYPE_FLY
  ) {
    return true;
  }
  return !svPmoveMovable(ent);
}

/** Whether ent's box is the one playerMove traces */
export function svStandardHull(ent: Edict): boolean {
  const mins = ent.v.mins;
  const maxs = ent.v.maxs;
  for (let i = 0; i < 3; i++) {
    if (mins[i] !== playerMins[i] || maxs[i] !== playerMaxs[i]) return false;
  }
  return true;
}

/** svPmoveEligible's guards but the movetype */
function svPmoveMovable(ent: Edict): boolean {
  if (
    prExtfuncs.SV_PlayerPhysics !== 0 || prExtfuncs.SV_RunClientCommand !== 0
  ) {
    return false;
  }
  if (!svStandardHull(ent)) return false;
  // .customphysics or a TS physics handler replaces the movetype's physics
  const custom = qcvm.extfields.customphysics;
  const word = custom >= 0 ? ent._fieldAccessor.getInt32(custom) : 0;
  if (edHasPhysics(ent, word)) return false;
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

/** A new level's progs has not dragged yet */
export function svPmoveNewLevel(): void {
  svPmoveLevel.waterdrag = false;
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

/**
 * Puts back the teleport_time and FL_WATERJUMP svPmoveSnapshot kept, and
 * nothing else: an SV_RunClientCommand step's PlayerPreThink, whose id1
 * CheckWaterJump would leave a 2 s back-move lock
 */
export function svPmoveRestoreLocks(ent: Edict): void {
  ent.v.teleport_time = _teleportTime;
  ent.v.flags = ((ent.v.flags | 0) & ~FL_WATERJUMP) | _waterjump;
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
 * @see docs/design/stage-5-pmove-protocol.md Predicting QuakeC water drag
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
 * oldbuttons: client.jumpHeld, with the jump bit set when a mod jumped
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
  s.waterjumptime = client.waterJumpTime;
  const lock = ent.v.teleport_time - sv.time;
  s.teleporttime = lock > 0 ? lock : 0;
  s.dead = ent.v.health <= 0;
  s.spectator = false;
  s.nqphysics = false;
  s.movetype = PM_MOVETYPE_WALK;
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
 * type, and .oldorigin where the box is clear, for svCheckStuck. A client's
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
    client.waterJumpTime = s.waterjumptime;
    flags = s.waterjumptime > 0 ? flags | FL_WATERJUMP : flags & ~FL_WATERJUMP;
    client.jumpHeld = s.oldbuttons & BUTTON_JUMP;
    client.onladder = pmGetOnLadder(s);
  } else {
    ent.v.teleport_time = s.waterjumptime > 0 ? sv.time + s.waterjumptime : 0;
  }
  ent.v.flags = flags;
  ent.v.waterlevel = pmGetWaterLevel(s);
  ent.v.watertype = pmGetWaterType(s);
  if (pmTestPlayerPosition(s, s.origin)) ent.v.oldorigin.set(s.origin);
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
