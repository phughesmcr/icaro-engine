// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; QW/server/sv_user.c
// server code for moving users

import { Sys_Printf } from "../../platform/sys.ts";
import { MOVE_NOMONSTERS, SV_MoveInto, trace_t } from "./world.ts";
import { ANTILAG_NONE, SV_AntilagBegin, SV_AntilagEnd } from "./sv_antilag.ts";
import { cvar_t } from "../console/cvar.ts";
import {
  Cbuf_InsertText,
  Cmd_ClientNames,
  Cmd_ExecuteString,
  src_client,
} from "../console/cmd.ts";
import { NET_GetMessage } from "../net/net_main.ts";
import { server_context } from "../host/server_context.ts";
import { V_CalcRoll as _V_CalcRoll } from "../common/v_roll.ts";
import {
  clc_delta,
  clc_disconnect,
  clc_icaro_ext,
  clc_move,
  CLC_MOVE_BACKUP,
  clc_nop,
  clc_stringcmd,
} from "../common/protocol_defs.ts";
import {
  Con_DPrintf,
  MSG_BeginReading,
  MSG_ReadAngle16,
  MSG_ReadByte,
  MSG_ReadChar,
  MSG_ReadFloat,
  MSG_ReadShort,
  MSG_ReadString,
} from "../common/common.ts";
import {
  AngleVectors,
  DotProduct,
  Length,
  M_PI,
  vec3_origin,
  type Vec3Read,
  VectorAdd,
  VectorCopy,
  VectorMA,
  VectorNormalize,
  VectorScale,
} from "../common/mathlib.ts";
import { ON_EPSILON, PITCH, ROLL, YAW } from "../common/engine_defs.ts";
import {
  sv,
  sv_accelerate,
  sv_edgefriction,
  sv_friction,
  sv_idealpitchscale,
  sv_maxspeed,
  SV_Move,
  SV_Physics_Client,
  sv_stopspeed,
  svs,
} from "./sv_phys.ts";
import { host_state, host_timing } from "../host/host_state.ts";
import { localClient } from "../host/local_client.ts";
import { msg_state } from "../common/msg_state.ts";
import { OFS_PARM0 } from "../progs/pr_comp.ts";
import {
  CLIENT_COMMAND_SIZE,
  pr_extfields,
  pr_extfuncs,
} from "../progs/pr_edict.ts";
import { PR_ExecuteProgram } from "../progs/pr_exec.ts";
import { type edict_t, EDICT_TO_PROG, G_INT_SET } from "../progs/progs.ts";
import { PR_GlobalStruct, qcvm } from "../progs/progs_state.ts";
import type { client_t } from "./server.ts";
import {
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_WALK,
  SV_MOVE_FLOOD_BURST,
  SV_MOVE_FLOOD_RATE,
} from "./server.ts";
import { net_state } from "../net/net_state.ts";

// C's movement functions read the globals host_client and sv_player; here
// they take the client or its edict, as QuakeWorld's server passes the client.
// SV_RunClients still sets sv_player, which C reads where it isn't the moving
// edict: SV_WalkMove's waterjump test, and SV_SetIdealPitch for
// SV_WriteClientdataToMessage. host_client is set only for a client's
// commands, by SV_ExecuteUserCommand.

const MAX_FORWARD = 6;

// johnfitz (FitzQuake, kept by QuakeSpasm and Ironwail): noclip flies where
// you look at sv_maxspeed. Deliberate deviation: Ironwail defaults it to 1;
// the port defaults to 0, id's noclip
export const sv_altnoclip = new cvar_t("sv_altnoclip", "0", true);
const NUM_PING_TIMES = 16;

// module-level state (matching C static/global variables)
const forward = new Float32Array(3);
const right = new Float32Array(3);
const up = new Float32Array(3);

const wishdir = new Float32Array(3);
let wishspeed = 0;

// Cached buffers to avoid per-frame allocations (Golden Rule #4)
const _airaccel_wishvel = new Float32Array(3);
const _idealpitch_z = new Float32Array(MAX_FORWARD);
const _idealpitch_top = new Float32Array(3);
const _idealpitch_bottom = new Float32Array(3);
const _watermove_wishvel = new Float32Array(3);
const _airmove_wishvel = new Float32Array(3);
const _clientthink_v_angle = new Float32Array(3);
const _userfriction_start = new Float32Array(3);
const _userfriction_stop = new Float32Array(3);

// world. C's unchecked float * globals: SV_ClientThink sets them before any
// move function reads them.
let angles: Float32Array = null!; // float *
let origin: Float32Array = null!; // float *
let velocity: Float32Array = null!; // float *

// qboolean in C: SV_ClientThink stores flags & FL_ONGROUND
let onground: boolean | number = false;

let cmd: client_t["cmd"] = { forwardmove: 0, sidemove: 0, upmove: 0 };

// key_game is keys.ts's and src_client cmd.ts's; re-exported here

export { key_game } from "../keys/keys.ts";
export { src_client } from "../console/cmd.ts";

