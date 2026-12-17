/// <reference lib="dom" />
// Origin: Icaro
// The touch controls' elements and the helpers that build and drive them

import { touchPort } from "../../ports/touch_port.ts";
import { vidIsTouchPrimary } from "../video.ts";
import { touch_haptics } from "./touch_cvars.ts";

// UI elements. Each is null until touchCreateUI (touchInit) makes it, and
// every use is behind touchInit's `initialized` (or its own null check), so
// they are typed as present: `null!` is C's unchecked pointer (NO_EL).
export const NO_EL: HTMLElement = null!;

/** The game controls' elements */
export const touchEls: {
  overlay: HTMLElement;
  moveZone: HTMLElement;
  lookArea: HTMLElement;
  pauseButton: HTMLElement;
  wheel: HTMLElement;
  /** Reads the safe-area insets for the HUD lift */
  insetProbe: HTMLElement;
} = {
  overlay: NO_EL,
  moveZone: NO_EL,
  lookArea: NO_EL,
  pauseButton: NO_EL,
  wheel: NO_EL,
  insetProbe: NO_EL,
};

/**
 * True on touch-first devices (vidIsTouchPrimary). Touchscreen laptops and
 * tablets with a trackpad return false; web_input.ts switches to touch controls
 * when they are actually touched.
 */
export function touchIsMobile(): boolean {
  if (typeof matchMedia === "function") {
    return vidIsTouchPrimary((query) => matchMedia(query));
  }

  if (typeof navigator === "undefined") return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent ?? "",
  );
}

/** True if the device has a touchscreen at all */
export function touchIsTouchCapable(): boolean {
  if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) {
    return true;
  }
  return typeof window !== "undefined" && "ontouchstart" in window;
}

// UI CREATION

export function makeDiv(id: string | null, css: string): HTMLElement {
  const el = document.createElement("div");
  if (id !== null && id !== "") el.id = id;
  el.style.cssText = css;
  return el;
}

export const BUTTON_CSS = `
	position: absolute;
	border-radius: 50%;
	pointer-events: auto;
	touch-action: none;
	user-select: none;
	-webkit-user-select: none;
	-webkit-touch-callout: none;
	display: flex;
	align-items: center;
	justify-content: center;
	font-family: sans-serif;
	font-weight: bold;
	color: rgba(255, 255, 255, 0.85);
	box-sizing: border-box;
`;

export const SYS_BUTTON_CSS = `
	pointer-events: auto;
	touch-action: manipulation;
	user-select: none;
	-webkit-user-select: none;
	min-width: 48px;
	height: 40px;
	padding: 0 12px;
	border-radius: 8px;
	background: rgba(0, 0, 0, 0.45);
	border: 1px solid rgba(255, 255, 255, 0.35);
	color: rgba(255, 255, 255, 0.85);
	font-family: sans-serif;
	font-size: 15px;
	display: flex;
	align-items: center;
	justify-content: center;
`;

// Hover and pressed for the DOM buttons, which inline styles can't say
export const TOUCH_STYLE = `
@media (hover: hover) {
  #touch-sysbar button:hover, #touch-portrait button:hover {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.12); } }
#touch-sysbar button:active, #touch-portrait button:active {
  box-shadow: inset 0 0 0 100em rgba(255, 255, 255, 0.25); }
`;

// Browsers send a mousedown before a tap's click, and web_input.ts listens for
// it on the body. Without this a tap on a page button is also a MOUSE1 press:
// in a menu it counts as a tap outside the rows, which is Escape.
export function keepPressFromGame(el: HTMLElement): void {
  el.addEventListener("mousedown", (e) => e.stopPropagation());
}

export function findTouch(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) {
    if (list[i].identifier === id) return list[i];
  }

  return null;
}

export function pressKey(key: number): void {
  touchPort.keyEvent(key, true);
  touchPort.keyEvent(key, false);
}

export function haptic(ms: number): void {
  if (touch_haptics.value === 0 || typeof navigator === "undefined") return;
  if (typeof navigator.vibrate !== "function") return; // iOS has none
  // Chrome logs an error for vibrate before the first real tap
  if (
    navigator.userActivation !== undefined &&
    !navigator.userActivation.hasBeenActive
  ) {
    return;
  }
  navigator.vibrate(ms);
}
