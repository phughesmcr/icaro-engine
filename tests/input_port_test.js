// Driver functions in input_port.ts pass the browser driver's result through
// to the game modules that call them.

import {
  INPUT_RegisterDriver,
  Touch_MenuShown,
} from "../src/platform/input_port.ts";

Deno.test("Touch_MenuShown is false with no touch driver", () => {
  if (Touch_MenuShown() !== false) {
    throw new Error("default Touch_MenuShown should return false");
  }
});

// menu.ts M_MenuCanvasScale picks the touch-fit scale from this result
Deno.test("Touch_MenuShown returns the driver's touchMenuShown", () => {
  let shown = true;
  INPUT_RegisterDriver({ touchMenuShown: () => shown });
  try {
    if (Touch_MenuShown() !== true) {
      throw new Error("Touch_MenuShown should return true with the overlay up");
    }
    shown = false;
    if (Touch_MenuShown() !== false) {
      throw new Error("Touch_MenuShown should return false once hidden");
    }
  } finally {
    INPUT_RegisterDriver({ touchMenuShown: () => false });
  }
});