// The roll a client's view gets (v_roll.ts), a call target tests stub
// (SV_User_TestHooks). In C it is a plain call; production binds it once, here.
let V_CalcRoll = _V_CalcRoll;

/** The call targets SV_User_TestHooks can replace. */
export interface sv_user_hooks_t {
  V_CalcRoll?: typeof _V_CalcRoll;
}

/**
 * Test-only: replaces V_CalcRoll and returns the one it replaced, for the test
 * to pass back in its finally. Production code never calls it.
 */
export function SV_User_TestHooks(
  hooks: sv_user_hooks_t,
): sv_user_hooks_t {
  const prev: sv_user_hooks_t = {};
  if (hooks.V_CalcRoll !== undefined) {
    prev.V_CalcRoll = V_CalcRoll;
    V_CalcRoll = hooks.V_CalcRoll;
  }
  return prev;
}

function SV_EnsureClientCmd(client: client_t): client_t["cmd"] {
  if (client.cmd == null) {
    client.cmd = { forwardmove: 0, sidemove: 0, upmove: 0 };
  }

  return client.cmd;
}

/**
 * Whether s begins with the command word name, in any case: what follows must
 * end the word as COM_Parse would
 */
function SV_CommandIs(s: string, name: string): boolean {
  if (!Q_strncasecmp(s, name, name.length)) return false;
  return s.length === name.length || s.charCodeAt(name.length) <= 32 ||
    "{}()':".includes(s[name.length]);
}

function Q_strncasecmp(s1: string, s2: string, n: number): boolean {
  return s1.substring(0, n).toLowerCase() === s2.substring(0, n).toLowerCase();
}

/**
 * The commands a client may send (id's list in SV_ReadClientMessage). Also
 * checked by PF_clientcommand, which runs a command as if a client had sent
 * it. Web-only: the list is the commands registered with the CLIENT_OK flag
 * (platform/trust.ts). Deliberate deviation: id matches each name as a
 * prefix, so "sayfoo" passed on say's flag and a command that merely started
 * with a listed name would have too (#294); here the whole word must match,
 * in any case. Host_Init and game_server.ts register them before NET_Init,
 * so before any client message.
 */
export function SV_ClientCommandAllowed(s: string): boolean {
  const names = Cmd_ClientNames();
  for (let i = 0; i < names.length; i++) {
    if (SV_CommandIs(s, names[i])) return true;
  }

  // id's list also names ban (net_dgrm.c NET_Ban_f, built with BAN_TEST),
  // which this port doesn't register, so no command carries its flag. Kept
  // as id had it: a client's "ban..." line passes here, and Cmd_ExecuteString
  // then finds no command and, for src_client, runs no alias or cvar
  // (QuakeSpasm).
  return SV_CommandIs(s, "ban");
}

/**
 * sv_user.c SV_ReadClientMessage (Ironwail): a progs with SV_ParseClientCommand
 * gets a client's command in place of the engine, and runs what it wants run
 * with clientcommand. spawn, begin and prespawn stay the engine's, so that a
 * client can always join. Returns whether the progs got s.
 */
function SV_QCParseClientCommand(client: client_t, s: string): boolean {
  const fnum = pr_extfuncs.SV_ParseClientCommand;
  if (
    fnum === 0 || Q_strncasecmp(s, "spawn", 5) ||
    Q_strncasecmp(s, "begin", 5) || Q_strncasecmp(s, "prespawn", 8)
  ) {
    return false;
  }

  const ofs = pr_extfuncs.clientCommand;
  const data = qcvm.pr_strings_data;
  const length = Math.min(s.length, CLIENT_COMMAND_SIZE - 1);
  for (let i = 0; i < length; i++) {
    data[ofs + i] = s.charCodeAt(i) & 0xff;
  }
  data[ofs + length] = 0;

  G_INT_SET(OFS_PARM0, ofs);
  PR_GlobalStruct().time = sv.time;
  PR_GlobalStruct().self = EDICT_TO_PROG(client.edict!);
  PR_ExecuteProgram(fnum);
  return true;
}

