// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c
// server code for moving users

import { Sys_Printf } from "../../platform/sys.ts";
import { MOVE_NOMONSTERS } from "./world.ts";
import { cvar_t } from "../console/cvar.ts";
import {
  Cbuf_InsertText,
  Cmd_ClientNames,
  Cmd_ExecuteString,
  src_client,
} from "../console/cmd.ts";
import { key_game } from "../keys/keys.ts";
import { NET_GetMessage } from "../net/net_main.ts";
import { server_context } from "../server_context.ts";
import { V_CalcRoll as _V_CalcRoll } from "../v_roll.ts";
import {
  clc_delta,
  clc_disconnect,
  clc_icaro_ext,
  clc_move,
  clc_nop,
  clc_stringcmd,
} from "../protocol_defs.ts";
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
  VectorAdd,
  VectorCopy,
  VectorNormalize,
  VectorScale,
} from "../mathlib.ts";
import { ON_EPSILON, PITCH, ROLL, YAW } from "../engine_defs.ts";
import {
  sv,
  sv_accelerate,
  sv_edgefriction,
  sv_friction,
  sv_idealpitchscale,
  sv_maxspeed,
  SV_Move,
  sv_stopspeed,
  svs,
} from "./sv_phys.ts";
import { host_state, host_timing } from "../host_state.ts";
import { key_state } from "../keys/key_state.ts";
import { msg_state } from "../common/msg_state.ts";
import { OFS_PARM0 } from "../progs/pr_comp.ts";
import { CLIENT_COMMAND_SIZE, pr_extfuncs } from "../progs/pr_edict.ts";
import { PR_ExecuteProgram } from "../progs/pr_exec.ts";
import { EDICT_TO_PROG, G_INT_SET } from "../progs/progs.ts";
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

// host_state.sv_player, host_client, host_client.edict and svs.clients carry
// "!": C reads these globals unchecked. SV_RunClients sets the first three;
// SV_SetIdealPitch (from SV_WriteClientdataToMessage) reads them as they were
// left.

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
const _readclientmove_angle = new Float32Array(3);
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
function SV_QCParseClientCommand(s: string): boolean {
  const fnum = pr_extfuncs.SV_ParseClientCommand;
  if (
    fnum === 0 || Q_strncasecmp(s, "spawn", 5) ||
    Q_strncasecmp(s, "begin", 5) || Q_strncasecmp(s, "prespawn", 8)
  ) {
    return false;
  }

  const client = host_state.host_client!;
  const ofs = pr_extfuncs.clientCommand;
  const data = qcvm.pr_strings_data!;
  const length = Math.min(s.length, CLIENT_COMMAND_SIZE - 1);
  for (let i = 0; i < length; i++) {
    data[ofs + i] = s.charCodeAt(i) & 0xff;
  }
  data[ofs + length] = 0;

  G_INT_SET(OFS_PARM0, ofs);
  PR_GlobalStruct().time = sv.time;
  PR_GlobalStruct().self = EDICT_TO_PROG(client.edict!);
  PR_ExecuteProgram(fnum);
  host_state.host_client = client; // clientcommand may have changed it
  return true;
}

