/// <reference lib="dom" />
// Origin: Icaro
// Menus and the console: taps and drags, and the Back / keyboard bar

import { inWebPort } from "../../ports/in_web_port.ts";
import { touchPort } from "../../ports/touch_port.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
} from "../../key_codes.ts";
import { touchState } from "./touch_state.ts";
import {
  keepPressFromGame,
  makeDiv,
  NO_EL,
  pressKey,
  SYS_BUTTON_CSS,
  TOUCH_STYLE,
} from "./touch_dom.ts";
import { gyroRequestPermission } from "./touch_gyro.ts";

let menuOverlay: HTMLElement = NO_EL;
let menuShown = false; // the menu overlay takes taps (touchShowMenu)
/** (x, y, surface width, surface height) */
type MenuTouchCallback = (
  x: number,
  y: number,
  w: number,
  h: number,
) => void;
let menuTouchCallback: MenuTouchCallback | null = null;
let menuSurfaceGetter: (() => HTMLElement | null) | null = null; // returns the element the menu is drawn into

// Menu touch (tap to select, drag to send arrow keys)
const MENU_DRAG_STEP = 24; // px of drag per arrow key
let menuTouch: number | null = null;
let menuDragging = false;
let menuDragAxis = 0; // 0 = undecided, 1 = horizontal, 2 = vertical
const menuTouchStart = { x: 0, y: 0 };
const menuTouchStep = { x: 0, y: 0 };

// The Back / keyboard bar's elements (null until touchCreateSysBar)
let sysBar: HTMLElement = NO_EL;
let backButton: HTMLElement = NO_EL;
let keyboardButton: HTMLElement = NO_EL;
let keyboardInput: HTMLInputElement = null!; // (see NO_EL)

/** Create fullscreen touch area for menu tap-to-select */
export function touchCreateMenuUI(container: HTMLElement): void {
  menuOverlay = makeDiv(
    "touch-menu-controls",
    `
		position: fixed;
		inset: 0;
		display: none;
		z-index: 199;
		pointer-events: auto;
		touch-action: none;
	`,
  );

  menuOverlay.addEventListener("pointerdown", onMenuPointerDown);
  menuOverlay.addEventListener("pointermove", onMenuPointerMove);
  menuOverlay.addEventListener("pointerup", onMenuPointerUp);
  menuOverlay.addEventListener("pointercancel", onMenuPointerLost);
  menuOverlay.addEventListener("lostpointercapture", onMenuPointerLost);
  // iOS needs this against zoom, the loupe and the back-swipe
  menuOverlay.addEventListener("touchstart", (e) => e.preventDefault(), {
    passive: false,
  });
  // touchend is a user activation: if the tap just switched gyro aiming on,
  // iOS can show its motion permission prompt now
  menuOverlay.addEventListener("touchend", gyroRequestPermission);
  menuOverlay.addEventListener("touchend", onMenuTouchEnd);
  container.appendChild(menuOverlay);
}

/**
 * Back (Escape) and keyboard buttons, shown in menus, the console and chat,
 * where there is no keyboard to press Escape or type with. The keyboard button
 * focuses an off-screen text field, whose input is forwarded as Quake keys.
 */
export function touchCreateSysBar(container: HTMLElement): void {
  sysBar = makeDiv(
    "touch-sysbar",
    `
		position: fixed;
		top: calc(env(safe-area-inset-top, 0px) + 10px);
		right: calc(env(safe-area-inset-right, 0px) + 10px);
		display: none;
		gap: 8px;
		z-index: 201;
		pointer-events: none;
	`,
  );

  backButton = makeSysButton("touch-back", "← Back");
  keyboardButton = makeSysButton("touch-keyboard", "⌨");
  typeof keyboardButton.setAttribute === "function" &&
    keyboardButton.setAttribute("aria-label", "Keyboard");
  sysBar.appendChild(backButton);
  sysBar.appendChild(keyboardButton);

  // No preventDefault: the tap must stay a click, which is what lets
  // focus() open the soft keyboard on iOS
  backButton.addEventListener("click", () => {
    touchPort.sUnlockAudio();
    touchHideKeyboard();
    pressKey(K_ESCAPE);
  });
  keyboardButton.addEventListener("click", touchToggleKeyboard);

  keyboardInput = document.createElement("input");
  keyboardInput.id = "touch-keyboard-input";
  keyboardInput.type = "text";
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("aria-label", "Text to send to the game");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("autocapitalize", "off");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("autocomplete", "off");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("autocorrect", "off");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("spellcheck", "false");
  typeof keyboardInput.setAttribute === "function" &&
    keyboardInput.setAttribute("enterkeyhint", "send");
  // 16px stops iOS zooming in on focus; off-screen but focusable
  keyboardInput.style.cssText = `
		position: fixed;
		left: -1000px;
		top: 0;
		width: 10px;
		height: 10px;
		font-size: 16px;
		opacity: 0;
	`;
  keyboardInput.addEventListener("input", onKeyboardInput);
  keyboardInput.addEventListener("keydown", onKeyboardKeyDown);

  container.appendChild(sysBar);
  container.appendChild(keyboardInput);

  const style = document.createElement("style");
  style.textContent = TOUCH_STYLE;
  document.head?.appendChild(style);
}