export function SV_SetIdealPitch(ent: edict_t): void {
  // Use cached buffers instead of allocating per-call
  const z = _idealpitch_z;
  const top = _idealpitch_top;
  const bottom = _idealpitch_bottom;

  if (!((ent.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  const angleval = ent.v.angles[YAW] * M_PI * 2 / 360;
  const sinval = Math.sin(angleval);
  const cosval = Math.cos(angleval);

  for (let i = 0; i < MAX_FORWARD; i++) {
    top[0] = ent.v.origin[0] + cosval * (i + 3) * 12;
    top[1] = ent.v.origin[1] + sinval * (i + 3) * 12;
    top[2] = ent.v.origin[2] +
      ent.v.view_ofs[2];

    bottom[0] = top[0];
    bottom[1] = top[1];
    bottom[2] = top[2] - 160;

    const tr = SV_Move(
      top,
      vec3_origin,
      vec3_origin,
      bottom,
      1,
      ent,
    );
    if (tr.allsolid) {
      return; // looking at a wall, leave ideal the way is was
    }

    if (tr.fraction === 1) {
      return; // near a dropoff
    }

    z[i] = top[2] + tr.fraction * (bottom[2] - top[2]);
  }

  let dir = 0;
  let steps = 0;
  for (let j = 1; j < MAX_FORWARD; j++) {
    // C declares step and dir as int, so each height step is truncated
    const step = (z[j] - z[j - 1]) | 0;
    if (step > -ON_EPSILON && step < ON_EPSILON) {
      continue;
    }

    if (dir && (step - dir > ON_EPSILON || step - dir < -ON_EPSILON)) {
      return; // mixed changes
    }

    steps++;
    dir = step;
  }

  if (dir === 0) {
    ent.v.idealpitch = 0;
    return;
  }

  if (steps < 2) {
    return;
  }
  ent.v.idealpitch = -dir * sv_idealpitchscale.value;
}

export function SV_UserFriction(ent: edict_t): void {
  const vel = velocity;
  const start = _userfriction_start;
  const stop = _userfriction_stop;

  const speed = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1]);
  if (speed === 0) {
    return;
  }

  // if the leading edge is over a dropoff, increase friction
  start[0] = stop[0] = origin[0] + vel[0] / speed * 16;
  start[1] = stop[1] = origin[1] + vel[1] / speed * 16;
  start[2] = origin[2] + ent.v.mins[2];
  stop[2] = start[2] - 34;

  const trace = SV_Move(
    start,
    vec3_origin,
    vec3_origin,
    stop,
    MOVE_NOMONSTERS,
    ent,
  );

  let friction;
  if (trace.fraction === 1.0) {
    friction = sv_friction.value * sv_edgefriction.value;
  } else {
    friction = sv_friction.value;
  }

  // apply friction
  const control = speed < sv_stopspeed.value ? sv_stopspeed.value : speed;
  let newspeed = speed - host_timing.host_frametime * control * friction;

  if (newspeed < 0) {
    newspeed = 0;
  }
  newspeed /= speed;

  vel[0] = vel[0] * newspeed;
  vel[1] = vel[1] * newspeed;
  vel[2] = vel[2] * newspeed;
}

export function SV_Accelerate(): void {
  const currentspeed = DotProduct(velocity, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) {
    return;
  }
  let accelspeed = sv_accelerate.value * host_timing.host_frametime * wishspeed;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    velocity[i] += accelspeed * wishdir[i];
  }
}

export function SV_AirAccelerate(wishveloc: ArrayLike<number>): void {
  // Use cached buffer instead of allocating per-call
  _airaccel_wishvel[0] = wishveloc[0];
  _airaccel_wishvel[1] = wishveloc[1];
  _airaccel_wishvel[2] = wishveloc[2];

  let wishspd = VectorNormalize(_airaccel_wishvel);
  if (wishspd > 30) {
    wishspd = 30;
  }
  const currentspeed = DotProduct(velocity, _airaccel_wishvel);
  const addspeed = wishspd - currentspeed;
  if (addspeed <= 0) {
    return;
  }
  // C code intentionally uses module-level wishspeed (not local wishspd)
  let accelspeed = sv_accelerate.value * wishspeed * host_timing.host_frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    velocity[i] += accelspeed * _airaccel_wishvel[i];
  }
}

function DropPunchAngle(ent: edict_t): void {
  let len = VectorNormalize(ent.v.punchangle);

  len -= 10 * host_timing.host_frametime;
  if (len < 0) {
    len = 0;
  }
  VectorScale(
    ent.v.punchangle,
    len,
    ent.v.punchangle,
  );
}

export function SV_WaterMove(ent: edict_t, onladder = false): void {
  // Use cached buffer instead of allocating per-call
  const wishvel = _watermove_wishvel;

  // user intentions
  AngleVectors(ent.v.v_angle, forward, right, up);

  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * cmd.forwardmove + right[i] * cmd.sidemove;
  }

  // Quakespasm-Spiked sv_user.c SV_WaterMove: climbing
  if (onladder) {
    wishvel[2] *= 1 + Math.abs(wishvel[2] / 200) * 9; // exaggerate vertical
    if (ent.v.button2) {
      wishvel[2] += 400; // jump climbs (turn around and move off to fall)
    }
  }

  if (
    cmd.forwardmove === 0 && cmd.sidemove === 0 && cmd.upmove === 0 &&
    !onladder
  ) {
    wishvel[2] -= 60; // drift towards bottom
  } else {
    wishvel[2] += cmd.upmove;
  }

  let _wishspeed = Length(wishvel);
  if (_wishspeed > sv_maxspeed.value) {
    VectorScale(wishvel, sv_maxspeed.value / _wishspeed, wishvel);
    _wishspeed = sv_maxspeed.value;
  }

  _wishspeed *= 0.7;

  // water friction
  const speed = Length(velocity);
  let newspeed;
  if (speed) {
    newspeed = speed - host_timing.host_frametime * speed * sv_friction.value;
    if (newspeed < 0) {
      newspeed = 0;
    }
    VectorScale(velocity, newspeed / speed, velocity);
  } else {
    newspeed = 0;
  }

  // water acceleration
  if (_wishspeed === 0) {
    return;
  }

  const addspeed = _wishspeed - newspeed;
  if (addspeed <= 0) {
    return;
  }

  VectorNormalize(wishvel);
  let accelspeed = sv_accelerate.value * _wishspeed *
    host_timing.host_frametime;
  if (accelspeed > addspeed) {
    accelspeed = addspeed;
  }

  for (let i = 0; i < 3; i++) {
    velocity[i] += accelspeed * wishvel[i];
  }
}

