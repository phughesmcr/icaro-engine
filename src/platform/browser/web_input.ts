/// <reference lib="dom" />
// Origin: WinQuake/in_win.c; WinQuake/input.h; QuakeSpasm Quake/in_sdl.c; Ironwail Quake/in_sdl.c
// browser input system
// Adapted for web: uses Pointer Lock API for mouse, DOM keyboard events

import { URL_SAFE } from "../trust.ts";
import { type InputDriver } from "../ports/input_port.ts";
import { inWebPort } from "../ports/in_web_port.ts";
import { touchArea } from "../ports/touch_port.ts";
import { padNav } from "./pad_nav.ts";
import {
  ca_connected,
  CSIE_MOUSEABS,
  CSIE_MOUSEDELTA,
  gamepadAltKey,
  K_ABUTTON,
  K_ALT,
  K_BACKSPACE,
  K_BBUTTON,
  K_CAPSLOCK,
  K_COMMAND,
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
  K_DPAD_DOWN,
  K_DPAD_LEFT,
  K_DPAD_RIGHT,
  K_DPAD_UP,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_F1,
  K_F10,
  K_F11,
  K_F12,
  K_F2,
  K_F3,
  K_F4,
  K_F5,
  K_F6,
  K_F7,
  K_F8,
  K_F9,
  K_HOME,
  K_INS,
  K_KP_5,
  K_KP_DEL,
  K_KP_DOWNARROW,
  K_KP_END,
  K_KP_ENTER,
  K_KP_HOME,
  K_KP_INS,
  K_KP_LEFTARROW,
  K_KP_MINUS,
  K_KP_PGDN,
  K_KP_PGUP,
  K_KP_PLUS,
  K_KP_RIGHTARROW,
  K_KP_SLASH,
  K_KP_STAR,
  K_KP_UPARROW,
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MISC1,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_NUMLOCK,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SCROLLLOCK,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_TOUCHPAD,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  KEY_COUNT,
  key_game,
  key_menu,
  keypadPlainKey,
} from "../key_codes.ts";
import { audioPort } from "../ports/audio_port.ts";
import { vidState } from "../vid_state.ts";
import type { CvarDesc } from "../cvar_desc.ts";
import {
  touch_lefthanded,
  touchAimAssistFrame,
  touchDisable,
  touchEnable,
  touchExitFullscreen,
  touchFrame,
  touchGetLookDelta,
  touchGetMoveInput,
  touchHideMenu,
  touchHideSysBar,
  touchInit,
  touchIsEnabled,
  touchIsMobile,
  touchIsTouchCapable,
  touchRegisterCvars,
  touchReleaseButtons,
  touchRequestFullscreen,
  touchSetMenuCallback,
  touchShowMenu,
  touchShowSysBar,
} from "./touch/touch.ts";
import { teInit, teIsOpen } from "./touch/touch_editor.ts";
import {
  isXRActive,
  xrInput,
  xrPollInput,
  xrSetSessionEndCallback,
  xrUpdateHUD,
} from "./webxr.ts";

const PITCH = 0;
const YAW = 1;
const _keyDest = () => inWebPort.getKeyDest();
const _hostFrametime = () => inWebPort.getHostFrametime();
const keyEvent = (key: number, down: boolean): void =>
  inWebPort.keyEvent(key, down);
const keyClearStates = () => inWebPort.keyClearStates();
const keyModalActive = () => inWebPort.keyModalActive();
const cvarRegisterVariable = (v: CvarDesc): void =>
  inWebPort.cvarRegisterVariable(v);
const cbufAddText = (t: string): void => inWebPort.cbufAddText(t);
const cmdAddCommand = (n: string, fn: () => void): void =>
  inWebPort.cmdAddCommand(n, fn);
const cmdArgc = (): number => inWebPort.cmdArgc();
const cmdArgv = (i: number): string => inWebPort.cmdArgv(i);
const conPrintf = (...args: Parameters<typeof inWebPort.conPrintf>): void =>
  inWebPort.conPrintf(...args);
const clClampPitch = () => inWebPort.clClampPitch();
const vStopPitchDrift = () => inWebPort.vStopPitchDrift();
const scrFovScale = () => inWebPort.scrFovScale();
const hostAutoSave = () => inWebPort.hostAutoSave();
const hostAutosaveVisible = () => inWebPort.hostAutosaveVisible();
// The menu maps x, y on a w x h surface to its 320x200 space, so the size
// must reach it: without it the menu cursor became NaN.
const mMouseButton = (x: number, y: number, w: number, h: number): void =>
  inWebPort.mMouseButton(x, y, w, h);
const mMousemove = (x: number, y: number, w: number, h: number): void =>
  inWebPort.mMousemove(x, y, w, h);
const mTouchInput = (
  x: number,
  y: number,
  w: number,
  h: number,
): void => inWebPort.mTouchInput(x, y, w, h);
const sBlockSound = () => inWebPort.sBlockSound();
const sGetHiFreqLevel = () => audioPort.getHiFreqLevel();
const sGetLoFreqLevel = () => audioPort.getLoFreqLevel();
const sUnblockSound = () => inWebPort.sUnblockSound();
const sUnlockAudio = () => inWebPort.sUnlockAudio();
const sUpdateLevels = () => audioPort.updateLevels();

const cl_backspeed = {
  get value() {
    return inWebPort.cl_backspeed.value;
  },
};
const cl_forwardspeed = {
  get value() {
    return inWebPort.cl_forwardspeed.value;
  },
};
const cl_movespeedkey = {
  get value() {
    return inWebPort.cl_movespeedkey.value;
  },
};
const cl_sidespeed = {
  get value() {
    return inWebPort.cl_sidespeed.value;
  },
};
const inMlook = {
  get state() {
    return inWebPort.inMlook.state;
  },
};
const freelook = {
  get value() {
    return inWebPort.freelook.value;
  },
};
const inStrafe = {
  get state() {
    return inWebPort.inStrafe.state;
  },
};
const lookstrafe = {
  get value() {
    return inWebPort.lookstrafe.value;
  },
};
const m_forward = {
  get value() {
    return inWebPort.m_forward.value;
  },
};
const m_pitch = {
  get value() {
    return inWebPort.m_pitch.value;
  },
};
const m_side = {
  get value() {
    return inWebPort.m_side.value;
  },
};
const m_yaw = {
  get value() {
    return inWebPort.m_yaw.value;
  },
};
const sensitivity = {
  get value() {
    return inWebPort.sensitivity.value;
  },
};

// BROWSER KEY MAPPING
//
// Maps DOM event.code / event.key values to Quake K_* constants.

let codeToQuakeKey: Record<string, number> = {}; // built in inInit to avoid circular dep in Deno

// US-layout characters for the physical punctuation keys. Used when the
// layout produces a character outside printable ASCII (e.g. 'ö', '²' or a
// dead key) so the key still maps to a bindable Quake key.
const codeToUSChar: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

// INPUT STATE

// Mouse state (replaces DirectInput mouse in in_win.c)
let mouseX = 0;
let mouseY = 0;
let oldMouseX = 0;
let oldMouseY = 0;
let mxAccum = 0;
let myAccum = 0;
const _mouseMove = { mx: 0, my: 0 }; // returned by inMouseMove (no per-frame allocation)

let mouseactive = false;
// -nomouse and -nojoy (WinQuake/in_win.c IN_Init, IN_StartupJoystick): set
// by inInit
let noMouse = false;
let noJoy = false;

// Mouse buttons we have sent down, one bit per browser button number
// (MouseEvent.button: 0 K_MOUSE1, 1 K_MOUSE3, 2 K_MOUSE2, 3 K_MOUSE4,
// 4 K_MOUSE5). Replaces mouse_oldbuttonstate from in_win.c.
let mouseButtonState = 0;

// Pointer lock state
let pointerLocked = false;
let targetElement: HTMLElement | null = null;
let eventWindow: EventSink | null = null; // window, or targetElement when there is no window (Deno tests)

// Set when we drop pointer lock ourselves (switching to touch), so the
// pointerlockchange handler does not open the menu.
let suppressLockEscape = false;

// Web-only: some browsers with a mouse-like pointer never grant pointer lock
// (Samsung TV browsers fire pointerlockerror for every request). Once two
// requests in a row are refused before any lock has worked, clicks ask for
// fullscreen instead, which those browsers do allow. One refusal may be
// transient (an unfocused page), and a refusal after a lock has worked
// (e.g. Chrome's cooldown after Escape) changes nothing. A raw request
// (in_rawmouse) is counted from its promise instead of the event.
let pointerLockWorked = false;
let pointerLockRefusals = 0;
let pointerLockUnavailable = false;

