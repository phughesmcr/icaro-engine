/// <reference lib="dom" />
// Origin: Icaro
// The game controls' one pointer router: which control each pointer holds, from
// pointerdown until it lifts or is lost

import { touchPort } from "../../ports/touch_port.ts";
import { K_ESCAPE } from "../../key_codes.ts";
import { type TouchControl, touchState } from "./touch_state.ts";
import { touchLayoutScale } from "./touch_cvars.ts";
import { pressKey, touchEls } from "./touch_dom.ts";
import {
  barButtons,
  customButtons,
  type HoldButton,
  holdButtons,
  tapButtons,
  weaponNextButton,
} from "./touch_controls.ts";
import { customControl, holdControl, tapControl } from "./touch_buttons.ts";
import {
  touchWheelLeave,
  touchWheelTakes,
  wheelControl,
} from "./touch_wheel.ts";
import { stickControl } from "./touch_stick.ts";
import { lookControl } from "./touch_look.ts";
import { onGameTouchEnd } from "./touch_gesture.ts";
import {
  programControl,
  touchProgramLift,
  touchProgramOffer,
} from "./touch_program.ts";

/** How far past its drawn edge a button can be touched, at touch_size 1 */
const TOUCH_HIT_SLOP = 8;
/** The least width and height of a button's touchable area, in CSS pixels */
const TOUCH_HIT_MIN = 44;

/** A button as drawn: its bounding box, and whether it is a circle */
interface HitBox {
  left: number;
  top: number;
  width: number;
  height: number;
  round: boolean;
}

/**
 * The box a touch at (x, y) is on, or -1. A drawn button wins over another's
 * margin (slop past the edge, and at least TOUCH_HIT_MIN across); between
 * two of a kind, the nearest centre wins.
 */
function touchHitTest(
  x: number,
  y: number,
  boxes: readonly HitBox[],
  slop: number,
): number {
  let best = -1;
  let bestDrawn = false;
  let bestDistance = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const halfW = b.width / 2;
    const halfH = b.height / 2;
    const dx = Math.abs(x - (b.left + halfW));
    const dy = Math.abs(y - (b.top + halfH));
    const d = Math.hypot(dx, dy);
    const drawn = b.round ? d <= halfW : dx <= halfW && dy <= halfH;
    const min = TOUCH_HIT_MIN / 2;
    const near = b.round ?
      d <= Math.max(halfW + slop, min) :
      dx <= Math.max(halfW + slop, min) && dy <= Math.max(halfH + slop, min);
    if (!drawn && !near) continue;
    if (drawn !== bestDrawn ? !drawn : d >= bestDistance) continue;
    best = i;
    bestDrawn = drawn;
    bestDistance = d;
  }
  return best;
}

const pauseControl: TouchControl = {
  down: () => pressKey(K_ESCAPE),
  move: () => {},
  up: () => {},
  system: true,
};

/** The FIRE or JUMP drawn under (x, y), or null */
function fireOrJumpAt(x: number, y: number): HoldButton | null {
  for (const b of holdButtons) {
    if (b.id === "touch-movedown" || b.el.style.display === "none") continue;
    const r = b.el.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2);
    const dy = y - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) <= r.width / 2) return b;
  }
  return null;
}