function SV_WaterJump(ent: edict_t): void {
  if (
    sv.time > ent.v.teleport_time ||
    ent.v.waterlevel === 0
  ) {
    ent.v.flags = (ent.v.flags | 0) &
      ~FL_WATERJUMP;
    ent.v.teleport_time = 0;
  }

  ent.v.velocity[0] = ent.v.movedir[0];
  ent.v.velocity[1] = ent.v.movedir[1];
}

// SV_NoclipMove -- johnfitz
//
// new, alternate noclip. old noclip is still handled in SV_AirMove
export function SV_NoclipMove(ent: edict_t): void {
  AngleVectors(ent.v.v_angle, forward, right, up);

  velocity[0] = forward[0] * cmd.forwardmove + right[0] * cmd.sidemove;
  velocity[1] = forward[1] * cmd.forwardmove + right[1] * cmd.sidemove;
  velocity[2] = forward[2] * cmd.forwardmove + right[2] * cmd.sidemove;
  velocity[2] += cmd.upmove * 2; // doubled to match running speed

  if (Length(velocity) > sv_maxspeed.value) {
    VectorNormalize(velocity);
    VectorScale(velocity, sv_maxspeed.value, velocity);
  }
}

export function SV_AirMove(ent: edict_t): void {
  // Use cached buffer instead of allocating per-call
  const wishvel = _airmove_wishvel;

  AngleVectors(ent.v.angles, forward, right, up);

  let fmove = cmd.forwardmove;
  const smove = cmd.sidemove;

  // hack to not let you back into teleporter
  if (sv.time < ent.v.teleport_time && fmove < 0) {
    fmove = 0;
  }

  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }

  if ((ent.v.movetype | 0) !== MOVETYPE_WALK) {
    wishvel[2] = cmd.upmove;
  } else {
    wishvel[2] = 0;
  }

  VectorCopy(wishvel, wishdir);
  wishspeed = VectorNormalize(wishdir);
  if (wishspeed > sv_maxspeed.value) {
    VectorScale(wishvel, sv_maxspeed.value / wishspeed, wishvel);
    wishspeed = sv_maxspeed.value;
  }

  if (ent.v.movetype === MOVETYPE_NOCLIP) {
    // noclip
    VectorCopy(wishvel, velocity);
  } else if (onground) {
    SV_UserFriction(ent);
    SV_Accelerate();
  } else {
    // not on ground, so little effect on velocity
    SV_AirAccelerate(wishvel);
  }
}

/**
 * the move fields specify an intended velocity in pix/sec
 * the angle fields specify an exact angular motion in degrees
 */
export function SV_ClientThink(client: client_t): void {
  const ent = client.edict!;
  // Use cached buffer instead of allocating per-call
  const v_angle = _clientthink_v_angle;

  if (ent.v.movetype === MOVETYPE_NONE) {
    return;
  }

  onground = (ent.v.flags | 0) & FL_ONGROUND;

  origin = ent.v.origin;
  velocity = ent.v.velocity;

  DropPunchAngle(ent);

  // if dead, behave differently
  if (ent.v.health <= 0) {
    return;
  }

  // angles
  // show 1/3 the pitch angle and all the roll angle
  cmd = SV_EnsureClientCmd(client);
  angles = ent.v.angles;

  VectorAdd(
    ent.v.v_angle,
    ent.v.punchangle,
    v_angle,
  );
  angles[ROLL] = V_CalcRoll(
    ent.v.angles,
    ent.v.velocity,
  ) *
    4;
  if (ent.v.fixangle === 0) {
    angles[PITCH] = -v_angle[PITCH] / 3;
    angles[YAW] = v_angle[YAW];
  }

  if ((ent.v.flags | 0) & FL_WATERJUMP) {
    SV_WaterJump(ent);
    return;
  }

  // walk
  //
  // johnfitz -- alternate noclip
  if (
    ent.v.movetype === MOVETYPE_NOCLIP &&
    sv_altnoclip.value !== 0
  ) {
    SV_NoclipMove(ent);
    return;
  }

  if (
    (ent.v.waterlevel >= 2 || client.onladder === true) &&
    (ent.v.movetype !== MOVETYPE_NOCLIP)
  ) {
    SV_WaterMove(ent, client.onladder === true);
    return;
  }

  SV_AirMove(ent);
}

/**
 * The move flood limit (server.ts SV_MOVE_FLOOD_RATE): takes one move from the
 * client's bucket at `now`, or returns false if it is empty. Not in C.
 */
