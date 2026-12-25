/// <reference lib="dom" />
// Origin: WinQuake/in_win.c; WinQuake/input.h; QuakeSpasm Quake/in_sdl.c; Ironwail Quake/in_sdl.c
// Browser input: starts and stops it, polls it each frame, turns it into
// movement, and switches between mouse and touch controls. The devices are in
// input/.

import type { CvarDesc } from "../cvar_desc.ts";
import { ca_connected, key_game, key_menu } from "../key_codes.ts";
import { inWebPort } from "../ports/in_web_port.ts";
import type { InputDriver } from "../ports/input_port.ts";
import { touchArea } from "../ports/touch_port.ts";
import {
  gp_look_pitch,
  gp_look_yaw,
  gpPollButtons,
  gpPollSticks,
  gpUpdateRumble,
  inJoyAltModifierDown,
  inJoyAltModifierUp,
  joy_deadzone_look,
  joy_deadzone_move,
  joy_deadzone_trigger,
  joy_enable,
  joy_exponent,
  joy_exponent_move,
  joy_invert,
  joy_outer_threshold_look,
  joy_outer_threshold_move,
  joy_rumble,
  joy_sensitivity_pitch,
  joy_sensitivity_yaw,
  joy_swapmovelook,
} from "./input/gamepad.ts";
import {
  _keyDest,
  cl_forwardspeed,
  cl_movespeedkey,
  clClampPitch,
  inLookHeld,
  inputState,
  inResumeFromHide,
  keyModalActive,
  type MoveCmd,
  mTouchInput,
  PITCH,
  scrFovScale,
  sUnlockAudio,
  vStopPitchDrift,
  YAW,
} from "./input/input_state.ts";
import {
  handleKeyDown,
  handleKeyUp,
  inClearAllStates,
  updateKeyboardLock,
} from "./input/keyboard.ts";
import {
  handleContextMenu,
  handleMouseDown,
  handleMouseMove,
  handleMouseUp,
  handlePointerLockError,
  handleWheel,
  in_rawmouse,
  inDropRawLock,
  inGetMenuSurface,
  inMouseMove,
  inResetPointerLock,
  m_filter,
  requestFullscreen,
  requestPointerLock,
} from "./input/mouse.ts";
import {
  handleBlur,
  handlePageHide,
  handlePointerLockChange,
  handlePopState,
  handleVisibilityChange,
  inArmBackGuard,
  inEndHidePause,
  inResetBackGuard,
  inSetAgentDriven,
  inSoundActivate,
} from "./input/page_focus.ts";
import {
  inXRButtons,
  inXRMove,
  inXRReleaseAll,
  xr_snapturn,
  xr_turnspeed,
} from "./input/xr_controls.ts";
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
  touchSetMenuCallback,
  touchShowMenu,
  touchShowSysBar,
} from "./touch/touch.ts";
import { teInit, teIsOpen } from "./touch/touch_editor.ts";
import {
  isXRActive,
  xrPollInput,
  xrSetSessionEndCallback,
  xrUpdateHUD,
} from "./webxr.ts";

const cvarRegisterVariable = (v: CvarDesc): void =>
  inWebPort.cvarRegisterVariable(v);
const cmdAddCommand = (n: string, fn: () => void): void =>
  inWebPort.cmdAddCommand(n, fn);
const cmdArgc = (): number => inWebPort.cmdArgc();
const cmdArgv = (i: number): string => inWebPort.cmdArgv(i);
const conPrintf = (...args: Parameters<typeof inWebPort.conPrintf>): void =>
  inWebPort.conPrintf(...args);

