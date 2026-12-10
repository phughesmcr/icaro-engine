// Origin: WinQuake/cl_input.c; QuakeSpasm Quake/cl_input.c; QuakeSpasm Quake/cl_main.c; Ironwail Quake/cl_input.c; Ironwail Quake/cl_main.c
// builds an intended movement command to send to the server

import { SERVER_OK, URL_SAFE } from "../../platform/trust.ts";
import { PITCH, ROLL, YAW } from "../common/engine_defs.ts";
import {
  Con_Printf,
  MSG_WriteAngle16,
  MSG_WriteByte,
  MSG_WriteFloat,
  MSG_WriteShort,
  Q_atoi,
} from "../common/common.ts";
import { Cmd_AddCommand, Cmd_Argv } from "../console/cmd.ts";
import { Cvar_RegisterVariable, cvar_t } from "../console/cvar.ts";
import {
  clc_delta,
  clc_move,
  CLC_MOVE_BACKUP,
  PE_UPDATE_BACKUP,
} from "../common/protocol_defs.ts";
import {
  ca_connected,
  cl,
  cls,
  kbutton_t,
  SIGNONS,
  type usercmd_t,
} from "./client.ts";
import { anglemod } from "../common/mathlib.ts";
import { V_StartPitchDrift, V_StopPitchDrift } from "./view.ts";
import {
  cl_forwardspeed,
  freelook,
  lookspring,
  lookstrafe,
} from "./cl_shared.ts";
import { cl_state } from "./cl_state.ts";
import {
  IN_Move,
  INPUT_RegisterPort,
} from "../../platform/ports/input_port.ts";
import { NET_SendUnreliableMessage } from "../net/net_main.ts";
import {
  CL_GetFrame,
  CL_GetServerSequence,
  CL_GetValidSequence,
  cl_moveacks,
  CL_MoveAngles,
  cl_movemsec,
  cl_moveviewtime,
  CL_QuantizeAngle,
  CL_SetCommandNetSequence,
  CL_StoreCommand,
} from "./cl_pred.ts";
import { CL_LerpFromSequence, CL_LerpTime } from "./cl_lerp.ts";
import { host_timing } from "../host/host_state.ts";

// cl_input.c's, defined in cl_shared.ts and cl_pred.ts so the client's lower
// modules needn't import this one
export { cl_forwardspeed, CL_MoveAngles, CL_QuantizeAngle };

// Cached buffers for CL_SendMove (Golden Rule #4)
const _sendmove_data = new Uint8Array(128);
const _sendmove_buf = {
  maxsize: 128,
  cursize: 0,
  data: _sendmove_data,
  allowoverflow: false,
  overflowed: false,
};
const _sendmove_predAngles = new Float32Array(3);
// The oldest command a clc_move may repeat: none from before the two that
// CL_SendMove throws away at a level's start
let _sendmove_firstSent = 0;
const _sendmove_predCmd = {
  msec: 0,
  angles: _sendmove_predAngles,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};

// Scratch command for CL_AccumulateCmd; its moves are thrown away
const _accumulate_cmd = {
  viewangles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
};

// Icaro servers parse QuakeWorld-style clc_delta requests (protocol.ts: 96,
// where QW uses 5).
const USE_QW_COMMAND_EXTENSIONS = true;

// KEY BUTTONS
//
// Continuous button event tracking is complicated by the fact that two different
// input sources (say, mouse button 1 and the control key) can both press the
// same button, but the button should only be released when both of the
// pressing key have been released.
//
// When a key event issues a button command (+forward, +attack, etc), it appends
// its key number as a parameter to the command so it can be matched up with
// the release.
//
// state bit 0 is the current state of the key
// state bit 1 is edge triggered on the up to down transition
// state bit 2 is edge triggered on the down to up transition

