/// <reference lib="dom" />
// Origin: Icaro
// The touch_* cvars and the values the controls take from them

import type { CvarDesc } from "../../cvar_desc.ts";
import { touchPort } from "../../ports/touch_port.ts";

/** Helper to create a plain cvar descriptor compatible with cvarRegisterVariable. */
function makeCvarDesc(
  name: string,
  string: string,
  archive = false,
): CvarDesc {
  return {
    name,
    string,
    value: parseFloat(string) || 0,
    archive,
  };
}

// CVARS (archived, set from the Touch Controls menu)

// Web-only: how wide the server's autoaim cone is, 0 (off) to 4. See
// touchAimAssistFrame.
export const touch_aimassist = makeCvarDesc("touch_aimassist", "0", true);
export const touch_sensitivity = makeCvarDesc("touch_sensitivity", "1", true); // drag look speed
// gyro aiming: 0 off, 1 always, 2 while a finger is aiming (the look area or a
// hold button, so lifting it ratchets the view), 3 while FIRE is held
export const touch_gyro = makeCvarDesc("touch_gyro", "0", true);
export const touch_gyro_sensitivity = makeCvarDesc(
  "touch_gyro_sensitivity",
  "1",
  true,
); // 1 = real-world degrees
// Degrees per second below which gyro input is scaled down (tightened) towards
// zero, so hand tremor and sensor drift don't move the view; 0 = off
export const touch_gyro_deadzone = makeCvarDesc(
  "touch_gyro_deadzone",
  "0",
  true,
);
// Gyro smoothing time constant in seconds; 0 = off
export const touch_gyro_smooth = makeCvarDesc("touch_gyro_smooth", "0", true);
// The move stick (touch_stick.ts): 0 floating, 1 trailing, 2 fixed
export const touch_stick = makeCvarDesc("touch_stick", "1", true);
// Lift on a target above a fully forward stick to keep running
export const touch_runlock = makeCvarDesc("touch_runlock", "0", true);
// The first-run hints (touch_hints.ts): 1 show them, 2 only the weapons one
// is left, 0 seen
export const touch_hints = makeCvarDesc("touch_hints", "1", true);
export const touch_size = makeCvarDesc("touch_size", "1", true); // button scale
export const touch_opacity = makeCvarDesc("touch_opacity", "0.6", true);
export const touch_lefthanded = makeCvarDesc("touch_lefthanded", "0", true); // mirror the layout
export const touch_haptics = makeCvarDesc("touch_haptics", "1", true); // vibrate on button press (Android)
// 1: drag look turns as far per screen fraction on a tablet as on a phone
// (see touchLookScreenScale); 0: per pixel, the same on every screen
export const touch_look_screen = makeCvarDesc("touch_look_screen", "1", true);
// Drag look acceleration: fast flicks turn further than slow drags; 0 = off
export const touch_look_accel = makeCvarDesc("touch_look_accel", "0", true);

export function touchRegisterCvars(): void {
  touchPort.cvarRegisterVariable(touch_aimassist);
  touchPort.cvarRegisterVariable(touch_sensitivity);
  touchPort.cvarRegisterVariable(touch_gyro);
  touchPort.cvarRegisterVariable(touch_gyro_sensitivity);
  touchPort.cvarRegisterVariable(touch_gyro_deadzone);
  touchPort.cvarRegisterVariable(touch_gyro_smooth);
  touchPort.cvarRegisterVariable(touch_stick);
  touchPort.cvarRegisterVariable(touch_runlock);
  touchPort.cvarRegisterVariable(touch_hints);
  touchPort.cvarRegisterVariable(touch_size);
  touchPort.cvarRegisterVariable(touch_opacity);
  touchPort.cvarRegisterVariable(touch_lefthanded);
  touchPort.cvarRegisterVariable(touch_haptics);
  touchPort.cvarRegisterVariable(touch_look_screen);
  touchPort.cvarRegisterVariable(touch_look_accel);
}

/** touch_size as touchLayout uses it, and whether the layout is mirrored */
export function touchLayoutScale(): number {
  const scale = Math.min(Math.max(touch_size.value || 1, 0.5), 2);
  if (!touchUpright()) return scale;
  // no larger than leaves the two thumbs' controls side by side
  return Math.min(scale, Math.max(window.innerWidth / UPRIGHT_WIDTH, 0.5));
}

// What the upright layout needs across, px at touch_size 1
const UPRIGHT_WIDTH = 300;

/** Is the screen taller than it is wide */
export function touchUpright(): boolean {
  return typeof window !== "undefined" &&
    window.innerHeight > window.innerWidth;
}

export function touchLayoutMirrored(): boolean {
  return touch_lefthanded.value !== 0;
}