export function SV_MoveAllowed(client: client_t, now: number): boolean {
  const filled = client.move_tokens +
    Math.max(0, now - client.move_time) * SV_MOVE_FLOOD_RATE;
  client.move_tokens = Math.min(filled, SV_MOVE_FLOOD_BURST);
  client.move_time = now;
  if (client.move_tokens < 1) return false;
  client.move_tokens--;
  return true;
}

// PROTOCOL_ICARO revision 5 (not in C): each clc_move carries up to
// CLC_MOVE_BACKUP moves, oldest first, with their lengths, and the server runs
// every new one on its own as it reads it, as QW's SV_ExecuteClientMessage and
// SV_RunCmd do (QW/server/sv_user.c), instead of WinQuake's one SV_ClientThink
// and SV_Physics_Client a frame with the newest. The player's physics are
// still NetQuake's: each move is one SV_ClientThink and SV_Physics_Client
// with host_frametime set to its length, which is what the client's
// prediction (pmove.ts PM_NQ_PlayerMove) runs for it.

/** One move of a clc_move */
interface sv_move_t {
  sequence: number;
  msec: number;
  angles: Float32Array;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  buttons: number;
  impulse: number;
  /**
   * Revision 6: the server time the move's frame drew other players at, or
   * ANTILAG_NONE (sv_antilag.ts)
   */
  viewtime: number;
}

function SV_NewMove(): sv_move_t {
  return {
    sequence: 0,
    msec: 0,
    angles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
    impulse: 0,
    viewtime: ANTILAG_NONE,
  };
}

const _moves: sv_move_t[] = [];
for (let i = 0; i < CLC_MOVE_BACKUP; i++) _moves.push(SV_NewMove());
const _fillmove = SV_NewMove();

/**
 * How far a client's moves may run ahead of the move clock, in seconds: a
 * client sends what its own clock measured, so a faster clock or a burst after
 * a stall is cut here, as is a client that claims more time than it had.
 */
export const SV_MOVE_LEAD = 0.25;
/**
 * How far they may fall behind it before the server moves the player itself,
 * with its last movement and no buttons (QW repeats lastcmd for lost
 * packets), so a stalled or hidden tab still falls and thinks
 */
export const SV_MOVE_LAG = 0.25;
// The longest step a move runs as: longer ones split in halves, as
// CL_PredictUsercmd splits them (Host_FilterTime's 0.1 s clamp)
const SV_MOVE_STEP_MSEC = 100;
// The longest move read, in ms. No 255 cap: host_timescale can make a tick
// longer (cl_input.ts CL_SendMove).
const SV_MOVE_MAX_MSEC = 1000;

// The seconds the server has run moves for: SV_RunClients adds each frame's
// host_frametime. It never goes back, so a client's cmd_time is only ever
// compared with it.
let sv_moveclock = 0;

/**
 * Not in C. A client's moves arrive whenever its frames end, so how much of
 * its time a tick holds varies: a player sending 15 ms moves to a 60 Hz tick
 * gets one move in most ticks and two in about one tick of ten. Other clients
 * are sent its player at the tick's time instead (SV_PlayerTickOrigin): moved
 * on by its velocity for as long as its state is behind the tick (back, if
 * ahead), by move_lead, the average of how far cmd_time runs ahead of the move
 * clock over this many seconds. Quake III's g_smoothClients does the same.
 */
export const SV_MOVE_LEAD_SMOOTH = 0.5;
/** The furthest a player's state is moved to the tick, in seconds (Q3's 50 ms) */
export const SV_MOVE_AGE_MAX = 0.05;

/** The move clock, in seconds (for tests) */
export function SV_MoveClock(): number {
  return sv_moveclock;
}

/** Whether a 16-bit move sequence comes after the last one run */
function SV_MoveIsNew(sequence: number, last: number): boolean {
  if (last < 0) return true;
  const ahead = (sequence - last) & 0xffff;
  return ahead !== 0 && ahead < 0x8000;
}

/**
 * Whether the client's moves run now: NetQuake's SV_RunClients test (a
 * spawned client, not paused, and single player not in the console or menus)
 */
function SV_MovesRun(client: client_t): boolean {
  return client.spawned &&
    !sv.paused &&
    (svs.maxclients > 1 || localClient().inGame);
}

/**
 * DP_INPUTBUTTONS: button3 to button8 and .movement, for a progs that
 * declares them.
 * @see Quakespasm-Spiked Quake/sv_user.c SV_ReadClientMove
 */
function SV_SetExtInputs(ent: edict_t, m: sv_move_t): void {
  const fields = pr_extfields;
  const accessor = ent._fieldAccessor;
  const bits = m.buttons;
  if (fields.button3 >= 0) accessor.setFloat(fields.button3, (bits >> 2) & 1);
  if (fields.button4 >= 0) accessor.setFloat(fields.button4, (bits >> 3) & 1);
  if (fields.button5 >= 0) accessor.setFloat(fields.button5, (bits >> 4) & 1);
  if (fields.button6 >= 0) accessor.setFloat(fields.button6, (bits >> 5) & 1);
  if (fields.button7 >= 0) accessor.setFloat(fields.button7, (bits >> 6) & 1);
  if (fields.button8 >= 0) accessor.setFloat(fields.button8, (bits >> 7) & 1);
  const movement = fields.movement;
  if (movement >= 0) {
    accessor.setFloat(movement, m.forwardmove);
    accessor.setFloat(movement + 1, m.sidemove);
    accessor.setFloat(movement + 2, m.upmove);
  }
}