/** The control under (x, y): a button, else the stick's side or the look area */
function controlAt(x: number, y: number): TouchControl {
  // The weapon row is drawn over the buttons, but never takes a shot or a jump
  if (touchWheelTakes(x, y)) {
    const b = fireOrJumpAt(x, y);
    return b === null ? wheelControl : holdControl(b);
  }
  const boxes: HitBox[] = [];
  const controls: TouchControl[] = [];
  const add = (el: HTMLElement, round: boolean, control: TouchControl) => {
    if (el.style.display === "none") return;
    const r = el.getBoundingClientRect();
    boxes.push({
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      round,
    });
    controls.push(control);
  };

  for (const b of holdButtons) add(b.el, true, holdControl(b));
  for (const b of tapButtons) {
    if (barButtons.some((bar) => bar === b)) {
      add(b.el, false, { ...tapControl(b), system: true });
    } else {
      const control = b === weaponNextButton ? wheelControl : tapControl(b);
      add(b.el, true, control);
    }
  }
  for (const b of customButtons) add(b.el, true, customControl(b));
  add(touchEls.pauseButton, false, pauseControl);

  const i = touchHitTest(x, y, boxes, TOUCH_HIT_SLOP * touchLayoutScale());
  if (i >= 0) return controls[i];
  const zone = touchEls.moveZone.getBoundingClientRect();
  return x >= zone.left && x <= zone.right ? stickControl : lookControl;
}

// What each pointer on the game controls holds
const pointers = new Map<number, TouchControl>();

/** Lets go of what pointer id holds. e: its pointerup, null if it was lost */
function touchReleasePointer(id: number, e: PointerEvent | null): void {
  const control = pointers.get(id);
  if (control === undefined) return;
  pointers.delete(id);
  control.up(id, e);
  touchProgramLift(id, e, control === programControl);
}

/** Lets go of everything (focus loss, a menu, the layout editor) */
export function touchReleasePointers(): void {
  for (const id of pointers.keys()) touchReleasePointer(id, null);
}

function onPointerDown(e: PointerEvent): void {
  // The mouse switches to mouse controls (web_input.ts); it holds nothing here
  if (e.pointerType === "mouse" || touchState.editing) return;
  e.preventDefault();
  touchPort.sUnlockAudio();
  touchReleasePointer(e.pointerId, null); // an id whose end never arrived

  // Client QuakeC comes before all but the bar, the menu button and an open
  // weapon row
  let control = controlAt(e.clientX, e.clientY);
  if (
    control.system !== true && !touchWheelTakes(e.clientX, e.clientY) &&
    touchProgramOffer(e)
  ) {
    control = programControl;
  }
  if (control !== wheelControl) touchWheelLeave(); // and the tap does its job
  pointers.set(e.pointerId, control);
  // To the overlay, so hiding the element under the finger loses nothing
  try {
    touchEls.overlay.setPointerCapture?.(e.pointerId);
  } catch {
    // no such active pointer (a synthetic event)
  }
  control.down(e);
}

function onPointerMove(e: PointerEvent): void {
  pointers.get(e.pointerId)?.move(e);
}

function onPointerUp(e: PointerEvent): void {
  touchReleasePointer(e.pointerId, e);
}

function onPointerCancel(e: PointerEvent): void {
  touchReleasePointer(e.pointerId, null);
}

// After pointerup this finds nothing. An element under the finger losing the
// pointer to the overlay's capture bubbles here too, and is not a loss.
function onLostPointerCapture(e: PointerEvent): void {
  if (e.target === touchEls.overlay) touchReleasePointer(e.pointerId, null);
}

// iOS needs this against double-tap zoom, the long-press loupe and the edge
// back-swipe; it also keeps compatibility mouse events (+attack) from the page
function onTouchStart(e: TouchEvent): void {
  e.preventDefault();
}

/** Takes the game controls' input, or stops taking it */
export function touchRouterListen(on: boolean): void {
  const el = touchEls.overlay;
  const set = (type: string, fn: EventListener) => {
    if (on) el.addEventListener(type, fn, { passive: false });
    else el.removeEventListener(type, fn);
  };
  set("pointerdown", onPointerDown as EventListener);
  set("pointermove", onPointerMove as EventListener);
  set("pointerup", onPointerUp as EventListener);
  set("pointercancel", onPointerCancel as EventListener);
  set("lostpointercapture", onLostPointerCapture as EventListener);
  set("touchstart", onTouchStart as EventListener);
  // touchend is a user activation: fullscreen and the iOS motion prompt
  set("touchend", onGameTouchEnd as EventListener);
}