const cl_backspeed = {
  get value() {
    return inWebPort.cl_backspeed.value;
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

let eventWindow: EventSink | null = null; // window, or targetElement when there is no window (Deno tests)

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
  if (inputState.isQuest) return;

  touchExitFullscreen();
}

function inInitTouch(): void {
  // Always append touch UI to document.body for consistent positioning
  touchInit(document.body);
  touchSetMenuCallback(mTouchInput, inGetMenuSurface);
}

/** Switch between touch controls and mouse/pointer-lock controls. */
function inSetTouchMode(on: boolean): void {
  if (on === inputState.touchMode) return;

  inputState.touchMode = on;

  if (on) {
    // Leaving pointer lock to use the touchscreen is not a pause. Clear
    // what the mouse held now: the lock change arrives later, when a
    // finger may already be on the touch controls.
    if (
      inputState.pointerLocked && typeof document.exitPointerLock === "function"
    ) {
      inClearAllStates();
      inputState.suppressLockEscape = true;
      document.exitPointerLock();
    }

    inInitTouch();

    // inUpdateTouch shows the right overlay on the next frame
  } else {
    if (touchIsEnabled()) touchDisable();
    touchHideMenu();
    touchHideSysBar();
    inputState.mouseactive = inputState.pointerLocked;
  }
}

// Decide touch vs mouse per input event
function handlePointerDown(event: PointerEvent): void {
  if (!inputState.initialized) return;
  inResumeFromHide();

  if (event.pointerType === "touch" || event.pointerType === "pen") {
    inputState.gamepadHidTouch = false;
    inputState.gamepadLastActive = false;
    inSetTouchMode(true);
  } else if (event.pointerType === "mouse") {
    inSetTouchMode(false);
  }
}

function handlePointerMove(event: PointerEvent): void {
  if (!inputState.initialized || !inputState.touchMode) return;

  if (event.pointerType === "mouse" && (event.movementX || event.movementY)) {
    inSetTouchMode(false);
  }
}

function handleTouchStart(event: TouchEvent): void {
  if (!inputState.initialized) return;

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
  if (!inputState.initialized) return;

  const cls = inWebPort.cls;
  if (
    inputState.touchMode && _keyDest() === key_game && cls !== null &&
    cls.state === ca_connected &&
    !cls.demoplayback
  ) {
    requestFullscreen();
  }
}

/** @see WinQuake/in_win.c IN_Init */
export function inInit(element?: HTMLElement | null): void {
  inputState.noMouse = inWebPort.checkParm("-nomouse") !== 0;
  inputState.noJoy = inWebPort.checkParm("-nojoy") !== 0;
  inputState.targetElement = element ?? document.body;
  eventWindow = typeof window !== "undefined" ?
    window :
    inputState.targetElement;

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

  inputState.targetElement.addEventListener("mousemove", handleMouseMove);
  inputState.targetElement.addEventListener("mousedown", handleMouseDown);
  eventWindow.addEventListener("mouseup", handleMouseUp);
  inputState.targetElement.addEventListener("wheel", handleWheel, {
    passive: false,
  });
  inputState.targetElement.addEventListener("contextmenu", handleContextMenu);

  inResetPointerLock();
  document.addEventListener("pointerlockchange", handlePointerLockChange);
  document.addEventListener("pointerlockerror", handlePointerLockError);
  document.addEventListener("fullscreenchange", updateKeyboardLock);
  document.addEventListener("webkitfullscreenchange", updateKeyboardLock);

  // Pointer type decides touch vs mouse controls; capture so overlays can't hide it
  document.addEventListener("pointerdown", handlePointerDown, true);
  document.addEventListener("pointermove", handlePointerMove, true);

  // Add global touch handler for showing menu during demos
  inputState.targetElement.addEventListener("touchstart", handleTouchStart, {
    passive: false,
  });
  inputState.targetElement.addEventListener("touchend", handleTouchEnd);

  // Focus loss: release everything (vid_win.c AppActivate -> ClearAllStates)
  eventWindow.addEventListener("blur", handleBlur);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  eventWindow.addEventListener("pagehide", handlePageHide); // web-only autosave

  // Browser Back opens the menu once the user has interacted (web-only)
  inResetBackGuard();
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
  inputState.isQuest = /OculusBrowser|Quest/i.test(ua);
  const touchCapable = touchIsTouchCapable();
  inputState.touchMode = touchIsMobile();

  if (touchCapable || inputState.touchMode) {
    inInitTouch();
    if (inputState.touchMode) {
      conPrintf("Mobile device detected - touch controls available\n");
    }
  }

  xrSetSessionEndCallback(inXRReleaseAll);

  inputState.initialized = true;

  // a page opened in a background tab starts blocked
  if (document.visibilityState === "hidden") {
    inSoundActivate(false);
  }

  conPrintf("Browser input initialized\n");
}

/** @see WinQuake/in_win.c IN_Shutdown */
export function inShutdown(): void {
  if (!inputState.initialized) return;

  document.removeEventListener("keydown", handleKeyDown);
  document.removeEventListener("keyup", handleKeyUp);

  if (inputState.targetElement !== null) {
    inputState.targetElement.removeEventListener("mousemove", handleMouseMove);
    inputState.targetElement.removeEventListener("mousedown", handleMouseDown);
    inputState.targetElement.removeEventListener("wheel", handleWheel);
    inputState.targetElement.removeEventListener(
      "contextmenu",
      handleContextMenu,
    );
    inputState.targetElement.removeEventListener(
      "touchstart",
      handleTouchStart,
    );
    inputState.targetElement.removeEventListener("touchend", handleTouchEnd);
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

  if (
    inputState.pointerLocked && typeof document.exitPointerLock === "function"
  ) {
    document.exitPointerLock();
  }

  xrSetSessionEndCallback(null);

  inputState.mouseactive = false;
  inputState.initialized = false;
  inDropRawLock();
  updateKeyboardLock();
}

/**
 * in_win.c reads joystick buttons here. The browser port polls XR controller
 * or gamepad buttons, which must work in menus and on the title console too
 * (inMove only runs once signed on).
 * @see WinQuake/in_win.c IN_Commands
 */
export function inCommands(): void {
  if (!inputState.initialized) return;

  if (inputState.resumeDue) inEndHidePause();

  // Ironwail IN_DeactivateForMenu: free the cursor while a menu is up, so
  // it can point at menu items. The menu requests the lock again when it
  // returns to the game. The browser drops the lock itself on Escape,
  // except under keyboard lock in fullscreen and when a bound key toggles
  // the menu.
  if (
    _keyDest() === key_menu && inputState.pointerLocked &&
    !isXRActive() && typeof document.exitPointerLock === "function"
  ) {
    document.exitPointerLock();
  }

  // the same for a program that wants the cursor (setcursormode)
  if (
    _keyDest() === key_game && inputState.pointerLocked &&
    inWebPort.csqcCursor() &&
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

/** @see WinQuake/in_win.c Force_CenterView_f */
function inForceCenterView(): void {
  const cl = inWebPort.cl;
  if (cl !== null) cl.viewangles[PITCH] = 0;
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

/**
 * Request pointer lock from a user gesture context (e.g. menu selection).
 * Only applies with mouse controls; touch mode uses fullscreen instead.
 */
export function inRequestPointerLock(): void {
  if (!inputState.touchMode) {
    requestPointerLock();
  }
}

/** Returns true while touch controls are in use */
export function inIsMobile(): boolean {
  return inputState.touchMode;
}

/**
 * Update touch control state based on keyDest, and apply the aim assist
 * level (in every input mode). Should be called each frame.
 */
export function inUpdateTouch(): void {
  touchAimAssistFrame();

  if (!inputState.touchMode) {
    touchArea.active = false;
    return;
  }

  touchFrame();

  // A new game starts with the touch overlay, even if a pad hid it last time
  const cls = inWebPort.cls;
  if (cls === null || cls.state !== ca_connected) {
    inputState.gamepadHidTouch = false;
  }
  touchArea.active = !inputState.gamepadHidTouch;
  touchArea.leftHanded = touch_lefthanded.value !== 0;
  touchArea.editingLayout = teIsOpen();

  if (_keyDest() === key_menu || keyModalActive()) {
    // In menu, or a yes/no prompt over the game (sv_autoload 1), which is
    // answered by tapping it - hide game controls, show menu controls
    if (touchIsEnabled()) {
      touchDisable();
      inputState.mouseactive = false;
    }

    touchShowMenu();
  } else if (
    _keyDest() === key_game && cls !== null && cls.state === ca_connected &&
    !cls.demoplayback
  ) {
    // In game (not demo, actually connected) - show game controls, hide menu controls
    // unless a gamepad took over (gamepadHidTouch)
    if (inputState.gamepadHidTouch) {
      if (touchIsEnabled()) {
        touchDisable();
        inputState.mouseactive = false;
      }
    } else if (!touchIsEnabled()) {
      touchEnable();
      inputState.mouseactive = true;
    }

    touchHideMenu();
  } else if (_keyDest() === key_game && cls !== null && cls.demoplayback) {
    // Demo playback - hide game controls, show menu overlay
    // Tapping calls mTouchInput, which toggles the menu directly
    if (touchIsEnabled()) {
      touchDisable();
      inputState.mouseactive = false;
    }

    touchShowMenu();
  } else {
    // Console or chat - hide the game controls, keep Back and the
    // on-screen keyboard button (there is no other way out or to type)
    if (touchIsEnabled()) {
      touchDisable();
      inputState.mouseactive = false;
    }

    touchHideMenu();
    touchShowSysBar();
  }
}

export const inWebDriver: Pick<InputDriver, "move" | "setAgentDriven"> = {
  move: inMove,
  setAgentDriven: inSetAgentDriven,
};
