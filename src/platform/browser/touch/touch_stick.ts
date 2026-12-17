/// <reference lib="dom" />
// Origin: Icaro
// The move stick: a base and a knob under the thumb (touch_stick)

import { type TouchControl, touchState } from "./touch_state.ts";
import {
  touch_lefthanded,
  touch_opacity,
  touch_stick,
  touchLayoutScale,
  touchUpright,
} from "./touch_cvars.ts";
import { makeDiv, touchEls } from "./touch_dom.ts";
import { touchArea } from "../../ports/touch_port.ts";
import {
  runLockEnd,
  runLockLift,
  runLockStale,
  runLockTrack,
} from "./touch_runlock.ts";
import { HINT_MOVE, hintDid } from "./touch_hints.ts";

const JOYSTICK_SIZE = 120; // px, at touch_size 1
const JOYSTICK_DEADZONE = 0.15; // fraction of the radius
const JOYSTICK_FULL = 0.9; // deflection that gives full speed (the thumb rarely reaches the rim)

/** touch_stick: where the base goes */
// 0, floating (any other value): stays where the thumb landed
const STICK_TRAILING = 1; // follows a thumb that passes the rim
const STICK_FIXED = 2; // one place in the stick area

// The fixed base's gap from the stick-side and bottom edges (over the status bar)
const FIXED_SIDE = 48;
const UPRIGHT_SIDE = 16; // the narrower gap upright
const FIXED_BOTTOM = 72;

// Accumulated values for inMove
let moveForward = 0;
let moveRight = 0;
let moveRun = false;

const _moveInput = { forward: 0, right: 0, run: false };

// null until stickCreate
let base: HTMLElement | null = null;
let knob: HTMLElement | null = null;
let pointer = -1; // the pointer on the stick
let radius = JOYSTICK_SIZE / 2;
let centreX = 0; // the base's centre, client px
let centreY = 0;

/** Builds the stick's elements (touchCreateUI) */
export function stickCreate(): HTMLElement {
  base = makeDiv(
    "touch-stick",
    `
		position: absolute;
		left: 0;
		top: 0;
		border-radius: 50%;
		box-sizing: border-box;
		pointer-events: none;
		background: rgba(255, 255, 255, 0.18);
		border: 2px solid rgba(255, 255, 255, 0.45);
		box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.7), inset 0 0 0 1px rgba(0, 0, 0, 0.5);
		transition: opacity 120ms;
		opacity: 0;
	`,
  );
  knob = makeDiv(
    "touch-stick-knob",
    `
		position: absolute;
		left: 25%;
		top: 25%;
		width: 50%;
		height: 50%;
		border-radius: 50%;
		background: rgba(255, 255, 255, 0.85);
		box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.75);
	`,
  );
  base.appendChild(knob);
  touchEls.overlay.appendChild(base);
  return base;
}

function stickOpacity(): number {
  return Math.min(Math.max(touch_opacity.value, 0.1), 1);
}

function placeBase(): void {
  base!.style.transform = "translate(" + (centreX - radius) + "px," +
    (centreY - radius) + "px)";
}

// The knob (dx, dy) from the base's centre
function placeKnob(dx: number, dy: number): void {
  knob!.style.transform = "translate(" + dx + "px," + dy + "px)";
}

// Where the fixed stick's centre goes
function placeFixed(): void {
  const mirror = touch_lefthanded.value !== 0;
  const scale = touchLayoutScale();
  const vw = window.innerWidth;
  const side = (touchUpright() ? UPRIGHT_SIDE : FIXED_SIDE) * scale + radius +
    (mirror ? touchArea.insetRight : touchArea.insetLeft);
  centreX = mirror ? vw - side : side;
  centreY = Math.max(
    window.innerHeight - touchArea.insetBottom - FIXED_BOTTOM * scale - radius,
    radius,
  );
}

