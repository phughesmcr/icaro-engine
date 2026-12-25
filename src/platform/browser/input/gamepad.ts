/// <reference lib="dom" />
// Origin: QuakeSpasm Quake/in_sdl.c; Ironwail Quake/in_sdl.c
// The gamepad: its buttons as keys, its sticks, its rumble and their cvars

import {
  gamepadAltKey,
  K_ABUTTON,
  K_BBUTTON,
  K_CTRL,
  K_DOWNARROW,
  K_DPAD_DOWN,
  K_DPAD_LEFT,
  K_DPAD_RIGHT,
  K_DPAD_UP,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MISC1,
  K_MOUSE1,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_TOUCHPAD,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  key_game,
  key_menu,
} from "../../key_codes.ts";
import { audioPort } from "../../ports/audio_port.ts";
import { inWebPort } from "../../ports/in_web_port.ts";
import { touchArea } from "../../ports/touch_port.ts";
import { URL_SAFE } from "../../trust.ts";
import { padNav } from "../pad_nav.ts";
import { touchDisable, touchReleaseButtons } from "../touch/touch.ts";
import {
  _hostFrametime,
  _keyDest,
  clClampPitch,
  inLookHeld,
  inNow,
  inputState,
  inResumeFromHide,
  inStickSpeed,
  keyEvent,
  keyModalActive,
  type MoveCmd,
  PITCH,
  vStopPitchDrift,
  YAW,
} from "./input_state.ts";

const sGetHiFreqLevel = () => audioPort.getHiFreqLevel();
const sGetLoFreqLevel = () => audioPort.getLoFreqLevel();
const sUpdateLevels = () => audioPort.updateLevels();

/**
 * Gamepad button edge state: the pad's index and, per GP_BUTTONS name, the
 * Quake key sent down (0 while up), or GP_HELD_OFF
 */
interface GamepadEdgeState {
  index: number;
  [button: string]: number;
}

// Gamepad button edge detection (standard mapping)
let _gpPrev: GamepadEdgeState | null = null;

// A button held while the page had the pad (padNav.take), which the game never
// saw go down, or as the input states were cleared, which sent its key up. It
// sends nothing until it is let go
const GP_HELD_OFF = -1;
// The page had the pad at the last poll
let gpTaken = false;
// This poll sends the game no presses: the page has the pad, or had it at the
// last poll, since when a button may have gone down for it
let gpHoldOff = false;

// Sony's USB vendor id (Chrome, Firefox) or the product name (Safari)
const SONY_PAD = /054c|dualsense|dualshock/i;

// The gamepad buttons gpPollButtons reads, each with the Quake key it sent down
// (0 while up) in _gpPrev
const GP_BUTTONS = [
  "a",
  "b",
  "x",
  "y",
  "lb",
  "rb",
  "lt",
  "rt",
  "back",
  "start",
  "ls",
  "rs",
  "du",
  "dd",
  "dl",
  "dr",
  "extra",
];

// Only called while _gpPrev is set (hence the !)
function gpReleaseAll(): void {
  // If a controller disconnects mid-press, make sure nothing gets "stuck" down.
  for (const name of GP_BUTTONS) {
    const sent = _gpPrev![name];
    _gpPrev![name] = 0;
    if (sent > 0) keyEvent(sent, false);
  }
}

export function gpEscapeHeld(): boolean {
  const gp = gpGetPrimary();
  if (gp == null) return false;
  return gpButtonDown(gp, 1) || gpButtonDown(gp, 8) || gpButtonDown(gp, 9);
}

function gpGetPrimary(): Gamepad | null {
  if (typeof navigator === "undefined" || navigator.getGamepads == null) {
    return null;
  }

  const gamepads = navigator.getGamepads();
  if (!gamepads) return null;

  for (const gp of gamepads) {
    if (gp != null && gp.connected) return gp; // a browser's list: null or missing slots
  }

  return null;
}

// Stick vectors, [ x, y ], reused every frame
const _gpMove = new Float32Array(2);
const _gpLook = new Float32Array(2);

