/// <reference lib="dom" />
// Origin: Icaro
// What the end of a touch may do that needs a user activation

import { touchRequestFullscreen } from "./touch_fullscreen.ts";
import { gyroUpdate } from "./touch_gyro.ts";

// touchend is a user activation (touchstart is not in Chrome): fullscreen
// and the iOS motion permission prompt can only be requested from it
export function onGameTouchEnd(e: TouchEvent): void {
  if (e.type !== "touchend") return;
  touchRequestFullscreen();
  gyroUpdate(true);
}
