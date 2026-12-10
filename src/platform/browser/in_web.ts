/// <reference lib="dom" />
// Origin: WinQuake/in_win.c; WinQuake/input.h; QuakeSpasm Quake/in_sdl.c; Ironwail Quake/in_sdl.c
// browser input system
// Adapted for web: uses Pointer Lock API for mouse, DOM keyboard events

import { URL_SAFE } from "../trust.ts";
import {
  input_port,
  INPUT_RegisterDriver,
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
  K_DPAD_DOWN_ALT,
  K_DPAD_LEFT,
  K_DPAD_LEFT_ALT,
  K_DPAD_RIGHT,
  K_DPAD_RIGHT_ALT,
  K_DPAD_UP,
  K_DPAD_UP_ALT,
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
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTHUMB_ALT,
  K_LTRIGGER,
  K_MISC1,
  K_MISC1_ALT,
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
  key_game,
  key_menu,
} from "../ports/input_port.ts";
import { audio_port } from "../ports/audio_port.ts";
import { type CvarDesc, VID_GetOverlayCanvas } from "../vid_state.ts";
import {
  Touch_AimAssistFrame,
  Touch_Disable,
  Touch_Enable,
  Touch_Frame,
  Touch_GetLookDelta,
  Touch_GetMoveInput,
  Touch_HideMenu,
  Touch_HideSysBar,
  Touch_Init,
  Touch_IsEnabled,
  Touch_IsMobile,
  Touch_IsTouchCapable,
  Touch_RegisterCvars,
  Touch_ReleaseButtons,
  Touch_RequestFullscreen,
  Touch_SetMenuCallback,
  Touch_ShowMenu,
  Touch_ShowSysBar,
} from "./touch/touch.ts";
import { TE_Init } from "./touch/touch_editor.ts";
import {
  isXRActive,
  XR_PollInput,
  XR_SetSessionEndCallback,
  XR_UpdateHUD,
  xrInput,
} from "./webxr.ts";

const PITCH = 0;
const YAW = 1;
const ca_connected = input_port.ca_connected;
const _keyDest = () => input_port.getKeyDest();
const _hostFrametime = () => input_port.getHostFrametime();
const keyEvent = (key: number, down: boolean): void =>
  input_port.keyEvent(key, down);
const keyClearStates = () => input_port.keyClearStates();
const keyModalActive = () => input_port.keyModalActive();
const cvarRegisterVariable = (v: CvarDesc): void =>
  input_port.cvarRegisterVariable(v);
const cbufAddText = (t: string): void => input_port.cbufAddText(t);
const cmdAddCommand = (n: string, fn: () => void): void =>
  input_port.cmdAddCommand(n, fn);
const conPrintf = (...args: Parameters<typeof input_port.conPrintf>): void =>
  input_port.conPrintf(...args);
const CL_ClampPitch = () => input_port.clClampPitch();
const V_StopPitchDrift = () => input_port.vStopPitchDrift();
const SCR_FovScale = () => input_port.scrFovScale();
const Host_AutoSave = () => input_port.hostAutoSave();
const Host_AutosaveVisible = () => input_port.hostAutosaveVisible();
// The menu maps x, y on a w x h surface to its 320x200 space, so the size
// must reach it: without it the menu cursor became NaN.
const M_MouseButton = (x: number, y: number, w: number, h: number): void =>
  input_port.mMouseButton(x, y, w, h);
const M_Mousemove = (x: number, y: number, w: number, h: number): void =>
  input_port.mMousemove(x, y, w, h);
const M_TouchInput = (
  x: number,
  y: number,
  w: number,
  h: number,
  fromTouch?: boolean,
): void => input_port.mTouchInput(x, y, w, h, fromTouch);
const Draw_GetOverlayCanvas = () => VID_GetOverlayCanvas();
const S_BlockSound = () => input_port.sBlockSound();
const S_GetHiFreqLevel = () => audio_port.getHiFreqLevel();
const S_GetLoFreqLevel = () => audio_port.getLoFreqLevel();
const S_UnblockSound = () => input_port.sUnblockSound();
const S_UnlockAudio = () => input_port.sUnlockAudio();
const S_UpdateLevels = () => audio_port.updateLevels();

const cl_backspeed = {
  get value() {
    return input_port.cl_backspeed.value;
  },
};
const cl_forwardspeed = {
  get value() {
    return input_port.cl_forwardspeed.value;
  },
};
const cl_movespeedkey = {
  get value() {
    return input_port.cl_movespeedkey.value;
  },
};
const cl_pitchspeed = {
  get value() {
    return input_port.cl_pitchspeed.value;
  },
};
const cl_sidespeed = {
  get value() {
    return input_port.cl_sidespeed.value;
  },
};
const cl_yawspeed = {
  get value() {
    return input_port.cl_yawspeed.value;
  },
};
const in_mlook = {
  get state() {
    return input_port.in_mlook.state;
  },
};
const freelook = {
  get value() {
    return input_port.freelook.value;
  },
};
const in_strafe = {
  get state() {
    return input_port.in_strafe.state;
  },
};
const lookstrafe = {
  get value() {
    return input_port.lookstrafe.value;
  },
};
const m_forward = {
  get value() {
    return input_port.m_forward.value;
  },
};
const m_pitch = {
  get value() {
    return input_port.m_pitch.value;
  },
};
const m_side = {
  get value() {
    return input_port.m_side.value;
  },
};
const m_yaw = {
  get value() {
    return input_port.m_yaw.value;
  },
};
const sensitivity = {
  get value() {
    return input_port.sensitivity.value;
  },
};
const movevars = {
  get maxspeed() {
    return input_port.movevars.maxspeed;
  },
};

// BROWSER KEY MAPPING
//
// Maps DOM event.code / event.key values to Quake K_* constants.

let codeToQuakeKey: Record<string, number> = {}; // built in IN_Init to avoid circular dep in Deno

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
let mouse_x = 0;
let mouse_y = 0;
let old_mouse_x = 0;
let old_mouse_y = 0;
let mx_accum = 0;
let my_accum = 0;
const _mouseMove = { mx: 0, my: 0 }; // returned by IN_MouseMove (no per-frame allocation)

let mouseactive = false;

// Mouse buttons we have sent down, one bit per browser button number
// (MouseEvent.button: 0 K_MOUSE1, 1 K_MOUSE3, 2 K_MOUSE2, 3 K_MOUSE4,
// 4 K_MOUSE5). Replaces mouse_oldbuttonstate from in_win.c.
let mouse_buttonstate = 0;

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
// overlay hidden (IN_UpdateTouch re-enables it every frame otherwise) until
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
// even if key_dest changes, and sends nothing new until it is pressed again.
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
 * Quake key sent down (0 while up)
 */
interface GamepadEdgeState {
  index: number;
  [button: string]: number;
}