/** Puts move m's view angles, buttons, impulse and movement on the client */
function SV_ApplyMove(client: client_t, m: sv_move_t, impulse: number): void {
  const ent = client.edict!;
  VectorCopy(m.angles, ent.v.v_angle);
  ent.v.button0 = m.buttons & 1;
  ent.v.button2 = (m.buttons & 2) >> 1;
  SV_SetExtInputs(ent, m);
  if (impulse !== 0) {
    ent.v.impulse = impulse;
  }
  const move = SV_EnsureClientCmd(client);
  move.forwardmove = m.forwardmove;
  move.sidemove = m.sidemove;
  move.upmove = m.upmove;
}

/**
 * Runs one move for the client: QW sv_user.c SV_RunCmd with NetQuake's
 * physics. The move's time is cut to what the move clock allows
 * (SV_MOVE_LEAD), and a move over SV_MOVE_STEP_MSEC runs as equal halves,
 * the impulse with the first (QW). Returns the milliseconds it ran.
 */
export function SV_RunCmd(client: client_t, m: sv_move_t): number {
  let msec = m.msec;
  if (!(msec > 0)) msec = 0; // NaN too
  if (msec > SV_MOVE_MAX_MSEC) msec = SV_MOVE_MAX_MSEC;
  const room = (sv_moveclock + SV_MOVE_LEAD - client.cmd_time) * 1000;
  if (msec > room) msec = room > 0 ? room : 0;

  if (msec === 0) {
    // nothing to run: the next move or fill sees its buttons and impulse
    SV_ApplyMove(client, m, m.impulse);
    return 0;
  }
  client.cmd_time += msec / 1000;

  const num = svs.clients.indexOf(client) + 1;
  let step = msec;
  let steps = 1;
  while (step > SV_MOVE_STEP_MSEC) {
    step = step / 2;
    steps *= 2;
  }

  const frametime = host_timing.host_frametime;
  const globals = qcvm.pr_global_struct;
  const qcframetime = globals !== null ? globals.frametime : 0;
  try {
    host_timing.host_frametime = step * 0.001;
    if (globals !== null) globals.frametime = host_timing.host_frametime;
    // revision 6: its shots find the others where its frame drew them
    SV_AntilagBegin(client.edict!, m.viewtime);
    for (let i = 0; i < steps && client.active; i++) {
      SV_ApplyMove(client, m, i === 0 ? m.impulse : 0);
      SV_ClientThink(client);
      SV_Physics_Client(client.edict!, num);
    }
  } finally {
    SV_AntilagEnd();
    host_timing.host_frametime = frametime;
    if (globals !== null) globals.frametime = qcframetime;
  }
  return msec;
}

/**
 * Reads a revision 5 clc_move and runs each move newer than the last one
 * run. A count outside 1 to CLC_MOVE_BACKUP is a bad read, which drops the
 * client. Moves read while the player can't move (not spawned, paused) still
 * set the sequence the server acknowledges and the client's buttons.
 */
export function SV_ReadClientMove(client: client_t): void {
  const ping = MSG_ReadFloat();
  const count = MSG_ReadByte();
  if (count < 1 || count > CLC_MOVE_BACKUP) {
    msg_state.msg_badread = true;
    return;
  }
  for (let i = 0; i < count; i++) {
    const m = _moves[i];
    m.sequence = MSG_ReadShort() & 0xffff;
    m.msec = MSG_ReadFloat();
    // Deliberate deviation from WinQuake's MSG_ReadAngle: CL_SendMove sends
    // 16-bit angles, as FitzQuake's protocol does
    // (johnfitz -- 16-bit angles for PROTOCOL_FITZQUAKE).
    for (let j = 0; j < 3; j++) {
      m.angles[j] = MSG_ReadAngle16();
    }
    m.forwardmove = MSG_ReadShort();
    m.sidemove = MSG_ReadShort();
    m.upmove = MSG_ReadShort();
    m.buttons = MSG_ReadByte();
    m.impulse = MSG_ReadByte();
    m.viewtime = MSG_ReadFloat(); // revision 6; NaN rewinds nothing
  }
  if (msg_state.msg_badread) {
    return;
  }

  // Not in C. Loopback is the player at this machine, who may run faster
  // than the wall clock (lockstep dev tools)
  const sock = client.netconnection;
  if (
    sock !== null && sock !== undefined && sock.driver !== 0 &&
    !SV_MoveAllowed(client, net_state.net_time)
  ) {
    if (client.moves_limited++ === 0) {
      Sys_Printf("%s is flooding moves; ignoring the excess\n", client.name);
    }
    return;
  }

  client.ping_times[client.num_pings % NUM_PING_TIMES] = sv.time - ping;
  client.num_pings++;

  const runs = SV_MovesRun(client);
  for (let i = 0; i < count; i++) {
    const m = _moves[i];
    if (!SV_MoveIsNew(m.sequence, client.move_sequence)) {
      continue;
    }
    client.move_sequence = m.sequence;
    if (runs) {
      client.runs_moves = true;
      SV_RunCmd(client, m);
      if (!client.active) return; // the QuakeC dropped it
    } else {
      SV_ApplyMove(client, m, m.impulse);
    }
  }

  // Save the newest command for SV_WritePlayersToClient (player angle
  // broadcasting)
  const newest = _moves[count - 1];
  if (client.lastcmd == null) {
    client.lastcmd = {
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
      impulse: 0,
    };
  }
  VectorCopy(newest.angles, client.lastcmd.angles);
  client.lastcmd.forwardmove = newest.forwardmove;
  client.lastcmd.sidemove = newest.sidemove;
  client.lastcmd.upmove = newest.upmove;
  client.lastcmd.buttons = newest.buttons;
}

