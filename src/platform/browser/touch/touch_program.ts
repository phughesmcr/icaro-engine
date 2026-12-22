/// <reference lib="dom" />
// Origin: Icaro; FTEQW engine/client/in_generic.c; FTEQW engine/web/gl_vidweb.c
// Fingers handed to client QuakeC (CSQC_InputEvent). While the program holds
// the cursor (setcursormode), a finger is a mouse of its own to it: where it is
// (CSIE_MOUSEABS), then K_MOUSE1 down. A program that swallows the press keeps
// the finger until it lifts; otherwise the touch control under it has it.
//
// Deviations from FTEQW:
// - the press is K_MOUSE1, not K_TOUCH and its gestures (K_TOUCHTAP,
//   K_TOUCHSLIDE, K_TOUCHLONG), so what a program does with a click it does
//   with a tap;
// - only a program that holds the cursor gets fingers. FTEQW always sends them,
//   but then a program that takes K_MOUSE1 would stop the player looking;
// - a finger the program refused sends its release and no moves: they are the
//   touch control's.

import { touchPort } from "../../ports/touch_port.ts";
import type { TouchControl } from "./touch_state.ts";
import { touchSurfaceRect } from "./touch_menu.ts";

/**
 * The pointer each device number is, or null: number 1 is the first. The mouse
 * is 0, and a finger takes the lowest number free (gl_vidweb.c RemapTouchId).
 */
const devices: (number | null)[] = [];

/** Tells the program where the finger is, in the canvas it draws on */
function sendPosition(device: number, e: PointerEvent): void {
  const r = touchSurfaceRect();
  touchPort.csqcPointer(
    device,
    e.clientX - r.left,
    e.clientY - r.top,
    r.width,
    r.height,
  );
}

/** Offers a new finger to the program: true when it took it */
export function touchProgramOffer(e: PointerEvent): boolean {
  if (!touchPort.csqcCursor()) return false;
  let i = devices.indexOf(null);
  if (i < 0) i = devices.length;
  devices[i] = e.pointerId;
  sendPosition(i + 1, e);
  return touchPort.csqcPress(true, i + 1);
}

/**
 * A pointer lifted (e: its pointerup) or was lost (null): the program hears of
 * the release if the finger was offered to it, taken or not. taken: its last
 * position goes first.
 */
export function touchProgramLift(
  id: number,
  e: PointerEvent | null,
  taken: boolean,
): void {
  const i = devices.indexOf(id);
  if (i < 0) return;
  devices[i] = null;
  if (taken && e !== null) sendPosition(i + 1, e);
  touchPort.csqcPress(false, i + 1);
}

/** A finger the program took. The router sends its lift, as for a refused one */
export const programControl: TouchControl = {
  down: () => {},
  move(e) {
    const i = devices.indexOf(e.pointerId);
    if (i >= 0) sendPosition(i + 1, e);
  },
  up: () => {},
};
