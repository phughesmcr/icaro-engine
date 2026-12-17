/// <reference lib="dom" />
// Origin: Icaro
// Drag to look: the look area, and the turn any aiming finger makes

import { HINT_LOOK, hintDid } from "./touch_hints.ts";
import { type TouchControl, touchState } from "./touch_state.ts";
import {
  touch_look_accel,
  touch_look_screen,
  touch_sensitivity,
} from "./touch_cvars.ts";
import { touchIsMobile } from "./touch_dom.ts";
import { touchArea } from "../../ports/touch_port.ts";

// Degrees of view rotation per CSS pixel of drag at touch_sensitivity 1
// (the same speed as before touch_sensitivity existed)
const LOOK_DEGREES_PER_PX = 0.4;
// Short side, in CSS pixels, of the largest phone screens: on a touch-first
// device with a bigger screen (a tablet), drag look is scaled up by short
// side / this, at most LOOK_SCREEN_MAX (the largest tablets), and never down.
// Touchscreen laptops and desktops (a fine pointer too) aren't scaled.
export const LOOK_SCREEN_REF = 430;
export const LOOK_SCREEN_MAX = 2.5;
// Drag speed (reference pixels per second) at which touch_look_accel 1
// doubles the turn, and the largest gain it can reach
export const LOOK_ACCEL_SPEED = 1000;
export const LOOK_ACCEL_MAX = 4;
const LOOK_MIN_DT = 0.004; // seconds: touch events closer than this are batched

const lastLookPos = { x: 0, y: 0, t: 0 };
let lookScale = 1; // touchLookScreenScale, set when an aiming touch starts

const _lookDelta = { yaw: 0, pitch: 0 };

/**
 * How much more each pixel of drag turns on this screen: 1 on a phone, more
 * on a tablet, so the same fraction of the screen turns as far.
 */
export function touchLookScreenScale(width: number, height: number): number {
  const side = Math.min(width, height);
  if (!(side > LOOK_SCREEN_REF)) return 1;
  return Math.min(side / LOOK_SCREEN_REF, LOOK_SCREEN_MAX);
}

/** Sets lookScale for a new aiming touch (not per move: matchMedia allocates). */
export function touchUpdateLookScale() {
  lookScale = touch_look_screen.value !== 0 && typeof window !== "undefined" &&
      touchIsMobile() ?
    touchLookScreenScale(window.innerWidth, window.innerHeight) :
    1;
}

/**
 * The acceleration gain for a drag of (dx, dy) reference pixels over dt
 * seconds: 1 + accel * speed / LOOK_ACCEL_SPEED, at most LOOK_ACCEL_MAX.
 */
export function touchLookGain(
  dx: number,
  dy: number,
  dt: number,
  accel: number,
): number {
  if (accel <= 0) return 1;
  // (a missing timestamp counts as the shortest gap)
  const speed = Math.hypot(dx, dy) / (dt > LOOK_MIN_DT ? dt : LOOK_MIN_DT);
  return Math.min(1 + accel * speed / LOOK_ACCEL_SPEED, LOOK_ACCEL_MAX);
}

/** Turns the view for a drag of (dx, dy) CSS pixels over dt seconds. */
export function addLook(dx: number, dy: number, dt: number): void {
  dx *= lookScale;
  dy *= lookScale;
  const k = LOOK_DEGREES_PER_PX * touch_sensitivity.value *
    touchArea.dragLookScale *
    touchLookGain(dx, dy, dt, touch_look_accel.value);
  touchState.lookYaw -= dx * k;
  touchState.lookPitch += dy * k;
}

/** Drag anywhere that is not a button or the stick's side to look */
export const lookControl: TouchControl = {
  down(e) {
    if (touchState.lookTouch !== null) return; // one pointer at a time
    touchState.lookTouch = e.pointerId;
    lastLookPos.x = e.clientX;
    lastLookPos.y = e.clientY;
    lastLookPos.t = e.timeStamp;
    touchUpdateLookScale();
  },
  move(e) {
    if (e.pointerId !== touchState.lookTouch) return;
    hintDid(HINT_LOOK);
    addLook(
      e.clientX - lastLookPos.x,
      e.clientY - lastLookPos.y,
      (e.timeStamp - lastLookPos.t) / 1000,
    );
    lastLookPos.x = e.clientX;
    lastLookPos.y = e.clientY;
    lastLookPos.t = e.timeStamp;
  },
  up(id) {
    if (id === touchState.lookTouch) touchState.lookTouch = null;
  },
};

/**
 * Returns the view change from drag look and gyro since the last call, in
 * degrees (yaw: + turns left, pitch: + looks down), and clears it
 */
export function touchGetLookDelta(): { yaw: number; pitch: number } {
  _lookDelta.yaw = touchState.lookYaw;
  _lookDelta.pitch = touchState.lookPitch;
  touchState.lookYaw = 0;
  touchState.lookPitch = 0;
  return _lookDelta;
}
