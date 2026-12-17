// Origin: Icaro
// Aim slowdown for touch players (touch_aimslow): how much of a finger drag's
// turn is left while the crosshair is on or near a live enemy. It only scales
// the player's own drag (touch_look.ts): never the gyro, mouse or gamepad, and
// it never moves the view.

import { cvarRegisterVariable } from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import type { CrosshairTarget } from "./crosshair_target.ts";

/** The part of the turn speed taken away on an enemy, 0 (off) to AIM_SLOW_MAX */
export const touch_aimslow = new Cvar("touch_aimslow", "0", true);

/** Under 1, so that a drag can always leave an enemy */
export const AIM_SLOW_MAX = 0.8;

// Degrees from an enemy's edge at which the slowdown has gone
const FALLOFF = 4;
// Time constant of the change, in seconds, so the speed never jumps
const EASE = 0.05;

export function aimSlowInit(): void {
  cvarRegisterVariable(touch_aimslow);
}

/** touch_aimslow held to 0..AIM_SLOW_MAX */
export function aimSlowAmount(): number {
  const value = touch_aimslow.value;
  return value > 0 ? Math.min(value, AIM_SLOW_MAX) : 0;
}

/**
 * Sets the drag's look scale for a move `dt` seconds long. A null `target` is
 * that nothing may slow the drag now: full speed at once.
 */
export function aimSlowFrame(
  target: Readonly<CrosshairTarget> | null,
  amount: number,
  dt: number,
): void {
  if (target === null || amount === 0) {
    touchArea.dragLookScale = 1;
    return;
  }
  const near = target.friendly ?
    0 :
    Math.max(0, 1 - target.edgeDegrees / FALLOFF);
  const goal = 1 - amount * near * near * (3 - 2 * near); // smoothstep
  touchArea.dragLookScale += (goal - touchArea.dragLookScale) *
    (1 - Math.exp(-dt / EASE));
}