/**
 * Moves a client whose moves run as they arrive but have fallen more than
 * SV_MOVE_LAG behind the move clock, up to that, with its last movement and
 * no buttons (QW's SV_ExecuteClientMessage repeats lastcmd with buttons
 * cleared). Its prediction is wrong for this time, as QW's is for a lost
 * packet.
 */
function SV_FillMoves(client: client_t): void {
  const behind = sv_moveclock - SV_MOVE_LAG - client.cmd_time;
  if (!(behind > 0)) return;
  const m = _fillmove;
  const ent = client.edict!;
  VectorCopy(ent.v.v_angle, m.angles);
  const last = SV_EnsureClientCmd(client);
  m.forwardmove = last.forwardmove;
  m.sidemove = last.sidemove;
  m.upmove = last.upmove;
  m.buttons = 0;
  m.impulse = 0;
  m.viewtime = ANTILAG_NONE;
  m.msec = behind * 1000;
  SV_RunCmd(client, m);
}

// SV_ReadClientMessage
//
// Returns false if the client should be killed

// Maximum messages to process per client per frame.
// Prevents infinite loops from async message queuing (WebTransport) and
// protects against malicious clients spamming messages to freeze the server.
const MAX_RELIABLE_PER_CLIENT = 10;
// Moves: the transports' MAX_UNRELIABLE_RUN_SERVER (net_channel.ts)
const MAX_UNRELIABLE_PER_CLIENT = 32;

let _msgLoopCount = 0;
const MAX_MSG_LOOP_WARN = 100;

export function SV_ReadClientMessage(client: client_t): boolean {
  // QW sv_user.c SV_ExecuteClientMessage: the client's commands run with its
  // edict as sv_player (SV_ExecuteUserCommand sets host_client)
  host_state.sv_player = client.edict;
  let ret;
  let reliableProcessed = 0;
  let unreliableProcessed = 0;
  _msgLoopCount = 0;

  // C's `goto nextmsg` reads on until NET_GetMessage returns 0, whatever the
  // last message's type
  for (;;) {
    _msgLoopCount++;
    if (_msgLoopCount > MAX_MSG_LOOP_WARN) {
      Sys_Printf(
        "SV_ReadClientMessage: RUNAWAY loop count %d (msgProcessed=%d, ret=%d)\n",
        _msgLoopCount,
        reliableProcessed + unreliableProcessed,
        ret,
      );
      return false; // Force abort
    }

    // Hard limit to prevent infinite loops and spam attacks
    if (
      reliableProcessed >= MAX_RELIABLE_PER_CLIENT ||
      unreliableProcessed >= MAX_UNRELIABLE_PER_CLIENT
    ) {
      return true;
    }

    ret = NET_GetMessage(client.netconnection);

    if (ret === -1) {
      Sys_Printf("SV_ReadClientMessage: NET_GetMessage failed\n");
      return false;
    }

    if (ret === 0) {
      return true;
    }

    if (ret === 2) unreliableProcessed++;
    else reliableProcessed++;

    MSG_BeginReading();

    // Mark message time so PF_MSEC reflects how old this client's move is.
    client.localtime = sv.time;

    // Reset delta_sequence — no delta unless client requests it
    client.delta_sequence = -1;

    let nextmsg = false;
    while (true) {
      if (!client.active) {
        return false; // a command caused an error
      }

      if (msg_state.msg_badread) {
        Sys_Printf("SV_ReadClientMessage: badread\n");
        return false;
      }

      const cmdByte = MSG_ReadChar();

      switch (cmdByte) {
        case -1:
          nextmsg = true;
          break; // end of message (goto nextmsg)

        default:
          Sys_Printf(
            "SV_ReadClientMessage: unknown command char %d\n",
            cmdByte,
          );
          return false;

        case clc_nop:
          break;

        case clc_delta:
          client.delta_sequence = MSG_ReadByte();
          break;

        case clc_icaro_ext: {
          // Not in C: an Icaro extension (protocol.ts). Revision 1 defines
          // no ids, so each one is skipped by its length. A length past the
          // end of the message is a bad client.
          MSG_ReadShort(); // id
          const length = MSG_ReadShort() & 0xffff;
          if (
            msg_state.msg_badread ||
            msg_state.msg_readcount + length > msg_state.net_message.cursize
          ) {
            Sys_Printf("SV_ReadClientMessage: bad clc_icaro_ext\n");
            return false;
          }
          for (let i = 0; i < length; i++) {
            MSG_ReadByte();
          }
          break;
        }

        case clc_stringcmd:
          SV_ExecuteUserCommand(client, MSG_ReadString(), false);
          break;

        case clc_disconnect:
          return false;

        case clc_move:
          SV_ReadClientMove(client);
          break;
      }

      if (nextmsg) break;
    }
  }
}