export function SV_SetIdealPitch(): void {
  // Use cached buffers instead of allocating per-call
  const z = _idealpitch_z;
  const top = _idealpitch_top;
  const bottom = _idealpitch_bottom;

  if (!((host_state.sv_player!.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  const angleval = host_state.sv_player!.v.angles[YAW] * M_PI * 2 / 360;
  const sinval = Math.sin(angleval);
  const cosval = Math.cos(angleval);

  for (let i = 0; i < MAX_FORWARD; i++) {
    top[0] = host_state.sv_player!.v.origin[0] + cosval * (i + 3) * 12;
    top[1] = host_state.sv_player!.v.origin[1] + sinval * (i + 3) * 12;
    top[2] = host_state.sv_player!.v.origin[2] +
      host_state.sv_player!.v.view_ofs[2];

    bottom[0] = top[0];
    bottom[1] = top[1];
    bottom[2] = top[2] - 160;

    const tr = SV_Move(
      top,
      vec3_origin,
      vec3_origin,
      bottom,
      1,
      host_state.sv_player,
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
    host_state.sv_player!.v.idealpitch = 0;
    return;
  }

  if (steps < 2) {
    return;
  }
  host_state.sv_player!.v.idealpitch = -dir * sv_idealpitchscale.value;
}

export function SV_UserFriction(): void {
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
  start[2] = origin[2] + host_state.sv_player!.v.mins[2];
  stop[2] = start[2] - 34;

  const trace = SV_Move(
    start,
    vec3_origin,
    vec3_origin,
    stop,
    MOVE_NOMONSTERS,
    host_state.sv_player,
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

function DropPunchAngle() {
  let len = VectorNormalize(host_state.sv_player!.v.punchangle);

  len -= 10 * host_timing.host_frametime;
  if (len < 0) {
    len = 0;
  }
  VectorScale(
    host_state.sv_player!.v.punchangle,
    len,
    host_state.sv_player!.v.punchangle,
  );
}

export function SV_WaterMove(): void {
  // Use cached buffer instead of allocating per-call
  const wishvel = _watermove_wishvel;

  // user intentions
  AngleVectors(host_state.sv_player!.v.v_angle, forward, right, up);

  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * cmd.forwardmove + right[i] * cmd.sidemove;
  }

  if (cmd.forwardmove === 0 && cmd.sidemove === 0 && cmd.upmove === 0) {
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

function SV_WaterJump() {
  if (
    sv.time > host_state.sv_player!.v.teleport_time ||
    host_state.sv_player!.v.waterlevel === 0
  ) {
    host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) &
      ~FL_WATERJUMP;
    host_state.sv_player!.v.teleport_time = 0;
  }

  host_state.sv_player!.v.velocity[0] = host_state.sv_player!.v.movedir[0];
  host_state.sv_player!.v.velocity[1] = host_state.sv_player!.v.movedir[1];
}

// SV_NoclipMove -- johnfitz
//
// new, alternate noclip. old noclip is still handled in SV_AirMove
export function SV_NoclipMove(): void {
  AngleVectors(host_state.sv_player!.v.v_angle, forward, right, up);

  velocity[0] = forward[0] * cmd.forwardmove + right[0] * cmd.sidemove;
  velocity[1] = forward[1] * cmd.forwardmove + right[1] * cmd.sidemove;
  velocity[2] = forward[2] * cmd.forwardmove + right[2] * cmd.sidemove;
  velocity[2] += cmd.upmove * 2; // doubled to match running speed

  if (Length(velocity) > sv_maxspeed.value) {
    VectorNormalize(velocity);
    VectorScale(velocity, sv_maxspeed.value, velocity);
  }
}

export function SV_AirMove(): void {
  // Use cached buffer instead of allocating per-call
  const wishvel = _airmove_wishvel;

  AngleVectors(host_state.sv_player!.v.angles, forward, right, up);

  let fmove = cmd.forwardmove;
  const smove = cmd.sidemove;

  // hack to not let you back into teleporter
  if (sv.time < host_state.sv_player!.v.teleport_time && fmove < 0) {
    fmove = 0;
  }

  for (let i = 0; i < 3; i++) {
    wishvel[i] = forward[i] * fmove + right[i] * smove;
  }

  if ((host_state.sv_player!.v.movetype | 0) !== MOVETYPE_WALK) {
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

  if (host_state.sv_player!.v.movetype === MOVETYPE_NOCLIP) {
    // noclip
    VectorCopy(wishvel, velocity);
  } else if (onground) {
    SV_UserFriction();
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
export function SV_ClientThink(): void {
  // Use cached buffer instead of allocating per-call
  const v_angle = _clientthink_v_angle;

  if (host_state.sv_player!.v.movetype === MOVETYPE_NONE) {
    return;
  }

  onground = (host_state.sv_player!.v.flags | 0) & FL_ONGROUND;

  origin = host_state.sv_player!.v.origin;
  velocity = host_state.sv_player!.v.velocity;

  DropPunchAngle();

  // if dead, behave differently
  if (host_state.sv_player!.v.health <= 0) {
    return;
  }

  // angles
  // show 1/3 the pitch angle and all the roll angle
  cmd = SV_EnsureClientCmd(host_state.host_client!);
  angles = host_state.sv_player!.v.angles;

  VectorAdd(
    host_state.sv_player!.v.v_angle,
    host_state.sv_player!.v.punchangle,
    v_angle,
  );
  angles[ROLL] = V_CalcRoll(
    host_state.sv_player!.v.angles,
    host_state.sv_player!.v.velocity,
  ) *
    4;
  if (host_state.sv_player!.v.fixangle === 0) {
    angles[PITCH] = -v_angle[PITCH] / 3;
    angles[YAW] = v_angle[YAW];
  }

  if ((host_state.sv_player!.v.flags | 0) & FL_WATERJUMP) {
    SV_WaterJump();
    return;
  }

  // walk
  //
  // johnfitz -- alternate noclip
  if (
    host_state.sv_player!.v.movetype === MOVETYPE_NOCLIP &&
    sv_altnoclip.value !== 0
  ) {
    SV_NoclipMove();
    return;
  }

  if (
    (host_state.sv_player!.v.waterlevel >= 2) &&
    (host_state.sv_player!.v.movetype !== MOVETYPE_NOCLIP)
  ) {
    SV_WaterMove();
    return;
  }

  SV_AirMove();
}

// Buttons pressed by any move of the current SV_ReadClientMessage (not in C)
let _pressedButtons = 0;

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

/**
 * Reads past a clc_move the flood limit refused: it changes nothing, so its
 * buttons and impulse are lost and svc_moveack doesn't name it
 */
function SV_SkipClientMove(): void {
  MSG_ReadFloat(); // ping time
  for (let i = 0; i < 3; i++) {
    MSG_ReadAngle16();
    MSG_ReadShort(); // forward, side, up
  }
  MSG_ReadByte(); // buttons
  MSG_ReadByte(); // impulse
  MSG_ReadShort(); // sequence
}

export function SV_ReadClientMove(move: client_t["cmd"]): void {
  // Use cached buffer instead of allocating per-call
  const angle = _readclientmove_angle;

  // Not in C. Loopback is the player at this machine, who may run faster
  // than the wall clock (lockstep dev tools)
  const client = host_state.host_client!;
  const sock = client.netconnection;
  if (
    sock !== null && sock !== undefined && sock.driver !== 0 &&
    !SV_MoveAllowed(client, net_state.net_time)
  ) {
    SV_SkipClientMove();
    if (client.moves_limited++ === 0) {
      Sys_Printf("%s is flooding moves; ignoring the excess\n", client.name);
    }
    return;
  }

  // read ping time
  host_state.host_client!
    .ping_times[host_state.host_client!.num_pings % NUM_PING_TIMES] = sv.time -
      MSG_ReadFloat();
  host_state.host_client!.num_pings++;

  // read current angles
  // Deliberate deviation from WinQuake's MSG_ReadAngle: CL_SendMove sends
  // 16-bit angles, as FitzQuake's protocol does
  // (johnfitz -- 16-bit angles for PROTOCOL_FITZQUAKE).
  for (let i = 0; i < 3; i++) {
    angle[i] = MSG_ReadAngle16();
  }

  VectorCopy(angle, host_state.host_client!.edict!.v.v_angle);

  // read movement
  move.forwardmove = MSG_ReadShort();
  move.sidemove = MSG_ReadShort();
  move.upmove = MSG_ReadShort();

  // read buttons
  const bits = MSG_ReadByte();
  // Deliberate deviation from WinQuake's SV_ReadClientMove, where the last
  // move's buttons win: a press made by an earlier move of the same read is
  // held for this frame, so QuakeC sees a tap shorter than a server frame. A
  // release still takes effect at once.
  const lastcmd = host_state.host_client!.lastcmd;
  _pressedButtons |= bits & ~(lastcmd == null ? 0 : lastcmd.buttons);
  const held = bits | _pressedButtons;
  host_state.host_client!.edict!.v.button0 = held & 1;
  host_state.host_client!.edict!.v.button2 = (held & 2) >> 1;

  const impulse = MSG_ReadByte();
  if (impulse) {
    host_state.host_client!.edict!.v.impulse = impulse;
  }

  // Not in C: PROTOCOL_ICARO revision 3, sent back as svc_moveack
  host_state.host_client!.move_sequence = MSG_ReadShort() & 0xffff;

  // Save the command for SV_WritePlayersToClient (player angle broadcasting)
  if (host_state.host_client!.lastcmd == null) {
    host_state.host_client!.lastcmd = {
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
      impulse: 0,
    };
  }

  VectorCopy(angle, host_state.host_client!.lastcmd.angles);
  host_state.host_client!.lastcmd.forwardmove = move.forwardmove;
  host_state.host_client!.lastcmd.sidemove = move.sidemove;
  host_state.host_client!.lastcmd.upmove = move.upmove;
  host_state.host_client!.lastcmd.buttons = bits;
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

export function SV_ReadClientMessage(): boolean {
  let ret;
  let reliableProcessed = 0;
  let unreliableProcessed = 0;
  _msgLoopCount = 0;
  _pressedButtons = 0;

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

    ret = NET_GetMessage(host_state.host_client!.netconnection);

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
    host_state.host_client!.localtime = sv.time;

    // Reset delta_sequence — no delta unless client requests it
    host_state.host_client!.delta_sequence = -1;

    let nextmsg = false;
    while (true) {
      if (!host_state.host_client!.active) {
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
          host_state.host_client!.delta_sequence = MSG_ReadByte();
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

        case clc_stringcmd: {
          const s = MSG_ReadString();
          if (SV_QCParseClientCommand(s)) break;

          let allowed;
          if (host_state.host_client!.privileged) {
            allowed = 2;
          } else {
            allowed = 0;
          }

          if (SV_ClientCommandAllowed(s)) allowed = 1;

          if (allowed === 2) {
            Cbuf_InsertText(s);
          } else if (allowed === 1) {
            Cmd_ExecuteString(s, src_client);
          } else {
            Con_DPrintf("%s tried to %s\n", host_state.host_client!.name, s);
          }
          break;
        }

        case clc_disconnect:
          return false;

        case clc_move:
          SV_ReadClientMove(SV_EnsureClientCmd(host_state.host_client!));
          break;
      }

      if (nextmsg) break;
    }
  }
}

export function SV_RunClients(): void {
  for (let i = 0; i < svs.maxclients; i++) {
    host_state.host_client = svs.clients![i];

    if (!host_state.host_client.active) {
      continue;
    }

    host_state.sv_player = host_state.host_client.edict;

    if (!SV_ReadClientMessage()) {
      server_context.SV_DropClient(false); // client misbehaved...
      continue;
    }

    if (!host_state.host_client.spawned) {
      // clear client movement until a new packet is received
      const hostCmd = SV_EnsureClientCmd(host_state.host_client!);
      hostCmd.forwardmove = 0;
      hostCmd.sidemove = 0;
      hostCmd.upmove = 0;
      continue;
    }

    // always pause in single player if in console or menus
    if (
      !sv.paused &&
      (svs.maxclients > 1 || key_state.key_dest === key_game)
    ) {
      SV_ClientThink();
    }
  }
}