/**
 * Ironwail in_sdl.c IN_ApplyDeadzone: a circular inner deadzone and a
 * circular outer threshold. The magnitude is rescaled so the deadzone edge
 * becomes 0 and 1 - outerThreshold becomes 1, then clamped at 1.
 */
function gpApplyDeadzone(
  out: Float32Array,
  x: number,
  y: number,
  deadzone: number,
  outerThreshold: number,
): void {
  const magnitude = Math.sqrt(x * x + y * y);

  // magnitude > 0 also guards a negative deadzone (Ironwail would
  // divide 0 by 0 for a centred stick)
  if (magnitude > deadzone && magnitude > 0) {
    // Ironwail expects deadzone + outer_threshold < 1; if they meet, any
    // push past the deadzone is full scale rather than a division by 0
    const range = 1 - deadzone - outerThreshold;
    const newMagnitude = range > 0 ?
      Math.min(1, (magnitude - deadzone) / range) :
      1;
    const scale = newMagnitude / magnitude;
    out[0] = x * scale;
    out[1] = y * scale;
  } else {
    out[0] = 0;
    out[1] = 0;
  }
}

/**
 * Ironwail in_sdl.c IN_ApplyEasing: raises the magnitude (at most 1) to the
 * given exponent, keeping the direction
 */
function gpApplyEasing(v: Float32Array, exponent: number): void {
  const magnitude = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
  if (magnitude === 0) return;

  const scale = Math.pow(magnitude, exponent) / magnitude;
  v[0] *= scale;
  v[1] *= scale;
}

function gpButtonDown(gp: Gamepad, index: number): boolean {
  const b = gp.buttons?.[index];
  if (!b) return false;
  return typeof b === "object" ? !!b.pressed : !!b;
}

function gpButtonValue(gp: Gamepad, index: number): number {
  const b = gp.buttons?.[index];
  if (!b) return 0;
  return typeof b === "object" ? (b.value ?? (b.pressed ? 1 : 0)) : (b ? 1 : 0);
}

// Sends quakeKey down when the button goes down, and on release sends up
// the key that went down, even if the mapping changed in between (a menu
// opened while it was held)
function gpKeyEdge(
  quakeKey: number,
  isDown: boolean,
  prev: GamepadEdgeState,
  storeKey: string,
): void {
  const sent = prev[storeKey];
  if (gpHoldOff) {
    // a browser Back from the same press is not another one
    if (isDown && quakeKey === K_ESCAPE) inputState.lastEscapeTime = inNow();
    prev[storeKey] = isDown ? GP_HELD_OFF : 0;
    if (sent > 0) keyEvent(sent, false);
    return;
  }
  if (isDown) {
    if (sent !== 0 || quakeKey === 0) return;
    inputState.gamepadLastActive = true;
    inResumeFromHide();
    if (quakeKey === K_ESCAPE) inputState.lastEscapeTime = inNow();
    prev[storeKey] = quakeKey;
    keyEvent(quakeKey, true);
  } else if (sent !== 0) {
    inputState.gamepadLastActive = true;
    prev[storeKey] = 0;
    if (sent > 0) keyEvent(sent, false);
  }
}

/**
 * The key a gamepad button sends in game: QuakeSpasm's controller key
 * (IN_KeyForControllerButton in QuakeSpasm and Ironwail in_sdl.c), so
 * configs can bind ABUTTON, LTRIGGER and the rest. Deviation: while that key
 * is unbound the button sends the port's older keyboard key instead, so a
 * config without gamepad binds (id1's default.cfg, saved configs) keeps
 * A = jump, RT = fire and the others.
 *
 * While +altmodifier is held, a button bound to something else sends its _ALT
 * key, unless only the plain key is bound (Ironwail keys.c Key_EventWithKeycode).
 */
function gpGameKey(padKey: number, fallback: number): number {
  const bindings = inWebPort.getKeybindings();
  const binding = bindings[padKey];
  const bound = binding !== null && binding.length > 0;
  if (joyAltModifierPressed && binding !== "+altmodifier") {
    const altKey = gamepadAltKey(padKey);
    const altBinding = bindings[altKey];
    if (altBinding !== null && altBinding.length > 0) return altKey;
  }
  return bound ? padKey : fallback;
}

