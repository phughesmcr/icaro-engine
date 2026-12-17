/// <reference lib="dom" />
// Origin: Icaro
// Touch controls for mobile devices
//
// In game: a floating move stick on the left, drag-to-look on the
// right, FIRE and JUMP buttons that also aim while held, DOWN (swim down),
// weapon next/prev (hold WPN▶ for a weapon wheel) and a menu button, with a
// row of SAVE, LOAD, CON and CHAT beside it. Optional gyro aiming. Mirrored
// with touch_lefthanded.
// In menus and the console: tap-to-select, drag for arrow keys, and a small
// bar with Back and an on-screen keyboard button.
//
// This module starts and stops the controls and is what the rest of the engine
// imports; the parts are the touch_*.ts files beside it.

import type { InputDriver } from "../../ports/input_port.ts";
import { wakeLockHold, wakeLockRelease } from "../wake_lock.ts";
import { touchState } from "./touch_state.ts";
import { runLockCreate } from "./touch_runlock.ts";
import { hintsCreate, hintsFrame } from "./touch_hints.ts";
import { touchReleasePointers, touchRouterListen } from "./touch_router.ts";
import { BUTTON_CSS, makeDiv, touchEls } from "./touch_dom.ts";
import { customButtons, holdButtons, tapButtons } from "./touch_controls.ts";
import { onFullscreenChange, touchExitFullscreen } from "./touch_fullscreen.ts";
import { gyroStop, gyroUpdate, touchGyroFrame } from "./touch_gyro.ts";
import { stickCreate, stickFrame, touchResetJoystick } from "./touch_stick.ts";
import {
  touchWheelClose,
  touchWheelFrame,
  WHEEL_NAMES,
  wheelSlotEls,
} from "./touch_wheel.ts";
import { touchReleaseCustom, touchReleaseHold } from "./touch_buttons.ts";
import {
  touchLayoutBar,
  touchUpdateBar,
  touchUpdateNotifyTop,
} from "./touch_bar.ts";
import {
  touchCreateMenuUI,
  touchCreateSysBar,
  touchHideSysBar,
  touchKeyboardShown,
  touchMenuRelease,
  touchMenuShown,
  touchShowKeyboard,
} from "./touch_menu.ts";
import {
  touchCreatePortraitPrompt,
  touchUpdatePortraitPrompt,
} from "./touch_portrait.ts";
import {
  touchLayout,
  touchLayoutFrame,
  touchReadInsets,
} from "./touch_place.ts";
import { touchUpright } from "./touch_cvars.ts";

export {
  touch_aimassist,
  touch_gyro,
  touch_gyro_deadzone,
  touch_gyro_sensitivity,
  touch_gyro_smooth,
  touch_haptics,
  touch_lefthanded,
  touch_look_accel,
  touch_look_screen,
  touch_opacity,
  touch_sensitivity,
  touch_size,
  touchLayoutMirrored,
  touchLayoutScale,
  touchRegisterCvars,
} from "./touch_cvars.ts";
export { touchIsMobile, touchIsTouchCapable } from "./touch_dom.ts";
export type { EditTarget } from "./touch_controls.ts";
export {
  LOOK_ACCEL_MAX,
  LOOK_ACCEL_SPEED,
  LOOK_SCREEN_MAX,
  LOOK_SCREEN_REF,
  touchGetLookDelta,
  touchLookGain,
  touchLookScreenScale,
} from "./touch_look.ts";
export { touchGetMoveInput, touchSetJoystick } from "./touch_stick.ts";
export {
  touchWheelSelect,
  touchWheelSlotAt,
  touchWheelWeapons,
} from "./touch_wheel.ts";
export { gyroFilter, gyroModeActive } from "./touch_gyro.ts";
export {
  touchExitFullscreen,
  touchRequestFullscreen,
} from "./touch_fullscreen.ts";
export { touchBarScale, touchButtonsVisible } from "./touch_bar.ts";
export {
  touchHideMenu,
  touchHideSysBar,
  touchMenuShown,
  touchSetMenuCallback,
  touchShowMenu,
  touchShowSysBar,
} from "./touch_menu.ts";
export {
  touchEditTargets,
  touchRelayout,
  touchShownButton,
} from "./touch_place.ts";
export { touchAimAssistFrame } from "./touch_aim_assist.ts";