// Web-only: in_rawmouse 1 asks for pointer lock with unadjustedMovement, so
// mouse look gets raw device counts with no OS pointer acceleration, as
// SDL's relative mouse mode gives Ironwail. Neither Ironwail nor QuakeSpasm
// has a cvar for it; the name follows the in_ prefix of input settings.
// Off by default: raw counts feel different at the same sensitivity, and
// browsers that don't support it fall back to a normal lock anyway.
// Takes effect at the next lock.
const in_rawmouse = {
  name: "in_rawmouse",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// Set once the browser rejects unadjustedMovement: later locks don't ask
let rawMouseUnsupported = false;
// The raw request whose promise is unsettled, or null. Its outcome is
// counted from the promise, not from pointerlockerror: Chrome does both, in
// either order, and NotSupportedError mustn't count as a refusal.
let rawMouseRequest: { errorSeen: boolean } | null = null;
// pointerlockerror events still to come for raw requests already settled
let rawLockErrorsToSkip = 0;

// Quake key sent down for each physical key (event.code), so keyup releases
// the same Quake key even if Shift or the layout changed event.key meanwhile.
const keyForCode = new Map<string, number>();

// Touch state. touchMode follows the last pointer used: a touch or pen
// pointerdown switches to touch controls, mouse movement switches back to
// pointer lock and mouse look. Touchscreen laptops start in mouse mode.
let touchMode = false;
// A gamepad drove the game while touch controls were showing: keep the touch
// overlay hidden (inUpdateTouch re-enables it every frame otherwise) until
// the next touch pointerdown. Web-only; there is no C counterpart.
let gamepadHidTouch = false;
// Ironwail in_sdl.c lastactivetype === KD_GAMEPAD: the pad was the last
// device used, so it may rumble. Keys, mouse buttons, the wheel and (web
// only) touches take it back; as in Ironwail, mouse movement doesn't.
let gamepadLastActive = false;

// Meta Quest — disables pointer lock and fullscreen
let isQuest = false;

// XR controller state. Each button slot holds the Quake key it sent down
// (0 = up, -1 = held but mapped to nothing), so a held button keeps its key
// even if keyDest changes, and sends nothing new until it is pressed again.
// Buttons that send the same key share it: it goes up when the last is released.
const _xrKeys: Record<string, number> = {
  leftTrigger: 0,
  rightTrigger: 0,
  a: 0,
  b: 0,
  y: 0,
  up: 0,
  down: 0,
  left: 0,
  right: 0,
};
let _xrUseHeld = false;
let _xrWeaponNext = false;
let _xrWeaponPrev = false;
let _xrSnapArmed = true;

/**
 * Gamepad button edge state: the pad's index and, per GP_BUTTONS name, the
 * Quake key sent down (0 while up), or GP_HELD_OFF
 */
interface GamepadEdgeState {
  index: number;
  [button: string]: number;
}

/** The usercmd fields input adds to (Usercmd) */
interface MoveCmd {
  forwardmove: number;
  sidemove: number;
  upmove: number;
}

/** The events inInit listens for on eventWindow, and what each handler takes */
interface EventSinkMap {
  mouseup: MouseEvent;
  blur: FocusEvent;
  pagehide: PageTransitionEvent;
  popstate: PopStateEvent;
}

// window or targetElement
interface EventSink {
  addEventListener<K extends keyof EventSinkMap>(
    type: K,
    listener: (event: EventSinkMap[K]) => void,
  ): void;
  removeEventListener<K extends keyof EventSinkMap>(
    type: K,
    listener: (event: EventSinkMap[K]) => void,
  ): void;
}

// Keyboard Lock API and prefixed fullscreen, not in lib.dom
interface NavigatorKeyboard extends Navigator {
  keyboard?: {
    lock(keyCodes?: string[]): Promise<void>;
    unlock(): void;
  } | null;
}

interface DocumentWebkit extends Document {
  webkitFullscreenElement?: Element | null;
}

// Gamepad button edge detection (standard mapping)
let _gpPrev: GamepadEdgeState | null = null;

// A button held while the page had the pad (padNav.take): the game never saw it
// go down, and it sends nothing until it is let go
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

function requestPointerLock(): void {
  if (pointerLocked || isQuest || touchMode || targetElement == null) return;
  // the program asked for the cursor (setcursormode); it asks again by
  // setting the mode back, and the next click locks
  if (inWebPort.csqcCursor()) return;

  if (pointerLockUnavailable) {
    // Only reached from a user gesture, which fullscreen also needs
    requestFullscreen();
    return;
  }

  if (targetElement.requestPointerLock == null) return;

  if (in_rawmouse.value !== 0 && rawMouseUnsupported === false) {
    // A click while a raw request is unsettled waits for it: a second
    // request couldn't tell whose pointerlockerror is whose
    if (rawMouseRequest === null) requestRawPointerLock();
    return;
  }

  // Chrome returns a promise that rejects if the request is refused
  // (e.g. no user activation, or the user just pressed Escape).
  const result = targetElement.requestPointerLock();
  if (result != null && typeof result.catch === "function") {
    result.catch(() => {});
  }
}

// Pointer lock with unadjustedMovement (in_rawmouse). Chrome rejects the
// promise with NotSupportedError where the platform can't give raw input;
// then ask again without it, still within the click's user activation.
// Browsers that return no promise ignore the option and lock normally.
function requestRawPointerLock(): void {
  const element = targetElement!; // requestPointerLock checked it
  let result;

  try {
    result = element.requestPointerLock({ unadjustedMovement: true });
  } catch {
    // An old signature that rejects the argument outright
    rawMouseUnsupported = true;
    requestPointerLock();
    return;
  }

  if (result == null || typeof result.then !== "function") return;

  // inInit and inShutdown drop it. Assumes, as Chrome does, that every
  // rejection also fires one pointerlockerror.
  const request = { errorSeen: false };
  rawMouseRequest = request;
  result.then(() => {
    if (rawMouseRequest === request) rawMouseRequest = null;
  }, (error) => {
    if (rawMouseRequest !== request) return;
    rawMouseRequest = null;

    // This request's pointerlockerror hasn't fired yet: skip it when it does
    if (request.errorSeen === false) rawLockErrorsToSkip++;

    if (error != null && error.name === "NotSupportedError") {
      rawMouseUnsupported = true;
      conPrintf(
        "in_rawmouse: raw mouse input not supported, using normal pointer lock\n",
      );
      if (inInitialized && targetElement === element) requestPointerLock();
      return;
    }

    // Refused for another reason: count it, once, like any refusal
    pointerLockRefused();
  });
}

function requestFullscreen(): void {
  if (isQuest) return;

  touchRequestFullscreen();
}

// Web-only: vid_fullscreen and vid_windowed. Ironwail and QuakeSpasm take
// vid_fullscreen as a cvar that switches the SDL window; a browser allows
// fullscreen only from a user gesture, so these are commands and a call from
// a config file or the console may be refused without a message. Deviation:
// vid_fullscreen is a command, so "vid_fullscreen 0" from an imported QS or IW
// config leaves fullscreen, as it does there, and any other value (or none)
// asks for it.
function vidFullscreenF(): void {
  if (cmdArgc() > 1 && cmdArgv(1) === "0") {
    vidWindowedF();
    return;
  }
  requestFullscreen();
}

function vidWindowedF(): void {
  if (isQuest) return;

  touchExitFullscreen();
}

// BROWSER BACK BUTTON (web-only)
//
// TV remotes, Android's back gesture, Alt+Left and the toolbar Back button
// would leave the page mid-game. After the first user gesture we mark the
// current history entry and push a guard entry on top of it. Back then lands
// on the marked entry: we press Escape (menu in game, back a level in menus,
// as the gamepad's B/Back buttons do) and go forward to the guard again.
// history.forward() restores the guard entry as it was, including any room
// URL that replaceState wrote into it (connection.ts, join.ts). Its own popstate
// carries no marker and is ignored.
//
// Two marked entries sit under the guard, so a second Back that arrives before
// the asynchronous forward() lands (a double press, an auto-repeating remote)
// reaches the other marked entry instead of leaving the page. Three Backs
// before any forward() lands can still leave.
//
// Arming waits for a key, mouse button or touch because Chrome's Back button
// skips history entries pushed without user activation; gamepad presses,
// Escape and modifier keys don't count as activation, so where the browser
// reports navigator.userActivation we wait until it is active. The entries
// cannot be removed again, so inShutdown only stops listening, and each page
// load arms once (a reload adds entries under the old ones).

const BACK_GUARD_STATE = "icaro-back-guard";
// A browser Back this soon after an Escape from the keyboard or a gamepad
// is the same press (e.g. a remote whose Back button does both)
const BACK_GUARD_DEDUP_MS = 500;

let backGuardArmed = false;
let lastEscapeTime = -Infinity;

function inNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function isModifierKey(event: { key?: string }): boolean {
  switch (event.key) {
    case "Shift":
    case "Control":
    case "Alt":
    case "AltGraph":
    case "Meta":
    case "CapsLock":
      return true;
    default:
      return false;
  }
}

function inArmBackGuard(event: Event & { key?: string } | null): void {
  if (backGuardArmed || !inInitialized) return;
  if (typeof history === "undefined" || history.pushState == null) return;
  // Escape and modifier keys are not user activation in Chrome
  if (event != null && (event.key === "Escape" || isModifierKey(event))) return;
  // Neither are modifier keys; ask the browser where it can tell us
  const activation = typeof navigator !== "undefined" ?
    navigator.userActivation :
    undefined;
  if (activation != null && activation.isActive === false) return;

  backGuardArmed = true;
  try {
    history.replaceState(BACK_GUARD_STATE, "");
    history.pushState(BACK_GUARD_STATE, "");
    history.pushState(null, "");
  } catch (e) {
    conPrintf(
      "Back button guard unavailable: " +
        (e instanceof Error ? e.message : String(e)) + "\n",
    );
  }
}

function gpEscapeHeld(): boolean {
  const gp = gpGetPrimary();
  if (gp == null) return false;
  return gpButtonDown(gp, 1) || gpButtonDown(gp, 8) || gpButtonDown(gp, 9);
}

function handlePopState(event: PopStateEvent): void {
  if (!inInitialized || event.state !== BACK_GUARD_STATE) return;

  history.forward();

  // The gamepad poll sends (or already sent) Escape for a held B/Back/Start.
  // Our own Escape counts too: after a double Back, forward() lands on the
  // middle marked entry again, and that is not a new press.
  if (inNow() - lastEscapeTime < BACK_GUARD_DEDUP_MS || gpEscapeHeld()) {
    return;
  }

  lastEscapeTime = inNow();
  keyEvent(K_ESCAPE, true);
  keyEvent(K_ESCAPE, false);
  updateKeyboardLock();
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

// Stick scratch vectors, [ x, y ] (Golden Rule #4)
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
    if (isDown && quakeKey === K_ESCAPE) lastEscapeTime = inNow();
    prev[storeKey] = isDown ? GP_HELD_OFF : 0;
    if (sent > 0) keyEvent(sent, false);
    return;
  }
  if (isDown) {
    if (sent !== 0 || quakeKey === 0) return;
    gamepadLastActive = true;
    inResumeFromHide();
    if (quakeKey === K_ESCAPE) lastEscapeTime = inNow();
    prev[storeKey] = quakeKey;
    keyEvent(quakeKey, true);
  } else if (sent !== 0) {
    gamepadLastActive = true;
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
function inJoyAltModifierDown(): void {
  joyAltModifierPressed = true;
}

/** @see Ironwail Quake/in_sdl.c IN_JoyAltModifierUp */
function inJoyAltModifierUp(): void {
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

function gpUpdateRumble(): void {
  if (joy_rumble.value <= 0 || !gamepadLastActive) {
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

// QuakeSpasm in_sdl.c: joy_enable 0 ignores the controller
function gpGetEnabled(): Gamepad | null {
  return joy_enable.value !== 0 && !noJoy ? gpGetPrimary() : null;
}

/**
 * Ironwail and QuakeSpasm in_sdl.c IN_Commands: the pad's buttons as key
 * events. Every frame, signed on or not, so the menu opens from the title
 * console.
 */
function gpPollButtons(): void {
  const gp = gpGetEnabled();
  touchArea.gamepad = gp !== null;
  const take = padNav.take;
  gpHoldOff = take !== null || gpTaken;
  gpTaken = take !== null;
  if (take !== null) take(gp);
  if (gp === null) {
    // The pad went away: the touch overlay comes back
    gamepadHidTouch = false;
    gamepadLastActive = false;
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
 * How fast a stick moves at full deflection, the same on both axes:
 * running is (+speed held) XOR cl_alwaysrun, and runs at the server's maxspeed,
 * otherwise cl_forwardspeed. Not knowing maxspeed (0), run at cl_forwardspeed
 * times cl_movespeedkey, which the server clamps.
 * @see QuakeSpasm Quake/in_sdl.c IN_JoyMove
 */
function inStickSpeed(): number {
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
function inLookHeld(): boolean {
  const cl = inWebPort.cl;
  return _keyDest() !== key_game || (cl !== null && cl.paused !== 0);
}

/**
 * Ironwail in_sdl.c IN_JoyMove: the sticks, from IN_Move (signed on only).
 * Not in menus or demos, nor without a cmd, nor while the page has the pad.
 */
function gpPollSticks(cmd: MoveCmd | null | undefined): void {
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
  if (stickMoved) gamepadLastActive = true;

  // Real pad input (past the deadzone) while the touch overlay is up hides it
  if (touchMode && !gamepadHidTouch && stickMoved) {
    gamepadHidTouch = true;
    touchReleaseButtons();
    touchDisable();
    mouseactive = false;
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

// cvars (matching in_win.c)
const m_filter = { name: "m_filter", string: "0", value: 0, flags: URL_SAFE };
// Gamepad look tuning (standard mapping right stick).
// Defaults keep yaw/pitch even and slower than the prior hardcoded multiplier.
const gp_look_yaw = {
  name: "gp_look_yaw",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
const gp_look_pitch = {
  name: "gp_look_pitch",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
// Stick deadzones and response curve, named and defaulted as in Ironwail's
// in_sdl.c.
const joy_deadzone_look = {
  name: "joy_deadzone_look",
  string: "0.175",
  value: 0.175,
  archive: true,
  flags: URL_SAFE,
};
const joy_deadzone_move = {
  name: "joy_deadzone_move",
  string: "0.175",
  value: 0.175,
  archive: true,
  flags: URL_SAFE,
};
const joy_outer_threshold_look = {
  name: "joy_outer_threshold_look",
  string: "0.02",
  value: 0.02,
  archive: true,
  flags: URL_SAFE,
};
const joy_outer_threshold_move = {
  name: "joy_outer_threshold_move",
  string: "0.02",
  value: 0.02,
  archive: true,
  flags: URL_SAFE,
};
const joy_exponent = {
  name: "joy_exponent",
  string: "2",
  value: 2,
  archive: true,
  flags: URL_SAFE,
};
const joy_exponent_move = {
  name: "joy_exponent_move",
  string: "2",
  value: 2,
  archive: true,
  flags: URL_SAFE,
};
// QuakeSpasm in_sdl.c (Ironwail dropped it): 0 ignores the gamepad
// Ironwail in_sdl.c look speed in degrees per second at full deflection.
const joy_sensitivity_yaw = {
  name: "joy_sensitivity_yaw",
  string: "240",
  value: 240,
  archive: true,
};
const joy_sensitivity_pitch = {
  name: "joy_sensitivity_pitch",
  string: "130",
  value: 130,
  archive: true,
};
// Ironwail in_sdl.c: 1 inverts the look stick's pitch
const joy_invert = {
  name: "joy_invert",
  string: "0",
  value: 0,
  archive: true,
};
// Ironwail in_sdl.c: 1 moves with the right stick and looks with the left
const joy_swapmovelook = {
  name: "joy_swapmovelook",
  string: "0",
  value: 0,
  archive: true,
};
// Ironwail in_sdl.c: how far a trigger is pressed to count as a key press.
const joy_deadzone_trigger = {
  name: "joy_deadzone_trigger",
  string: "0.2",
  value: 0.2,
  archive: true,
};
const joy_enable = {
  name: "joy_enable",
  string: "1",
  value: 1,
  archive: true,
};
// Ironwail's name and default: rumble strength, 0 (off) to 1
const joy_rumble = {
  name: "joy_rumble",
  string: "0.3",
  value: 0.3,
  archive: true,
};
// XR turning: 0 = smooth turn with the right stick, otherwise snap by this many degrees
const xr_snapturn = {
  name: "xr_snapturn",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// XR smooth-turn rate at full stick deflection, degrees per second (was a fixed 2 * cl_yawspeed, 280 at its default of 140)
const xr_turnspeed = {
  name: "xr_turnspeed",
  string: "280",
  value: 280,
  archive: true,
  flags: URL_SAFE,
};

let inInitialized = false;

// STATE CLEARING (vid_win.c ClearAllStates / in_win.c IN_ClearStates)

/** @see WinQuake/in_win.c IN_ClearStates */
function inClearStates(): void {
  mxAccum = 0;
  myAccum = 0;
  oldMouseX = 0;
  oldMouseY = 0;
  mouseButtonState = 0;
}

/**
 * Called when the page loses focus, is hidden, or loses pointer lock.
 * vid_win.c ClearAllStates: send an up event for each key, to make sure
 * the server clears them all, then clear key and mouse state.
 */
export function inClearAllStates(): void {
  for (let i = 0; i < KEY_COUNT; i++) {
    keyEvent(i, false);
  }

  keyClearStates();
  inClearStates();

  keyForCode.clear();

  // Touch buttons and XR commands bypass keyEvent, release them too.
  // The loop above already sent the XR keys up.
  touchReleaseButtons();
  inXRReleaseAll(false);

  // The gamepad edge state now matches "everything up"
  _gpPrev = null;

  // the frame loop that would update the rumble may be about to stop
  gpStopRumble();
}

// BROWSER EVENT HANDLERS

function mapBrowserKeyToQuake(event: KeyboardEvent): number {
  // First check code-based mapping (physical key location)
  if (codeToQuakeKey[event.code] !== undefined) {
    return codeToQuakeKey[event.code];
  }

  // For letter keys, map by code (e.g. 'KeyA' -> 97 'a')
  if (
    typeof event.code === "string" && event.code.startsWith("Key") &&
    event.code.length === 4
  ) {
    return event.code.charCodeAt(3) + 32; // 'A'(65) + 32 = 'a'(97)
  }

  // For digit keys
  if (
    typeof event.code === "string" && event.code.startsWith("Digit") &&
    event.code.length === 6
  ) {
    return event.code.charCodeAt(5); // '0'-'9' ascii
  }

  // Punctuation goes by its place on the keyboard too, as QuakeSpasm's
  // IN_SDL2_ScancodeToQuakeKey does by scancode: Shift+, is still ','.
  const usChar = codeToUSChar[event.code];
  if (usChar !== undefined) {
    return usChar.charCodeAt(0);
  }

  // A code we have no place for (empty, or one outside the tables): the
  // character the key made, but only printable ASCII: 128-255 are Quake's
  // special keys (arrows, F-keys, K_PAUSE...)
  if (typeof event.key === "string" && event.key.length === 1) {
    const code = event.key.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      // Lowercase letters for quake
      if (code >= 65 && code <= 90) {
        return code + 32;
      }
      return code;
    }
  }

  return 0;
}

// No platform API of its own is reliable: navigator.platform is deprecated but
// still set everywhere, so it goes first.
function inIsMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as { platform?: string; userAgent?: string };
  return /^Mac/i.test(nav.platform ?? "") ||
    (nav.platform === undefined && /Macintosh/.test(nav.userAgent ?? ""));
}

/**
 * The character a key press types into a text field, apart from the key's
 * place: the layout's own character (event.key), as QuakeSpasm's Char_Event
 * takes it from SDL text input. A printable ASCII code; 0 when the press types
 * nothing (a character outside ASCII, a dead key); undefined when the browser
 * says nothing useful (a named key, or a Ctrl, Alt or Cmd chord), which leaves
 * `keyEvent` to build it from the key and Shift. AltGr (Ctrl+Alt on Windows)
 * types, and so does Option on a Mac. While the Keys menu waits for a key, the place is bound, so the
 * character is the place.
 */
function typedChar(event: KeyboardEvent, qkey: number): number | undefined {
  if (qkey < 32 || qkey > 126) return undefined;
  if (inWebPort.menuBindGrab()) return qkey;
  if (event.metaKey) return undefined;
  const altGr = typeof event.getModifierState === "function" &&
    event.getModifierState("AltGraph");
  // On a Mac Option makes characters (@ [ ] { } | \\ ~ on a German keyboard)
  const option = event.altKey && !event.ctrlKey && inIsMac();
  if ((event.ctrlKey || event.altKey) && !altGr && !option) return undefined;
  const k = event.key;
  if (typeof k !== "string") return undefined;
  if (k.length === 1) {
    const c = k.charCodeAt(0);
    return c >= 32 && c <= 126 ? c : 0;
  }
  return k === "Dead" ? 0 : undefined;
}

function isEditableTarget(
  target:
    | (EventTarget & { isContentEditable?: boolean; tagName?: string })
    | null,
): boolean {
  if (target == null) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Web-only: Tab, Enter and Space on a focused page button or link (an overlay's
 * Cancel, ENTER VR) are the browser's, so it can be reached and pressed from the
 * keyboard. While the game owns the keyboard they stay game keys.
 */
function isControlKey(event: KeyboardEvent): boolean {
  const tag = (event.target as { tagName?: string } | null)?.tagName;
  if (tag !== "BUTTON" && tag !== "A") return false;
  const c = event.code;
  if (
    c !== "Tab" && c !== "Enter" && c !== "NumpadEnter" && c !== "Space"
  ) return false;
  return !gameOwnsKeyboard();
}

function isMetaKey(event: KeyboardEvent): boolean {
  return event.code === "MetaLeft" || event.code === "MetaRight" ||
    event.code === "OSLeft" || event.code === "OSRight" || event.key === "Meta";
}

// Ctrl+Shift+I/J/C and Cmd+Opt+I/J/C open the developer tools: keep them working
function isDevToolsShortcut(event: KeyboardEvent): boolean {
  const c = event.code;
  if (c !== "KeyI" && c !== "KeyJ" && c !== "KeyC") return false;
  return (event.ctrlKey && event.shiftKey) || (event.metaKey && event.altKey);
}

/**
 * Which keys keep their browser behaviour.
 *
 * Always the browser's:
 * - Escape (leaves pointer lock and fullscreen), F12 and the developer tools
 *   shortcuts (Ctrl+Shift+I/J/C, Cmd+Opt+I/J/C).
 * - Cmd/Meta shortcuts, except while pointer lock is held in game. With
 *   COMMAND bound, other keys pressed with it then reach the game.
 * - Ctrl/Alt chords on keys that map to nothing in Quake.
 *
 * Ctrl is +attack and Alt is +strafe by default, so a chord such as Ctrl+W, Ctrl+R
 * or Alt+D is also a game key. Every chord is sent to the game. The browser's own
 * action is suppressed only while the game owns the keyboard (keyDest is
 * key_game and we hold pointer lock or fullscreen), so Ctrl+R or Ctrl+S cannot
 * reload the page or open a dialog in the middle of a fight. In the menu, the
 * console and with the mouse released the browser keeps its shortcuts (Ctrl+R,
 * Ctrl+-, Ctrl+F...). Alt+Left and every other browser Back are not shortcuts
 * we can cancel: once armed, the back button guard turns them into Escape (see
 * inArmBackGuard). Plain mapped keys (F1-F11, Tab, Space, Backspace,
 * arrows, '/' and '\'' for Firefox quick find) are the game's, except as
 * isControlKey says.
 *
 * Cannot be overridden by any page: Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+Shift+W/T/N
 * and Cmd+Q/W/T/N (reserved by Chrome, Firefox and Safari, and no keydown is
 * delivered or preventDefault is ignored), Cmd+Tab, Alt+Tab, Alt+F4 and the OS
 * shortcuts. Only the Keyboard Lock API can capture the first group, and Chrome
 * and Edge allow it only while the page is fullscreen (Firefox and Safari have no
 * keyboard lock). We request it for the keys we map, except Escape, when we hold
 * pointer lock or fullscreen. Elsewhere a reserved shortcut takes focus away
 * and the blur and visibility handlers release every key.
 */
function gameOwnsKeyboard(): boolean {
  if (_keyDest() !== key_game) return false;
  if (pointerLocked) return true;
  if (typeof document === "undefined") return false;
  const doc: DocumentWebkit = document;
  return doc.fullscreenElement != null || doc.webkitFullscreenElement != null;
}

/**
 * COMMAND is bound and the game has the locked pointer, so keys pressed with
 * it are game keys, not browser shortcuts.
 */
function inCommandPlays(): boolean {
  const binding = inWebPort.getKeybindings()[K_COMMAND];
  return binding !== null && binding.length > 0 && pointerLocked &&
    _keyDest() === key_game;
}

function shouldPreventDefault(event: KeyboardEvent, qkey: number): boolean {
  if (event.code === "Escape" || event.code === "F12") return false;
  if (isDevToolsShortcut(event)) return false;
  if (event.metaKey) return pointerLocked;
  if (event.ctrlKey || event.altKey) return qkey !== 0 && gameOwnsKeyboard();
  return qkey !== 0;
}

// Every physical key the game maps, except Escape (the way out of a lock) and
// F11/F12 (fullscreen toggle, developer tools)
function lockableCodes(): string[] {
  const codes = new Set(Object.keys(codeToQuakeKey));
  for (let c = 65; c <= 90; c++) codes.add("Key" + String.fromCharCode(c));
  for (let c = 0; c <= 9; c++) codes.add("Digit" + c);
  for (const code in codeToUSChar) codes.add(code);
  codes.delete("Escape");
  codes.delete("F11");
  codes.delete("F12");
  return [...codes];
}

// Best effort: Chrome and Edge only honour this in fullscreen
let keyboardLocked = false;

function updateKeyboardLock(): void {
  if (typeof navigator === "undefined") return;
  const nav: NavigatorKeyboard = navigator;
  if (nav.keyboard == null) return;

  const want = inInitialized && !isQuest && _keyDest() === key_game &&
    gameOwnsKeyboard();
  if (want === keyboardLocked) return;
  keyboardLocked = want;

  try {
    let result: Promise<void> | null = null;
    if (want) {
      result = nav.keyboard.lock(lockableCodes());
    } else {
      nav.keyboard.unlock();
    }

    // A refused lock (Chrome outside fullscreen) must be retried on the next change
    if (want && result != null && typeof result.catch === "function") {
      result.catch(() => {
        if (keyboardLocked) keyboardLocked = false;
      });
    }
  } catch {
    // Unsupported or refused: shortcuts keep their browser behaviour
    keyboardLocked = false;
  }
}

/**
 * The key a keypad press sends: its KP_* key while the Keys menu waits for a
 * key, and in game while that key is bound; else the key it was in WinQuake
 * (keypadPlainKey), so the menus, the console and chat take the keypad's
 * arrows, Enter and editing keys as those keys, as Ironwail's menus and
 * QuakeSpasm's console take KP_ENTER. Deviation: an unbound keypad key in
 * game sends that key too, as an unbound pad button sends its keyboard key
 * (gpGameKey), so id1's default.cfg and saved configs, which bind no KP_*
 * key, keep the keypad's arrows moving and 5 picking the weapon. A key's
 * release sends what its press did (keyForCode).
 * @see QuakeSpasm Quake/in_sdl.c IN_SDL2_ScancodeToQuakeKey
 * @see Ironwail Quake/menu.c M_List_Key
 */
function inKeypadKey(qkey: number): number {
  const plain = keypadPlainKey(qkey);
  if (plain === 0) return qkey;
  if (inWebPort.menuBindGrab()) return qkey;
  if (_keyDest() !== key_game) return plain;
  const binding = inWebPort.getKeybindings()[qkey];
  return binding !== null && binding.length > 0 ? qkey : plain;
}

function handleKeyDown(event: KeyboardEvent): void {
  if (!inInitialized) return;
  if (isEditableTarget(event.target)) return;
  if (isControlKey(event)) return;

  // Unlock audio on first user gesture
  sUnlockAudio();
  gamepadLastActive = false;
  inResumeFromHide();

  // Cmd/Windows is COMMAND (Ironwail). macOS does not send keyup for keys
  // released while Cmd is held, so anything down when Cmd goes down could
  // stick: release it, unless the player plays with COMMAND.
  if (isMetaKey(event)) {
    const code = event.code || "Meta";
    if (keyForCode.has(code)) return;
    if (!inCommandPlays()) inClearAllStates();
    keyForCode.set(code, K_COMMAND);
    keyEvent(K_COMMAND, true);
    return;
  }

  // Cmd+key is a browser/OS shortcut: don't press the key in the game
  if (event.metaKey && !inCommandPlays()) {
    if (shouldPreventDefault(event, 0)) event.preventDefault();
    return;
  }

  const prevKeyDest = _keyDest();

  // Autorepeat keeps sending the key that went down; a fresh press of a key
  // we think is still down (lost keyup) releases the old mapping first
  let qkey = 0;
  const held = keyForCode.get(event.code);
  if (held !== undefined && event.repeat) {
    qkey = held;
  } else {
    qkey = inKeypadKey(mapBrowserKeyToQuake(event));
    if (held !== undefined && held !== qkey) keyEvent(held, false);
    if (typeof event.code === "string" && event.code !== "") {
      if (qkey !== 0) keyForCode.set(event.code, qkey);
      else keyForCode.delete(event.code);
    }
  }

  if (qkey !== 0) {
    if (qkey === K_ESCAPE && !event.repeat) lastEscapeTime = inNow();
    inWebPort.keyEvent(qkey, true, typedChar(event, qkey));
  }

  // Request pointer lock when transitioning into game (e.g. selecting "New Game")
  // This works because we're inside a user gesture (keydown event)
  // Only do this when actually playing, not during demo playback
  const cls = inWebPort.cls;
  if (
    _keyDest() === key_game && prevKeyDest !== key_game &&
    (cls === null || !cls.demoplayback)
  ) {
    if (touchMode) {
      touchEnable();
      mouseactive = true;
    } else {
      requestPointerLock();
    }
  }

  if (shouldPreventDefault(event, qkey)) {
    event.preventDefault();
  }

  // The menu may have opened or closed
  updateKeyboardLock();
}

function handleKeyUp(event: KeyboardEvent): void {
  if (!inInitialized) return;
  if (isEditableTarget(event.target)) return;
  // A key the game saw go down is still released, wherever focus went
  if (isControlKey(event) && !keyForCode.has(event.code)) return;
  gamepadLastActive = false;
  // Any key still down may have been released unheard while Cmd was held
  if (isMetaKey(event)) {
    for (const key of keyForCode.values()) keyEvent(key, false);
    keyForCode.clear();
    return;
  }

  let qkey = keyForCode.get(event.code);
  if (qkey !== undefined) {
    keyForCode.delete(event.code);
  } else {
    // Pressed with Cmd held, or before we were listening
    if (event.metaKey) return;
    qkey = mapBrowserKeyToQuake(event);
  }

  if (qkey !== 0) {
    keyEvent(qkey, false);
  }

  // Alt keyup shows the menu bar in Firefox on Windows
  if (shouldPreventDefault(event, qkey)) {
    event.preventDefault();
  }
}

// Tell a client program that holds the cursor where the pointer is (CSIE_MOUSEABS,
// in CSS pixels on the surface). False when none holds it, so the caller goes on.
function csqcSendCursor(event: MouseEvent): boolean {
  if (
    _keyDest() !== key_game || pointerLocked || touchMode ||
    !inWebPort.csqcCursor()
  ) {
    return false;
  }
  const rect = inGetMenuSurface().getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    inWebPort.csqcMouse(
      CSIE_MOUSEABS,
      event.clientX - rect.left,
      event.clientY - rect.top,
      rect.width,
      rect.height,
    );
  }
  return true;
}

function handleMouseMove(event: MouseEvent): void {
  if (!inInitialized) return;

  // Ironwail in_sdl.c: SDL_MOUSEMOTION calls M_Mousemove in menus. The
  // cursor is free there (inCommands drops pointer lock), so pass its
  // position on the menu surface.
  if (_keyDest() === key_menu && !pointerLocked && !touchMode) {
    inMenuMousemove(event, false);
    return;
  }

  // QuakeSpasm-Spiked in_sdl.c: a program that holds the cursor is told
  // where it is (CSQC_InputEvent's CSIE_MOUSEABS)
  if (csqcSendCursor(event)) return;

  if (!mouseactive) return;

  // Pointer Lock API gives us movementX/Y directly
  const dx = event.movementX || 0;
  const dy = event.movementY || 0;
  // CSIE_MOUSEDELTA: raw counts, before sensitivity; true keeps the move
  // from turning the view. A move of nothing isn't sent (QSS sends it).
  if (
    (dx !== 0 || dy !== 0) && _keyDest() === key_game &&
    inWebPort.csqcMouse(CSIE_MOUSEDELTA, dx, dy)
  ) {
    return;
  }
  mxAccum += dx;
  myAccum += dy;
}

function mouseButtonToKey(button: number): number {
  switch (button) {
    case 0:
      return K_MOUSE1;
    case 2:
      return K_MOUSE2;
    case 1:
      return K_MOUSE3;
    // QuakeSpasm in_sdl.c: SDL_BUTTON_X1 (back) is K_MOUSE4 and
    // SDL_BUTTON_X2 (forward) K_MOUSE5
    case 3:
      return K_MOUSE4;
    case 4:
      return K_MOUSE5;
    default:
      return 0;
  }
}

// Element whose box the 2D menu is drawn into: the game canvas, which the 2D
// pass draws over (draw2d_pass.ts)
function inGetMenuSurface(): HTMLElement {
  const canvas = vidState.renderer?.domElement;
  if (canvas != null && "getBoundingClientRect" in canvas) {
    return canvas as HTMLElement;
  }
  // only reached once inInit has set targetElement
  return targetElement!;
}

// Pass the cursor position on the menu surface to mMousemove, or to
// mMouseButton for a button press
function inMenuMousemove(event: MouseEvent, button: boolean): void {
  const rect = inGetMenuSurface().getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  if (button) {
    mMouseButton(x, y, rect.width, rect.height);
  } else {
    mMousemove(x, y, rect.width, rect.height);
  }
}

function handleMouseDown(event: MouseEvent): void {
  if (!inInitialized) return;

  // Unlock audio on first user gesture
  sUnlockAudio();
  gamepadLastActive = false;

  const qkey = mouseButtonToKey(event.button);
  if (qkey === 0) return;

  // A program that holds the cursor hears where the click is before the key,
  // as it does for a finger; the pointer may not have moved since the last
  // CSIE_MOUSEABS (a menu that opened under a still mouse). Not in a demo, where
  // a click opens the menu. Back and forward are keys the program can read too,
  // so they get the place as well. Release sends none: the pointer may be off
  // the canvas then, and every move on it already sent its place.
  const cls0 = inWebPort.cls;
  if (cls0 === null || !cls0.demoplayback) csqcSendCursor(event);

  // The back and forward buttons would navigate away from the game. They
  // are only keys: no menu click, pointer lock or touch handling.
  if (qkey === K_MOUSE4 || qkey === K_MOUSE5) {
    event.preventDefault();
    mouseButtonState |= 1 << event.button;
    keyEvent(qkey, true);
    return;
  }

  // Ironwail: mouse buttons in menus are keys (MOUSE1 selects, MOUSE2
  // goes back, and both can be bound in Customize Controls). Ironwail's
  // in_sdl.c also calls M_Mousemove on button events, so the click acts on
  // the row under the cursor. Touch mode and scrModalMessage keep the tap
  // path below. mKeydown ignores mouse keys when ui_mouse is 0.
  if (
    _keyDest() === key_menu && !touchMode && !pointerLocked &&
    !keyModalActive()
  ) {
    inMenuMousemove(event, true);
    mouseButtonState |= 1 << event.button;
    keyEvent(qkey, true);
    return;
  }

  // Handle mouse clicks in the menu
  const cls = inWebPort.cls;
  if (_keyDest() === key_menu && event.button === 0) {
    // Get click position relative to the menu surface
    const rect = inGetMenuSurface().getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    mTouchInput(x, y, rect.width, rect.height);
    return;
  }

  // During demo playback, click to show menu
  if (
    _keyDest() === key_game && cls !== null && cls.demoplayback &&
    event.button === 0
  ) {
    mTouchInput(0, 0, 1, 1); // Coordinates don't matter, just triggers menu toggle
    return;
  }

  // In touch mode this is the compatibility mousedown that follows a tap:
  // request fullscreen + landscape and enable touch controls.
  // Only when actually playing, not during demo playback
  if (touchMode) {
    // Request fullscreen only when actually playing a map (not menu, demo, or idle state)
    if (
      _keyDest() === key_game && cls !== null && cls.state === ca_connected &&
      !cls.demoplayback
    ) {
      requestFullscreen();
    }

    if (
      _keyDest() === key_game && (cls === null || !cls.demoplayback) &&
      !touchIsEnabled()
    ) {
      touchEnable();
      mouseactive = true;
    }
  } else {
    // Request pointer lock only when in-game (not menu/console or demos)
    if (_keyDest() === key_game && (cls === null || !cls.demoplayback)) {
      requestPointerLock();
    }
  }

  mouseButtonState |= 1 << event.button;
  keyEvent(qkey, true);
}

// Bound on window so a button released outside the canvas is still seen
function handleMouseUp(event: MouseEvent): void {
  if (!inInitialized) return;
  gamepadLastActive = false;

  const qkey = mouseButtonToKey(event.button);
  if (qkey === 0) return;

  // Back and forward: see handleMouseDown
  if (qkey === K_MOUSE4 || qkey === K_MOUSE5) event.preventDefault();

  const bit = 1 << event.button;
  if ((mouseButtonState & bit) === 0) return; // went down in a menu, or before a clear

  mouseButtonState &= ~bit;
  keyEvent(qkey, false);
}

function handleWheel(event: WheelEvent): void {
  if (!inInitialized) return;
  gamepadLastActive = false;

  // Stop page scrolling and Ctrl+wheel page zoom
  event.preventDefault();

  if (event.deltaY < 0) {
    keyEvent(K_MWHEELUP, true);
    keyEvent(K_MWHEELUP, false);
  } else if (event.deltaY > 0) {
    keyEvent(K_MWHEELDOWN, true);
    keyEvent(K_MWHEELDOWN, false);
  }
}

function handlePointerLockChange(): void {
  const wasLocked = pointerLocked;
  pointerLocked = document.pointerLockElement === targetElement;

  if (pointerLocked) {
    pointerLockWorked = true;
    mouseactive = true;
  } else {
    mouseactive = touchMode && touchIsEnabled();

    // Unless we dropped the lock ourselves to switch to touch controls
    // (inSetTouchMode has already cleared the keys)
    if (wasLocked && !suppressLockEscape) {
      // Focus moved away from the game (Escape, alt-tab, a browser
      // dialog): nothing may stay held, as on Win32 focus loss
      inClearAllStates();

      // Show the menu when pointer lock is lost while in-game. Not for a
      // program that holds the cursor: it has a menu of its own up, and it
      // is the program that let go of the lock (setcursormode), so this
      // Escape would close that menu or open the engine's over it.
      if (_keyDest() === key_game && !inWebPort.csqcCursor()) {
        keyEvent(K_ESCAPE, true);
        keyEvent(K_ESCAPE, false);
      }
    }

    suppressLockEscape = false;
  }

  updateKeyboardLock();
}

// See pointerLockUnavailable. The error follows the request within the
// click's user activation, so fullscreen can still be requested here.
// Raw requests (in_rawmouse) are counted from their promise instead.
function handlePointerLockError(): void {
  if (rawLockErrorsToSkip > 0) {
    rawLockErrorsToSkip--;
    return;
  }

  if (rawMouseRequest !== null) {
    rawMouseRequest.errorSeen = true;
    return;
  }

  pointerLockRefused();
}

function pointerLockRefused(): void {
  if (pointerLockWorked || touchMode) return;

  pointerLockRefusals++;
  if (pointerLockRefusals < 2) return;

  pointerLockUnavailable = true;
  requestFullscreen();
}

function handleContextMenu(event: Event): void {
  event.preventDefault();
}

function handleBlur(): void {
  if (!inInitialized) return;

  inClearAllStates();
}

// gl_vidnt.c AppActivate: enable/disable sound on focus gain/loss. The port
// uses page visibility rather than window focus, so sound keeps playing while
// another window is in front but stops when the tab is hidden. C starts
// sound_active false and unblocks on the first activation, which drives the
// wave-out snd_blocked to -1; the port starts it true instead.
let soundActive = true;

function inSoundActivate(active: boolean): void {
  if (active === false && soundActive === true) {
    sBlockSound();
    soundActive = false;
  } else if (active === true && soundActive === false) {
    sUnblockSound();
    soundActive = true;
  }
}

// Set by apps/headless/agent/clock.ts while an agent drives the game
let inAgentDriven = false;
export function inSetAgentDriven(driven: boolean): void {
  inAgentDriven = driven;
}

// Web-only deviation: save a single-player game into the reserved autosave
// slot when the page is hidden or going away, so the next page load can offer
// to continue (iOS discards background tabs). hostAutoSave applies the same
// refusals as `save` without printing, and writes synchronously. Not while an
// agent drives the game.
function handlePageHide(): void {
  if (inAgentDriven === false) hostAutoSave();
}

// The game was paused by handleVisibilityChange for a program's cursor screen
let hidePaused = false;
// the player has given an input since, and inCommands ends the pause
let resumeDue = false;

/**
 * The player's first input after the page was hidden over a program's cursor
 * screen ends the pause that hiding began, and no other. It is ended at the
 * next frame (inCommands), once the program has heard that input: a program
 * that answers it with `setpause(1)` wants the pause, and `setpause 0` does
 * nothing if the program (or the player) has unpaused already.
 */
function inResumeFromHide(): void {
  if (hidePaused) resumeDue = true;
}

function inEndHidePause(): void {
  resumeDue = false;
  hidePaused = false;
  // the program's own wish for a pause is the program's to end
  if (inWebPort.csqcPauseWish() !== 1) cbufAddText("setpause 0\n");
}

function handleVisibilityChange(): void {
  if (!inInitialized) return;

  if (document.visibilityState === "hidden") {
    handlePageHide();

    inClearAllStates();

    // Web-only deviation: a single-player game goes to the menu when the
    // page is hidden (tab switch, app switch, screen lock). In NQ the menu
    // halts svPhysics in single player (hostFrame: svs.maxclients > 1 ||
    // keyDest == key_game), so the game is paused when the player
    // returns. The same Escape that handlePointerLockChange sends on
    // desktop; whichever runs first leaves keyDest at key_menu, so the
    // other does nothing. Never in multiplayer or demos, or while an
    // agent drives the game (agents often run in a background tab).
    //
    // A program that holds the cursor has a menu of its own up, with keyDest
    // still key_game, and the engine's must not open over it (nor may an
    // Escape close the program's). Its game is paused with `setpause`
    // instead, which sets the state, so it can't unpause a game the program
    // had paused. Only a pause taken here is let go of, at the player's
    // first input after they return (inResumeFromHide): a program's own pause
    // stays the program's to end.
    const server = inWebPort.server;
    const cls = inWebPort.cls;
    if (
      _keyDest() === key_game && server !== null &&
      server.active === true && server.maxClients === 1 &&
      inAgentDriven === false &&
      cls !== null && cls.state === ca_connected && !cls.demoplayback
    ) {
      if (inWebPort.csqcCursor()) {
        // not when the program has asked for the pause itself: its request
        // may be only queued (a hidden page runs no frames), so cl.paused is
        // 0 still, and ending the page's would end the program's
        const cl = inWebPort.cl;
        if (cl !== null && cl.paused === 0 && inWebPort.csqcPauseWish() !== 1) {
          cbufAddText("setpause 1\n");
          hidePaused = true;
        }
      } else {
        keyEvent(K_ESCAPE, true);
        keyEvent(K_ESCAPE, false);
      }
    }
  }

  // Visible again with the page alive: the game in memory is the live one
  if (document.visibilityState !== "hidden") hostAutosaveVisible();

  inSoundActivate(document.visibilityState !== "hidden");
}

function inInitTouch(): void {
  // Always append touch UI to document.body for consistent positioning
  touchInit(document.body);
  touchSetMenuCallback(mTouchInput, inGetMenuSurface);
}

/** Switch between touch controls and mouse/pointer-lock controls. */
function inSetTouchMode(on: boolean): void {
  if (on === touchMode) return;

  touchMode = on;

  if (on) {
    // Leaving pointer lock to use the touchscreen is not a pause. Clear
    // what the mouse held now: the lock change arrives later, when a
    // finger may already be on the touch controls.
    if (pointerLocked && typeof document.exitPointerLock === "function") {
      inClearAllStates();
      suppressLockEscape = true;
      document.exitPointerLock();
    }

    inInitTouch();

    // inUpdateTouch shows the right overlay on the next frame
  } else {
    if (touchIsEnabled()) touchDisable();
    touchHideMenu();
    touchHideSysBar();
    mouseactive = pointerLocked;
  }
}

// Decide touch vs mouse per input event (IN-2)
function handlePointerDown(event: PointerEvent): void {
  if (!inInitialized) return;
  inResumeFromHide();

  if (event.pointerType === "touch" || event.pointerType === "pen") {
    gamepadHidTouch = false;
    gamepadLastActive = false;
    inSetTouchMode(true);
  } else if (event.pointerType === "mouse") {
    inSetTouchMode(false);
  }
}

function handlePointerMove(event: PointerEvent): void {
  if (!inInitialized || !touchMode) return;

  if (event.pointerType === "mouse" && (event.movementX || event.movementY)) {
    inSetTouchMode(false);
  }
}

function handleTouchStart(event: TouchEvent): void {
  if (!inInitialized) return;

  // Unlock audio on first user gesture
  sUnlockAudio();

  // During demo playback, tap to show menu
  const cls = inWebPort.cls;
  if (_keyDest() === key_game && cls !== null && cls.demoplayback) {
    event.preventDefault();
    mTouchInput(0, 0, 1, 1); // Coordinates don't matter, just triggers menu toggle
  }
}

// touchend is a user activation (touchstart is not in Chrome), so request
// fullscreen here. Only when actually playing a map.
function handleTouchEnd(): void {
  if (!inInitialized) return;

  const cls = inWebPort.cls;
  if (
    touchMode && _keyDest() === key_game && cls !== null &&
    cls.state === ca_connected &&
    !cls.demoplayback
  ) {
    requestFullscreen();
  }
}

// PUBLIC API (matching in_win.c interface)

/** @see WinQuake/in_win.c IN_Init */
export function inInit(element?: HTMLElement | null): void {
  noMouse = inWebPort.checkParm("-nomouse") !== 0;
  noJoy = inWebPort.checkParm("-nojoy") !== 0;
  targetElement = element ?? document.body;
  eventWindow = typeof window !== "undefined" ? window : targetElement;

  // Build key mapping (deferred from module scope to avoid circular dep in Deno)
  codeToQuakeKey = {
    Tab: K_TAB,
    Enter: K_ENTER,
    Escape: K_ESCAPE,
    Space: K_SPACE,
    Backspace: K_BACKSPACE,
    ArrowUp: K_UPARROW,
    ArrowDown: K_DOWNARROW,
    ArrowLeft: K_LEFTARROW,
    ArrowRight: K_RIGHTARROW,
    AltLeft: K_ALT,
    AltRight: K_ALT,
    ControlLeft: K_CTRL,
    ControlRight: K_CTRL,
    ShiftLeft: K_SHIFT,
    ShiftRight: K_SHIFT,
    F1: K_F1,
    F2: K_F2,
    F3: K_F3,
    F4: K_F4,
    F5: K_F5,
    F6: K_F6,
    F7: K_F7,
    F8: K_F8,
    F9: K_F9,
    F10: K_F10,
    F11: K_F11,
    F12: K_F12,
    Insert: K_INS,
    Delete: K_DEL,
    PageDown: K_PGDN,
    PageUp: K_PGUP,
    Home: K_HOME,
    End: K_END,
    Pause: K_PAUSE,
    // Ironwail's lock keys. macOS browsers send CapsLock down when the lock
    // turns on and up when it turns off.
    CapsLock: K_CAPSLOCK,
    NumLock: K_NUMLOCK,
    ScrollLock: K_SCROLLLOCK,
    // Ironwail's PRINTSCREEN. Browsers often send no keydown for it (Windows
    // sends only the keyup), so a bind may never fire.
    PrintScreen: K_PRINTSCREEN,
    // The keypad's own keys, by place as QuakeSpasm and Ironwail's
    // IN_SDL2_ScancodeToQuakeKey map SDL's keypad scancodes. NumLock changes
    // nothing, as there. inKeypadKey picks what each press sends.
    Numpad7: K_KP_HOME,
    Numpad8: K_KP_UPARROW,
    Numpad9: K_KP_PGUP,
    NumpadSubtract: K_KP_MINUS,
    Numpad4: K_KP_LEFTARROW,
    Numpad5: K_KP_5,
    Numpad6: K_KP_RIGHTARROW,
    NumpadAdd: K_KP_PLUS,
    Numpad1: K_KP_END,
    Numpad2: K_KP_DOWNARROW,
    Numpad3: K_KP_PGDN,
    Numpad0: K_KP_INS,
    NumpadDecimal: K_KP_DEL,
    NumpadEnter: K_KP_ENTER,
    NumpadDivide: K_KP_SLASH,
    NumpadMultiply: K_KP_STAR,
  };

  // Register cvars
  cvarRegisterVariable(m_filter);
  cvarRegisterVariable(gp_look_yaw);
  cvarRegisterVariable(gp_look_pitch);
  cvarRegisterVariable(joy_deadzone_look);
  cvarRegisterVariable(joy_deadzone_move);
  cvarRegisterVariable(joy_outer_threshold_look);
  cvarRegisterVariable(joy_outer_threshold_move);
  cvarRegisterVariable(joy_exponent);
  cvarRegisterVariable(joy_exponent_move);
  cvarRegisterVariable(joy_rumble);
  cvarRegisterVariable(joy_sensitivity_yaw);
  cvarRegisterVariable(joy_sensitivity_pitch);
  cvarRegisterVariable(joy_invert);
  cvarRegisterVariable(joy_swapmovelook);
  cvarRegisterVariable(joy_deadzone_trigger);
  cvarRegisterVariable(joy_enable);
  cvarRegisterVariable(xr_snapturn);
  cvarRegisterVariable(xr_turnspeed);
  touchRegisterCvars();
  cvarRegisterVariable(in_rawmouse);

  // Register commands
  cmdAddCommand("vid_fullscreen", vidFullscreenF);
  cmdAddCommand("vid_windowed", vidWindowedF);
  cmdAddCommand("force_centerview", inForceCenterView);
  cmdAddCommand("+altmodifier", inJoyAltModifierDown);
  cmdAddCommand("-altmodifier", inJoyAltModifierUp);
  teInit(); // touch_editlayout, touch_layout (web-only)

  // Set up event listeners
  document.addEventListener("keydown", handleKeyDown);
  document.addEventListener("keyup", handleKeyUp);

  targetElement.addEventListener("mousemove", handleMouseMove);
  targetElement.addEventListener("mousedown", handleMouseDown);
  eventWindow.addEventListener("mouseup", handleMouseUp);
  targetElement.addEventListener("wheel", handleWheel, { passive: false });
  targetElement.addEventListener("contextmenu", handleContextMenu);

  pointerLockWorked = false;
  pointerLockRefusals = 0;
  pointerLockUnavailable = false;
  rawMouseUnsupported = false;
  rawMouseRequest = null;
  rawLockErrorsToSkip = 0;
  document.addEventListener("pointerlockchange", handlePointerLockChange);
  document.addEventListener("pointerlockerror", handlePointerLockError);
  document.addEventListener("fullscreenchange", updateKeyboardLock);
  document.addEventListener("webkitfullscreenchange", updateKeyboardLock);

  // Pointer type decides touch vs mouse controls; capture so overlays can't hide it
  document.addEventListener("pointerdown", handlePointerDown, true);
  document.addEventListener("pointermove", handlePointerMove, true);

  // Add global touch handler for showing menu during demos
  targetElement.addEventListener("touchstart", handleTouchStart, {
    passive: false,
  });
  targetElement.addEventListener("touchend", handleTouchEnd);

  // Focus loss: release everything (vid_win.c AppActivate -> ClearAllStates)
  eventWindow.addEventListener("blur", handleBlur);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  eventWindow.addEventListener("pagehide", handlePageHide); // web-only autosave

  // Browser Back opens the menu once the user has interacted (web-only)
  backGuardArmed = false;
  lastEscapeTime = -Infinity;
  eventWindow.addEventListener("popstate", handlePopState);
  document.addEventListener("keydown", inArmBackGuard, true);
  document.addEventListener("mousedown", inArmBackGuard, true);
  document.addEventListener("touchend", inArmBackGuard, true);
  // Web-only: Chrome counts a touch as a user gesture only when the finger
  // lifts, so the unlocks on touchstart and pointerdown can't start audio on
  // the first tap.
  document.addEventListener("touchend", sUnlockAudio, true);

  // Initialize touch controls. Start in touch mode only on touch-first
  // devices; touchscreen laptops start with the mouse and switch on touch.
  const ua = typeof navigator !== "undefined" ?
    (navigator.userAgent ?? "") :
    "";
  isQuest = /OculusBrowser|Quest/i.test(ua);
  const touchCapable = touchIsTouchCapable();
  touchMode = touchIsMobile();

  if (touchCapable || touchMode) {
    inInitTouch();
    if (touchMode) {
      conPrintf("Mobile device detected - touch controls available\n");
    }
  }

  xrSetSessionEndCallback(inXRReleaseAll);

  inInitialized = true;

  // a page opened in a background tab starts blocked
  if (document.visibilityState === "hidden") {
    inSoundActivate(false);
  }

  conPrintf("Browser input initialized\n");
}

/** @see WinQuake/in_win.c IN_Shutdown */
export function inShutdown(): void {
  if (!inInitialized) return;

  document.removeEventListener("keydown", handleKeyDown);
  document.removeEventListener("keyup", handleKeyUp);

  if (targetElement !== null) {
    targetElement.removeEventListener("mousemove", handleMouseMove);
    targetElement.removeEventListener("mousedown", handleMouseDown);
    targetElement.removeEventListener("wheel", handleWheel);
    targetElement.removeEventListener("contextmenu", handleContextMenu);
    targetElement.removeEventListener("touchstart", handleTouchStart);
    targetElement.removeEventListener("touchend", handleTouchEnd);
  }

  if (eventWindow !== null) {
    eventWindow.removeEventListener("mouseup", handleMouseUp);
    eventWindow.removeEventListener("blur", handleBlur);
    eventWindow.removeEventListener("popstate", handlePopState);
  }

  document.removeEventListener("keydown", inArmBackGuard, true);
  document.removeEventListener("mousedown", inArmBackGuard, true);
  document.removeEventListener("touchend", inArmBackGuard, true);
  document.removeEventListener("touchend", sUnlockAudio, true);

  document.removeEventListener("pointerlockchange", handlePointerLockChange);
  document.removeEventListener("pointerlockerror", handlePointerLockError);
  document.removeEventListener("fullscreenchange", updateKeyboardLock);
  document.removeEventListener("webkitfullscreenchange", updateKeyboardLock);
  document.removeEventListener("pointerdown", handlePointerDown, true);
  document.removeEventListener("pointermove", handlePointerMove, true);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  eventWindow!.removeEventListener("pagehide", handlePageHide); // set by inInit

  if (pointerLocked && typeof document.exitPointerLock === "function") {
    document.exitPointerLock();
  }

  xrSetSessionEndCallback(null);

  mouseactive = false;
  inInitialized = false;
  rawMouseRequest = null;
  rawLockErrorsToSkip = 0;
  updateKeyboardLock();
}

/**
 * in_win.c reads joystick buttons here. The browser port polls XR controller
 * or gamepad buttons, which must work in menus and on the title console too
 * (inMove only runs once signed on).
 * @see WinQuake/in_win.c IN_Commands
 */
export function inCommands(): void {
  if (!inInitialized) return;

  if (resumeDue) inEndHidePause();

  // Ironwail IN_DeactivateForMenu: free the cursor while a menu is up, so
  // it can point at menu items. The menu requests the lock again when it
  // returns to the game. The browser drops the lock itself on Escape,
  // except under keyboard lock in fullscreen and when a bound key toggles
  // the menu.
  if (
    _keyDest() === key_menu && pointerLocked &&
    !isXRActive() && typeof document.exitPointerLock === "function"
  ) {
    document.exitPointerLock();
  }

  // the same for a program that wants the cursor (setcursormode)
  if (
    _keyDest() === key_game && pointerLocked && inWebPort.csqcCursor() &&
    !isXRActive() && typeof document.exitPointerLock === "function"
  ) {
    document.exitPointerLock();
  }

  if (isXRActive()) {
    xrPollInput();
    xrUpdateHUD();
    inXRButtons();
  } else {
    gpPollButtons();
  }

  gpUpdateRumble();
}

// inXRKeyEdge
//
// Press quakeKey when the button goes down; release the key that was pressed
// when it goes up.
function inXRKeyHeldByOther(slot: string, quakeKey: number): boolean {
  for (const other in _xrKeys) {
    if (other !== slot && _xrKeys[other] === quakeKey) return true;
  }

  return false;
}

function inXRKeyEdge(slot: string, isDown: boolean, quakeKey: number): void {
  const held = _xrKeys[slot];

  if (isDown && held === 0) {
    _xrKeys[slot] = quakeKey !== 0 ? quakeKey : -1;
    if (quakeKey !== 0 && !inXRKeyHeldByOther(slot, quakeKey)) {
      keyEvent(quakeKey, true);
    }
  } else if (!isDown && held !== 0) {
    _xrKeys[slot] = 0;
    if (held > 0 && !inXRKeyHeldByOther(slot, held)) keyEvent(held, false);
  }
}

// Stick direction as a button, with hysteresis
function inXRStickDown(slot: string, value: number): boolean {
  return _xrKeys[slot] !== 0 ? value > 0.3 : value > 0.6;
}

/**
 * Game:    right trigger attack, left trigger / A jump, B next weapon,
 *          X previous weapon, either grip +use, Y menu.
 * Menu:    either stick navigates, trigger / A select, B / Y back.
 * Demo:    trigger, A, B or Y opens the menu.
 * Console: B / Y opens the menu.
 * Exported for tests; inCommands calls it while XR is active.
 */
export function inXRButtons(): void {
  const cls = inWebPort.cls;
  const inGame = _keyDest() === key_game && (cls === null || !cls.demoplayback);
  const inMenu = _keyDest() === key_menu;
  const inDemo = _keyDest() === key_game && cls !== null && cls.demoplayback;

  const leftDown = xrInput.leftTrigger > 0.5;
  const rightDown = xrInput.rightTrigger > 0.5;

  let selectKey = 0;
  if (inMenu) selectKey = K_ENTER;
  else if (inDemo) selectKey = K_ESCAPE;

  inXRKeyEdge("rightTrigger", rightDown, inGame ? K_MOUSE1 : selectKey);
  inXRKeyEdge("leftTrigger", leftDown, inGame ? K_SPACE : selectKey);
  inXRKeyEdge("a", xrInput.buttonA, inGame ? K_SPACE : selectKey);
  inXRKeyEdge("b", xrInput.buttonB, inGame ? 0 : K_ESCAPE);
  inXRKeyEdge("y", xrInput.buttonY, K_ESCAPE);

  // Weapon switch: impulse 10 / 12 (cycle next / previous)
  if (inGame && xrInput.buttonB && !_xrWeaponNext) cbufAddText("impulse 10\n");
  _xrWeaponNext = xrInput.buttonB;
  if (inGame && xrInput.buttonX && !_xrWeaponPrev) cbufAddText("impulse 12\n");
  _xrWeaponPrev = xrInput.buttonX;

  // +use on either grip
  const useDown = inGame && (xrInput.leftSqueeze || xrInput.rightSqueeze);
  if (useDown !== _xrUseHeld) {
    cbufAddText(useDown ? "+use\n" : "-use\n");
    _xrUseHeld = useDown;
  }

  // Menu navigation with either stick (stick Y is negative when pushed forward)
  const sx = Math.abs(xrInput.moveX) > Math.abs(xrInput.lookX) ?
    xrInput.moveX :
    xrInput.lookX;
  const sy = Math.abs(xrInput.moveY) > Math.abs(xrInput.lookY) ?
    xrInput.moveY :
    xrInput.lookY;
  inXRKeyEdge("up", inMenu && inXRStickDown("up", -sy), K_UPARROW);
  inXRKeyEdge("down", inMenu && inXRStickDown("down", sy), K_DOWNARROW);
  inXRKeyEdge("left", inMenu && inXRStickDown("left", -sx), K_LEFTARROW);
  inXRKeyEdge("right", inMenu && inXRStickDown("right", sx), K_RIGHTARROW);
}

/**
 * Release everything the XR controllers hold. Called when the XR session ends
 * (webxr.ts) and on focus loss.
 */
function inXRReleaseAll(sendKeyUps: boolean = true): void {
  for (const slot in _xrKeys) {
    const held = _xrKeys[slot];
    if (held !== 0) {
      _xrKeys[slot] = 0;
      if (sendKeyUps && held > 0 && !inXRKeyHeldByOther(slot, held)) {
        keyEvent(held, false);
      }
    }
  }

  if (_xrUseHeld) {
    cbufAddText("-use\n");
    _xrUseHeld = false;
  }

  _xrWeaponNext = false;
  _xrWeaponPrev = false;
  _xrSnapArmed = true;
}

/** @see WinQuake/in_win.c Force_CenterView_f */
function inForceCenterView(): void {
  const cl = inWebPort.cl;
  if (cl !== null) cl.viewangles[PITCH] = 0;
}

/**
 * Called every frame to get mouse movement.
 * Returns accumulated movement since last call.
 * @see WinQuake/in_win.c IN_MouseMove
 */
export function inMouseMove(): { mx: number; my: number } {
  if (!mouseactive || noMouse) {
    _mouseMove.mx = 0;
    _mouseMove.my = 0;
    return _mouseMove;
  }

  const currentMx = mxAccum;
  const currentMy = myAccum;

  mxAccum = 0;
  myAccum = 0;

  // Reset the totals first, so movement made while held doesn't pile up
  // (QuakeSpasm IN_MouseMove)
  if (inLookHeld()) {
    oldMouseX = 0;
    oldMouseY = 0;
    _mouseMove.mx = 0;
    _mouseMove.my = 0;
    return _mouseMove;
  }

  if (m_filter.value !== 0) {
    // average with last frame for smoothing
    mouseX = (currentMx + oldMouseX) * 0.5;
    mouseY = (currentMy + oldMouseY) * 0.5;
  } else {
    mouseX = currentMx;
    mouseY = currentMy;
  }

  oldMouseX = currentMx;
  oldMouseY = currentMy;

  // Ironwail in_sdl.c IN_MouseMove: slower while zoomed
  const sens = sensitivity.value * scrFovScale();
  mouseX *= sens;
  mouseY *= sens;

  _mouseMove.mx = mouseX;
  _mouseMove.my = mouseY;
  return _mouseMove;
}

const _noTouchMove = { forward: 0, right: 0 };

/**
 * Process all input movement for the current frame.
 * In the original, this called IN_MouseMove and IN_JoyMove.
 * @see WinQuake/in_win.c IN_Move
 */
export function inMove(cmd: MoveCmd | null | undefined): void {
  const mouseMove = inMouseMove();
  const mx = mouseMove.mx;
  const my = mouseMove.my;

  if (cmd == null) return;

  // Add touch input - touch look (drag and gyro, in degrees) directly
  // controls view angles (bypasses mlook checks). Its speed is
  // touch_sensitivity / touch_gyro_sensitivity; a negative m_pitch
  // ("Invert Mouse") inverts it too.
  const cl = inWebPort.cl;
  const cls = inWebPort.cls;
  if (touchIsEnabled()) {
    // Drained even while held, so what was turned meanwhile doesn't pile up
    const touchLook = touchGetLookDelta();
    const held = inLookHeld();

    if (
      !held && (touchLook.yaw !== 0 || touchLook.pitch !== 0) && cl !== null
    ) {
      // Slower while zoomed, as Ironwail scales mouse and gyro look
      // (IN_FovScale); sticks aren't scaled there either
      const fovscale = scrFovScale() * inWebPort.csqcSensitivity();
      cl.viewangles[YAW] += touchLook.yaw * fovscale;

      cl.viewangles[PITCH] +=
        (m_pitch.value < 0 ? -touchLook.pitch : touchLook.pitch) * fovscale;
      if (touchLook.pitch !== 0) vStopPitchDrift();
      clClampPitch();
    }

    // Add touch joystick movement. The stick magnitude (0..1) ramps
    // continuously up to run speed (cl_movespeedkey) at full deflection,
    // capped at the server's maxspeed: the server clamps past it anyway,
    // so capping keeps the whole throw useful with Always Run (web-only;
    // the C has no touch stick).
    const touchMove = held ? _noTouchMove : touchGetMoveInput();
    const key = cl_movespeedkey.value;
    const serverMax = inWebPort.movevars.maxspeed;
    const maxspeed = serverMax > 0 ? serverMax : Infinity;
    const forwardspeed = touchMove.forward >= 0 ?
      cl_forwardspeed.value :
      cl_backspeed.value;

    cmd.forwardmove += Math.min(forwardspeed * key, maxspeed) *
      touchMove.forward;
    cmd.sidemove += Math.min(cl_sidespeed.value * key, maxspeed) *
      touchMove.right;
  }

  // add mouse X/Y movement to cmd (from in_win.c IN_MouseMove)
  // Ironwail in_sdl.c: freelook looks without +mlook
  const mlook = (inMlook.state & 1) !== 0 || freelook.value !== 0;

  if ((inStrafe.state & 1) || (lookstrafe.value !== 0 && mlook)) {
    cmd.sidemove += m_side.value * mx;
  } else if (cl !== null) {
    cl.viewangles[YAW] -= m_yaw.value * mx * inWebPort.csqcSensitivity();
  }

  // Ironwail: only motion stops the drift (id: every frame with +mlook)
  if (mlook && (mx !== 0 || my !== 0)) {
    vStopPitchDrift();
  }

  if (mlook && (inStrafe.state & 1) === 0) {
    if (cl !== null) {
      cl.viewangles[PITCH] += m_pitch.value * my * inWebPort.csqcSensitivity();
    }
    clClampPitch();
  } else if ((inStrafe.state & 1) !== 0 && inWebPort.noclipAngleHack()) {
    // WinQuake in_win.c IN_MouseMove: +strafe in noclip climbs and dives
    cmd.upmove -= m_forward.value * my;
  } else {
    cmd.forwardmove -= m_forward.value * my;
  }

  // XR controller movement (polled in inCommands this frame; buttons are
  // handled there). Only while actually playing.
  if (isXRActive()) {
    if (!inLookHeld() && (cls === null || !cls.demoplayback)) {
      inXRMove(cmd);
    }
  } else {
    // Standard Gamepad API input (non-XR)
    gpPollSticks(cmd);
  }
}

function inXRMove(cmd: MoveCmd): void {
  const cl = inWebPort.cl;
  // Left thumbstick → movement, at the same speed as the gamepad's
  // Apply deadzone to avoid drift
  const deadzone = 0.15;
  const stickX = Math.abs(xrInput.moveX) > deadzone ? xrInput.moveX : 0;
  const stickY = Math.abs(xrInput.moveY) > deadzone ? xrInput.moveY : 0;

  // Stick Y is negative when pushed forward
  const speed = inStickSpeed();
  cmd.forwardmove -= speed * stickY;
  cmd.sidemove += speed * stickX;

  // Right thumbstick → horizontal look (yaw), smooth or snap
  const lookX = xrInput.lookX;

  if (xr_snapturn.value > 0) {
    if (Math.abs(lookX) > 0.7) {
      if (_xrSnapArmed && cl !== null) {
        cl.viewangles[YAW] -= Math.sign(lookX) * xr_snapturn.value;
        _xrSnapArmed = false;
      }
    } else if (Math.abs(lookX) < 0.3) {
      _xrSnapArmed = true;
    }
  } else if (Math.abs(lookX) > deadzone && cl !== null) {
    cl.viewangles[YAW] -= lookX * xr_turnspeed.value * _hostFrametime();
  }
}

/**
 * Request pointer lock from a user gesture context (e.g. menu selection).
 * Only applies with mouse controls; touch mode uses fullscreen instead.
 */
export function inRequestPointerLock(): void {
  if (!touchMode) {
    requestPointerLock();
  }
}

/** Returns true while touch controls are in use */
export function inIsMobile(): boolean {
  return touchMode;
}

/**
 * Update touch control state based on keyDest, and apply the aim assist
 * level (in every input mode). Should be called each frame.
 */
export function inUpdateTouch(): void {
  touchAimAssistFrame();

  if (!touchMode) {
    touchArea.active = false;
    return;
  }

  touchFrame();

  // A new game starts with the touch overlay, even if a pad hid it last time
  const cls = inWebPort.cls;
  if (cls === null || cls.state !== ca_connected) gamepadHidTouch = false;
  touchArea.active = !gamepadHidTouch;
  touchArea.leftHanded = touch_lefthanded.value !== 0;
  touchArea.editingLayout = teIsOpen();

  if (_keyDest() === key_menu || keyModalActive()) {
    // In menu, or a yes/no prompt over the game (sv_autoload 1), which is
    // answered by tapping it - hide game controls, show menu controls
    if (touchIsEnabled()) {
      touchDisable();
      mouseactive = false;
    }

    touchShowMenu();
  } else if (
    _keyDest() === key_game && cls !== null && cls.state === ca_connected &&
    !cls.demoplayback
  ) {
    // In game (not demo, actually connected) - show game controls, hide menu controls
    // unless a gamepad took over (gamepadHidTouch)
    if (gamepadHidTouch) {
      if (touchIsEnabled()) {
        touchDisable();
        mouseactive = false;
      }
    } else if (!touchIsEnabled()) {
      touchEnable();
      mouseactive = true;
    }

    touchHideMenu();
  } else if (_keyDest() === key_game && cls !== null && cls.demoplayback) {
    // Demo playback - hide game controls, show menu overlay
    // Tapping calls mTouchInput, which toggles the menu directly
    if (touchIsEnabled()) {
      touchDisable();
      mouseactive = false;
    }

    touchShowMenu();
  } else {
    // Console or chat - hide the game controls, keep Back and the
    // on-screen keyboard button (there is no other way out or to type)
    if (touchIsEnabled()) {
      touchDisable();
      mouseactive = false;
    }

    touchHideMenu();
    touchShowSysBar();
  }
}

export const inWebDriver: Pick<InputDriver, "move" | "setAgentDriven"> = {
  move: inMove,
  setAgentDriven: inSetAgentDriven,
};