// Set by gpPollButtons for gpKey
let gpInGame = false;
let gpBindGrab = false;

// The key a pad button sends now: its own while a key is being bound, its
// game key in game, else the key menus and the console know
function gpKey(padKey: number, gameKey: number, menuKey: number): number {
  if (gpBindGrab) return padKey;
  return gpInGame ? gpGameKey(padKey, gameKey) : menuKey;
}

// Ironwail in_sdl.c joy_altmodifier_pressed
let joyAltModifierPressed = false;

/** @see Ironwail Quake/in_sdl.c IN_JoyAltModifierDown */
export function inJoyAltModifierDown(): void {
  joyAltModifierPressed = true;
}

/** @see Ironwail Quake/in_sdl.c IN_JoyAltModifierUp */
export function inJoyAltModifierUp(): void {
  joyAltModifierPressed = false;
}

// Gamepad rumble: Ironwail in_sdl.c, the end of IN_Commands. The strength
// follows how loud the sound is (output.ts sUpdateLevels). Web-only
// differences: it goes through the Gamepad API's vibrationActuator (absent in
// some browsers, where nothing happens), and is sent at most every
// RUMBLE_INTERVAL_MS rather than every frame. Ironwail's joy_always_active
// is not ported.
const RUMBLE_DURATION_MS = 100; // SDL_GameControllerRumble( ..., 100 )
const RUMBLE_INTERVAL_MS = 50;
const _rumbleEffect = {
  startDelay: 0,
  duration: RUMBLE_DURATION_MS,
  strongMagnitude: 0, // the low-frequency motor
  weakMagnitude: 0, // the high-frequency motor
};
let rumbleLastTime = -Infinity;
let rumbleActuator: GamepadHapticActuator | null = null; // set while an effect may still be playing