export const in_mlook = new kbutton_t();
export const in_klook = new kbutton_t();
export const in_left = new kbutton_t();
export const in_right = new kbutton_t();
export const in_forward = new kbutton_t();
export const in_back = new kbutton_t();
export const in_lookup = new kbutton_t();
export const in_lookdown = new kbutton_t();
export const in_moveleft = new kbutton_t();
export const in_moveright = new kbutton_t();
export const in_strafe = new kbutton_t();
export const in_speed = new kbutton_t();
/**
 * +button3 to +button8, in bit order from 4 up. +use is +button3.
 * @see Quakespasm-Spiked Quake/cl_input.c in_button3 to in_button8
 */
export const extraButtons: readonly kbutton_t[] = Array.from(
  { length: 6 },
  () => new kbutton_t(),
);
export const in_jump = new kbutton_t();
export const in_attack = new kbutton_t();
export const in_up = new kbutton_t();
export const in_down = new kbutton_t();

let in_impulse = 0;

function KeyDown(b: kbutton_t): void {
  const c = Cmd_Argv(1);
  let k;
  if (c.length !== 0) {
    k = parseInt(c);
  } else {
    k = -1; // typed manually at the console for continuous down
  }

  if (k === b.down[0] || k === b.down[1]) {
    return; // repeating key
  }

  if (b.down[0] === 0) {
    b.down[0] = k;
  } else if (b.down[1] === 0) {
    b.down[1] = k;
  } else {
    Con_Printf("Three keys down for a button!\n");
    return;
  }

  if (b.state & 1) {
    return; // still down
  }
  b.state |= 1 + 2; // down + impulse down
}

function KeyUp(b: kbutton_t): void {
  const c = Cmd_Argv(1);
  let k;
  if (c.length !== 0) {
    k = parseInt(c);
  } else {
    // typed manually at the console, assume for unsticking, so clear all
    b.down[0] = b.down[1] = 0;
    b.state = 4; // impulse up
    return;
  }

  if (b.down[0] === k) {
    b.down[0] = 0;
  } else if (b.down[1] === k) {
    b.down[1] = 0;
  } else {
    return; // key up without coresponding down (menu pass through)
  }
  if (b.down[0] || b.down[1]) {
    return; // some other key is still holding it down
  }

  if (!(b.state & 1)) {
    return; // still up (this should not happen)
  }
  b.state &= ~1; // now up
  b.state |= 4; // impulse up
}

function IN_KLookDown() {
  KeyDown(in_klook);
}
function IN_KLookUp() {
  KeyUp(in_klook);
}
function IN_MLookDown() {
  KeyDown(in_mlook);
}
function IN_MLookUp() {
  KeyUp(in_mlook);
  // Ironwail: with freelook the mouse still looks, so nothing springs back
  if (
    !((in_mlook.state & 1) || freelook.value !== 0) && lookspring.value !== 0
  ) {
    V_StartPitchDrift();
  }
}

function IN_UpDown() {
  KeyDown(in_up);
}
function IN_UpUp() {
  KeyUp(in_up);
}
function IN_DownDown() {
  KeyDown(in_down);
}
function IN_DownUp() {
  KeyUp(in_down);
}
function IN_LeftDown() {
  KeyDown(in_left);
}
function IN_LeftUp() {
  KeyUp(in_left);
}
function IN_RightDown() {
  KeyDown(in_right);
}
function IN_RightUp() {
  KeyUp(in_right);
}
function IN_ForwardDown() {
  KeyDown(in_forward);
}
function IN_ForwardUp() {
  KeyUp(in_forward);
}
function IN_BackDown() {
  KeyDown(in_back);
}
function IN_BackUp() {
  KeyUp(in_back);
}
function IN_LookupDown() {
  KeyDown(in_lookup);
}
function IN_LookupUp() {
  KeyUp(in_lookup);
}
function IN_LookdownDown() {
  KeyDown(in_lookdown);
}
function IN_LookdownUp() {
  KeyUp(in_lookdown);
}
function IN_MoveleftDown() {
  KeyDown(in_moveleft);
}
function IN_MoveleftUp() {
  KeyUp(in_moveleft);
}
function IN_MoverightDown() {
  KeyDown(in_moveright);
}
function IN_MoverightUp() {
  KeyUp(in_moveright);
}