function touchCreateUI(container: HTMLElement): void {
  touchEls.overlay = makeDiv(
    "touch-controls",
    `
		position: fixed;
		inset: 0;
		pointer-events: none;
		z-index: 200;
		display: none;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
	`,
  );

  // The stick's side of the screen
  touchEls.moveZone = makeDiv(
    "touch-move",
    `
		position: absolute;
		top: 0;
		width: 45%;
		height: 100%;
		pointer-events: auto;
		touch-action: none;
	`,
  );

  // Look area (the rest of the screen, under the buttons)
  touchEls.lookArea = makeDiv(
    "touch-look",
    `
		position: absolute;
		top: 0;
		width: 55%;
		height: 100%;
		pointer-events: auto;
		touch-action: none;
	`,
  );

  touchEls.overlay.appendChild(touchEls.moveZone);
  touchEls.overlay.appendChild(touchEls.lookArea);
  const stick = stickCreate();
  runLockCreate();

  for (const b of holdButtons) {
    b.el = makeDiv(b.id, BUTTON_CSS);
    b.el.textContent = b.label;
    touchEls.overlay.appendChild(b.el);
  }

  for (const b of tapButtons) {
    b.el = makeDiv(b.id, BUTTON_CSS);
    b.el.textContent = b.label;
    touchEls.overlay.appendChild(b.el);
  }

  touchEls.wheel = makeDiv(
    "touch-weapon-wheel",
    `
		position: fixed;
		left: 0;
		top: 0;
		width: 0;
		height: 0;
		pointer-events: none;
		display: none;
	`,
  );

  for (let i = 0; i < 8; i++) {
    const el = makeDiv(
      "touch-wheel-" + (i + 1),
      BUTTON_CSS + `
			background: rgba(0, 0, 0, 0.55);
			border: 2px solid rgba(255, 255, 255, 0.6);
			font-size: 14px;
		`,
    );
    el.textContent = WHEEL_NAMES[i];
    touchEls.wheel.appendChild(el);
    wheelSlotEls.push(el);
  }

  touchEls.overlay.appendChild(touchEls.wheel);

  touchEls.pauseButton = makeDiv(
    "touch-pause",
    BUTTON_CSS + `
		border-radius: 8px;
	`,
  );
  touchEls.pauseButton.textContent = "❙❙";
  touchEls.overlay.appendChild(touchEls.pauseButton);
  hintsCreate(stick);

  // Never shown: its padding is the safe-area insets, which only CSS can read
  touchEls.insetProbe = makeDiv(
    "touch-inset-probe",
    `
		position: absolute;
		visibility: hidden;
		pointer-events: none;
		padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
	`,
  );
  touchEls.overlay.appendChild(touchEls.insetProbe);

  container.appendChild(touchEls.overlay);

  touchCreateMenuUI(container);
  touchCreateSysBar(container);
  touchCreatePortraitPrompt(container);

  touchLayout();
}

// The portrait prompt and the button bar depend on the window size
function touchOnResize() {
  touchUpdatePortraitPrompt();
  touchReadInsets(); // a phone turned end for end keeps its size, not its notch
  touchLayoutBar();
}

/**
 * Release FIRE/JUMP if touch is holding them, reset the stick and look
 * tracking. Called by touchDisable and on focus loss.
 */
export function touchReleaseButtons(): void {
  touchReleasePointers();
  for (const b of holdButtons) touchReleaseHold(b);
  for (const b of customButtons) touchReleaseCustom(b);
  touchWheelClose();
  touchResetJoystick();
  touchState.lookTouch = null;
  touchState.lookYaw = 0;
  touchState.lookPitch = 0;
  touchMenuRelease();
}

