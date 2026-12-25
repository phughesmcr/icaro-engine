/// <reference lib="dom" />
// Origin: WinQuake/in_win.c; QuakeSpasm Quake/in_sdl.c; Ironwail Quake/in_sdl.c
// The mouse: pointer lock, buttons, the wheel, the cursor over a menu, and the
// movement a frame takes

import {
  ca_connected,
  CSIE_MOUSEABS,
  CSIE_MOUSEDELTA,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  key_game,
  key_menu,
} from "../../key_codes.ts";
import { inWebPort } from "../../ports/in_web_port.ts";
import { URL_SAFE } from "../../trust.ts";
import { vidState } from "../../vid_state.ts";
import {
  touchEnable,
  touchIsEnabled,
  touchRequestFullscreen,
} from "../touch/touch.ts";
import {
  _keyDest,
  inLookHeld,
  inputState,
  keyEvent,
  keyModalActive,
  mTouchInput,
  scrFovScale,
  sUnlockAudio,
} from "./input_state.ts";

const conPrintf = (...args: Parameters<typeof inWebPort.conPrintf>): void =>
  inWebPort.conPrintf(...args);
// The menu maps x, y on a w x h surface to its 320x200 space, so the size
// must reach it: without it the menu cursor became NaN.
const mMouseButton = (x: number, y: number, w: number, h: number): void =>
  inWebPort.mMouseButton(x, y, w, h);
const mMousemove = (x: number, y: number, w: number, h: number): void =>
  inWebPort.mMousemove(x, y, w, h);
const sensitivity = {
  get value() {
    return inWebPort.sensitivity.value;
  },
};

// Mouse state (replaces DirectInput mouse in in_win.c)
let mouseX = 0;
let mouseY = 0;
let oldMouseX = 0;
let oldMouseY = 0;
let mxAccum = 0;
let myAccum = 0;
const _mouseMove = { mx: 0, my: 0 }; // returned by inMouseMove (no per-frame allocation)

// Mouse buttons we have sent down, one bit per browser button number
// (MouseEvent.button: 0 K_MOUSE1, 1 K_MOUSE3, 2 K_MOUSE2, 3 K_MOUSE4,
// 4 K_MOUSE5). Replaces mouse_oldbuttonstate from in_win.c.
let mouseButtonState = 0;

// Web-only: some browsers with a mouse-like pointer never grant pointer lock
// (Samsung TV browsers fire pointerlockerror for every request). Once two
// requests in a row are refused before any lock has worked, clicks ask for
// fullscreen instead, which those browsers do allow. One refusal may be
// transient (an unfocused page), and a refusal after a lock has worked
// (e.g. Chrome's cooldown after Escape) changes nothing. A raw request
// (in_rawmouse) is counted from its promise instead of the event.
let pointerLockRefusals = 0;
let pointerLockUnavailable = false;

// Web-only: in_rawmouse 1 asks for pointer lock with unadjustedMovement, so
// mouse look gets raw device counts with no OS pointer acceleration, as
// SDL's relative mouse mode gives Ironwail. Neither Ironwail nor QuakeSpasm
// has a cvar for it; the name follows the in_ prefix of input settings.
// Off by default: raw counts feel different at the same sensitivity, and
// browsers that don't support it fall back to a normal lock anyway.
// Takes effect at the next lock.
export const in_rawmouse = {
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

export function requestPointerLock(): void {
  if (
    inputState.pointerLocked || inputState.isQuest || inputState.touchMode ||
    inputState.targetElement == null
  ) return;
  // the program asked for the cursor (setcursormode); it asks again by
  // setting the mode back, and the next click locks
  if (inWebPort.csqcCursor()) return;

  if (pointerLockUnavailable) {
    // Only reached from a user gesture, which fullscreen also needs
    requestFullscreen();
    return;
  }

  if (inputState.targetElement.requestPointerLock == null) return;

  if (in_rawmouse.value !== 0 && rawMouseUnsupported === false) {
    // A click while a raw request is unsettled waits for it: a second
    // request couldn't tell whose pointerlockerror is whose
    if (rawMouseRequest === null) requestRawPointerLock();
    return;
  }

  // Chrome returns a promise that rejects if the request is refused
  // (e.g. no user activation, or the user just pressed Escape).
  const result = inputState.targetElement.requestPointerLock();
  if (result != null && typeof result.catch === "function") {
    result.catch(() => {});
  }
}

// Pointer lock with unadjustedMovement (in_rawmouse). Chrome rejects the
// promise with NotSupportedError where the platform can't give raw input;
// then ask again without it, still within the click's user activation.
// Browsers that return no promise ignore the option and lock normally.
function requestRawPointerLock(): void {
  const element = inputState.targetElement!; // requestPointerLock checked it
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
      if (inputState.initialized && inputState.targetElement === element) {
        requestPointerLock();
      }
      return;
    }

    // Refused for another reason: count it, once, like any refusal
    pointerLockRefused();
  });
}