// A button that leaves the focus where it is: one that took it on a tap would
// close the soft keyboard before its click could see the field focused
function makeSysButton(id: string, text: string): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.id = id;
  el.style.cssText = SYS_BUTTON_CSS + "margin: 0;";
  el.textContent = text;
  el.addEventListener("mousedown", (e) => e.preventDefault());
  keepPressFromGame(el);
  return el;
}

// ON-SCREEN KEYBOARD
//
// Mobile keyboards often send keydown with key "Unidentified", so text comes
// from the input event and the field is emptied after each one. Enter and
// Backspace on an empty field only arrive as keydown.

/** The "input" event as the on-screen keyboard fires it (an InputEvent) */
type KeyboardInputEvent = Event & { inputType?: string; data?: string | null };

function onKeyboardInput(e: KeyboardInputEvent): void {
  const type = e.inputType ?? "";
  if (type.startsWith("delete")) {
    pressKey(K_BACKSPACE);
  } else if (type === "insertLineBreak") {
    pressKey(K_ENTER);
  } else {
    const text = e.data != null ? e.data : keyboardInput.value;
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code >= 32 && code < 127) pressKey(code);
    }
  }

  keyboardInput.value = "";
}

function onKeyboardKeyDown(e: KeyboardEvent): void {
  if (e.key === "Enter") {
    // an input method's Enter ends the composition, not the line
    if (e.isComposing) return;
    e.preventDefault();
    pressKey(K_ENTER);
  } else if (e.key === "Backspace" && keyboardInput.value === "") {
    e.preventDefault();
    pressKey(K_BACKSPACE);
  } else if (e.key === "Escape") {
    e.preventDefault();
    touchHideKeyboard();
    pressKey(K_ESCAPE);
  }
}

function touchToggleKeyboard() {
  if (keyboardInput === null) return;
  touchPort.sUnlockAudio();

  if (touchKeyboardShown()) {
    keyboardInput.blur();
  } else {
    keyboardInput.value = "";
    keyboardInput.focus();
  }
}

// iOS opens the keyboard for a focus() in touchend, which follows the tap's
// pointerup
let keyboardWanted = false;

/** For a menu row that takes typing: opens the keyboard as the finger lifts */
export function touchShowKeyboard(): void {
  keyboardWanted = menuShown;
}

function onMenuTouchEnd(): void {
  if (!keyboardWanted) return;
  keyboardWanted = false;
  keyboardInput.value = "";
  keyboardInput.focus();
}

/** Whether typing, Enter included, comes from the on-screen keyboard */
export function touchKeyboardShown(): boolean {
  return keyboardInput !== null && typeof document !== "undefined" &&
    document.activeElement === keyboardInput;
}

function touchHideKeyboard() {
  if (touchKeyboardShown()) keyboardInput.blur();
}

// Menu touch handlers
//
// A tap (released without dragging) selects the menu item under the finger.
// Dragging sends arrow keys, one per MENU_DRAG_STEP pixels along the first
// axis moved: up/down moves the cursor, left/right adjusts sliders and
// options. The menus only take taps, so drags go through keyEvent.

function onMenuPointerDown(e: PointerEvent): void {
  // The mouse reaches the menu through input/mouse.ts
  if (e.pointerType === "mouse") return;
  e.preventDefault();

  // Unlock audio on first user gesture
  touchPort.sUnlockAudio();
  keyboardWanted = false;

  // (a primary pointer is the only one down: an older one's end was lost)
  if (menuTouch !== null && !e.isPrimary) return;

  menuTouch = e.pointerId;
  menuDragging = false;
  menuDragAxis = 0;
  menuTouchStart.x = e.clientX;
  menuTouchStart.y = e.clientY;
  menuTouchStep.x = e.clientX;
  menuTouchStep.y = e.clientY;
}

