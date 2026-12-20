// Origin: WinQuake/cl_input.c; QuakeSpasm Quake/cl_input.c; QuakeSpasm Quake/cl_main.c; Ironwail Quake/cl_input.c; Ironwail Quake/cl_main.c; Quakespasm-Spiked Quake/cl_input.c
// builds an intended movement command to send to the server

import { SERVER_OK, type TrustFlags, URL_SAFE } from "../platform/trust.ts";
import type { XCommand } from "../console/cmd_state.ts";
import { PITCH, ROLL, YAW } from "../sim/limits.ts";
import { conPrintf } from "../console/print.ts";
import {
  msgWriteAngle16,
  msgWriteByte,
  msgWriteFloat,
  msgWriteShort,
} from "../net/msg_write.ts";
import { qAtoi } from "../util/tokenize.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { gameClientState } from "../host/game_client.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  clc_delta,
  clc_move,
  CLC_MOVE_BACKUP,
  PE_UPDATE_BACKUP,
} from "../net/protocol/protocol_defs.ts";
import { cl, cls, KButton, type Usercmd } from "./session.ts";
import { ca_connected, SIGNONS } from "../host/client_port.ts";
import { anglemod } from "../sim/mathlib.ts";
import { vStartPitchDrift, vStopPitchDrift } from "./view/view.ts";
import { cl_forwardspeed, freelook, lookspring, lookstrafe } from "./cvars.ts";
import { clState } from "./client_state.ts";
import type { InputCmd } from "./csqc/input.ts";
import { inMove } from "../platform/ports/input_port.ts";
import { netSendUnreliableMessage } from "../net/driver.ts";
import {
  clAckedSequences,
  clGetFrame,
  clGetOutgoingSequence,
  clGetServerSequence,
  clGetValidSequence,
  clMoveAngles,
  clQuantizeAngle,
  clStoreCommand,
  clTakeAckedSequences,
} from "./predict/prediction.ts";
import { clLerpFromSequence, clLerpTime } from "./lerp.ts";
import { clrCanReconnect } from "./net/reconnect.ts";
import { hostTiming } from "../sim/frame_clock.ts";

// Cached buffers for clSendMove (Golden Rule #4)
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
// clSendMove throws away at a level's start
let _sendmoveFirstSent = 0;
const _sendmovePredCmd = {
  msec: 0,
  angles: _sendmovePredAngles,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};

// The move a client program's CSQC_Input_Frame sees, and may change
const _inputFrame: InputCmd = {
  sequence: 0,
  servertime: 0,
  timelength: 0,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  angles: new Float32Array(3),
  buttons: 0,
  impulse: 0,
};

// Scratch command for clAccumulateCmd; its moves are thrown away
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
const inKlook = new KButton();
/** @see WinQuake/cl_input.c in_left */
const inLeft = new KButton();
/** @see WinQuake/cl_input.c in_right */
export const inRight = new KButton();
/** @see WinQuake/cl_input.c in_forward */
export const inForward = new KButton();
/** @see WinQuake/cl_input.c in_back */
const inBack = new KButton();
/** @see WinQuake/cl_input.c in_lookup */
const inLookup = new KButton();
/** @see WinQuake/cl_input.c in_lookdown */
const inLookdown = new KButton();
/** @see WinQuake/cl_input.c in_moveleft */
const inMoveleft = new KButton();
/** @see WinQuake/cl_input.c in_moveright */
const inMoveright = new KButton();
/** @see WinQuake/cl_input.c in_strafe */
export const inStrafe = new KButton();
/** @see WinQuake/cl_input.c in_speed */
export const inSpeed = new KButton();
/**
 * +button3 to +button8, in bit order from 4 up. +use is +button3.
 * @see Quakespasm-Spiked Quake/cl_input.c in_button3 to in_button8
 */
const extraButtons: readonly KButton[] = Array.from(
  { length: 6 },
  () => new KButton(),
);
/** @see WinQuake/cl_input.c in_jump */
export const inJump = new KButton();
/** @see WinQuake/cl_input.c in_attack */
export const inAttack = new KButton();
/** @see WinQuake/cl_input.c in_up */
const inUp = new KButton();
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

/**
 * With several numbers, the first listed that the game says is a weapon the
 * player has ammo for is sent; with none, the first number is, as one number
 * is. The weapons are the game's (GameClient.weaponImpulseUsable).
 * @see WinQuake/cl_input.c IN_Impulse
 * @see Quakespasm-Spiked Quake/cl_input.c IN_Impulse
 */
function inImpulse() {
  inImpulseNum = qAtoi(cmdArgv(1));

  const argc = cmdArgc();
  const client = gameClientState.client;
  if (argc <= 2 || client === null) return;

  let best = 0;
  // last to first, so the first listed wins
  for (let i = argc - 1; i > 0; i--) {
    const imp = qAtoi(cmdArgv(i));
    if (client.weaponImpulseUsable(imp, cl.items, cl.stats)) best = imp;
  }
  if (best !== 0) inImpulseNum = best;
}

