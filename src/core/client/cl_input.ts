// Origin: WinQuake/cl_input.c; QuakeSpasm Quake/cl_input.c; QuakeSpasm Quake/cl_main.c; Ironwail Quake/cl_input.c; Ironwail Quake/cl_main.c
// builds an intended movement command to send to the server

import { SERVER_OK, URL_SAFE } from "../../platform/trust.ts";
import { PITCH, ROLL, YAW } from "../common/engine_defs.ts";
import {
  conPrintf,
  msgWriteAngle16,
  msgWriteByte,
  msgWriteFloat,
  msgWriteShort,
  qAtoi,
} from "../common/common.ts";
import { cmdAddCommand, cmdArgv } from "../console/cmd.ts";
import { Cvar, cvarRegisterVariable } from "../console/cvar.ts";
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
  KButton,
  SIGNONS,
  type Usercmd,
} from "./client.ts";
import { anglemod } from "../common/mathlib.ts";
import { vStartPitchDrift, vStopPitchDrift } from "./view.ts";
import {
  cl_forwardspeed,
  freelook,
  lookspring,
  lookstrafe,
} from "./cl_shared.ts";
import { clState } from "./cl_state.ts";
import {
  IN_Move,
  INPUT_RegisterPort,
} from "../../platform/ports/input_port.ts";
import { NET_SendUnreliableMessage } from "../net/net_main.ts";
import {
  clGetFrame,
  clGetServerSequence,
  clGetValidSequence,
  clMoveacks,
  clMoveAngles,
  clMovemsec,
  clMoveviewtime,
  clQuantizeAngle,
  clSetCommandNetSequence,
  clStoreCommand,
} from "./cl_pred.ts";
import { clLerpFromSequence, clLerpTime } from "./cl_lerp.ts";
import { host_timing } from "../host/host_state.ts";

// cl_input.c's, defined in cl_shared.ts and cl_pred.ts so the client's lower
// modules needn't import this one
export { cl_forwardspeed, clMoveAngles, clQuantizeAngle };

// Cached buffers for CL_SendMove (Golden Rule #4)
const _sendmoveData = new Uint8Array(128);
const _sendmoveBuf = {
  maxsize: 128,
  cursize: 0,
  data: _sendmoveData,
  allowoverflow: false,
  overflowed: false,
};
const _sendmovePredAngles = new Float32Array(3);
// The oldest command a clc_move may repeat: none from before the two that
// CL_SendMove throws away at a level's start
let _sendmoveFirstSent = 0;
const _sendmovePredCmd = {
  msec: 0,
  angles: _sendmovePredAngles,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};

// Scratch command for CL_AccumulateCmd; its moves are thrown away
const _accumulateCmd = {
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

/** @see WinQuake/cl_input.c in_mlook */
export const inMlook = new KButton();
/** @see WinQuake/cl_input.c in_klook */
export const inKlook = new KButton();
/** @see WinQuake/cl_input.c in_left */
export const inLeft = new KButton();
/** @see WinQuake/cl_input.c in_right */
export const inRight = new KButton();
/** @see WinQuake/cl_input.c in_forward */
export const inForward = new KButton();
/** @see WinQuake/cl_input.c in_back */
export const inBack = new KButton();
/** @see WinQuake/cl_input.c in_lookup */
export const inLookup = new KButton();
/** @see WinQuake/cl_input.c in_lookdown */
export const inLookdown = new KButton();
/** @see WinQuake/cl_input.c in_moveleft */
export const inMoveleft = new KButton();
/** @see WinQuake/cl_input.c in_moveright */
export const inMoveright = new KButton();
/** @see WinQuake/cl_input.c in_strafe */
export const inStrafe = new KButton();
/** @see WinQuake/cl_input.c in_speed */
export const inSpeed = new KButton();
/**
 * +button3 to +button8, in bit order from 4 up. +use is +button3.
 * @see Quakespasm-Spiked Quake/cl_input.c in_button3 to in_button8
 */
export const extraButtons: readonly KButton[] = Array.from(
  { length: 6 },
  () => new KButton(),
);
/** @see WinQuake/cl_input.c in_jump */
export const inJump = new KButton();
/** @see WinQuake/cl_input.c in_attack */
export const inAttack = new KButton();
/** @see WinQuake/cl_input.c in_up */
export const inUp = new KButton();
/** @see WinQuake/cl_input.c in_down */
export const inDown = new KButton();

/** @see WinQuake/cl_input.c in_impulse */
let inImpulseNum = 0;

/** @see WinQuake/cl_input.c KeyDown */
function keyDown(b: KButton): void {
  const c = cmdArgv(1);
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
    conPrintf("Three keys down for a button!\n");
    return;
  }

  if (b.state & 1) {
    return; // still down
  }
  b.state |= 1 + 2; // down + impulse down
}

