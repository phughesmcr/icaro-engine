/// <reference lib="dom" />
// Origin: Icaro
// Fingers on the hold, tap, custom and menu buttons

import { touchPort } from "../../ports/touch_port.ts";
import { K_ESCAPE } from "../../key_codes.ts";
import {
  TL_CUSTOM_KEY_BASE,
  tlActive,
  tlBindDown,
  tlBindUp,
} from "./touch_layout.ts";
import { touchState } from "./touch_state.ts";
import {
  BUTTON_CSS,
  haptic,
  makeDiv,
  pressKey,
  touchEls,
} from "./touch_dom.ts";
import {
  type CustomButton,
  customButtons,
  type HoldButton,
  type TapButton,
} from "./touch_controls.ts";
import { onGameTouchEnd } from "./touch_gesture.ts";
import { addLook, touchUpdateLookScale } from "./touch_look.ts";

export function touchSetButtonPressed(b: HoldButton, pressed: boolean): void {
  if (b.el === null) return;
  b.el.style.background = pressed ?
    `rgba(${b.color}, 0.35)` :
    "rgba(0, 0, 0, 0.2)";
}

export function onHoldTouchStart(b: HoldButton, e: TouchEvent): void {
  e.preventDefault();
  touchPort.sUnlockAudio();

  for (const touch of e.changedTouches) {
    if (b.touches.size === 0) {
      b.getButton().state |= 1 + 2; // down + impulse down
      touchSetButtonPressed(b, true);
      haptic(12);
    }

    b.touches.add(touch.identifier);
    b.lastPos.set(touch.identifier, {
      x: touch.clientX,
      y: touch.clientY,
      t: e.timeStamp,
    });
    touchUpdateLookScale();
  }
}

export function onHoldTouchMove(b: HoldButton, e: TouchEvent): void {
  e.preventDefault();

  for (const touch of e.changedTouches) {
    const last = b.lastPos.get(touch.identifier);
    if (last === undefined) continue;
    addLook(
      touch.clientX - last.x,
      touch.clientY - last.y,
      (e.timeStamp - last.t) / 1000,
    );
    last.x = touch.clientX;
    last.y = touch.clientY;
    last.t = e.timeStamp;
  }
}

export function onHoldTouchEnd(b: HoldButton, e: TouchEvent): void {
  e.preventDefault();

  for (const touch of e.changedTouches) {
    b.touches.delete(touch.identifier);
    b.lastPos.delete(touch.identifier);
  }

  if (b.touches.size === 0) touchReleaseHold(b);
  onGameTouchEnd(e);
}

export function touchReleaseHold(b: HoldButton): void {
  const kbutton = b.getButton();
  if (kbutton.state & 1) {
    kbutton.state &= ~1; // up
    kbutton.state |= 4; // impulse up
  }

  b.touches.clear();
  b.lastPos.clear();
  touchSetButtonPressed(b, false);
}

export function onTapTouchStart(b: TapButton, e: TouchEvent): void {
  e.preventDefault();
  touchPort.sUnlockAudio();
  touchPort.cbufAddText(b.command);
  haptic(8);
  b.el.style.background = "rgba(255, 255, 255, 0.3)";
}

export function onTapTouchEnd(b: TapButton, e: TouchEvent): void {
  e.preventDefault();
  if (e.targetTouches == null || e.targetTouches.length === 0) {
    b.el.style.background = "rgba(0, 0, 0, 0.25)";
  }
  onGameTouchEnd(e);
}

export function onPauseTouchStart(e: TouchEvent): void {
  e.preventDefault();
  pressKey(K_ESCAPE);
}

function onCustomTouchStart(b: CustomButton, e: TouchEvent): void {
  e.preventDefault();
  if (!touchState.enabled || touchState.editing) return;
  touchPort.sUnlockAudio();

  for (const touch of e.changedTouches) {
    if (b.touches.size === 0) {
      b.held = true;
      if (b.down !== "") touchPort.cbufAddText(b.down);
      b.el.style.background = "rgba(255, 210, 110, 0.35)";
      haptic(8);
    }
    b.touches.add(touch.identifier);
  }
}

function onCustomTouchEnd(b: CustomButton, e: TouchEvent): void {
  e.preventDefault();
  for (const touch of e.changedTouches) b.touches.delete(touch.identifier);
  if (b.touches.size === 0) touchReleaseCustom(b);
  onGameTouchEnd(e);
}

/** Lets go of a custom button: runs its -command if it was held */
export function touchReleaseCustom(b: CustomButton): void {
  b.touches.clear();
  if (b.el !== null) b.el.style.background = "rgba(0, 0, 0, 0.25)";
  if (!b.held) return;
  b.held = false;
  if (b.up !== "") touchPort.cbufAddText(b.up);
}

/**
 * Makes customButtons match the active profile: one element each, with its
 * label and the commands it runs. A button whose command changed lets go
 * first, so a +command is never left down.
 */
export function touchSyncCustom(): void {
  if (touchEls.overlay === null) return;
  const custom = tlActive().custom;

  while (customButtons.length > custom.length) {
    const b = customButtons.pop()!; // (the loop condition: not empty)
    touchReleaseCustom(b);
    b.el.remove();
  }

  while (customButtons.length < custom.length) {
    const i = customButtons.length;
    const b: CustomButton = {
      id: "touch-custom-" + (i + 1),
      el: makeDiv("touch-custom-" + (i + 1), BUTTON_CSS),
      key: TL_CUSTOM_KEY_BASE + i + 1,
      command: "",
      down: "",
      up: "",
      held: false,
      touches: new Set(),
    };
    b.el.addEventListener("touchstart", (e) => onCustomTouchStart(b, e), {
      passive: false,
    });
    b.el.addEventListener("touchend", (e) => onCustomTouchEnd(b, e), {
      passive: false,
    });
    b.el.addEventListener("touchcancel", (e) => onCustomTouchEnd(b, e), {
      passive: false,
    });
    b.el.addEventListener("touchmove", (e) => e.preventDefault(), {
      passive: false,
    });
    touchEls.overlay.insertBefore(b.el, touchEls.wheel);
    customButtons.push(b);
  }

  for (let i = 0; i < custom.length; i++) {
    const b = customButtons[i];
    const c = custom[i];
    if (b.command !== c.command) {
      touchReleaseCustom(b);
      b.command = c.command;
      b.down = tlBindDown(c.command, b.key);
      b.up = tlBindUp(c.command, b.key);
    }
    const label = c.label !== "" ? c.label : String(i + 1);
    if (b.el.textContent !== label) b.el.textContent = label;
  }
}
