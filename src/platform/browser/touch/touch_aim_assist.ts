/// <reference lib="dom" />
// Origin: Icaro
// Aim assist: touch_aimassist sets the server's autoaim cone

import { touchPort } from "../../ports/touch_port.ts";
import {
  touchAimAssistCone,
  touchAimAssistLevel,
} from "../../ports/aim_assist.ts";
import { touch_aimassist } from "./touch_cvars.ts";

// AIM ASSIST
//
// Web-only, no C counterpart. Touch aiming is coarse, so touch_aimassist
// widens or narrows the cone pfAim searches for a target, by setting the
// server's sv_aim (the cosine of the cone's half-angle). pfAim is unchanged:
// it keeps the view's heading and only takes the target's height, so a wider
// cone helps with vertical aim. Only the browser's own server reads sv_aim
// (single player and games this browser hosts, where it applies to every
// player); an online room runs its own.

// The level last written to sv_aim. Level 0, the default, matches sv_aim's
// default of 1, so nothing is written until the slider or a config says
// otherwise; a saved level is applied on the first frame.
// The Local game page's Autoaim row (cvars.ts) writes sv_aim too; the
// one changed last wins, as with a console sv_aim. The slider shows sv_aim.
let aimAssistApplied = 0;

/**
 * Writes sv_aim when touch_aimassist changes (from the menu or the console).
 * Called every client frame, in touch mode or not: the menu row is on every
 * device, and any mouse movement leaves touch mode.
 */
export function touchAimAssistFrame(): void {
  const level = touchAimAssistLevel(touch_aimassist.value);
  if (level === aimAssistApplied) return;
  if (touchPort.cvarFindVar("sv_aim") === null) return;
  aimAssistApplied = level;
  touchPort.cvarSetValue("sv_aim", touchAimAssistCone(level));
}