/** The usercmd fields input adds to (usercmd_t) */
interface MoveCmd {
  forwardmove: number;
  sidemove: number;
  upmove: number;
}

/** The events IN_Init listens for on eventWindow, and what each handler takes */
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

// Sony's USB vendor id (Chrome, Firefox) or the product name (Safari)
const SONY_PAD = /054c|dualsense|dualshock/i;

// The gamepad buttons GP_PollButtons reads, each with the Quake key it sent down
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
function GP_ReleaseAll(): void {
  // If a controller disconnects mid-press, make sure nothing gets "stuck" down.
  for (const name of GP_BUTTONS) {
    const sent = _gpPrev![name];
    if (sent !== 0) {
      _gpPrev![name] = 0;
      keyEvent(sent, false);
    }
  }
}

function requestPointerLock(): void {
  if (pointerLocked || isQuest || touchMode || targetElement == null) return;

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

  // IN_Init and IN_Shutdown drop it. Assumes, as Chrome does, that every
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
      if (in_initialized && targetElement === element) requestPointerLock();
      return;
    }

    // Refused for another reason: count it, once, like any refusal
    pointerLockRefused();
  });
}

function requestFullscreen(): void {
  if (isQuest) return;

  Touch_RequestFullscreen();
}

// BROWSER BACK BUTTON (web-only)
//
// TV remotes, Android's back gesture, Alt+Left and the toolbar Back button
// would leave the page mid-game. After the first user gesture we mark the
// current history entry and push a guard entry on top of it. Back then lands
// on the marked entry: we press Escape (menu in game, back a level in menus,
// as the gamepad's B/Back buttons do) and go forward to the guard again.
// history.forward() restores the guard entry as it was, including any room
// URL that replaceState wrote into it (cl_main.ts, menu_join.ts). Its own popstate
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
// cannot be removed again, so IN_Shutdown only stops listening, and each page
// load arms once (a reload adds entries under the old ones).

const BACK_GUARD_STATE = "icaro-back-guard";
// A browser Back this soon after an Escape from the keyboard or a gamepad
// is the same press (e.g. a remote whose Back button does both)
const BACK_GUARD_DEDUP_MS = 500;

let backGuardArmed = false;
let lastEscapeTime = -Infinity;

