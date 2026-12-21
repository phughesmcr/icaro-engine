/// <reference lib="dom" />
// Origin: Icaro
// What a pointer does on the hold, tap and custom buttons

import { touchPort } from "../../ports/touch_port.ts";
import {
  TL_CUSTOM_KEY_BASE,
  tlActive,
  tlBindDown,
  tlBindUp,
} from "./touch_layout.ts";
import type { TouchControl } from "./touch_state.ts";
import { BUTTON_CSS, haptic, makeDiv, touchEls } from "./touch_dom.ts";
import { HINT_FIRE, HINT_WEAPONS, hintDid } from "./touch_hints.ts";
import type { GameTouchButton } from "../../game_settings.ts";
import {
  type CustomButton,
  customButtons,
  gameButtons,
  type HoldButton,
  holdButtons,
  type TapButton,
} from "./touch_controls.ts";
import { addLook, touchUpdateLookScale } from "./touch_look.ts";

export function touchSetButtonPressed(b: HoldButton, pressed: boolean): void {
  if (b.el === null) return;
  b.el.style.background = pressed ?
    `rgba(${b.color}, 0.35)` :
    "rgba(0, 0, 0, 0.2)";
}

// Does another button hold the same kbutton (the two FIREs)
function heldByAnother(b: HoldButton): boolean {
  const kbutton = b.getButton();
  return holdButtons.some((o) =>
    o !== b && o.touches.size > 0 && o.getButton() === kbutton
  );
}

/** FIRE, JUMP and DOWN: held while a pointer is on them, which also aims */
export function holdControl(b: HoldButton): TouchControl {
  return {
    down(e) {
      if (b.touches.size === 0) {
        if (!heldByAnother(b)) {
          b.getButton().state |= 1 + 2; // down + impulse down
        }
        touchSetButtonPressed(b, true);
        haptic(12);
      }
      b.touches.add(e.pointerId);
      b.lastPos.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        t: e.timeStamp,
      });
      touchUpdateLookScale();
    },
    move(e) {
      const last = b.lastPos.get(e.pointerId);
      if (last === undefined) return;
      addLook(
        e.clientX - last.x,
        e.clientY - last.y,
        (e.timeStamp - last.t) / 1000,
      );
      last.x = e.clientX;
      last.y = e.clientY;
      last.t = e.timeStamp;
    },
    up(id) {
      if (b.id === "touch-fire" || b.id === "touch-fire2") hintDid(HINT_FIRE);
      b.lastPos.delete(id);
      // (not there if hiding the button already let go)
      if (b.touches.delete(id) && b.touches.size === 0) touchReleaseHold(b);
    },
  };
}

export function touchReleaseHold(b: HoldButton): void {
  b.touches.clear();
  b.lastPos.clear();
  touchSetButtonPressed(b, false);

  const kbutton = b.getButton();
  if (!heldByAnother(b) && kbutton.state & 1) {
    kbutton.state &= ~1; // up
    kbutton.state |= 4; // impulse up
  }
}

// How many pointers are on each tap button
const tapping = new Map<TapButton, number>();

/** A tap button: runs its command when touched */
export function tapControl(b: TapButton): TouchControl {
  return {
    down() {
      tapping.set(b, (tapping.get(b) ?? 0) + 1);
      touchPort.cbufAddText(b.command);
      haptic(8);
      b.el.style.background = "rgba(255, 255, 255, 0.3)";
    },
    move() {},
    up() {
      if (b.id === "touch-weapon-prev") hintDid(HINT_WEAPONS);
      const n = (tapping.get(b) ?? 1) - 1;
      tapping.set(b, n);
      if (n === 0) b.el.style.background = "rgba(0, 0, 0, 0.25)";
    },
  };
}

/** One of the player's own buttons: its +command is held with the pointer */
export function customControl(b: CustomButton): TouchControl {
  return {
    down(e) {
      if (b.touches.size === 0) {
        b.held = true;
        if (b.down !== "") touchPort.cbufAddText(b.down);
        b.el.style.background = "rgba(255, 210, 110, 0.35)";
        haptic(8);
      }
      b.touches.add(e.pointerId);
    },
    move() {},
    up(id) {
      if (b.touches.delete(id) && b.touches.size === 0) touchReleaseCustom(b);
    },
  };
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

/**
 * Makes gameButtons match the game's list (icaro.json "touch"): each sends
 * its impulse, and the rest have no command, so they don't show
 */
export function touchSyncGame(list: readonly GameTouchButton[]): void {
  for (let i = 0; i < gameButtons.length; i++) {
    const b = gameButtons[i];
    const g = i < list.length ? list[i] : null;
    b.label = g !== null ? g.label : "";
    b.command = g !== null ? "impulse " + g.impulse + "\n" : "";
    b.stat = g !== null ? g.stat : null;
    if (b.el !== null && b.el.textContent !== b.label) {
      b.el.textContent = b.label;
    }
  }
}
