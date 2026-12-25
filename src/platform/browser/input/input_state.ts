/// <reference lib="dom" />
// Origin: Icaro; QuakeSpasm Quake/in_sdl.c
// State that more than one input module uses, and what they all ask the game
// for. Imports none of them, so any of them can read it without an import cycle.

import { key_game } from "../../key_codes.ts";
import { inWebPort } from "../../ports/in_web_port.ts";

export const inputState: {
  /** Between inInit and inShutdown */
  initialized: boolean;
  /** -nomouse (WinQuake/in_win.c IN_Init), set by inInit */
  noMouse: boolean;
  /** -nojoy (WinQuake/in_win.c IN_StartupJoystick), set by inInit */
  noJoy: boolean;
  /** Meta Quest: disables pointer lock and fullscreen */
  isQuest: boolean;
  /** The element inInit listens on: the canvas's, or the body */
  targetElement: HTMLElement | null;
  /** Movement counts: pointer lock is held, or the touch controls are up */
  mouseactive: boolean;
  pointerLocked: boolean;
  /** A pointer lock was granted since inInit (mouse.ts pointerLockRefused) */
  pointerLockWorked: boolean;
  /**
   * Set when we drop pointer lock ourselves (switching to touch), so the
   * pointerlockchange handler does not open the menu.
   */
  suppressLockEscape: boolean;
  /**
   * touchMode follows the last pointer used: a touch or pen pointerdown
   * switches to touch controls, mouse movement switches back to pointer lock
   * and mouse look. Touchscreen laptops start in mouse mode.
   */
  touchMode: boolean;
  /**
   * A gamepad drove the game while touch controls were showing: keep the touch
   * overlay hidden (inUpdateTouch re-enables it every frame otherwise) until
   * the next touch pointerdown. Web-only; there is no C counterpart.
   */
  gamepadHidTouch: boolean;
  /**
   * Ironwail in_sdl.c lastactivetype === KD_GAMEPAD: the pad was the last
   * device used, so it may rumble. Keys, mouse buttons, the wheel and (web
   * only) touches take it back; as in Ironwail, mouse movement doesn't.
   */
  gamepadLastActive: boolean;
  /** When Escape was last pressed (inNow), for the browser Back guard */
  lastEscapeTime: number;
  /** The game was paused by handleVisibilityChange for a program's cursor screen */
  hidePaused: boolean;
  /** The player has given an input since, and inCommands ends the pause */
  resumeDue: boolean;
} = {
  initialized: false,
  noMouse: false,
  noJoy: false,
  isQuest: false,
  targetElement: null,
  mouseactive: false,
  pointerLocked: false,
  pointerLockWorked: false,
  suppressLockEscape: false,
  touchMode: false,
  gamepadHidTouch: false,
  gamepadLastActive: false,
  lastEscapeTime: -Infinity,
  hidePaused: false,
  resumeDue: false,
};
export const PITCH = 0;
export const YAW = 1;

export const _keyDest = () => inWebPort.getKeyDest();
export const _hostFrametime = () => inWebPort.getHostFrametime();
export const keyEvent = (key: number, down: boolean): void =>
  inWebPort.keyEvent(key, down);
export const keyModalActive = () => inWebPort.keyModalActive();
export const clClampPitch = () => inWebPort.clClampPitch();
export const vStopPitchDrift = () => inWebPort.vStopPitchDrift();
export const scrFovScale = () => inWebPort.scrFovScale();
export const mTouchInput = (
  x: number,
  y: number,
  w: number,
  h: number,
): void => inWebPort.mTouchInput(x, y, w, h);
export const sUnlockAudio = () => inWebPort.sUnlockAudio();

export const cl_forwardspeed = {
  get value() {
    return inWebPort.cl_forwardspeed.value;
  },
};
export const cl_movespeedkey = {
  get value() {
    return inWebPort.cl_movespeedkey.value;
  },
};

/** The usercmd fields input adds to (Usercmd) */
export interface MoveCmd {
  forwardmove: number;
  sidemove: number;
  upmove: number;
}

export function inNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * How fast a stick moves at full deflection, the same on both axes:
 * running is (+speed held) XOR cl_alwaysrun, and runs at the server's maxspeed,
 * otherwise cl_forwardspeed. Not knowing maxspeed (0), run at cl_forwardspeed
 * times cl_movespeedkey, which the server clamps.
 * @see QuakeSpasm Quake/in_sdl.c IN_JoyMove
 */
export function inStickSpeed(): number {
  const running = ((inWebPort.inSpeed.state & 1) !== 0) !==
    (inWebPort.cl_alwaysrun.value !== 0);
  if (!running) return cl_forwardspeed.value;
  const maxspeed = inWebPort.movevars.maxspeed;
  return maxspeed > 0 ?
    maxspeed :
    cl_forwardspeed.value * cl_movespeedkey.value;
}

/**
 * True while the view takes no look or stick input: a paused game, or the
 * console, a chat line or a menu has the keyboard.
 * @see QuakeSpasm Quake/in_sdl.c IN_MouseMove
 */
export function inLookHeld(): boolean {
  const cl = inWebPort.cl;
  return _keyDest() !== key_game || (cl !== null && cl.paused !== 0);
}

/**
 * The player's first input after the page was hidden over a program's cursor
 * screen ends the pause that hiding began, and no other. It is ended at the
 * next frame (inCommands), once the program has heard that input: a program
 * that answers it with `setpause(1)` wants the pause, and `setpause 0` does
 * nothing if the program (or the player) has unpaused already.
 */
export function inResumeFromHide(): void {
  if (inputState.hidePaused) inputState.resumeDue = true;
}
