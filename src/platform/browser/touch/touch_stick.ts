/// <reference lib="dom" />
// Origin: Icaro
// The move stick (nipplejs, loaded on demand from the import map)

// @ts-types="./nipplejs.d.ts"
import type { JoystickManager, NippleJS } from "nipplejs";
import { touchPort } from "../../ports/touch_port.ts";
import { touchState } from "./touch_state.ts";
import { touch_lefthanded, touch_size } from "./touch_cvars.ts";
import { touchEls } from "./touch_dom.ts";

const JOYSTICK_SIZE = 120; // px, at touch_size 1
const JOYSTICK_DEADZONE = 0.15; // fraction of the radius
const JOYSTICK_FULL = 0.9; // deflection that gives full speed (the thumb rarely reaches the rim)
export let nipplejs: NippleJS | null = null;
let nippleLoad: Promise<void> | null = null;
let stickManager: JoystickManager | null = null;

// Accumulated values for inMove
let moveForward = 0;
let moveRight = 0;
let moveRun = false;

const _moveInput = { forward: 0, right: 0, run: false };

let stickScale = -1; // touch_size the stick was built for
let stickMirror = false; // touch_lefthanded the stick was built for

// MOVE STICK (nipplejs)

// Load nipplejs on demand (bundled as a separate chunk by Vite, or resolved
// through the page's import map in unbundled dev).
export function stickLoad(): Promise<void> {
  if (nippleLoad !== null) return nippleLoad;

  nippleLoad = import("nipplejs").then((mod) => {
    nipplejs = mod.default ?? mod;
    if (touchState.enabled && stickManager === null) stickCreate();
  }).catch((err) => {
    // Try again on the next touchEnable (e.g. back online)
    nippleLoad = null;
    console.warn(
      "Touch: could not load the move stick (nipplejs):",
      err.message,
    );
  });

  return nippleLoad;
}

export function stickCreate(): void {
  if (
    nipplejs === null || touchEls.moveZone === null || stickManager !== null
  ) return;

  const scale = Math.min(Math.max(touch_size.value || 1, 0.5), 2);
  stickScale = scale;
  stickMirror = touch_lefthanded.value !== 0;
  stickManager = nipplejs.create({
    zone: touchEls.moveZone,
    mode: "dynamic",
    size: Math.round(JOYSTICK_SIZE * scale),
    // A see-through base, so it doesn't hide the game, under a solid knob
    // (nipplejs draws the knob at half opacity)
    color: { front: "white", back: "rgba(255, 255, 255, 0.25)" },
    fadeTime: 120,
    multitouch: false,
  });

  // nipplejs 1.x passes one event object; 0.x passed ( event, data )
  stickManager.on("start", () => {
    touchPort.sUnlockAudio();
  });
  stickManager.on("move", (evt, data) => {
    const d = data ?? evt?.data;
    if (d != null && d.vector != null) {
      touchSetJoystick(d.vector.x, -d.vector.y);
    }
  });
  stickManager.on("end", () => {
    touchResetJoystick();
  });
}

export function stickDestroy(): void {
  if (stickManager === null) return;
  stickManager.destroy(); // emits no 'end' for a stick still held
  stickManager = null;
  touchResetJoystick();
}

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

export function touchResetJoystick(): void {
  moveForward = 0;
  moveRight = 0;
  moveRun = false;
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

/**
 * The stick size is a nipplejs option, and its zone moved if the layout was
 * mirrored: rebuild it when either changes
 */
export function stickSync(scale: number, mirror: boolean): void {
  if (
    stickManager !== null &&
    (scale !== stickScale || mirror !== stickMirror)
  ) {
    stickDestroy();
    stickCreate();
  }
}