function IN_Now(): number {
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

function IN_ArmBackGuard(event: Event & { key?: string } | null): void {
  if (backGuardArmed || !in_initialized) return;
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

function GP_EscapeHeld(): boolean {
  const gp = GP_GetPrimary();
  if (gp == null) return false;
  return GP_ButtonDown(gp, 1) || GP_ButtonDown(gp, 8) || GP_ButtonDown(gp, 9);
}

function handlePopState(event: PopStateEvent): void {
  if (!in_initialized || event.state !== BACK_GUARD_STATE) return;

  history.forward();

  // The gamepad poll sends (or already sent) Escape for a held B/Back/Start.
  // Our own Escape counts too: after a double Back, forward() lands on the
  // middle marked entry again, and that is not a new press.
  if (IN_Now() - lastEscapeTime < BACK_GUARD_DEDUP_MS || GP_EscapeHeld()) {
    return;
  }

  lastEscapeTime = IN_Now();
  keyEvent(K_ESCAPE, true);
  keyEvent(K_ESCAPE, false);
  updateKeyboardLock();
}

function GP_GetPrimary(): Gamepad | null {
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
 * becomes 0 and 1 - outer_threshold becomes 1, then clamped at 1.
 */
function GP_ApplyDeadzone(
  out: Float32Array,
  x: number,
  y: number,
  deadzone: number,
  outer_threshold: number,
): void {
  const magnitude = Math.sqrt(x * x + y * y);

  // magnitude > 0 also guards a negative deadzone (Ironwail would
  // divide 0 by 0 for a centred stick)
  if (magnitude > deadzone && magnitude > 0) {
    // Ironwail expects deadzone + outer_threshold < 1; if they meet, any
    // push past the deadzone is full scale rather than a division by 0
    const range = 1 - deadzone - outer_threshold;
    const new_magnitude = range > 0 ?
      Math.min(1, (magnitude - deadzone) / range) :
      1;
    const scale = new_magnitude / magnitude;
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
function GP_ApplyEasing(v: Float32Array, exponent: number): void {
  const magnitude = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
  if (magnitude === 0) return;

  const scale = Math.pow(magnitude, exponent) / magnitude;
  v[0] *= scale;
  v[1] *= scale;
}

function GP_ButtonDown(gp: Gamepad, index: number): boolean {
  const b = gp.buttons?.[index];
  if (!b) return false;
  return typeof b === "object" ? !!b.pressed : !!b;
}

function GP_ButtonValue(gp: Gamepad, index: number): number {
  const b = gp.buttons?.[index];
  if (!b) return 0;
  return typeof b === "object" ? (b.value ?? (b.pressed ? 1 : 0)) : (b ? 1 : 0);
}

// Sends quakeKey down when the button goes down, and on release sends up
// the key that went down, even if the mapping changed in between (a menu
// opened while it was held)
function GP_KeyEdge(
  quakeKey: number,
  isDown: boolean,
  prev: GamepadEdgeState,
  storeKey: string,
): void {
  const sent = prev[storeKey];
  if (isDown) {
    if (sent !== 0 || quakeKey === 0) return;
    gamepadLastActive = true;
    if (quakeKey === K_ESCAPE) lastEscapeTime = IN_Now();
    prev[storeKey] = quakeKey;
    keyEvent(quakeKey, true);
  } else if (sent !== 0) {
    gamepadLastActive = true;
    prev[storeKey] = 0;
    keyEvent(sent, false);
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
function GP_GameKey(padKey: number, fallback: number): number {
  const bindings = input_port.getKeybindings();
  const binding = bindings[padKey];
  const bound = binding !== null && binding.length > 0;
  if (joyAltModifierPressed && binding !== "+altmodifier") {
    const altKey = GP_AltKey(padKey);
    const altBinding = bindings[altKey];
    if (altBinding !== null && altBinding.length > 0) return altKey;
  }
  return bound ? padKey : fallback;
}

// The key a pad button sends with +altmodifier held
function GP_AltKey(padKey: number): number {
  if (padKey >= K_DPAD_UP && padKey <= K_DPAD_RIGHT) {
    return padKey - K_DPAD_UP + K_DPAD_UP_ALT;
  }
  if (padKey >= K_MISC1 && padKey <= K_TOUCHPAD) {
    return padKey - K_MISC1 + K_MISC1_ALT;
  }
  return padKey - K_LTHUMB + K_LTHUMB_ALT;
}

// Ironwail in_sdl.c joy_altmodifier_pressed
let joyAltModifierPressed = false;

function IN_JoyAltModifierDown(): void {
  joyAltModifierPressed = true;
}

function IN_JoyAltModifierUp(): void {
  joyAltModifierPressed = false;
}

// Gamepad rumble: Ironwail in_sdl.c, the end of IN_Commands. The strength
// follows how loud the sound is (snd_dma.ts S_UpdateLevels). Web-only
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

function GP_ClampedFraction(value: number, min: number, max: number): number {
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

function GP_IgnoreRumbleError(): void {}

function GP_StopRumble(): void {
  if (rumbleActuator === null) return;
  // reset() is missing in some browsers; the effect then ends by itself
  rumbleActuator.reset?.()?.catch(GP_IgnoreRumbleError);
  rumbleActuator = null;
}

function GP_UpdateRumble(): void {
  if (joy_rumble.value <= 0 || !gamepadLastActive) {
    GP_StopRumble();
    return;
  }

  // every frame, so the envelopes see all the samples
  S_UpdateLevels();

  const time = IN_Now();
  if (time - rumbleLastTime < RUMBLE_INTERVAL_MS) return;

  const actuator = GP_GetPrimary()?.vibrationActuator;
  if (actuator == null || typeof actuator.playEffect !== "function") return;

  const strength = Math.min(1, joy_rumble.value);
  const lofreq = GP_ClampedFraction(S_GetLoFreqLevel(), 0.067, 0.45);
  let hifreq = GP_ClampedFraction(S_GetHiFreqLevel(), 0.061, 0.45);
  hifreq *= hifreq;
  if (lofreq === 0 && hifreq === 0) {
    GP_StopRumble();
    return;
  }

  rumbleLastTime = time;
  rumbleActuator = actuator;
  _rumbleEffect.strongMagnitude = lofreq * strength;
  _rumbleEffect.weakMagnitude = hifreq * strength;
  // rejects when the pad has no dual-rumble motors
  actuator.playEffect("dual-rumble", _rumbleEffect)
    ?.catch(GP_IgnoreRumbleError);
}

// QuakeSpasm in_sdl.c: joy_enable 0 ignores the controller
function GP_GetEnabled(): Gamepad | null {
  return joy_enable.value !== 0 ? GP_GetPrimary() : null;
}

/**
 * Ironwail and QuakeSpasm in_sdl.c IN_Commands: the pad's buttons as key
 * events. Every frame, signed on or not, so the menu opens from the title
 * console.
 */
function GP_PollButtons(): void {
  const gp = GP_GetEnabled();
  if (gp === null) {
    // The pad went away: the touch overlay comes back
    gamepadHidTouch = false;
    gamepadLastActive = false;
    if (_gpPrev != null) GP_ReleaseAll();
    _gpPrev = null;
    return;
  }

  if (_gpPrev == null || _gpPrev.index !== gp.index) {
    if (_gpPrev != null) GP_ReleaseAll();
    _gpPrev = { index: gp.index };
    for (const name of GP_BUTTONS) _gpPrev[name] = 0;
  }

  // Menu navigation / global buttons
  // Standard mapping: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 Back, 9 Start,
  // 10 LS, 11 RS, 12-15 D-pad.
  const inMenu = _keyDest() === key_menu;
  // In game the face buttons, shoulders, triggers and stick clicks send
  // QuakeSpasm's controller keys (GP_GameKey). Menus, the console and
  // SCR_ModalMessage keep the keyboard keys they navigate with.
  const inGame = _keyDest() === key_game && !keyModalActive();

  // A: Enter in menu, Jump in game
  GP_KeyEdge(
    inGame ? GP_GameKey(K_ABUTTON, K_SPACE) : (inMenu ? K_ENTER : K_SPACE),
    GP_ButtonDown(gp, 0),
    _gpPrev,
    "a",
  );
  // B: Escape
  GP_KeyEdge(
    inGame ? GP_GameKey(K_BBUTTON, K_ESCAPE) : K_ESCAPE,
    GP_ButtonDown(gp, 1),
    _gpPrev,
    "b",
  );
  // X: Reload (default 'r')
  const keyR = "r".charCodeAt(0);
  GP_KeyEdge(
    inGame ? GP_GameKey(K_XBUTTON, keyR) : keyR,
    GP_ButtonDown(gp, 2),
    _gpPrev,
    "x",
  );
  // Y: Toggle score (default Tab)
  GP_KeyEdge(
    inGame ? GP_GameKey(K_YBUTTON, K_TAB) : K_TAB,
    GP_ButtonDown(gp, 3),
    _gpPrev,
    "y",
  );

  // LB/RB: Shift/Ctrl (often bound to run/crouch in configs; harmless if unbound)
  GP_KeyEdge(
    inGame ? GP_GameKey(K_LSHOULDER, K_SHIFT) : K_SHIFT,
    GP_ButtonDown(gp, 4),
    _gpPrev,
    "lb",
  );
  GP_KeyEdge(
    inGame ? GP_GameKey(K_RSHOULDER, K_CTRL) : K_CTRL,
    GP_ButtonDown(gp, 5),
    _gpPrev,
    "rb",
  );

  // Triggers: jump/attack (in-game), Enter/attack (menu)
  const ltDown = GP_ButtonValue(gp, 6) > 0.5;
  const rtDown = GP_ButtonValue(gp, 7) > 0.5;
  GP_KeyEdge(
    inGame ? GP_GameKey(K_LTRIGGER, K_SPACE) : (inMenu ? K_ENTER : K_SPACE),
    ltDown,
    _gpPrev,
    "lt",
  );
  GP_KeyEdge(
    inGame ? GP_GameKey(K_RTRIGGER, K_MOUSE1) : K_MOUSE1,
    rtDown,
    _gpPrev,
    "rt",
  );

  // Back/Start: Escape
  GP_KeyEdge(K_ESCAPE, GP_ButtonDown(gp, 8), _gpPrev, "back");
  GP_KeyEdge(K_ESCAPE, GP_ButtonDown(gp, 9), _gpPrev, "start");

  // Stick clicks: only their controller keys, in game
  GP_KeyEdge(
    inGame ? GP_GameKey(K_LTHUMB, K_LTHUMB) : 0,
    GP_ButtonDown(gp, 10),
    _gpPrev,
    "ls",
  );
  GP_KeyEdge(
    inGame ? GP_GameKey(K_RTHUMB, K_RTHUMB) : 0,
    GP_ButtonDown(gp, 11),
    _gpPrev,
    "rs",
  );

  // The one button Chrome adds after the standard 17 (Chromium
  // gamepad_standard_mappings.h): the touchpad's click on Sony pads, Share on
  // Xbox Series and Capture on Switch Pro, which SDL calls MISC1. No browser
  // reports paddles, so PADDLE1-4 are never sent.
  const extraKey = SONY_PAD.test(gp.id) ? K_TOUCHPAD : K_MISC1;
  GP_KeyEdge(
    inGame && gp.mapping === "standard" ? GP_GameKey(extraKey, extraKey) : 0,
    GP_ButtonDown(gp, 17),
    _gpPrev,
    "extra",
  );

  // D-pad: Ironwail's DPAD_* keys in game where bound, else the arrow keys
  GP_KeyEdge(
    inGame ? GP_GameKey(K_DPAD_UP, K_UPARROW) : K_UPARROW,
    GP_ButtonDown(gp, 12),
    _gpPrev,
    "du",
  );
  GP_KeyEdge(
    inGame ? GP_GameKey(K_DPAD_DOWN, K_DOWNARROW) : K_DOWNARROW,
    GP_ButtonDown(gp, 13),
    _gpPrev,
    "dd",
  );
  GP_KeyEdge(
    inGame ? GP_GameKey(K_DPAD_LEFT, K_LEFTARROW) : K_LEFTARROW,
    GP_ButtonDown(gp, 14),
    _gpPrev,
    "dl",
  );
  GP_KeyEdge(
    inGame ? GP_GameKey(K_DPAD_RIGHT, K_RIGHTARROW) : K_RIGHTARROW,
    GP_ButtonDown(gp, 15),
    _gpPrev,
    "dr",
  );
}

/**
 * Ironwail in_sdl.c IN_JoyMove: the sticks, from IN_Move (signed on only).
 * Not in menus or demos, nor without a cmd.
 */
function GP_PollSticks(cmd: MoveCmd | null | undefined): void {
  const cls = input_port.cls;
  if (
    cmd == null || _keyDest() !== key_game || (cls !== null && cls.demoplayback)
  ) {
    return;
  }

  const gp = GP_GetEnabled();
  if (gp === null) return;

  // Ironwail IN_JoyMove: radial deadzone, then easing, per stick
  GP_ApplyDeadzone(
    _gpMove,
    gp.axes?.[0] ?? 0,
    gp.axes?.[1] ?? 0,
    joy_deadzone_move.value,
    joy_outer_threshold_move.value,
  );
  GP_ApplyDeadzone(
    _gpLook,
    gp.axes?.[2] ?? 0,
    gp.axes?.[3] ?? 0,
    joy_deadzone_look.value,
    joy_outer_threshold_look.value,
  );
  GP_ApplyEasing(_gpMove, joy_exponent_move.value);
  GP_ApplyEasing(_gpLook, joy_exponent.value);

  const lx = _gpMove[0];
  const ly = _gpMove[1];
  const rx = _gpLook[0];
  const ry = _gpLook[1];

  const stickMoved = lx !== 0 || ly !== 0 || rx !== 0 || ry !== 0;
  if (stickMoved) gamepadLastActive = true;

  // Real pad input (past the deadzone) while the touch overlay is up hides it
  if (touchMode && !gamepadHidTouch && stickMoved) {
    gamepadHidTouch = true;
    Touch_ReleaseButtons();
    Touch_Disable();
    mouseactive = false;
  }

  // Left stick → movement
  cmd.forwardmove -= cl_forwardspeed.value * ly;
  cmd.sidemove += cl_sidespeed.value * lx;

  // Right stick → look (yaw + pitch), always active (no pointer lock required)
  const cl = input_port.cl;
  if (rx !== 0 && cl !== null) {
    cl.viewangles[YAW] -= rx * cl_yawspeed.value * _hostFrametime() *
      gp_look_yaw.value;
  }

  if (ry !== 0 && cl !== null) {
    V_StopPitchDrift();
    cl.viewangles[PITCH] += ry * cl_pitchspeed.value * _hostFrametime() *
      gp_look_pitch.value;
    CL_ClampPitch();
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
  flags: URL_SAFE,
};
const gp_look_pitch = {
  name: "gp_look_pitch",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
// Stick deadzones and response curve, named as in Ironwail's in_sdl.c. The
// defaults keep the port's old feel (per-axis deadzones of 0.15 move and
// 0.12 look, linear response); Ironwail's are 0.175, outer 0.02 and
// exponent 2.
const joy_deadzone_look = {
  name: "joy_deadzone_look",
  string: "0.12",
  value: 0.12,
  archive: true,
  flags: URL_SAFE,
};
const joy_deadzone_move = {
  name: "joy_deadzone_move",
  string: "0.15",
  value: 0.15,
  archive: true,
  flags: URL_SAFE,
};
const joy_outer_threshold_look = {
  name: "joy_outer_threshold_look",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
const joy_outer_threshold_move = {
  name: "joy_outer_threshold_move",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
const joy_exponent = {
  name: "joy_exponent",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
const joy_exponent_move = {
  name: "joy_exponent_move",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
// QuakeSpasm in_sdl.c (Ironwail dropped it): 0 ignores the gamepad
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

let in_initialized = false;

// STATE CLEARING (vid_win.c ClearAllStates / in_win.c IN_ClearStates)

function IN_ClearStates(): void {
  mx_accum = 0;
  my_accum = 0;
  old_mouse_x = 0;
  old_mouse_y = 0;
  mouse_buttonstate = 0;
}

/**
 * Called when the page loses focus, is hidden, or loses pointer lock.
 * vid_win.c ClearAllStates: send an up event for each key, to make sure
 * the server clears them all, then clear key and mouse state.
 */
export function IN_ClearAllStates(): void {
  for (let i = 0; i < 256; i++) {
    keyEvent(i, false);
  }

  keyClearStates();
  IN_ClearStates();

  keyForCode.clear();

  // Touch buttons and XR commands bypass Key_Event, release them too.
  // The loop above already sent the XR keys up.
  Touch_ReleaseButtons();
  IN_XR_ReleaseAll(false);

  // The gamepad edge state now matches "everything up"
  _gpPrev = null;

  // the frame loop that would update the rumble may be about to stop
  GP_StopRumble();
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

  // Punctuation and other keys - use the key value, but only printable
  // ASCII: 128-255 are Quake's special keys (arrows, F-keys, K_PAUSE...)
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

  // Non-ASCII character or dead key on a punctuation key: fall back to
  // the US character for that physical key
  const usChar = codeToUSChar[event.code];
  if (usChar !== undefined) {
    return usChar.charCodeAt(0);
  }

  return 0;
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
 * action is suppressed only while the game owns the keyboard (key_dest is
 * key_game and we hold pointer lock or fullscreen), so Ctrl+R or Ctrl+S cannot
 * reload the page or open a dialog in the middle of a fight. In the menu, the
 * console and with the mouse released the browser keeps its shortcuts (Ctrl+R,
 * Ctrl+-, Ctrl+F...). Alt+Left and every other browser Back are not shortcuts
 * we can cancel: once armed, the back button guard turns them into Escape (see
 * IN_ArmBackGuard). Plain mapped keys (F1-F11, Tab, Space, Backspace,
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
function IN_CommandPlays(): boolean {
  const binding = input_port.getKeybindings()[K_COMMAND];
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

  const want = in_initialized && !isQuest && _keyDest() === key_game &&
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

function handleKeyDown(event: KeyboardEvent): void {
  if (!in_initialized) return;
  if (isEditableTarget(event.target)) return;
  if (isControlKey(event)) return;

  // Unlock audio on first user gesture
  S_UnlockAudio();
  gamepadLastActive = false;

  // Cmd/Windows is COMMAND (Ironwail). macOS does not send keyup for keys
  // released while Cmd is held, so anything down when Cmd goes down could
  // stick: release it, unless the player plays with COMMAND.
  if (isMetaKey(event)) {
    const code = event.code || "Meta";
    if (keyForCode.has(code)) return;
    if (!IN_CommandPlays()) IN_ClearAllStates();
    keyForCode.set(code, K_COMMAND);
    keyEvent(K_COMMAND, true);
    return;
  }

  // Cmd+key is a browser/OS shortcut: don't press the key in the game
  if (event.metaKey && !IN_CommandPlays()) {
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
    qkey = mapBrowserKeyToQuake(event);
    if (held !== undefined && held !== qkey) keyEvent(held, false);
    if (typeof event.code === "string" && event.code !== "") {
      if (qkey !== 0) keyForCode.set(event.code, qkey);
      else keyForCode.delete(event.code);
    }
  }

  if (qkey !== 0) {
    if (qkey === K_ESCAPE && !event.repeat) lastEscapeTime = IN_Now();
    keyEvent(qkey, true);
  }

  // Request pointer lock when transitioning into game (e.g. selecting "New Game")
  // This works because we're inside a user gesture (keydown event)
  // Only do this when actually playing, not during demo playback
  const cls = input_port.cls;
  if (
    _keyDest() === key_game && prevKeyDest !== key_game &&
    (cls === null || !cls.demoplayback)
  ) {
    if (touchMode) {
      Touch_Enable();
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
  if (!in_initialized) return;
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

function handleMouseMove(event: MouseEvent): void {
  if (!in_initialized) return;

  // Ironwail in_sdl.c: SDL_MOUSEMOTION calls M_Mousemove in menus. The
  // cursor is free there (IN_Commands drops pointer lock), so pass its
  // position on the menu surface.
  if (_keyDest() === key_menu && !pointerLocked && !touchMode) {
    IN_MenuMousemove(event, false);
    return;
  }

  if (!mouseactive) return;

  // Pointer Lock API gives us movementX/Y directly
  mx_accum += event.movementX || 0;
  my_accum += event.movementY || 0;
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

// Element whose box the 2D menu is drawn into
function IN_GetMenuSurface(): HTMLElement {
  // only reached once IN_Init has set targetElement
  return Draw_GetOverlayCanvas() ?? targetElement!;
}

// Pass the cursor position on the menu surface to M_Mousemove, or to
// M_MouseButton for a button press
function IN_MenuMousemove(event: MouseEvent, button: boolean): void {
  const rect = IN_GetMenuSurface().getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  if (button) {
    M_MouseButton(x, y, rect.width, rect.height);
  } else {
    M_Mousemove(x, y, rect.width, rect.height);
  }
}

function handleMouseDown(event: MouseEvent): void {
  if (!in_initialized) return;

  // Unlock audio on first user gesture
  S_UnlockAudio();
  gamepadLastActive = false;

  const qkey = mouseButtonToKey(event.button);
  if (qkey === 0) return;

  // The back and forward buttons would navigate away from the game. They
  // are only keys: no menu click, pointer lock or touch handling.
  if (qkey === K_MOUSE4 || qkey === K_MOUSE5) {
    event.preventDefault();
    mouse_buttonstate |= 1 << event.button;
    keyEvent(qkey, true);
    return;
  }

  // Ironwail: mouse buttons in menus are keys (MOUSE1 selects, MOUSE2
  // goes back, and both can be bound in Customize Controls). Ironwail's
  // in_sdl.c also calls M_Mousemove on button events, so the click acts on
  // the row under the cursor. Touch mode and SCR_ModalMessage keep the tap
  // path below. M_Keydown ignores mouse keys when ui_mouse is 0.
  if (
    _keyDest() === key_menu && !touchMode && !pointerLocked &&
    !keyModalActive()
  ) {
    IN_MenuMousemove(event, true);
    mouse_buttonstate |= 1 << event.button;
    keyEvent(qkey, true);
    return;
  }

  // Handle mouse clicks in the menu
  const cls = input_port.cls;
  if (_keyDest() === key_menu && event.button === 0) {
    // Get click position relative to the menu surface
    const rect = IN_GetMenuSurface().getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    M_TouchInput(x, y, rect.width, rect.height);
    return;
  }

  // During demo playback, click to show menu
  if (
    _keyDest() === key_game && cls !== null && cls.demoplayback &&
    event.button === 0
  ) {
    M_TouchInput(0, 0, 1, 1); // Coordinates don't matter, just triggers menu toggle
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
      !Touch_IsEnabled()
    ) {
      Touch_Enable();
      mouseactive = true;
    }
  } else {
    // Request pointer lock only when in-game (not menu/console or demos)
    if (_keyDest() === key_game && (cls === null || !cls.demoplayback)) {
      requestPointerLock();
    }
  }

  mouse_buttonstate |= 1 << event.button;
  keyEvent(qkey, true);
}

// Bound on window so a button released outside the canvas is still seen
function handleMouseUp(event: MouseEvent): void {
  if (!in_initialized) return;
  gamepadLastActive = false;

  const qkey = mouseButtonToKey(event.button);
  if (qkey === 0) return;

  // Back and forward: see handleMouseDown
  if (qkey === K_MOUSE4 || qkey === K_MOUSE5) event.preventDefault();

  const bit = 1 << event.button;
  if ((mouse_buttonstate & bit) === 0) return; // went down in a menu, or before a clear

  mouse_buttonstate &= ~bit;
  keyEvent(qkey, false);
}

function handleWheel(event: WheelEvent): void {
  if (!in_initialized) return;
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
    mouseactive = touchMode && Touch_IsEnabled();

    // Unless we dropped the lock ourselves to switch to touch controls
    // (IN_SetTouchMode has already cleared the keys)
    if (wasLocked && !suppressLockEscape) {
      // Focus moved away from the game (Escape, alt-tab, a browser
      // dialog): nothing may stay held, as on Win32 focus loss
      IN_ClearAllStates();

      // Show the menu when pointer lock is lost while in-game
      if (_keyDest() === key_game) {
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
  if (!in_initialized) return;

  IN_ClearAllStates();
}

// gl_vidnt.c AppActivate: enable/disable sound on focus gain/loss. The port
// uses page visibility rather than window focus, so sound keeps playing while
// another window is in front but stops when the tab is hidden. C starts
// sound_active false and unblocks on the first activation, which drives the
// wave-out snd_blocked to -1; the port starts it true instead.
let sound_active = true;

export function IN_SoundActivate(active: boolean): void {
  if (active === false && sound_active === true) {
    S_BlockSound();
    sound_active = false;
  } else if (active === true && sound_active === false) {
    S_UnblockSound();
    sound_active = true;
  }
}

// Set by src/core/agent/agent_clock.ts while an agent drives the game
let in_agent_driven = false;
export function IN_SetAgentDriven(driven: boolean): void {
  in_agent_driven = driven;
}

// Web-only deviation: save a single-player game into the reserved autosave
// slot when the page is hidden or going away, so the next page load can offer
// to continue (iOS discards background tabs). Host_AutoSave applies the same
// refusals as `save` without printing, and writes synchronously. Not while an
// agent drives the game.
function handlePageHide(): void {
  if (in_agent_driven === false) Host_AutoSave();
}

function handleVisibilityChange(): void {
  if (!in_initialized) return;

  if (document.visibilityState === "hidden") {
    handlePageHide();

    IN_ClearAllStates();

    // Web-only deviation: a single-player game goes to the menu when the
    // page is hidden (tab switch, app switch, screen lock). In NQ the menu
    // halts SV_Physics in single player (Host_Frame: svs.maxclients > 1 ||
    // key_dest == key_game), so the game is paused when the player
    // returns. The same Escape that handlePointerLockChange sends on
    // desktop; whichever runs first leaves key_dest at key_menu, so the
    // other does nothing. Never in multiplayer or demos, or while an
    // agent drives the game (agents often run in a background tab).
    const server = input_port.server;
    const cls = input_port.cls;
    if (
      _keyDest() === key_game && server !== null &&
      server.active === true && server.maxClients === 1 &&
      in_agent_driven === false &&
      cls !== null && cls.state === ca_connected && !cls.demoplayback
    ) {
      keyEvent(K_ESCAPE, true);
      keyEvent(K_ESCAPE, false);
    }
  }

  // Visible again with the page alive: the game in memory is the live one
  if (document.visibilityState !== "hidden") Host_AutosaveVisible();

  IN_SoundActivate(document.visibilityState !== "hidden");
}

function IN_InitTouch(): void {
  // Always append touch UI to document.body for consistent positioning
  Touch_Init(document.body);
  Touch_SetMenuCallback(M_TouchInput, IN_GetMenuSurface);
}

/** Switch between touch controls and mouse/pointer-lock controls. */
function IN_SetTouchMode(on: boolean): void {
  if (on === touchMode) return;

  touchMode = on;

  if (on) {
    // Leaving pointer lock to use the touchscreen is not a pause. Clear
    // what the mouse held now: the lock change arrives later, when a
    // finger may already be on the touch controls.
    if (pointerLocked && typeof document.exitPointerLock === "function") {
      IN_ClearAllStates();
      suppressLockEscape = true;
      document.exitPointerLock();
    }

    IN_InitTouch();

    // IN_UpdateTouch shows the right overlay on the next frame
  } else {
    if (Touch_IsEnabled()) Touch_Disable();
    Touch_HideMenu();
    Touch_HideSysBar();
    mouseactive = pointerLocked;
  }
}

// Decide touch vs mouse per input event (IN-2)
function handlePointerDown(event: PointerEvent): void {
  if (!in_initialized) return;

  if (event.pointerType === "touch" || event.pointerType === "pen") {
    gamepadHidTouch = false;
    gamepadLastActive = false;
    IN_SetTouchMode(true);
  } else if (event.pointerType === "mouse") {
    IN_SetTouchMode(false);
  }
}

function handlePointerMove(event: PointerEvent): void {
  if (!in_initialized || !touchMode) return;

  if (event.pointerType === "mouse" && (event.movementX || event.movementY)) {
    IN_SetTouchMode(false);
  }
}

function handleTouchStart(event: TouchEvent): void {
  if (!in_initialized) return;

  // Unlock audio on first user gesture
  S_UnlockAudio();

  // During demo playback, tap to show menu
  const cls = input_port.cls;
  if (_keyDest() === key_game && cls !== null && cls.demoplayback) {
    event.preventDefault();
    M_TouchInput(0, 0, 1, 1); // Coordinates don't matter, just triggers menu toggle
  }
}

// touchend is a user activation (touchstart is not in Chrome), so request
// fullscreen here. Only when actually playing a map.
function handleTouchEnd(): void {
  if (!in_initialized) return;

  const cls = input_port.cls;
  if (
    touchMode && _keyDest() === key_game && cls !== null &&
    cls.state === ca_connected &&
    !cls.demoplayback
  ) {
    requestFullscreen();
  }
}

// PUBLIC API (matching in_win.c interface)

export function IN_Init(element?: HTMLElement | null): void {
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
    // Numpad, exactly as WinQuake vid_win.c scantokey[] maps scancodes 0x47-0x53
    // (7/8/9 Home/Up/PgUp, 4/6 Left/Right, 1/2/3 End/Down/PgDn, 0 Ins, . Del),
    // 0x4A/0x4E/0x4C as '-', '+', '5', extended 0x1C as Enter, 0x35/0x37 as '/', '*'.
    // NumLock state is ignored, as in WinQuake. keys.h has no K_KP_* codes, so
    // the numpad shares keys and bind names with the arrows and nav cluster.
    Numpad7: K_HOME,
    Numpad8: K_UPARROW,
    Numpad9: K_PGUP,
    NumpadSubtract: 45, // '-'
    Numpad4: K_LEFTARROW,
    Numpad5: 53, // '5'
    Numpad6: K_RIGHTARROW,
    NumpadAdd: 43, // '+'
    Numpad1: K_END,
    Numpad2: K_DOWNARROW,
    Numpad3: K_PGDN,
    Numpad0: K_INS,
    NumpadDecimal: K_DEL,
    NumpadEnter: K_ENTER,
    NumpadDivide: 47, // '/'
    NumpadMultiply: 42, // '*'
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
  cvarRegisterVariable(joy_enable);
  cvarRegisterVariable(xr_snapturn);
  cvarRegisterVariable(xr_turnspeed);
  Touch_RegisterCvars();
  cvarRegisterVariable(in_rawmouse);

  // Register commands
  cmdAddCommand("force_centerview", IN_ForceCenterView);
  cmdAddCommand("+altmodifier", IN_JoyAltModifierDown);
  cmdAddCommand("-altmodifier", IN_JoyAltModifierUp);
  TE_Init(); // touch_editlayout, touch_layout (web-only)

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
  document.addEventListener("keydown", IN_ArmBackGuard, true);
  document.addEventListener("mousedown", IN_ArmBackGuard, true);
  document.addEventListener("touchend", IN_ArmBackGuard, true);
  // Web-only: Chrome counts a touch as a user gesture only when the finger
  // lifts, so the unlocks on touchstart and pointerdown can't start audio on
  // the first tap.
  document.addEventListener("touchend", S_UnlockAudio, true);

  // Initialize touch controls. Start in touch mode only on touch-first
  // devices; touchscreen laptops start with the mouse and switch on touch.
  const ua = typeof navigator !== "undefined" ?
    (navigator.userAgent ?? "") :
    "";
  isQuest = /OculusBrowser|Quest/i.test(ua);
  const touchCapable = Touch_IsTouchCapable();
  touchMode = Touch_IsMobile();

  if (touchCapable || touchMode) {
    IN_InitTouch();
    if (touchMode) {
      conPrintf("Mobile device detected - touch controls available\n");
    }
  }

  XR_SetSessionEndCallback(IN_XR_ReleaseAll);

  in_initialized = true;

  // a page opened in a background tab starts blocked
  if (document.visibilityState === "hidden") {
    IN_SoundActivate(false);
  }

  conPrintf("Browser input initialized\n");
}

export function IN_Shutdown(): void {
  if (!in_initialized) return;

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

  document.removeEventListener("keydown", IN_ArmBackGuard, true);
  document.removeEventListener("mousedown", IN_ArmBackGuard, true);
  document.removeEventListener("touchend", IN_ArmBackGuard, true);
  document.removeEventListener("touchend", S_UnlockAudio, true);

  document.removeEventListener("pointerlockchange", handlePointerLockChange);
  document.removeEventListener("pointerlockerror", handlePointerLockError);
  document.removeEventListener("fullscreenchange", updateKeyboardLock);
  document.removeEventListener("webkitfullscreenchange", updateKeyboardLock);
  document.removeEventListener("pointerdown", handlePointerDown, true);
  document.removeEventListener("pointermove", handlePointerMove, true);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  eventWindow!.removeEventListener("pagehide", handlePageHide); // set by IN_Init

  if (pointerLocked && typeof document.exitPointerLock === "function") {
    document.exitPointerLock();
  }

  XR_SetSessionEndCallback(null);

  mouseactive = false;
  in_initialized = false;
  rawMouseRequest = null;
  rawLockErrorsToSkip = 0;
  updateKeyboardLock();
}

/**
 * in_win.c reads joystick buttons here. The browser port polls XR controller
 * or gamepad buttons, which must work in menus and on the title console too
 * (IN_Move only runs once signed on).
 */
export function IN_Commands(): void {
  if (!in_initialized) return;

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

  if (isXRActive()) {
    XR_PollInput();
    XR_UpdateHUD();
    IN_XR_Buttons();
  } else {
    GP_PollButtons();
  }

  GP_UpdateRumble();
}

// IN_XR_KeyEdge
//
// Press quakeKey when the button goes down; release the key that was pressed
// when it goes up.
function IN_XR_KeyHeldByOther(slot: string, quakeKey: number): boolean {
  for (const other in _xrKeys) {
    if (other !== slot && _xrKeys[other] === quakeKey) return true;
  }

  return false;
}

function IN_XR_KeyEdge(slot: string, isDown: boolean, quakeKey: number): void {
  const held = _xrKeys[slot];

  if (isDown && held === 0) {
    _xrKeys[slot] = quakeKey !== 0 ? quakeKey : -1;
    if (quakeKey !== 0 && !IN_XR_KeyHeldByOther(slot, quakeKey)) {
      keyEvent(quakeKey, true);
    }
  } else if (!isDown && held !== 0) {
    _xrKeys[slot] = 0;
    if (held > 0 && !IN_XR_KeyHeldByOther(slot, held)) keyEvent(held, false);
  }
}

// Stick direction as a button, with hysteresis
function IN_XR_StickDown(slot: string, value: number): boolean {
  return _xrKeys[slot] !== 0 ? value > 0.3 : value > 0.6;
}

/**
 * Game:    right trigger attack, left trigger / A jump, B next weapon,
 *          X previous weapon, either grip +use, Y menu.
 * Menu:    either stick navigates, trigger / A select, B / Y back.
 * Demo:    trigger, A, B or Y opens the menu.
 * Console: B / Y opens the menu.
 * Exported for tests; IN_Commands calls it while XR is active.
 */
export function IN_XR_Buttons(): void {
  const cls = input_port.cls;
  const inGame = _keyDest() === key_game && (cls === null || !cls.demoplayback);
  const inMenu = _keyDest() === key_menu;
  const inDemo = _keyDest() === key_game && cls !== null && cls.demoplayback;

  const leftDown = xrInput.leftTrigger > 0.5;
  const rightDown = xrInput.rightTrigger > 0.5;

  let selectKey = 0;
  if (inMenu) selectKey = K_ENTER;
  else if (inDemo) selectKey = K_ESCAPE;

  IN_XR_KeyEdge("rightTrigger", rightDown, inGame ? K_MOUSE1 : selectKey);
  IN_XR_KeyEdge("leftTrigger", leftDown, inGame ? K_SPACE : selectKey);
  IN_XR_KeyEdge("a", xrInput.buttonA, inGame ? K_SPACE : selectKey);
  IN_XR_KeyEdge("b", xrInput.buttonB, inGame ? 0 : K_ESCAPE);
  IN_XR_KeyEdge("y", xrInput.buttonY, K_ESCAPE);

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
  IN_XR_KeyEdge("up", inMenu && IN_XR_StickDown("up", -sy), K_UPARROW);
  IN_XR_KeyEdge("down", inMenu && IN_XR_StickDown("down", sy), K_DOWNARROW);
  IN_XR_KeyEdge("left", inMenu && IN_XR_StickDown("left", -sx), K_LEFTARROW);
  IN_XR_KeyEdge("right", inMenu && IN_XR_StickDown("right", sx), K_RIGHTARROW);
}

/**
 * Release everything the XR controllers hold. Called when the XR session ends
 * (webxr.ts) and on focus loss.
 */
function IN_XR_ReleaseAll(sendKeyUps: boolean = true): void {
  for (const slot in _xrKeys) {
    const held = _xrKeys[slot];
    if (held !== 0) {
      _xrKeys[slot] = 0;
      if (sendKeyUps && held > 0 && !IN_XR_KeyHeldByOther(slot, held)) {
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

function IN_ForceCenterView(): void {
  // cl.viewangles[PITCH] = 0 -- set by the caller
  // In browser, we just need to reset accumulated mouse
}

/**
 * Called every frame to get mouse movement.
 * Returns accumulated movement since last call.
 */
export function IN_MouseMove(): { mx: number; my: number } {
  if (!mouseactive) {
    _mouseMove.mx = 0;
    _mouseMove.my = 0;
    return _mouseMove;
  }

  const currentMx = mx_accum;
  const currentMy = my_accum;

  mx_accum = 0;
  my_accum = 0;

  if (m_filter.value !== 0) {
    // average with last frame for smoothing
    mouse_x = (currentMx + old_mouse_x) * 0.5;
    mouse_y = (currentMy + old_mouse_y) * 0.5;
  } else {
    mouse_x = currentMx;
    mouse_y = currentMy;
  }

  old_mouse_x = currentMx;
  old_mouse_y = currentMy;

  // Ironwail in_sdl.c IN_MouseMove: slower while zoomed
  const sens = sensitivity.value * SCR_FovScale();
  mouse_x *= sens;
  mouse_y *= sens;

  _mouseMove.mx = mouse_x;
  _mouseMove.my = mouse_y;
  return _mouseMove;
}

/**
 * Process all input movement for the current frame.
 * In the original, this called IN_MouseMove and IN_JoyMove.
 */
export function IN_Move(cmd: MoveCmd | null | undefined): void {
  const mouseMove = IN_MouseMove();
  const mx = mouseMove.mx;
  const my = mouseMove.my;

  if (cmd == null) return;

  // Add touch input - touch look (drag and gyro, in degrees) directly
  // controls view angles (bypasses mlook checks). Its speed is
  // touch_sensitivity / touch_gyro_sensitivity; a negative m_pitch
  // ("Invert Mouse") inverts it too.
  const cl = input_port.cl;
  const cls = input_port.cls;
  if (Touch_IsEnabled()) {
    const touchLook = Touch_GetLookDelta();

    if ((touchLook.yaw !== 0 || touchLook.pitch !== 0) && cl !== null) {
      // Slower while zoomed, as Ironwail scales mouse and gyro look
      // (IN_FovScale); sticks aren't scaled there either
      const fovscale = SCR_FovScale();
      cl.viewangles[YAW] += touchLook.yaw * fovscale;

      cl.viewangles[PITCH] +=
        (m_pitch.value < 0 ? -touchLook.pitch : touchLook.pitch) * fovscale;
      if (touchLook.pitch !== 0) V_StopPitchDrift();
      CL_ClampPitch();
    }

    // Add touch joystick movement. The stick magnitude (0..1) ramps
    // continuously up to run speed (cl_movespeedkey) at full deflection,
    // capped at the server's maxspeed: the server clamps past it anyway,
    // so capping keeps the whole throw useful with Always Run (web-only;
    // the C has no touch stick).
    const touchMove = Touch_GetMoveInput();
    const key = cl_movespeedkey.value;
    const maxspeed = movevars.maxspeed > 0 ? movevars.maxspeed : Infinity;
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
  const mlook = (in_mlook.state & 1) !== 0 || freelook.value !== 0;

  if ((in_strafe.state & 1) || (lookstrafe.value !== 0 && mlook)) {
    cmd.sidemove += m_side.value * mx;
  } else if (cl !== null) {
    cl.viewangles[YAW] -= m_yaw.value * mx;
  }

  // Ironwail: only motion stops the drift (id: every frame with +mlook)
  if (mlook && (mx !== 0 || my !== 0)) {
    V_StopPitchDrift();
  }

  if (mlook && (in_strafe.state & 1) === 0) {
    if (cl !== null) cl.viewangles[PITCH] += m_pitch.value * my;
    CL_ClampPitch();
  } else if ((in_strafe.state & 1) !== 0 && input_port.noclipAngleHack()) {
    // WinQuake in_win.c IN_MouseMove: +strafe in noclip climbs and dives
    cmd.upmove -= m_forward.value * my;
  } else {
    cmd.forwardmove -= m_forward.value * my;
  }

  // XR controller movement (polled in IN_Commands this frame; buttons are
  // handled there). Only while actually playing.
  if (isXRActive()) {
    if (_keyDest() === key_game && (cls === null || !cls.demoplayback)) {
      IN_XR_Move(cmd);
    }
  } else {
    // Standard Gamepad API input (non-XR)
    GP_PollSticks(cmd);
  }
}

function IN_XR_Move(cmd: MoveCmd): void {
  const cl = input_port.cl;
  // Left thumbstick → movement
  // Apply deadzone to avoid drift
  const deadzone = 0.15;
  const stickX = Math.abs(xrInput.moveX) > deadzone ? xrInput.moveX : 0;
  const stickY = Math.abs(xrInput.moveY) > deadzone ? xrInput.moveY : 0;

  // Stick Y is negative when pushed forward
  cmd.forwardmove -=
    (stickY <= 0 ? cl_forwardspeed.value : cl_backspeed.value) * stickY;
  cmd.sidemove += cl_sidespeed.value * stickX;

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
export function IN_RequestPointerLock(): void {
  if (!touchMode) {
    requestPointerLock();
  }
}

/** Returns true while touch controls are in use */
export function IN_IsMobile(): boolean {
  return touchMode;
}

/**
 * Update touch control state based on key_dest, and apply the aim assist
 * level (in every input mode). Should be called each frame.
 */
export function IN_UpdateTouch(): void {
  Touch_AimAssistFrame();

  if (!touchMode) return;

  Touch_Frame();

  // A new game starts with the touch overlay, even if a pad hid it last time
  const cls = input_port.cls;
  if (cls === null || cls.state !== ca_connected) gamepadHidTouch = false;

  if (_keyDest() === key_menu || keyModalActive()) {
    // In menu, or a yes/no prompt over the game (sv_autoload 1), which is
    // answered by tapping it - hide game controls, show menu controls
    if (Touch_IsEnabled()) {
      Touch_Disable();
      mouseactive = false;
    }

    Touch_ShowMenu();
  } else if (
    _keyDest() === key_game && cls !== null && cls.state === ca_connected &&
    !cls.demoplayback
  ) {
    // In game (not demo, actually connected) - show game controls, hide menu controls
    // unless a gamepad took over (gamepadHidTouch)
    if (gamepadHidTouch) {
      if (Touch_IsEnabled()) {
        Touch_Disable();
        mouseactive = false;
      }
    } else if (!Touch_IsEnabled()) {
      Touch_Enable();
      mouseactive = true;
    }

    Touch_HideMenu();
  } else if (_keyDest() === key_game && cls !== null && cls.demoplayback) {
    // Demo playback - hide game controls, show menu overlay
    // Tapping calls M_TouchInput, which toggles the menu directly
    if (Touch_IsEnabled()) {
      Touch_Disable();
      mouseactive = false;
    }

    Touch_ShowMenu();
  } else {
    // Console or chat - hide the game controls, keep Back and the
    // on-screen keyboard button (there is no other way out or to type)
    if (Touch_IsEnabled()) {
      Touch_Disable();
      mouseactive = false;
    }

    Touch_HideMenu();
    Touch_ShowSysBar();
  }
}

INPUT_RegisterDriver({
  move: IN_Move,
  setAgentDriven: IN_SetAgentDriven,
});