/** @see WinQuake/cl_input.c KeyUp */
function keyUp(b: KButton): void {
  const c = cmdArgv(1);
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

/** @see WinQuake/cl_input.c IN_KLookDown */
function inKLookDown() {
  keyDown(inKlook);
}
/** @see WinQuake/cl_input.c IN_KLookUp */
function inKLookUp() {
  keyUp(inKlook);
}
/** @see WinQuake/cl_input.c IN_MLookDown */
function inMLookDown() {
  keyDown(inMlook);
}
/** @see WinQuake/cl_input.c IN_MLookUp */
function inMLookUp() {
  keyUp(inMlook);
  // Ironwail: with freelook the mouse still looks, so nothing springs back
  if (
    !((inMlook.state & 1) || freelook.value !== 0) && lookspring.value !== 0
  ) {
    vStartPitchDrift();
  }
}

/** @see WinQuake/cl_input.c IN_UpDown */
function inUpDown() {
  keyDown(inUp);
}
/** @see WinQuake/cl_input.c IN_UpUp */
function inUpUp() {
  keyUp(inUp);
}
/** @see WinQuake/cl_input.c IN_DownDown */
function inDownDown() {
  keyDown(inDown);
}
/** @see WinQuake/cl_input.c IN_DownUp */
function inDownUp() {
  keyUp(inDown);
}
/** @see WinQuake/cl_input.c IN_LeftDown */
function inLeftDown() {
  keyDown(inLeft);
}
/** @see WinQuake/cl_input.c IN_LeftUp */
function inLeftUp() {
  keyUp(inLeft);
}
/** @see WinQuake/cl_input.c IN_RightDown */
function inRightDown() {
  keyDown(inRight);
}
/** @see WinQuake/cl_input.c IN_RightUp */
function inRightUp() {
  keyUp(inRight);
}
/** @see WinQuake/cl_input.c IN_ForwardDown */
function inForwardDown() {
  keyDown(inForward);
}
/** @see WinQuake/cl_input.c IN_ForwardUp */
function inForwardUp() {
  keyUp(inForward);
}
/** @see WinQuake/cl_input.c IN_BackDown */
function inBackDown() {
  keyDown(inBack);
}
/** @see WinQuake/cl_input.c IN_BackUp */
function inBackUp() {
  keyUp(inBack);
}
/** @see WinQuake/cl_input.c IN_LookupDown */
function inLookupDown() {
  keyDown(inLookup);
}
/** @see WinQuake/cl_input.c IN_LookupUp */
function inLookupUp() {
  keyUp(inLookup);
}
/** @see WinQuake/cl_input.c IN_LookdownDown */
function inLookdownDown() {
  keyDown(inLookdown);
}
/** @see WinQuake/cl_input.c IN_LookdownUp */
function inLookdownUp() {
  keyUp(inLookdown);
}
/** @see WinQuake/cl_input.c IN_MoveleftDown */
function inMoveleftDown() {
  keyDown(inMoveleft);
}
/** @see WinQuake/cl_input.c IN_MoveleftUp */
function inMoveleftUp() {
  keyUp(inMoveleft);
}
/** @see WinQuake/cl_input.c IN_MoverightDown */
function inMoverightDown() {
  keyDown(inMoveright);
}
/** @see WinQuake/cl_input.c IN_MoverightUp */
function inMoverightUp() {
  keyUp(inMoveright);
}

/** @see WinQuake/cl_input.c IN_SpeedDown */
function inSpeedDown() {
  keyDown(inSpeed);
}
/** @see WinQuake/cl_input.c IN_SpeedUp */
function inSpeedUp() {
  keyUp(inSpeed);
}
/** @see WinQuake/cl_input.c IN_StrafeDown */
function inStrafeDown() {
  keyDown(inStrafe);
}
/** @see WinQuake/cl_input.c IN_StrafeUp */
function inStrafeUp() {
  keyUp(inStrafe);
}

/** @see WinQuake/cl_input.c IN_AttackDown */
function inAttackDown() {
  keyDown(inAttack);
}
/** @see WinQuake/cl_input.c IN_AttackUp */
function inAttackUp() {
  keyUp(inAttack);
}

/** @see WinQuake/cl_input.c IN_UseDown */
function inUseDown() {
  keyDown(extraButtons[0]);
}
/** @see WinQuake/cl_input.c IN_UseUp */
function inUseUp() {
  keyUp(extraButtons[0]);
}
/** @see WinQuake/cl_input.c IN_JumpDown */
function inJumpDown() {
  keyDown(inJump);
}
/** @see WinQuake/cl_input.c IN_JumpUp */
function inJumpUp() {
  keyUp(inJump);
}

/** @see WinQuake/cl_input.c IN_Impulse */
function inImpulse() {
  inImpulseNum = qAtoi(cmdArgv(1));
}

/**
 * Returns 0.25 if a key was pressed and released during the frame,
 * 0.5 if it was pressed and held
 * 0 if held then released, and
 * 1.0 if held for the entire time
 * @see WinQuake/cl_input.c CL_KeyState
 */
export function clKeyState(key: KButton): number {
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

export const cl_upspeed = new Cvar(
  "cl_upspeed",
  "200",
  false,
  false,
  URL_SAFE,
);
export const cl_backspeed = new Cvar(
  "cl_backspeed",
  "200",
  true,
  false,
  URL_SAFE,
);
export const cl_sidespeed = new Cvar(
  "cl_sidespeed",
  "350",
  false,
  false,
  URL_SAFE,
);

export const cl_movespeedkey = new Cvar(
  "cl_movespeedkey",
  "2.0",
  false,
  false,
  URL_SAFE,
);
// johnfitz -- variable pitch clamping (FitzQuake/QuakeSpasm/Ironwail cl_main.c).
// Defaults are id's hard-coded 80 / -70; FitzQuake's are 90 / -90.
export const cl_maxpitch = new Cvar(
  "cl_maxpitch",
  "80",
  true,
  false,
  URL_SAFE,
);
export const cl_minpitch = new Cvar(
  "cl_minpitch",
  "-70",
  true,
  false,
  URL_SAFE,
);

export const cl_yawspeed = new Cvar(
  "cl_yawspeed",
  "140",
  false,
  false,
  URL_SAFE,
);
export const cl_pitchspeed = new Cvar(
  "cl_pitchspeed",
  "150",
  false,
  false,
  URL_SAFE,
);

export const cl_anglespeedkey = new Cvar(
  "cl_anglespeedkey",
  "1.5",
  false,
  false,
  URL_SAFE,
);

// QuakeSpasm cl_input.c: 1 runs without holding the speed key, which then
// walks. Deviation: Ironwail defaults it to 1; QuakeSpasm's 0 keeps id's
// behaviour (the menu's Always Run sets cl_forwardspeed 400 instead).
export const cl_alwaysrun = new Cvar(
  "cl_alwaysrun",
  "0",
  true,
  false,
  URL_SAFE,
);

/**
 * Moves the local angle positions
 * @see WinQuake/cl_input.c CL_AdjustAngles
 */
export function clAdjustAngles(): void {
  let speed;

  // QuakeSpasm: cl_alwaysrun flips the speed key
  if ((inSpeed.state & 1) ^ (cl_alwaysrun.value !== 0 ? 1 : 0)) {
    speed = host_timing.host_frametime * cl_anglespeedkey.value;
  } else {
    speed = host_timing.host_frametime;
  }

  if (!(inStrafe.state & 1)) {
    cl.viewangles[YAW] -= speed * cl_yawspeed.value * clKeyState(inRight);
    cl.viewangles[YAW] += speed * cl_yawspeed.value * clKeyState(inLeft);
    cl.viewangles[YAW] = anglemod(cl.viewangles[YAW]);
  }

  if (inKlook.state & 1) {
    vStopPitchDrift();
    cl.viewangles[PITCH] -= speed * cl_pitchspeed.value *
      clKeyState(inForward);
    cl.viewangles[PITCH] += speed * cl_pitchspeed.value * clKeyState(inBack);
  }

  const up = clKeyState(inLookup);
  const down = clKeyState(inLookdown);

  cl.viewangles[PITCH] -= speed * cl_pitchspeed.value * up;
  cl.viewangles[PITCH] += speed * cl_pitchspeed.value * down;

  if (up !== 0 || down !== 0) {
    vStopPitchDrift();
  }

  clClampPitch();

  if (cl.viewangles[ROLL] > 50) {
    cl.viewangles[ROLL] = 50;
  }
  if (cl.viewangles[ROLL] < -50) {
    cl.viewangles[ROLL] = -50;
  }
}

/**
 * Send the intended movement message to the server
 * @see WinQuake/cl_input.c CL_BaseMove
 */
export function clBaseMove(cmd: Usercmd): void {
  if (cls.signon !== SIGNONS) {
    return;
  }

  clAdjustAngles();

  cmd.viewangles.fill(0);
  cmd.forwardmove = 0;
  cmd.sidemove = 0;
  cmd.upmove = 0;

  if (inStrafe.state & 1) {
    cmd.sidemove += cl_sidespeed.value * clKeyState(inRight);
    cmd.sidemove -= cl_sidespeed.value * clKeyState(inLeft);
  }

  cmd.sidemove += cl_sidespeed.value * clKeyState(inMoveright);
  cmd.sidemove -= cl_sidespeed.value * clKeyState(inMoveleft);

  cmd.upmove += cl_upspeed.value * clKeyState(inUp);
  cmd.upmove -= cl_upspeed.value * clKeyState(inDown);

  if (!(inKlook.state & 1)) {
    cmd.forwardmove += cl_forwardspeed.value * clKeyState(inForward);
    cmd.forwardmove -= cl_backspeed.value * clKeyState(inBack);
  }

  // adjust for speed key (QuakeSpasm: cl_alwaysrun flips it)
  if ((inSpeed.state & 1) ^ (cl_alwaysrun.value !== 0 ? 1 : 0)) {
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
 * @see Ironwail Quake/cl_main.c CL_AccumulateCmd
 */
export function clAccumulateCmd(): boolean {
  if (cls.state !== ca_connected || cls.signon !== SIGNONS) {
    return false;
  }

  if (
    (inStrafe.state & 1) ||
    ((inMlook.state & 1) === 0 && freelook.value === 0) ||
    lookstrafe.value !== 0
  ) {
    return false;
  }

  // basic keyboard looking
  clAdjustAngles();

  // mouse, touch, gamepad and XR stick looking
  const cmd = _accumulateCmd;
  cmd.forwardmove = 0;
  cmd.sidemove = 0;
  cmd.upmove = 0;
  IN_Move(cmd);
  return true;
}

/** @see WinQuake/cl_input.c CL_SendMove */
export function clSendMove(cmd: Usercmd): void {
  const buf = _sendmoveBuf;
  buf.cursize = 0;
  buf.overflowed = false;

  cl.cmd = cmd;

  // In XR mode, the controller's aim rather than the head's direction
  const angles = clMoveAngles();

  // Deliberate deviation from WinQuake's MSG_WriteAngle (8 bits, ~1.4 deg
  // steps): 16-bit angles, as FitzQuake's protocol sends them
  // (johnfitz -- 16-bit angles for PROTOCOL_FITZQUAKE). svReadClientMove
  // reads them with MSG_ReadAngle16.
  for (let i = 0; i < 3; i++) {
    // what the server's MSG_ReadAngle16 will get back
    _sendmovePredAngles[i] = clQuantizeAngle(angles[i]);
  }

  // send button bits
  let bits = 0;

  if (inAttack.state & 3) {
    bits |= 1;
  }
  inAttack.state &= ~2;

  if (inJump.state & 3) {
    bits |= 2;
  }
  inJump.state &= ~2;

  for (let i = 0; i < extraButtons.length; i++) {
    const button = extraButtons[i];
    if (button.state & 3) {
      bits |= 4 << i;
    }
    button.state &= ~2;
  }

  const impulse = inImpulseNum;
  inImpulseNum = 0;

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
  // svRunCmd split long moves and run at most a second of one.
  const msec = host_timing.host_netframetime * 1000;
  _sendmovePredCmd.msec = clMovemsec === true ? Math.fround(msec) : msec;
  // what the server's MSG_ReadShort will get back, as QW's usercmd_t holds
  // shorts: MSG_WriteShort truncates toward zero and keeps 16 bits
  _sendmovePredCmd.forwardmove = (cmd.forwardmove << 16) >> 16;
  _sendmovePredCmd.sidemove = (cmd.sidemove << 16) >> 16;
  _sendmovePredCmd.upmove = (cmd.upmove << 16) >> 16;
  _sendmovePredCmd.buttons = bits;
  const netSequence = cls.netcon != null ? (cls.netcon.sendSequence | 0) : -1;
  // revision 6: the time the frame on screen drew the other players at
  // (CL_SendCmd runs before this frame's CL_LerpUpdate), which the server
  // rewinds this move's shots to (sv_antilag.ts); -1 when they weren't
  // drawn at one (a listen host, demos, cl_nolerp)
  const viewtime = clLerpFromSequence() >= 0 ? clLerpTime() : -1;
  const cmdSequence = clStoreCommand(
    _sendmovePredCmd,
    host_timing.realtime,
    netSequence,
    impulse,
    viewtime,
  );

  // send the movement message
  msgWriteByte(buf, clc_move);

  msgWriteFloat(buf, cl.mtime[0]); // so server can get ping times

  if (clMovemsec === true) {
    // PROTOCOL_ICARO revision 5 (not in C): this move and the ones before it
    // that were sent, up to CLC_MOVE_BACKUP, oldest first, so a lost packet
    // loses no move (QW's CL_SendCmd sends three). The server runs the ones
    // it hasn't (sv_user.ts svReadClientMove).
    let first = cmdSequence - (CLC_MOVE_BACKUP - 1);
    if (first < _sendmoveFirstSent) first = _sendmoveFirstSent;
    if (first > cmdSequence) first = cmdSequence;
    msgWriteByte(buf, cmdSequence - first + 1);
    for (let seq = first; seq <= cmdSequence; seq++) {
      const frame = clGetFrame(seq);
      msgWriteShort(buf, seq & 0xffff);
      msgWriteFloat(buf, frame.cmd.msec);
      for (let i = 0; i < 3; i++) {
        msgWriteAngle16(buf, frame.cmd.angles[i]);
      }
      msgWriteShort(buf, frame.cmd.forwardmove);
      msgWriteShort(buf, frame.cmd.sidemove);
      msgWriteShort(buf, frame.cmd.upmove);
      msgWriteByte(buf, frame.cmd.buttons);
      msgWriteByte(buf, frame.impulse);
      if (clMoveviewtime === true) {
        msgWriteFloat(buf, frame.viewtime);
      }
    }
  } else {
    for (let i = 0; i < 3; i++) {
      msgWriteAngle16(buf, angles[i]);
    }

    msgWriteShort(buf, cmd.forwardmove);
    msgWriteShort(buf, cmd.sidemove);
    msgWriteShort(buf, cmd.upmove);

    msgWriteByte(buf, bits);

    msgWriteByte(buf, impulse);

    // PROTOCOL_ICARO revision 3 (not in C): the server acknowledges the move
    // by this number (QW's netchan sequence)
    if (clMoveacks === true) {
      msgWriteShort(buf, cmdSequence);
    }
  }

  if (USE_QW_COMMAND_EXTENSIONS === true) {
    // Request delta compression of entities (QW-style).
    const validseq = clGetValidSequence();
    const serverseq = clGetServerSequence();
    let frameDiff = (serverseq & 255) - (validseq & 255);
    if (frameDiff < 0) frameDiff += 256;
    if (
      validseq !== 0 && !cls.demowaiting && frameDiff < PE_UPDATE_BACKUP - 1
    ) {
      msgWriteByte(buf, clc_delta);
      msgWriteByte(buf, validseq & 255);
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
    _sendmoveFirstSent = cmdSequence + 1;
    return;
  }

  // net_fakelag may send it later, with another sequence than netSequence
  const sent = NET_SendUnreliableMessage(
    cls.netcon,
    buf,
    cmdSequence,
    clSetCommandNetSequence,
  );
  if (sent === -1) {
    conPrintf("CL_SendMove: lost server connection\n");
    clState.clDisconnect();
  }
}

/**
 * johnfitz -- variable pitch clamping: cl_maxpitch / cl_minpitch replace
 * id's hard-coded 80 / -70 in CL_AdjustAngles and the mouse look (in_win.c
 * IN_MouseMove, here IN_Move), plus the port's gamepad and touch look
 */
export function clClampPitch(): void {
  if (cl.viewangles[PITCH] > cl_maxpitch.value) {
    cl.viewangles[PITCH] = cl_maxpitch.value;
  }
  if (cl.viewangles[PITCH] < cl_minpitch.value) {
    cl.viewangles[PITCH] = cl_minpitch.value;
  }
}

/** @see WinQuake/cl_input.c CL_InitInput */
export function clInitInput(): void {
  cvarRegisterVariable(cl_maxpitch);
  cvarRegisterVariable(cl_minpitch);

  cmdAddCommand("+moveup", inUpDown);
  cmdAddCommand("-moveup", inUpUp);
  cmdAddCommand("+movedown", inDownDown);
  cmdAddCommand("-movedown", inDownUp);
  cmdAddCommand("+left", inLeftDown);
  cmdAddCommand("-left", inLeftUp);
  cmdAddCommand("+right", inRightDown);
  cmdAddCommand("-right", inRightUp);
  cmdAddCommand("+forward", inForwardDown);
  // SERVER_OK: progs_dump cutscene.qc
  cmdAddCommand("-forward", inForwardUp, SERVER_OK);
  cmdAddCommand("+back", inBackDown);
  cmdAddCommand("-back", inBackUp);
  cmdAddCommand("+lookup", inLookupDown);
  cmdAddCommand("-lookup", inLookupUp);
  cmdAddCommand("+lookdown", inLookdownDown);
  cmdAddCommand("-lookdown", inLookdownUp);
  cmdAddCommand("+strafe", inStrafeDown);
  // SERVER_OK: progs_dump cutscene.qc
  cmdAddCommand("-strafe", inStrafeUp, SERVER_OK);
  cmdAddCommand("+moveleft", inMoveleftDown);
  cmdAddCommand("-moveleft", inMoveleftUp);
  cmdAddCommand("+moveright", inMoverightDown);
  cmdAddCommand("-moveright", inMoverightUp);
  cmdAddCommand("+speed", inSpeedDown);
  cmdAddCommand("-speed", inSpeedUp);
  cmdAddCommand("+attack", inAttackDown);
  // SERVER_OK: quakec client.qc PutClientInServer: no firing on respawn
  cmdAddCommand("-attack", inAttackUp, SERVER_OK);
  cmdAddCommand("+use", inUseDown);
  cmdAddCommand("-use", inUseUp);
  cmdAddCommand("+jump", inJumpDown);
  cmdAddCommand("-jump", inJumpUp);
  for (let i = 0; i < extraButtons.length; i++) {
    const button = extraButtons[i];
    cmdAddCommand("+button" + (i + 3), () => keyDown(button));
    cmdAddCommand("-button" + (i + 3), () => keyUp(button));
  }
  cmdAddCommand("impulse", inImpulse);
  cmdAddCommand("+klook", inKLookDown);
  cmdAddCommand("-klook", inKLookUp);
  cmdAddCommand("+mlook", inMLookDown);
  cmdAddCommand("-mlook", inMLookUp);
}

INPUT_RegisterPort({
  cl_backspeed,
  cl_forwardspeed,
  cl_movespeedkey,
  cl_pitchspeed,
  cl_sidespeed,
  cl_yawspeed,
  clClampPitch,
  inMlook,
  inStrafe,
  inAttack,
  inDown,
  inJump,
});