function IN_SpeedDown() {
  KeyDown(in_speed);
}
function IN_SpeedUp() {
  KeyUp(in_speed);
}
function IN_StrafeDown() {
  KeyDown(in_strafe);
}
function IN_StrafeUp() {
  KeyUp(in_strafe);
}

function IN_AttackDown() {
  KeyDown(in_attack);
}
function IN_AttackUp() {
  KeyUp(in_attack);
}

function IN_UseDown() {
  KeyDown(extraButtons[0]);
}
function IN_UseUp() {
  KeyUp(extraButtons[0]);
}
function IN_JumpDown() {
  KeyDown(in_jump);
}
function IN_JumpUp() {
  KeyUp(in_jump);
}

function IN_Impulse() {
  in_impulse = Q_atoi(Cmd_Argv(1));
}

/**
 * Returns 0.25 if a key was pressed and released during the frame,
 * 0.5 if it was pressed and held
 * 0 if held then released, and
 * 1.0 if held for the entire time
 */
export function CL_KeyState(key: kbutton_t): number {
  let val;
  const impulsedown = key.state & 2;
  const impulseup = key.state & 4;
  const down = key.state & 1;
  val = 0;

  if (impulsedown !== 0 && impulseup === 0) {
    if (down !== 0) {
      val = 0.5; // pressed and held this frame
    } else {
      val = 0; // I_Error ();
    }
  }
  if (impulseup !== 0 && impulsedown === 0) {
    if (down !== 0) {
      val = 0; // I_Error ();
    } else {
      val = 0; // released this frame
    }
  }
  if (impulsedown === 0 && impulseup === 0) {
    if (down !== 0) {
      val = 1.0; // held the entire frame
    } else {
      val = 0; // up the entire frame
    }
  }
  if (impulsedown !== 0 && impulseup !== 0) {
    if (down !== 0) {
      val = 0.75; // released and re-pressed this frame
    } else {
      val = 0.25; // pressed and released this frame
    }
  }

  key.state &= 1; // clear impulses

  return val;
}

export const cl_upspeed = new cvar_t(
  "cl_upspeed",
  "200",
  false,
  false,
  URL_SAFE,
);
export const cl_backspeed = new cvar_t(
  "cl_backspeed",
  "200",
  true,
  false,
  URL_SAFE,
);
export const cl_sidespeed = new cvar_t(
  "cl_sidespeed",
  "350",
  false,
  false,
  URL_SAFE,
);

export const cl_movespeedkey = new cvar_t(
  "cl_movespeedkey",
  "2.0",
  false,
  false,
  URL_SAFE,
);
// johnfitz -- variable pitch clamping (FitzQuake/QuakeSpasm/Ironwail cl_main.c).
// Defaults are id's hard-coded 80 / -70; FitzQuake's are 90 / -90.
export const cl_maxpitch = new cvar_t(
  "cl_maxpitch",
  "80",
  true,
  false,
  URL_SAFE,
);
export const cl_minpitch = new cvar_t(
  "cl_minpitch",
  "-70",
  true,
  false,
  URL_SAFE,
);

export const cl_yawspeed = new cvar_t(
  "cl_yawspeed",
  "140",
  false,
  false,
  URL_SAFE,
);
export const cl_pitchspeed = new cvar_t(
  "cl_pitchspeed",
  "150",
  false,
  false,
  URL_SAFE,
);

export const cl_anglespeedkey = new cvar_t(
  "cl_anglespeedkey",
  "1.5",
  false,
  false,
  URL_SAFE,
);

// QuakeSpasm cl_input.c: 1 runs without holding the speed key, which then
// walks. Deviation: Ironwail defaults it to 1; QuakeSpasm's 0 keeps id's
// behaviour (the menu's Always Run sets cl_forwardspeed 400 instead).
export const cl_alwaysrun = new cvar_t(
  "cl_alwaysrun",
  "0",
  true,
  false,
  URL_SAFE,
);