export function requestFullscreen(): void {
  if (inputState.isQuest) return;

  touchRequestFullscreen();
}

// cvars (matching in_win.c)
export const m_filter = {
  name: "m_filter",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

// STATE CLEARING (vid_win.c ClearAllStates / in_win.c IN_ClearStates)

/** @see WinQuake/in_win.c IN_ClearStates */
export function inClearStates(): void {
  mxAccum = 0;
  myAccum = 0;
  oldMouseX = 0;
  oldMouseY = 0;
  mouseButtonState = 0;
}

// Tell a client program that holds the cursor where the pointer is (CSIE_MOUSEABS,
// in CSS pixels on the surface). False when none holds it, so the caller goes on.
function csqcSendCursor(event: MouseEvent): boolean {
  if (
    _keyDest() !== key_game || inputState.pointerLocked ||
    inputState.touchMode ||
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

export function handleMouseMove(event: MouseEvent): void {
  if (!inputState.initialized) return;

  // Ironwail in_sdl.c: SDL_MOUSEMOTION calls M_Mousemove in menus. The
  // cursor is free there (inCommands drops pointer lock), so pass its
  // position on the menu surface.
  if (
    _keyDest() === key_menu && !inputState.pointerLocked &&
    !inputState.touchMode
  ) {
    inMenuMousemove(event, false);
    return;
  }

  // QuakeSpasm-Spiked in_sdl.c: a program that holds the cursor is told
  // where it is (CSQC_InputEvent's CSIE_MOUSEABS)
  if (csqcSendCursor(event)) return;

  if (!inputState.mouseactive) return;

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
export function inGetMenuSurface(): HTMLElement {
  const canvas = vidState.renderer?.domElement;
  if (canvas != null && "getBoundingClientRect" in canvas) {
    return canvas as HTMLElement;
  }
  // only reached once inInit has set targetElement
  return inputState.targetElement!;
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

export function handleMouseDown(event: MouseEvent): void {
  if (!inputState.initialized) return;

  // Unlock audio on first user gesture
  sUnlockAudio();
  inputState.gamepadLastActive = false;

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
    _keyDest() === key_menu && !inputState.touchMode &&
    !inputState.pointerLocked &&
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
  if (inputState.touchMode) {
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
      inputState.mouseactive = true;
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
export function handleMouseUp(event: MouseEvent): void {
  if (!inputState.initialized) return;
  inputState.gamepadLastActive = false;

  const qkey = mouseButtonToKey(event.button);
  if (qkey === 0) return;

  // Back and forward: see handleMouseDown
  if (qkey === K_MOUSE4 || qkey === K_MOUSE5) event.preventDefault();

  const bit = 1 << event.button;
  if ((mouseButtonState & bit) === 0) return; // went down in a menu, or before a clear

  mouseButtonState &= ~bit;
  keyEvent(qkey, false);
}

export function handleWheel(event: WheelEvent): void {
  if (!inputState.initialized) return;
  inputState.gamepadLastActive = false;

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

// See pointerLockUnavailable. The error follows the request within the
// click's user activation, so fullscreen can still be requested here.
// Raw requests (in_rawmouse) are counted from their promise instead.
export function handlePointerLockError(): void {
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
  if (inputState.pointerLockWorked || inputState.touchMode) return;

  pointerLockRefusals++;
  if (pointerLockRefusals < 2) return;

  pointerLockUnavailable = true;
  requestFullscreen();
}

/** Forgets the raw request in flight, and the errors it would still fire */
export function inDropRawLock(): void {
  rawMouseRequest = null;
  rawLockErrorsToSkip = 0;
}

/** Forgets what the browser has granted and refused so far (inInit) */
export function inResetPointerLock(): void {
  inputState.pointerLockWorked = false;
  pointerLockRefusals = 0;
  pointerLockUnavailable = false;
  rawMouseUnsupported = false;
  inDropRawLock();
}

export function handleContextMenu(event: Event): void {
  event.preventDefault();
}

/**
 * Called every frame to get mouse movement.
 * Returns accumulated movement since last call.
 * @see WinQuake/in_win.c IN_MouseMove
 */
export function inMouseMove(): { mx: number; my: number } {
  if (!inputState.mouseactive || inputState.noMouse) {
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