// With no thumb on it, a faint stick at the fixed one's place: where the fixed
// stick is, and for the others a hint that this side moves
function stickRest(): void {
  if (base === null) return;
  placeKnob(0, 0);
  placeFixed();
  placeBase();
  base.style.opacity = String(stickOpacity() * 0.5);
}

/** Sizes the stick and, if no thumb is on it, puts it at rest (touchLayout) */
export function stickLayout(): void {
  if (base === null) return;
  const size = Math.round(JOYSTICK_SIZE * touchLayoutScale());
  radius = size / 2;
  base.style.width = size + "px";
  base.style.height = size + "px";
  if (pointer === -1) stickRest();
  else base.style.opacity = String(stickOpacity());
}

// Moves the base, knob and view input for a thumb at (x, y)
function stickTrack(x: number, y: number): void {
  let dx = x - centreX;
  let dy = y - centreY;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d > radius) {
    dx *= radius / d;
    dy *= radius / d;
    if (touch_stick.value === STICK_TRAILING) {
      centreX = x - dx;
      centreY = y - dy;
      placeBase();
    }
  }
  placeKnob(dx, dy);
  touchSetJoystick(dx / radius, dy / radius);
  if (moveForward !== 0 || moveRight !== 0) hintDid(HINT_MOVE);
  runLockTrack(moveRun, moveForward, x, y, centreX, centreY, radius);
}

export const stickControl: TouchControl = {
  down(e) {
    if (pointer !== -1 || base === null) return; // one thumb at a time
    pointer = e.pointerId;
    runLockEnd(); // the stick is touched again
    if (touch_stick.value === STICK_FIXED) {
      placeFixed();
    } else {
      centreX = e.clientX;
      centreY = e.clientY;
    }
    base.style.opacity = String(stickOpacity());
    placeBase();
    stickTrack(e.clientX, e.clientY);
  },
  move(e) {
    if (e.pointerId === pointer) stickTrack(e.clientX, e.clientY);
  },
  up(id, e) {
    if (id !== pointer) return;
    pointer = -1;
    if (e !== null && runLockLift(e.clientX, e.clientY)) {
      moveForward = 1;
      moveRight = 0;
      moveRun = true;
    } else {
      touchResetJoystick();
    }
    stickRest();
  },
};

/**
 * x, y: knob offset as a fraction of the radius (screen axes, y down).
 * Applies the deadzone, then ramps the magnitude linearly from 0 at the
 * deadzone edge to 1 at JOYSTICK_FULL. inMove multiplies it by
 * cl_movespeedkey, so the response is continuous: walk speed (1x
 * cl_forwardspeed) lands mid-throw and run speed (cl_movespeedkey x) at full
 * deflection, with no jump between them. `run` only flags full deflection.
 */
export function touchSetJoystick(x: number, y: number): void {
  const mag = Math.sqrt(x * x + y * y);

  if (mag < JOYSTICK_DEADZONE) {
    moveRight = 0;
    moveForward = 0;
    moveRun = false;
    return;
  }

  const t = Math.min(
    (mag - JOYSTICK_DEADZONE) / (JOYSTICK_FULL - JOYSTICK_DEADZONE),
    1,
  );
  moveRun = t >= 1;
  const scale = t / mag;

  // Note: Y is inverted (up = forward = positive)
  moveRight = x * scale;
  moveForward = -y * scale;
}

/** Stops moving and ends a run lock */
export function touchResetJoystick(): void {
  moveForward = 0;
  moveRight = 0;
  moveRun = false;
  runLockEnd();
}

/** Every frame: a run lock ends with a death, a level change and the like */
export function stickFrame(): void {
  if (touchState.enabled && runLockStale()) touchResetJoystick();
}

/** Returns normalized movement input from joystick */
export function touchGetMoveInput(): {
  forward: number;
  right: number;
  run: boolean;
} {
  _moveInput.forward = moveForward;
  _moveInput.right = moveRight;
  _moveInput.run = moveRun;
  return _moveInput;
}