/**
 * Returns 0.25 if a key was pressed and released during the frame,
 * 0.5 if it was pressed and held
 * 0 if held then released, and
 * 1.0 if held for the entire time
 * @see WinQuake/cl_input.c CL_KeyState
 */
function clKeyState(key: KButton): number {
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
// Defaults are 90 / -90, as QuakeSpasm and Ironwail (id hard-coded 80 / -70).
export const cl_maxpitch = new Cvar(
  "cl_maxpitch",
  "90",
  true,
  false,
  URL_SAFE,
);
export const cl_minpitch = new Cvar(
  "cl_minpitch",
  "-90",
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
// walks. Defaults to 1, as Ironwail (QuakeSpasm's is 0); the menu's Always
// Run sets it.
export const cl_alwaysrun = new Cvar(
  "cl_alwaysrun",
  "1",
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
    speed = hostTiming.hostFrametime * cl_anglespeedkey.value;
  } else {
    speed = hostTiming.hostFrametime;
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
 * frame (host.ts _Host_NetFrame). A tick frame turns it in clSendCmd.
 *
 * Ironwail adds IN_Move's moves to cl.pendingcmd, which CL_SendCmd sends.
 * Here clSendCmd is unchanged and samples the sticks and touch joystick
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
  inMove(cmd);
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
  // reads them with msgReadAngle16.
  for (let i = 0; i < 3; i++) {
    // what the server's msgReadAngle16 will get back
    _sendmovePredAngles[i] = clQuantizeAngle(angles[i]);
  }

  // send button bits
  let bits = 0;

  if ((inAttack.state & 3) || clState.clAutoFire) {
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

  let impulse = inImpulseNum;
  inImpulseNum = 0;

  // The move's length is the tick's (with renderer/network isolation;
  // hostNetframetime equals hostFrametime without it), fraction and all:
  // it is sent as a float, which prediction uses as the server reads it;
  // flooring it to whole milliseconds as QW does would fall short of it
  // (PRED-3). No 255 cap either:
  // host_timescale (or host_framerate) can make the tick longer than 255 ms,
  // e.g. a 0.2 s hitch at host_timescale 4. clPredictUsercmd and
  // svRunCmd split long moves and run at most a second of one.
  const msec = hostTiming.hostNetframetime * 1000;

  let forwardmove = cmd.forwardmove;
  let sidemove = cmd.sidemove;
  let upmove = cmd.upmove;

  // The client's program sees the move, and what it leaves is sent
  // (QuakeSpasm-Spiked CL_SendMove runs CSQC_Input_Frame here). Deviation:
  // QSS sends the view's angles, so a program's change of them is lost; here
  // they are sent, as FTEQW does.
  const inputFrame = clState.csqcInputFrame;
  if (inputFrame !== null) {
    const f = _inputFrame;
    f.sequence = clGetOutgoingSequence();
    f.servertime = cl.time;
    f.timelength = Math.fround(msec) / 1000;
    f.forwardmove = forwardmove;
    f.sidemove = sidemove;
    f.upmove = upmove;
    f.angles[0] = angles[0];
    f.angles[1] = angles[1];
    f.angles[2] = angles[2];
    f.buttons = bits;
    f.impulse = impulse;
    inputFrame(f);
    forwardmove = f.forwardmove;
    sidemove = f.sidemove;
    upmove = f.upmove;
    for (let i = 0; i < 3; i++) {
      _sendmovePredAngles[i] = clQuantizeAngle(f.angles[i]);
    }
    bits = f.buttons & 0xff;
    impulse = f.impulse & 0xff;
  }

  // Store command for client-side prediction (QuakeWorld style)
  _sendmovePredCmd.msec = Math.fround(msec);
  // what the server's msgReadShort will get back, as QW's usercmd_t holds
  // shorts: msgWriteShort truncates toward zero and keeps 16 bits
  _sendmovePredCmd.forwardmove = (forwardmove << 16) >> 16;
  _sendmovePredCmd.sidemove = (sidemove << 16) >> 16;
  _sendmovePredCmd.upmove = (upmove << 16) >> 16;
  _sendmovePredCmd.buttons = bits;
  // the time the frame on screen drew the other players at
  // (clSendCmd runs before this frame's clLerpUpdate), which the server
  // rewinds this move's shots to (antilag.ts); -1 when they weren't
  // drawn at one (a server in step with us, demos, cl_nolerp)
  const viewtime = clLerpFromSequence() >= 0 ? clLerpTime() : -1;
  const cmdSequence = clStoreCommand(
    _sendmovePredCmd,
    hostTiming.realtime,
    impulse,
    viewtime,
    cl.time,
  );

  // send the movement message
  msgWriteByte(buf, clc_move);

  msgWriteFloat(buf, cl.mtime[0]); // so server can get ping times

  // PROTOCOL_ICARO (not in C): this move and the ones before it
  // that were sent, up to CLC_MOVE_BACKUP, oldest first, so a lost packet
  // loses no move (QW's CL_SendCmd sends three). The server runs the ones
  // it hasn't (client_move.ts svReadClientMove).
  let first = cmdSequence - (CLC_MOVE_BACKUP - 1);
  if (first < _sendmoveFirstSent) first = _sendmoveFirstSent;
  if (first > cmdSequence) first = cmdSequence;
  msgWriteByte(buf, cmdSequence - first + 1);
  for (let seq = first; seq <= cmdSequence; seq++) {
    const frame = clGetFrame(seq);
    msgWriteShort(buf, seq & 0xffff);
    msgWriteFloat(buf, frame.cmd.msec);
    // as made: the server turns them by any turn since (teleport.ts)
    for (let i = 0; i < 3; i++) {
      msgWriteAngle16(buf, frame.sentAngles[i]);
    }
    msgWriteShort(buf, frame.cmd.forwardmove);
    msgWriteShort(buf, frame.cmd.sidemove);
    msgWriteShort(buf, frame.cmd.upmove);
    msgWriteByte(buf, frame.cmd.buttons);
    msgWriteByte(buf, frame.impulse);
    msgWriteFloat(buf, frame.viewtime);
    msgWriteByte(buf, frame.teleports); // revision 9
    msgWriteByte(buf, frame.predicted < 255 ? frame.predicted : 255); // revision 19
  }

  if (USE_QW_COMMAND_EXTENSIONS === true) {
    // Request delta compression of entities (QW-style).
    const validseq = clGetValidSequence();
    const serverseq = clGetServerSequence();
    let frameDiff = (serverseq & 255) - (validseq & 255);
    if (frameDiff < 0) frameDiff += 256;
    const read = clTakeAckedSequences();
    if (validseq !== 0 && frameDiff < PE_UPDATE_BACKUP - 1) {
      // Not in C: each snapshot read since the last move, oldest first, as
      // the newest alone makes the server count the others lost (the last
      // clc_delta is the one it deltas from)
      for (let i = 0; i < read; i++) {
        const seq = clAckedSequences[i];
        const diff = ((serverseq & 255) - (seq & 255)) & 255;
        if (seq === validseq || diff >= PE_UPDATE_BACKUP - 1) continue;
        msgWriteByte(buf, clc_delta);
        msgWriteByte(buf, seq & 255);
      }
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

  const sent = netSendUnreliableMessage(cls.netcon, buf);
  if (sent === -1) {
    // Deviation (web-only, see reconnect.ts): a connection that closed may
    // have left messages unread, the server's svc_disconnect among them.
    // clReadFromServer, later this frame, reads them and then finds the
    // connection lost; ending it here would retry a server that kicked us.
    if (cls.netcon?.lost === true && clrCanReconnect() === true) return;

    conPrintf("CL_SendMove: lost server connection\n");
    clState.clDisconnect();
  }
}

/**
 * johnfitz -- variable pitch clamping: cl_maxpitch / cl_minpitch replace
 * id's hard-coded 80 / -70 in CL_AdjustAngles and the mouse look (in_win.c
 * inMouseMove, here inMove), plus the port's gamepad and touch look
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

  // Quakespasm-Spiked Cmd_AddCommand2(..., qcinterceptable): the client
  // program's CSQC_ConsoleCommand is offered these first
  const addInput = (
    name: string,
    fn: XCommand,
    flags: TrustFlags = 0,
  ): void => cmdAddCommand(name, fn, flags, true);

  addInput("+moveup", inUpDown);
  addInput("-moveup", inUpUp);
  addInput("+movedown", inDownDown);
  addInput("-movedown", inDownUp);
  addInput("+left", inLeftDown);
  addInput("-left", inLeftUp);
  addInput("+right", inRightDown);
  addInput("-right", inRightUp);
  addInput("+forward", inForwardDown);
  // SERVER_OK: progs_dump cutscene.qc
  addInput("-forward", inForwardUp, SERVER_OK);
  addInput("+back", inBackDown);
  addInput("-back", inBackUp);
  addInput("+lookup", inLookupDown);
  addInput("-lookup", inLookupUp);
  addInput("+lookdown", inLookdownDown);
  addInput("-lookdown", inLookdownUp);
  addInput("+strafe", inStrafeDown);
  // SERVER_OK: progs_dump cutscene.qc
  addInput("-strafe", inStrafeUp, SERVER_OK);
  addInput("+moveleft", inMoveleftDown);
  addInput("-moveleft", inMoveleftUp);
  addInput("+moveright", inMoverightDown);
  addInput("-moveright", inMoverightUp);
  addInput("+speed", inSpeedDown);
  addInput("-speed", inSpeedUp);
  addInput("+attack", inAttackDown);
  // SERVER_OK: quakec client.qc PutClientInServer: no firing on respawn
  addInput("-attack", inAttackUp, SERVER_OK);
  addInput("+use", inUseDown);
  addInput("-use", inUseUp);
  addInput("+jump", inJumpDown);
  addInput("-jump", inJumpUp);
  for (let i = 0; i < extraButtons.length; i++) {
    const button = extraButtons[i];
    addInput("+button" + (i + 3), () => keyDown(button));
    addInput("-button" + (i + 3), () => keyUp(button));
  }
  addInput("impulse", inImpulse);
  addInput("+klook", inKLookDown);
  addInput("-klook", inKLookUp);
  addInput("+mlook", inMLookDown);
  addInput("-mlook", inMLookUp);
}