function onMenuPointerMove(touch: PointerEvent): void {
  if (touch.pointerId !== menuTouch) return;

  if (menuDragAxis === 0) {
    const dx = Math.abs(touch.clientX - menuTouchStart.x);
    const dy = Math.abs(touch.clientY - menuTouchStart.y);
    if (dx < MENU_DRAG_STEP && dy < MENU_DRAG_STEP) return;
    menuDragAxis = dx >= dy ? 1 : 2;
    menuDragging = true;
    // the arrow keys would be bound: a drag ends the wait for a key, as a tap
    if (inWebPort.menuBindGrab()) {
      menuTouch = null;
      pressKey(K_ESCAPE);
      return;
    }
  }

  if (menuDragAxis === 1) {
    while (touch.clientX - menuTouchStep.x >= MENU_DRAG_STEP) {
      pressKey(K_RIGHTARROW);
      menuTouchStep.x += MENU_DRAG_STEP;
    }

    while (menuTouchStep.x - touch.clientX >= MENU_DRAG_STEP) {
      pressKey(K_LEFTARROW);
      menuTouchStep.x -= MENU_DRAG_STEP;
    }
  } else {
    while (touch.clientY - menuTouchStep.y >= MENU_DRAG_STEP) {
      pressKey(K_DOWNARROW);
      menuTouchStep.y += MENU_DRAG_STEP;
    }

    while (menuTouchStep.y - touch.clientY >= MENU_DRAG_STEP) {
      pressKey(K_UPARROW);
      menuTouchStep.y -= MENU_DRAG_STEP;
    }
  }
}

function onMenuPointerLost(e: PointerEvent): void {
  if (e.pointerId === menuTouch) menuTouch = null;
}

function onMenuPointerUp(touch: PointerEvent): void {
  if (touch.pointerId !== menuTouch) return;

  menuTouch = null;

  if (menuDragging || menuTouchCallback == null) return;

  // Tap: pass coordinates relative to the surface the menu is drawn into
  const rect = touchSurfaceRect();
  menuTouchCallback(
    touch.clientX - rect.left,
    touch.clientY - rect.top,
    rect.width,
    rect.height,
  );
}

/** The box of the canvas the menus and the HUD are drawn into, else the page's */
export function touchSurfaceRect(): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const surface = menuSurfaceGetter !== null ? menuSurfaceGetter() : null;
  if (
    surface != null &&
    typeof surface.getBoundingClientRect === "function"
  ) {
    return surface.getBoundingClientRect();
  }
  return {
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

/** Show menu touch overlay (and the Back / keyboard bar) */
export function touchShowMenu(): void {
  if (!touchState.initialized || menuOverlay === NO_EL) return;

  menuOverlay.style.display = "block";
  menuShown = true;
  touchShowSysBar();
}

/** Hide menu touch overlay */
export function touchHideMenu(): void {
  if (!touchState.initialized || menuOverlay === NO_EL) return;

  menuOverlay.style.display = "none";
  menuShown = false;
}

/**
 * True while the menu overlay is up, so menu input comes from taps
 * (the menus size and confirm their rows for fingers then)
 */
export function touchMenuShown(): boolean {
  return menuShown;
}

// touchShowSysBar / touchHideSysBar
//
// The Back / keyboard bar on its own, for the console and chat
export function touchShowSysBar(): void {
  if (!touchState.initialized || sysBar === NO_EL) return;
  sysBar.style.display = "flex";
}

export function touchHideSysBar(): void {
  if (!touchState.initialized || sysBar === NO_EL) return;
  sysBar.style.display = "none";
  touchHideKeyboard();
}

/**
 * Set the callback function for menu touch events
 * Callback receives (touchX, touchY, surfaceWidth, surfaceHeight), relative to
 * the element returned by getSurface (the canvas the menu is drawn into)
 */
export function touchSetMenuCallback(
  callback: MenuTouchCallback | null,
  getSurface?: (() => HTMLElement | null) | null,
): void {
  menuTouchCallback = callback;
  menuSurfaceGetter = getSurface ?? null;
}

/** Forgets the finger on the menu (focus loss) */
export function touchMenuRelease(): void {
  menuTouch = null;
}
