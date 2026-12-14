// Driver functions in input_port.ts pass the browser driver's result through
// to the game modules that call them.
// @ts-nocheck: converted from JavaScript, not typed yet

import {
  inputDriverInstall,
  inputDriverRecord,
  touchMenuShown,
} from "../../../src/platform/ports/input_port.ts";

// menu.ts mMenuCanvasScale picks the touch-fit scale from this result
Deno.test("Touch_MenuShown is false with no touch driver, else the driver's touchMenuShown", () => {
  if (touchMenuShown() !== false) {
    throw new Error("Touch_MenuShown should be false with no driver");
  }
  let shown = true;
  inputDriverInstall({ ...inputDriverRecord(), touchMenuShown: () => shown });
  try {
    if (touchMenuShown() !== true) {
      throw new Error("Touch_MenuShown should return true with the overlay up");
    }
    shown = false;
    if (touchMenuShown() !== false) {
      throw new Error("Touch_MenuShown should return false once hidden");
    }
  } finally {
    inputDriverInstall({ ...inputDriverRecord(), touchMenuShown: () => false });
  }
});