/** Moves the local angle positions */
export function CL_AdjustAngles(): void {
  let speed;

  // QuakeSpasm: cl_alwaysrun flips the speed key
  if ((in_speed.state & 1) ^ (cl_alwaysrun.value !== 0 ? 1 : 0)) {
    speed = host_timing.host_frametime * cl_anglespeedkey.value;
  } else {
    speed = host_timing.host_frametime;
  }

  if (!(in_strafe.state & 1)) {
    cl.viewangles[YAW] -= speed * cl_yawspeed.value * CL_KeyState(in_right);
    cl.viewangles[YAW] += speed * cl_yawspeed.value * CL_KeyState(in_left);
    cl.viewangles[YAW] = anglemod(cl.viewangles[YAW]);
  }

  if (in_klook.state & 1) {
    V_StopPitchDrift();
    cl.viewangles[PITCH] -= speed * cl_pitchspeed.value *
      CL_KeyState(in_forward);
    cl.viewangles[PITCH] += speed * cl_pitchspeed.value * CL_KeyState(in_back);
  }

  const up = CL_KeyState(in_lookup);
  const down = CL_KeyState(in_lookdown);

  cl.viewangles[PITCH] -= speed * cl_pitchspeed.value * up;
  cl.viewangles[PITCH] += speed * cl_pitchspeed.value * down;

  if (up !== 0 || down !== 0) {
    V_StopPitchDrift();
  }

  CL_ClampPitch();

  if (cl.viewangles[ROLL] > 50) {
    cl.viewangles[ROLL] = 50;
  }
  if (cl.viewangles[ROLL] < -50) {
    cl.viewangles[ROLL] = -50;
  }
}

/** Send the intended movement message to the server */
export function CL_BaseMove(cmd: usercmd_t): void {
  if (cls.signon !== SIGNONS) {
    return;
  }

  CL_AdjustAngles();

  cmd.viewangles.fill(0);
  cmd.forwardmove = 0;
  cmd.sidemove = 0;
  cmd.upmove = 0;

  if (in_strafe.state & 1) {
    cmd.sidemove += cl_sidespeed.value * CL_KeyState(in_right);
    cmd.sidemove -= cl_sidespeed.value * CL_KeyState(in_left);
  }

  cmd.sidemove += cl_sidespeed.value * CL_KeyState(in_moveright);
  cmd.sidemove -= cl_sidespeed.value * CL_KeyState(in_moveleft);

  cmd.upmove += cl_upspeed.value * CL_KeyState(in_up);
  cmd.upmove -= cl_upspeed.value * CL_KeyState(in_down);

  if (!(in_klook.state & 1)) {
    cmd.forwardmove += cl_forwardspeed.value * CL_KeyState(in_forward);
    cmd.forwardmove -= cl_backspeed.value * CL_KeyState(in_back);
  }

  // adjust for speed key (QuakeSpasm: cl_alwaysrun flips it)
  if ((in_speed.state & 1) ^ (cl_alwaysrun.value !== 0 ? 1 : 0)) {
    cmd.forwardmove *= cl_movespeedkey.value;
    cmd.sidemove *= cl_movespeedkey.value;
    cmd.upmove *= cl_movespeedkey.value;
  }
}

/**
 * Ironwail CL_AccumulateCmd (Spike: split from CL_SendCmd): turns the view
 * on a render frame that runs no network tick, so mouse look follows every
 * frame (host.ts _Host_NetFrame). A tick frame turns it in CL_SendCmd.
 *
 * Ironwail adds IN_Move's moves to cl.pendingcmd, which CL_SendCmd sends.
 * Here CL_SendCmd is unchanged and samples the sticks and touch joystick
 * itself, so the scratch command's moves are dropped; summing them as
 * Ironwail does would multiply stick speed by the frames per tick. Mouse
 * motion that moves rather than turns (+strafe, lookstrafe, or no mouse look:
 * neither +mlook nor freelook)
 * can't be told apart from those, so then nothing turns until the tick:
 * CL_SendCmd gets the whole mouse delta, as in WinQuake, and host.ts gives
 * it the time since the view last turned for keyboard and stick turning.
 *
 * Returns true if the view turned.
 */