function gpClampedFraction(value: number, min: number, max: number): number {
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

function gpIgnoreRumbleError(): void {}

function gpStopRumble(): void {
  if (rumbleActuator === null) return;
  // reset() is missing in some browsers; the effect then ends by itself
  rumbleActuator.reset?.()?.catch(gpIgnoreRumbleError);
  rumbleActuator = null;
}

export function gpUpdateRumble(): void {
  if (joy_rumble.value <= 0 || !inputState.gamepadLastActive) {
    gpStopRumble();
    return;
  }

  // every frame, so the envelopes see all the samples
  sUpdateLevels();

  const time = inNow();
  if (time - rumbleLastTime < RUMBLE_INTERVAL_MS) return;

  const actuator = gpGetPrimary()?.vibrationActuator;
  if (actuator == null || typeof actuator.playEffect !== "function") return;

  const strength = Math.min(1, joy_rumble.value);
  const lofreq = gpClampedFraction(sGetLoFreqLevel(), 0.067, 0.45);
  let hifreq = gpClampedFraction(sGetHiFreqLevel(), 0.061, 0.45);
  hifreq *= hifreq;
  if (lofreq === 0 && hifreq === 0) {
    gpStopRumble();
    return;
  }

  rumbleLastTime = time;
  rumbleActuator = actuator;
  _rumbleEffect.strongMagnitude = lofreq * strength;
  _rumbleEffect.weakMagnitude = hifreq * strength;
  // rejects when the pad has no dual-rumble motors
  actuator.playEffect("dual-rumble", _rumbleEffect)
    ?.catch(gpIgnoreRumbleError);
}

/**
 * Holds off the buttons that are down until they are let go, once
 * inClearAllStates has sent their keys up, and stops the rumble. Taking them
 * for up would make the next poll press them again: Start opened the menu, which
 * drops pointer lock and clears the states, and then closed it.
 * As in FTEQW, whose ClearAllStates leaves the pad's oldbuttonstate alone.
 * Deviation: letting go sends no second key up, which could release the same
 * key held on the keyboard by then.
 * @see FTEQW engine/client/in_win.c INS_Commands
 */
export function gpClearStates(): void {
  if (_gpPrev !== null) {
    for (const name of GP_BUTTONS) {
      if (_gpPrev[name] !== 0) _gpPrev[name] = GP_HELD_OFF;
    }
  }

  // the frame loop that would update the rumble may be about to stop
  gpStopRumble();
}

// QuakeSpasm in_sdl.c: joy_enable 0 ignores the controller
function gpGetEnabled(): Gamepad | null {
  return joy_enable.value !== 0 && !inputState.noJoy ? gpGetPrimary() : null;
}

/**
 * Ironwail and QuakeSpasm in_sdl.c IN_Commands: the pad's buttons as key
 * events. Every frame, signed on or not, so the menu opens from the title
 * console.
 */
export function gpPollButtons(): void {
  const gp = gpGetEnabled();
  touchArea.gamepad = gp !== null;
  const take = padNav.take;
  gpHoldOff = take !== null || gpTaken;
  gpTaken = take !== null;
  if (take !== null) take(gp);
  if (gp === null) {
    // The pad went away: the touch overlay comes back
    inputState.gamepadHidTouch = false;
    inputState.gamepadLastActive = false;
    if (_gpPrev != null) gpReleaseAll();
    _gpPrev = null;
    return;
  }

  if (_gpPrev == null || _gpPrev.index !== gp.index) {
    if (_gpPrev != null) gpReleaseAll();
    _gpPrev = { index: gp.index };
    for (const name of GP_BUTTONS) _gpPrev[name] = 0;
  }

  // Menu navigation / global buttons
  // Standard mapping: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 Back, 9 Start,
  // 10 LS, 11 RS, 12-15 D-pad.
  const inMenu = _keyDest() === key_menu;
  // In game the buttons send QuakeSpasm's and Ironwail's controller keys
  // (gpGameKey). Menus, the console and scrModalMessage keep the keyboard
  // keys they navigate with, except while the keys menu waits for a key.
  gpInGame = _keyDest() === key_game && !keyModalActive();
  gpBindGrab = inMenu && inWebPort.menuBindGrab();

  // A: Enter in menu, Jump in game
  gpKeyEdge(
    gpKey(K_ABUTTON, K_SPACE, inMenu ? K_ENTER : K_SPACE),
    gpButtonDown(gp, 0),
    _gpPrev,
    "a",
  );
  // B: Escape
  gpKeyEdge(
    gpKey(K_BBUTTON, K_ESCAPE, K_ESCAPE),
    gpButtonDown(gp, 1),
    _gpPrev,
    "b",
  );
  // X: Reload (default 'r')
  const keyR = "r".charCodeAt(0);
  gpKeyEdge(
    gpKey(K_XBUTTON, keyR, keyR),
    gpButtonDown(gp, 2),
    _gpPrev,
    "x",
  );
  // Y: Toggle score (default Tab)
  gpKeyEdge(
    gpKey(K_YBUTTON, K_TAB, K_TAB),
    gpButtonDown(gp, 3),
    _gpPrev,
    "y",
  );

  // LB/RB: Shift/Ctrl (often bound to run/crouch in configs; harmless if unbound)
  gpKeyEdge(
    gpKey(K_LSHOULDER, K_SHIFT, K_SHIFT),
    gpButtonDown(gp, 4),
    _gpPrev,
    "lb",
  );
  gpKeyEdge(
    gpKey(K_RSHOULDER, K_CTRL, K_CTRL),
    gpButtonDown(gp, 5),
    _gpPrev,
    "rb",
  );

  // Triggers: jump/attack (in-game), Enter/attack (menu)
  const ltDown = gpButtonValue(gp, 6) > joy_deadzone_trigger.value;
  const rtDown = gpButtonValue(gp, 7) > joy_deadzone_trigger.value;
  gpKeyEdge(
    gpKey(K_LTRIGGER, K_SPACE, inMenu ? K_ENTER : K_SPACE),
    ltDown,
    _gpPrev,
    "lt",
  );
  gpKeyEdge(
    gpKey(K_RTRIGGER, K_MOUSE1, K_MOUSE1),
    rtDown,
    _gpPrev,
    "rt",
  );

  // Back/Start: Escape
  gpKeyEdge(K_ESCAPE, gpButtonDown(gp, 8), _gpPrev, "back");
  gpKeyEdge(K_ESCAPE, gpButtonDown(gp, 9), _gpPrev, "start");

  // Stick clicks: only their controller keys, in game
  gpKeyEdge(
    gpKey(K_LTHUMB, K_LTHUMB, 0),
    gpButtonDown(gp, 10),
    _gpPrev,
    "ls",
  );
  gpKeyEdge(
    gpKey(K_RTHUMB, K_RTHUMB, 0),
    gpButtonDown(gp, 11),
    _gpPrev,
    "rs",
  );

  // The one button Chrome adds after the standard 17 (Chromium
  // gamepad_standard_mappings.h): the touchpad's click on Sony pads, Share on
  // Xbox Series and Capture on Switch Pro, which SDL calls MISC1. No browser
  // reports paddles, so PADDLE1-4 are never sent.
  const extraKey = SONY_PAD.test(gp.id) ? K_TOUCHPAD : K_MISC1;
  gpKeyEdge(
    gp.mapping === "standard" ? gpKey(extraKey, extraKey, 0) : 0,
    gpButtonDown(gp, 17),
    _gpPrev,
    "extra",
  );

  // D-pad: Ironwail's DPAD_* keys in game where bound, else the arrow keys
  gpKeyEdge(
    gpKey(K_DPAD_UP, K_UPARROW, K_UPARROW),
    gpButtonDown(gp, 12),
    _gpPrev,
    "du",
  );
  gpKeyEdge(
    gpKey(K_DPAD_DOWN, K_DOWNARROW, K_DOWNARROW),
    gpButtonDown(gp, 13),
    _gpPrev,
    "dd",
  );
  gpKeyEdge(
    gpKey(K_DPAD_LEFT, K_LEFTARROW, K_LEFTARROW),
    gpButtonDown(gp, 14),
    _gpPrev,
    "dl",
  );
  gpKeyEdge(
    gpKey(K_DPAD_RIGHT, K_RIGHTARROW, K_RIGHTARROW),
    gpButtonDown(gp, 15),
    _gpPrev,
    "dr",
  );
}

/**
 * Ironwail in_sdl.c IN_JoyMove: the sticks, from IN_Move (signed on only).
 * Not in menus or demos, nor without a cmd, nor while the page has the pad.
 */
export function gpPollSticks(cmd: MoveCmd | null | undefined): void {
  const cls = inWebPort.cls;
  if (
    cmd == null || inLookHeld() || (cls !== null && cls.demoplayback) ||
    padNav.take !== null
  ) {
    return;
  }

  const gp = gpGetEnabled();
  if (gp === null) return;

  // Ironwail IN_JoyMove: radial deadzone, then easing, per stick.
  // joy_swapmovelook swaps which stick moves and which looks.
  const moveAxis = joy_swapmovelook.value !== 0 ? 2 : 0;
  const lookAxis = joy_swapmovelook.value !== 0 ? 0 : 2;
  gpApplyDeadzone(
    _gpMove,
    gp.axes?.[moveAxis] ?? 0,
    gp.axes?.[moveAxis + 1] ?? 0,
    joy_deadzone_move.value,
    joy_outer_threshold_move.value,
  );
  gpApplyDeadzone(
    _gpLook,
    gp.axes?.[lookAxis] ?? 0,
    gp.axes?.[lookAxis + 1] ?? 0,
    joy_deadzone_look.value,
    joy_outer_threshold_look.value,
  );
  gpApplyEasing(_gpMove, joy_exponent_move.value);
  gpApplyEasing(_gpLook, joy_exponent.value);

  const lx = _gpMove[0];
  const ly = _gpMove[1];
  const rx = _gpLook[0];
  const ry = _gpLook[1];

  const stickMoved = lx !== 0 || ly !== 0 || rx !== 0 || ry !== 0;
  if (stickMoved) inputState.gamepadLastActive = true;

  // Real pad input (past the deadzone) while the touch overlay is up hides it
  if (inputState.touchMode && !inputState.gamepadHidTouch && stickMoved) {
    inputState.gamepadHidTouch = true;
    touchReleaseButtons();
    touchDisable();
    inputState.mouseactive = false;
  }

  // Left stick → movement, one speed both ways
  const speed = inStickSpeed();
  cmd.forwardmove -= speed * ly;
  cmd.sidemove += speed * lx;

  // Right stick → look (yaw + pitch), always active (no pointer lock required)
  const cl = inWebPort.cl;
  if (rx !== 0 && cl !== null) {
    cl.viewangles[YAW] -= rx * joy_sensitivity_yaw.value * _hostFrametime() *
      gp_look_yaw.value * inWebPort.csqcSensitivity();
  }

  if (ry !== 0 && cl !== null) {
    vStopPitchDrift();
    cl.viewangles[PITCH] += ry * joy_sensitivity_pitch.value *
      (joy_invert.value !== 0 ? -1 : 1) * _hostFrametime() *
      gp_look_pitch.value * inWebPort.csqcSensitivity();
    clClampPitch();
  }
}
// Gamepad look tuning (standard mapping right stick).
// Defaults keep yaw/pitch even and slower than the prior hardcoded multiplier.
export const gp_look_yaw = {
  name: "gp_look_yaw",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
export const gp_look_pitch = {
  name: "gp_look_pitch",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
// Stick deadzones and response curve, named and defaulted as in Ironwail's
// in_sdl.c.
export const joy_deadzone_look = {
  name: "joy_deadzone_look",
  string: "0.175",
  value: 0.175,
  archive: true,
  flags: URL_SAFE,
};
export const joy_deadzone_move = {
  name: "joy_deadzone_move",
  string: "0.175",
  value: 0.175,
  archive: true,
  flags: URL_SAFE,
};
export const joy_outer_threshold_look = {
  name: "joy_outer_threshold_look",
  string: "0.02",
  value: 0.02,
  archive: true,
  flags: URL_SAFE,
};
export const joy_outer_threshold_move = {
  name: "joy_outer_threshold_move",
  string: "0.02",
  value: 0.02,
  archive: true,
  flags: URL_SAFE,
};
export const joy_exponent = {
  name: "joy_exponent",
  string: "2",
  value: 2,
  archive: true,
  flags: URL_SAFE,
};
export const joy_exponent_move = {
  name: "joy_exponent_move",
  string: "2",
  value: 2,
  archive: true,
  flags: URL_SAFE,
};
// QuakeSpasm in_sdl.c (Ironwail dropped it): 0 ignores the gamepad
// Ironwail in_sdl.c look speed in degrees per second at full deflection.
export const joy_sensitivity_yaw = {
  name: "joy_sensitivity_yaw",
  string: "240",
  value: 240,
  archive: true,
};
export const joy_sensitivity_pitch = {
  name: "joy_sensitivity_pitch",
  string: "130",
  value: 130,
  archive: true,
};
// Ironwail in_sdl.c: 1 inverts the look stick's pitch
export const joy_invert = {
  name: "joy_invert",
  string: "0",
  value: 0,
  archive: true,
};
// Ironwail in_sdl.c: 1 moves with the right stick and looks with the left
export const joy_swapmovelook = {
  name: "joy_swapmovelook",
  string: "0",
  value: 0,
  archive: true,
};
// Ironwail in_sdl.c: how far a trigger is pressed to count as a key press.
export const joy_deadzone_trigger = {
  name: "joy_deadzone_trigger",
  string: "0.2",
  value: 0.2,
  archive: true,
};
export const joy_enable = {
  name: "joy_enable",
  string: "1",
  value: 1,
  archive: true,
};
// Ironwail's name and default: rumble strength, 0 (off) to 1
export const joy_rumble = {
  name: "joy_rumble",
  string: "0.3",
  value: 0.3,
  archive: true,
};