let turnedUpright = false; // the screen, as of the last frame

/**
 * Called every frame: re-lays out the controls and starts or stops the gyro
 * when the touch cvars change (from the menu or the console)
 */
export function touchFrame(): void {
  if (!touchState.initialized) return;

  // A turned screen moves every control from under the fingers: let go of all
  if (touchUpright() !== turnedUpright) {
    turnedUpright = !turnedUpright;
    touchReleaseButtons();
  }
  touchLayoutFrame();
  touchGyroFrame();
  stickFrame();
  touchUpdateBar();
  touchWheelFrame();
  hintsFrame();
  touchUpdatePortraitPrompt();
}

// A hidden page may never hear that a finger lifted
function onVisibilityChange(): void {
  if (document.visibilityState === "hidden") touchReleaseButtons();
}

/** Initialize touch controls */
export function touchInit(container?: HTMLElement | null): void {
  if (touchState.initialized) return;

  touchCreateUI(container ?? document.body);

  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);

  document.addEventListener("visibilitychange", onVisibilityChange);

  if (typeof window !== "undefined") {
    window.addEventListener("blur", touchReleaseButtons);
    window.addEventListener("resize", touchOnResize);
    window.addEventListener("orientationchange", touchOnResize);
  }

  touchState.initialized = true;
}

/** Enable touch controls (show UI, add listeners) */
export function touchEnable(): void {
  if (!touchState.initialized) return;
  if (touchState.enabled) return;

  touchState.enabled = true;
  touchEls.overlay.style.display = "block";
  touchSetPlayingClass(true);
  touchUpdateNotifyTop();
  touchHideSysBar();
  touchUpdatePortraitPrompt();

  touchRouterListen(true);

  // Gyro if switched on and already allowed (the iOS prompt waits for a tap)
  gyroUpdate(false);

  // Keep screen on while playing (wake_lock.ts takes it back when the page
  // is shown again)
  wakeLockHold("touch");
}

/** Disable touch controls (hide UI, remove listeners) */
export function touchDisable(): void {
  if (!touchState.initialized || !touchState.enabled) return;

  touchState.enabled = false;
  touchEls.overlay.style.display = touchState.editing ? "block" : "none";
  touchSetPlayingClass(false);
  touchUpdateNotifyTop();
  touchUpdatePortraitPrompt();

  touchRouterListen(false);

  gyroStop();

  // Release wake lock when not playing
  wakeLockRelease("touch");

  // Release FIRE/JUMP and whatever pointers hold, reset the stick
  touchReleaseButtons();
}

// body.touch-playing hides the ENTER VR button (index.html), which would
// cover the status bar in portrait
function touchSetPlayingClass(on: boolean): void {
  if (typeof document === "undefined") return;
  const body = document.body;
  // Tests stub document.body without classList
  if (body === null || body === undefined || body.classList === undefined) {
    return;
  }
  body.classList.toggle("touch-playing", on);
}

export function touchIsEnabled(): boolean {
  return touchState.enabled;
}

/** True once the touch controls exist (the layout editor needs them) */
export function touchIsInitialized(): boolean {
  return touchState.initialized;
}

/**
 * The layout editor is open (or closed): show the controls, every button
 * included, and let go of anything held. The controls take no input while it
 * is open. On close the overlay goes back to what touchEnable/Disable set.
 */
export function touchSetEditing(on: boolean): void {
  if (!touchState.initialized || touchState.editing === on) return;
  touchState.editing = on;
  touchReleaseButtons();
  touchEls.overlay.style.display = touchState.editing || touchState.enabled ?
    "block" :
    "none";
  touchLayout();
}

export const touchDriver: Pick<
  InputDriver,
  | "touchExitFullscreen"
  | "touchKeyboardShown"
  | "touchMenuShown"
  | "touchShowKeyboard"
> = {
  touchExitFullscreen,
  touchKeyboardShown,
  touchMenuShown,
  touchShowKeyboard,
};