export function CL_AccumulateCmd(): boolean {
  if (cls.state !== ca_connected || cls.signon !== SIGNONS) {
    return false;
  }

  if (
    (in_strafe.state & 1) ||
    ((in_mlook.state & 1) === 0 && freelook.value === 0) ||
    lookstrafe.value !== 0
  ) {
    return false;
  }

  // basic keyboard looking
  CL_AdjustAngles();

  // mouse, touch, gamepad and XR stick looking
  const cmd = _accumulate_cmd;
  cmd.forwardmove = 0;
  cmd.sidemove = 0;
  cmd.upmove = 0;
  IN_Move(cmd);
  return true;
}

export function CL_SendMove(cmd: usercmd_t): void {
  const buf = _sendmove_buf;
  buf.cursize = 0;
  buf.overflowed = false;

  cl.cmd = cmd;

  // In XR mode, the controller's aim rather than the head's direction
  const angles = CL_MoveAngles();

  // Deliberate deviation from WinQuake's MSG_WriteAngle (8 bits, ~1.4 deg
  // steps): 16-bit angles, as FitzQuake's protocol sends them
  // (johnfitz -- 16-bit angles for PROTOCOL_FITZQUAKE). SV_ReadClientMove
  // reads them with MSG_ReadAngle16.
  for (let i = 0; i < 3; i++) {
    // what the server's MSG_ReadAngle16 will get back
    _sendmove_predAngles[i] = CL_QuantizeAngle(angles[i]);
  }

  // send button bits
  let bits = 0;

  if (in_attack.state & 3) {
    bits |= 1;
  }
  in_attack.state &= ~2;

  if (in_jump.state & 3) {
    bits |= 2;
  }
  in_jump.state &= ~2;

  for (let i = 0; i < extraButtons.length; i++) {
    const button = extraButtons[i];
    if (button.state & 3) {
      bits |= 4 << i;
    }
    button.state &= ~2;
  }

  const impulse = in_impulse;
  in_impulse = 0;

  // Store command for client-side prediction (QuakeWorld style)
  //
  // The move's length is the tick's (with renderer/network isolation;
  // host_netframetime equals host_frametime without it), fraction and all:
  // revision 5 sends it as a float, which prediction uses as the server
  // reads it, and before that the server moved the player by its own
  // host_frametime, so flooring it to whole milliseconds as QW does made
  // prediction fall 4-6% short (PRED-3). No 255 cap either:
  // host_timescale (or host_framerate) can make the tick longer than 255 ms,
  // e.g. a 0.2 s hitch at host_timescale 4. CL_PredictUsercmd and
  // SV_RunCmd split long moves and run at most a second of one.
  const msec = host_timing.host_netframetime * 1000;
  _sendmove_predCmd.msec = cl_movemsec === true ? Math.fround(msec) : msec;
  // what the server's MSG_ReadShort will get back, as QW's usercmd_t holds
  // shorts: MSG_WriteShort truncates toward zero and keeps 16 bits
  _sendmove_predCmd.forwardmove = (cmd.forwardmove << 16) >> 16;
  _sendmove_predCmd.sidemove = (cmd.sidemove << 16) >> 16;
  _sendmove_predCmd.upmove = (cmd.upmove << 16) >> 16;
  _sendmove_predCmd.buttons = bits;
  const netSequence = cls.netcon != null ? (cls.netcon.sendSequence | 0) : -1;
  // revision 6: the time the frame on screen drew the other players at
  // (CL_SendCmd runs before this frame's CL_LerpUpdate), which the server
  // rewinds this move's shots to (sv_antilag.ts); -1 when they weren't
  // drawn at one (a listen host, demos, cl_nolerp)
  const viewtime = CL_LerpFromSequence() >= 0 ? CL_LerpTime() : -1;
  const cmdSequence = CL_StoreCommand(
    _sendmove_predCmd,
    host_timing.realtime,
    netSequence,
    impulse,
    viewtime,
  );

  // send the movement message
  MSG_WriteByte(buf, clc_move);

  MSG_WriteFloat(buf, cl.mtime[0]); // so server can get ping times

  if (cl_movemsec === true) {
    // PROTOCOL_ICARO revision 5 (not in C): this move and the ones before it
    // that were sent, up to CLC_MOVE_BACKUP, oldest first, so a lost packet
    // loses no move (QW's CL_SendCmd sends three). The server runs the ones
    // it hasn't (sv_user.ts SV_ReadClientMove).
    let first = cmdSequence - (CLC_MOVE_BACKUP - 1);
    if (first < _sendmove_firstSent) first = _sendmove_firstSent;
    if (first > cmdSequence) first = cmdSequence;
    MSG_WriteByte(buf, cmdSequence - first + 1);
    for (let seq = first; seq <= cmdSequence; seq++) {
      const frame = CL_GetFrame(seq);
      MSG_WriteShort(buf, seq & 0xffff);
      MSG_WriteFloat(buf, frame.cmd.msec);
      for (let i = 0; i < 3; i++) {
        MSG_WriteAngle16(buf, frame.cmd.angles[i]);
      }
      MSG_WriteShort(buf, frame.cmd.forwardmove);
      MSG_WriteShort(buf, frame.cmd.sidemove);
      MSG_WriteShort(buf, frame.cmd.upmove);
      MSG_WriteByte(buf, frame.cmd.buttons);
      MSG_WriteByte(buf, frame.impulse);
      if (cl_moveviewtime === true) {
        MSG_WriteFloat(buf, frame.viewtime);
      }
    }
  } else {
    for (let i = 0; i < 3; i++) {
      MSG_WriteAngle16(buf, angles[i]);
    }

    MSG_WriteShort(buf, cmd.forwardmove);
    MSG_WriteShort(buf, cmd.sidemove);
    MSG_WriteShort(buf, cmd.upmove);

    MSG_WriteByte(buf, bits);

    MSG_WriteByte(buf, impulse);

    // PROTOCOL_ICARO revision 3 (not in C): the server acknowledges the move
    // by this number (QW's netchan sequence)
    if (cl_moveacks === true) {
      MSG_WriteShort(buf, cmdSequence);
    }
  }

  if (USE_QW_COMMAND_EXTENSIONS === true) {
    // Request delta compression of entities (QW-style).
    const validseq = CL_GetValidSequence();
    const serverseq = CL_GetServerSequence();
    let frameDiff = (serverseq & 255) - (validseq & 255);
    if (frameDiff < 0) frameDiff += 256;
    if (
      validseq !== 0 && !cls.demowaiting && frameDiff < PE_UPDATE_BACKUP - 1
    ) {
      MSG_WriteByte(buf, clc_delta);
      MSG_WriteByte(buf, validseq & 255);
    }
  }

  // deliver the message
  if (cls.demoplayback) {
    return;
  }

  // allways dump the first two message, because it may contain leftover inputs
  // from the last level
  if (++cl.movemessages <= 2) {
    // and never repeat them in a later one
    _sendmove_firstSent = cmdSequence + 1;
    return;
  }

  // net_fakelag may send it later, with another sequence than netSequence
  const sent = NET_SendUnreliableMessage(
    cls.netcon,
    buf,
    cmdSequence,
    CL_SetCommandNetSequence,
  );
  if (sent === -1) {
    Con_Printf("CL_SendMove: lost server connection\n");
    cl_state.CL_Disconnect();
  }
}

