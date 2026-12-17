// The touch HUD's place on the screen (status_bar_touch.ts sbarTouchPlace).

import { assertEquals } from "@std/assert";

await import("../../../src/render/world_surfaces.ts");
globalThis.window = { devicePixelRatio: 1 } as unknown as
  & Window
  & typeof globalThis;

const { sbarTouchPlace } = await import(
  "../../../src/games/quake/status_bar_touch.ts"
);

Deno.test("the touch HUD takes the top corner away from the touch buttons", () => {
  const at = (...args: Parameters<typeof sbarTouchPlace>) => {
    const p = sbarTouchPlace(...args);
    return [p.left, p.top, p.onLeft];
  };
  // screen, HUD width, safe left, top, right, bar left, right, bottom
  // no buttons: the top right corner
  assertEquals(at(640, 296, 0, 0, 0, 0, 0, 0), [336, 8, false]);
  // beside the buttons, clear of a notch
  assertEquals(at(640, 296, 20, 10, 20, 30, 200, 40), [316, 18, false]);
  // under them where it doesn't fit beside them
  assertEquals(at(480, 296, 0, 0, 0, 10, 200, 40), [176, 44, false]);
  // left-handed: the buttons are on the right
  assertEquals(at(640, 296, 20, 0, 0, 440, 630, 40), [28, 8, true]);
  assertEquals(at(480, 296, 0, 0, 0, 280, 470, 40), [8, 44, true]);
});
