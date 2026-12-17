/// <reference lib="dom" />
// Origin: Icaro
// Gyro aiming

import { touchState } from "./touch_state.ts";
import {
  touch_gyro,
  touch_gyro_deadzone,
  touch_gyro_sensitivity,
  touch_gyro_smooth,
} from "./touch_cvars.ts";
import { fireButton, holdButtons } from "./touch_controls.ts";

// Gyroscope state
let gyroListening = false;
let gyroPermission = "unknown"; // 'unknown' | 'pending' | 'granted' | 'denied'
let gyroLastTime = -1;
/** gyroFilter's state and result */
interface GyroFilter {
  x: number;
  y: number;
  outX: number;
  outY: number;
}
const gyroState: GyroFilter = { x: 0, y: 0, outX: 0, outY: 0 }; // gyroFilter state

// GYRO AIMING
//
// devicemotion rotationRate is angular velocity in degrees per second about the
// device axes (alpha: x, short edge; beta: y, long edge; gamma: z, out of the
// screen). That is the order Chromium and WebKit fill in and the spec's getters
// describe, though one worked example in the spec still shows the order of
// deviceorientation's angles. It is rotated into screen axes for the current orientation, then
// integrated over the time between events: rotation about the screen's
// vertical axis turns, about its horizontal axis pitches. Rotation about the
// screen normal (roll) is added to yaw ("local space" gyro), so turning while
// the phone is tilted back still turns. touch_gyro_sensitivity 1 maps a real
// degree to a view degree.

function onDeviceMotion(e: DeviceMotionEvent): void {
  if (!touchState.enabled) return;

  const r = e.rotationRate;
  const t = typeof e.timeStamp === "number" ? e.timeStamp : performance.now();
  const last = gyroLastTime;
  gyroLastTime = t;

  if (
    r == null || r.alpha == null || r.beta == null || r.gamma == null ||
    last < 0
  ) return;

  // Skip the first event after a pause instead of integrating the gap
  const dt = (t - last) / 1000;
  if (dt > 0.25) {
    gyroState.x = 0; // and start smoothing afresh
    gyroState.y = 0;
    return;
  }
  if (dt <= 0) return;

  const angle = gyroScreenAngle() * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);

  // Device axes to screen axes (x right, y up, z towards the viewer)
  const wx = r.alpha * c - r.beta * s;
  const wy = r.alpha * s + r.beta * c;
  const wz = r.gamma;

  if (
    !gyroModeActive(
      touch_gyro.value,
      touchAiming(),
      fireButton.touches.size > 0,
    )
  ) {
    gyroState.x = 0;
    gyroState.y = 0;
    return;
  }

  gyroFilter(
    gyroState,
    wy + wz,
    wx,
    dt,
    touch_gyro_deadzone.value,
    touch_gyro_smooth.value,
  );
  const k = touch_gyro_sensitivity.value * dt;
  touchState.lookYaw += gyroState.outX * k; // counter-clockwise from above = turn left
  touchState.lookPitch -= gyroState.outY * k; // top edge towards the viewer (camera tilts up) = look up
}

/** A finger is aiming: on the look area or on a hold button (they aim too). */
function touchAiming(): boolean {
  if (touchState.lookTouch !== null) return true;
  for (const b of holdButtons) {
    if (b.touches.size > 0) return true;
  }
  return false;
}

/**
 * Whether touch_gyro's mode turns the view now: 1 always, 2 while a finger is
 * aiming, 3 while FIRE is held.
 */
export function gyroModeActive(
  mode: number,
  aiming: boolean,
  firing: boolean,
): boolean {
  if (mode === 1) return true;
  if (mode === 2) return aiming;
  if (mode === 3) return firing;
  return false;
}

/**
 * Smooths and tightens one gyro sample (degrees per second, yaw and pitch
 * rates) into f.outX / f.outY. Smoothing is an exponential moving average
 * with time constant smooth (seconds). Below deadzone degrees per second the
 * rate is scaled by speed / deadzone (JoyShockMapper's "tightening"), so slow
 * drift fades out without a jump at the edge.
 */
export function gyroFilter(
  f: GyroFilter,
  yaw: number,
  pitch: number,
  dt: number,
  deadzone: number,
  smooth: number,
): void {
  if (smooth > 0) {
    const a = 1 - Math.exp(-dt / smooth);
    f.x += (yaw - f.x) * a;
    f.y += (pitch - f.y) * a;
  } else {
    f.x = yaw;
    f.y = pitch;
  }

  let k = 1;
  if (deadzone > 0) {
    const speed = Math.hypot(f.x, f.y);
    if (speed < deadzone) k = speed / deadzone;
  }
  f.outX = f.x * k;
  f.outY = f.y * k;
}

/** DeviceMotionEvent, with the permission request only iOS Safari adds */
interface MotionEventClass {
  prototype: DeviceMotionEvent;
  requestPermission?: () => Promise<string>;
}

function gyroMotionEvent(): MotionEventClass | null {
  return typeof DeviceMotionEvent !== "undefined" ? DeviceMotionEvent : null;
}

function gyroScreenAngle(): number {
  if (
    typeof screen !== "undefined" && screen.orientation !== undefined &&
    typeof screen.orientation.angle === "number"
  ) {
    return screen.orientation.angle;
  }
  if (typeof window !== "undefined" && typeof window.orientation === "number") {
    return (window.orientation + 360) % 360;
  }
  return 0;
}

/**
 * Start or stop listening to match touch_gyro while the game controls are up.
 * fromGesture: we are inside a user activation, so iOS may show its motion
 * permission prompt now (it refuses outside one).
 */
export function gyroUpdate(fromGesture: boolean): void {
  const want = touchState.enabled && touch_gyro.value !== 0;

  if (!want) {
    gyroStop();
    return;
  }

  if (gyroListening || typeof window === "undefined") return;

  const DME = gyroMotionEvent();
  if (DME === null) return;

  if (
    typeof DME.requestPermission !== "function" || gyroPermission === "granted"
  ) {
    gyroStart();
    return;
  }

  if (fromGesture) gyroRequestPermission();
}

/**
 * iOS only: ask for motion sensor access while touch_gyro is on. Must run
 * inside a user activation (touchend). gyroUpdate starts listening once it is
 * granted and the game controls are up.
 */
export function gyroRequestPermission(): void {
  if (touch_gyro.value === 0 || gyroPermission !== "unknown") return;

  const DME = gyroMotionEvent();
  if (DME === null || typeof DME.requestPermission !== "function") return;

  gyroPermission = "pending";
  DME.requestPermission().then((result) => {
    gyroPermission = result === "granted" ? "granted" : "denied";
    if (gyroPermission === "granted") gyroUpdate(false);
    else {console.log(
        "Touch: motion sensor permission denied, gyro aiming is off",
      );}
  }).catch((err) => {
    // Not from a gesture after all: ask again on the next tap
    gyroPermission = "unknown";
    console.log("Touch: motion sensor permission error:", err.message);
  });
}

function gyroStart(): void {
  if (gyroListening) return;
  gyroListening = true;
  gyroLastTime = -1;
  gyroState.x = 0;
  gyroState.y = 0;
  window.addEventListener("devicemotion", onDeviceMotion);
}

export function gyroStop(): void {
  if (!gyroListening) return;
  gyroListening = false;
  window.removeEventListener("devicemotion", onDeviceMotion);
}

/** Starts or stops listening when touch_gyro changes (every frame) */
export function touchGyroFrame(): void {
  if ((touch_gyro.value !== 0) !== gyroListening) gyroUpdate(false);
}