/**
 * johnfitz -- variable pitch clamping: cl_maxpitch / cl_minpitch replace
 * id's hard-coded 80 / -70 in CL_AdjustAngles and the mouse look (in_win.c
 * IN_MouseMove, here IN_Move), plus the port's gamepad and touch look
 */
export function CL_ClampPitch(): void {
  if (cl.viewangles[PITCH] > cl_maxpitch.value) {
    cl.viewangles[PITCH] = cl_maxpitch.value;
  }
  if (cl.viewangles[PITCH] < cl_minpitch.value) {
    cl.viewangles[PITCH] = cl_minpitch.value;
  }
}

export function CL_InitInput(): void {
  Cvar_RegisterVariable(cl_maxpitch);
  Cvar_RegisterVariable(cl_minpitch);

  Cmd_AddCommand("+moveup", IN_UpDown);
  Cmd_AddCommand("-moveup", IN_UpUp);
  Cmd_AddCommand("+movedown", IN_DownDown);
  Cmd_AddCommand("-movedown", IN_DownUp);
  Cmd_AddCommand("+left", IN_LeftDown);
  Cmd_AddCommand("-left", IN_LeftUp);
  Cmd_AddCommand("+right", IN_RightDown);
  Cmd_AddCommand("-right", IN_RightUp);
  Cmd_AddCommand("+forward", IN_ForwardDown);
  // SERVER_OK: progs_dump cutscene.qc
  Cmd_AddCommand("-forward", IN_ForwardUp, SERVER_OK);
  Cmd_AddCommand("+back", IN_BackDown);
  Cmd_AddCommand("-back", IN_BackUp);
  Cmd_AddCommand("+lookup", IN_LookupDown);
  Cmd_AddCommand("-lookup", IN_LookupUp);
  Cmd_AddCommand("+lookdown", IN_LookdownDown);
  Cmd_AddCommand("-lookdown", IN_LookdownUp);
  Cmd_AddCommand("+strafe", IN_StrafeDown);
  // SERVER_OK: progs_dump cutscene.qc
  Cmd_AddCommand("-strafe", IN_StrafeUp, SERVER_OK);
  Cmd_AddCommand("+moveleft", IN_MoveleftDown);
  Cmd_AddCommand("-moveleft", IN_MoveleftUp);
  Cmd_AddCommand("+moveright", IN_MoverightDown);
  Cmd_AddCommand("-moveright", IN_MoverightUp);
  Cmd_AddCommand("+speed", IN_SpeedDown);
  Cmd_AddCommand("-speed", IN_SpeedUp);
  Cmd_AddCommand("+attack", IN_AttackDown);
  // SERVER_OK: quakec client.qc PutClientInServer: no firing on respawn
  Cmd_AddCommand("-attack", IN_AttackUp, SERVER_OK);
  Cmd_AddCommand("+use", IN_UseDown);
  Cmd_AddCommand("-use", IN_UseUp);
  Cmd_AddCommand("+jump", IN_JumpDown);
  Cmd_AddCommand("-jump", IN_JumpUp);
  for (let i = 0; i < extraButtons.length; i++) {
    const button = extraButtons[i];
    Cmd_AddCommand("+button" + (i + 3), () => KeyDown(button));
    Cmd_AddCommand("-button" + (i + 3), () => KeyUp(button));
  }
  Cmd_AddCommand("impulse", IN_Impulse);
  Cmd_AddCommand("+klook", IN_KLookDown);
  Cmd_AddCommand("-klook", IN_KLookUp);
  Cmd_AddCommand("+mlook", IN_MLookDown);
  Cmd_AddCommand("-mlook", IN_MLookUp);
}

INPUT_RegisterPort({
  cl_backspeed,
  cl_forwardspeed,
  cl_movespeedkey,
  cl_pitchspeed,
  cl_sidespeed,
  cl_yawspeed,
  clClampPitch: CL_ClampPitch,
  in_mlook,
  in_strafe,
  in_attack,
  in_down,
  in_jump,
});