/**
 * Runs s as client's command: sv_user.c SV_ReadClientMessage's clc_stringcmd
 * (from the client, fromProgs false) and Ironwail pr_cmds.c PF_clientcommand
 * (fromProgs true). Named for QW sv_user.c SV_ExecuteUserCommand. The one
 * place host_client is set: to client while the command and Ironwail's
 * SV_ParseClientCommand hook run, then back, so it is null outside a client's
 * command (C leaves it past svs.clients) and clientcommand nests.
 */
export function SV_ExecuteUserCommand(
  client: client_t,
  s: string,
  fromProgs: boolean,
): void {
  const outer = host_state.host_client;
  host_state.host_client = client;
  try {
    if (fromProgs === false && SV_QCParseClientCommand(client, s)) return;

    if (SV_ClientCommandAllowed(s)) {
      Cmd_ExecuteString(s, src_client);
    } else if (fromProgs === false && client.privileged) {
      Cbuf_InsertText(s); // runs later, from the console
    } else {
      Con_DPrintf("%s tried to %s\n", client.name, s);
    }
  } finally {
    host_state.host_client = outer;
  }
}

export function SV_RunClients(): void {
  sv_moveclock += host_timing.host_frametime;

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];

    if (!client.active) {
      continue;
    }

    host_state.sv_player = client.edict;

    if (!SV_ReadClientMessage(client)) {
      server_context.SV_DropClient(client, false); // client misbehaved...
      continue;
    }

    if (!client.spawned) {
      // clear client movement until a new packet is received
      const clientCmd = SV_EnsureClientCmd(client);
      clientCmd.forwardmove = 0;
      clientCmd.sidemove = 0;
      clientCmd.upmove = 0;
      client.cmd_time = sv_moveclock;
      continue;
    }

    // always pause in single player if in console or menus
    if (!SV_MovesRun(client)) {
      client.cmd_time = sv_moveclock;
    } else if (client.runs_moves) {
      // revision 5: its moves ran as they were read
      SV_FillMoves(client);
      SV_UpdateMoveAge(client);
      continue;
    } else {
      // no move yet this level: NetQuake's frame, and its moves' time
      // starts from now
      SV_ClientThink(client);
      client.cmd_time = sv_moveclock;
    }
    client.move_lead = 0;
    client.move_age = 0;
    client.tick_origin_time = -1; // sv.time starts again each level
  }
}

/**
 * Not in C: averages how far the client's moves run ahead of the move clock,
 * and sets how far behind this tick that leaves its player (SV_MOVE_LEAD_SMOOTH)
 */
function SV_UpdateMoveAge(client: client_t): void {
  const lead = client.cmd_time - sv_moveclock;
  const k = host_timing.host_frametime / SV_MOVE_LEAD_SMOOTH;
  client.move_lead += (lead - client.move_lead) * (k < 1 ? k : 1);
  let age = client.move_lead - lead;
  if (age > SV_MOVE_AGE_MAX) age = SV_MOVE_AGE_MAX;
  else if (age < -SV_MOVE_AGE_MAX) age = -SV_MOVE_AGE_MAX;
  client.move_age = age;
}

const _tickEnd = new Float32Array(3);
const _tickTrace = new trace_t();

/**
 * Not in C: where other clients are sent the client's player this tick, its
 * origin moved on by its velocity for move_age seconds and stopped by the
 * world, so that every snapshot holds a tick's worth of its movement
 * (SV_MOVE_LEAD_SMOOTH). Worked out once a tick. Its own client is sent the
 * origin itself, which its prediction replays from.
 */
export function SV_PlayerTickOrigin(client: client_t): Vec3Read {
  const ent = client.edict!;
  const age = client.move_age;
  const v = ent.v.velocity;
  if (age === 0 || (v[0] === 0 && v[1] === 0 && v[2] === 0)) {
    return ent.v.origin;
  }
  const out = client.tick_origin;
  if (client.tick_origin_time === sv.time) return out;
  client.tick_origin_time = sv.time;
  VectorMA(ent.v.origin, age, v, _tickEnd);
  if (ent.v.movetype === MOVETYPE_NOCLIP) {
    VectorCopy(_tickEnd, out);
    return out;
  }
  const trace = SV_MoveInto(
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    _tickEnd,
    MOVE_NOMONSTERS,
    ent,
    _tickTrace,
  );
  VectorCopy(trace.allsolid ? ent.v.origin : trace.endpos, out);
  return out;
}
