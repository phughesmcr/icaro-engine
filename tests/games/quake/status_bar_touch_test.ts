// The touch HUD's place on the screen (status_bar_touch.ts sbarTouchPlace).

import { assertEquals } from "@std/assert";

await import("../../../src/render/world_surfaces.ts");
globalThis.window = { devicePixelRatio: 1 } as unknown as
  & Window
  & typeof globalThis;

const { sbarTouchPlace } = await import(
  "../../../src/games/quake/status_bar_touch.ts"
);

Deno.test("the touch HUD spreads across the top where it fits", () => {
  const at = (...args: Parameters<typeof sbarTouchPlace>) => {
    const p = sbarTouchPlace(...args);
    return [p.statsX, p.ammoX, p.top, p.edge, p.alignLeft];
  };
  // screen, rows width, safe left, top, right, left-handed, bar left, right,
  // bottom
  // armour and health beside the pause button, ammo in the other corner
  assertEquals(
    at(560, 192, 20, 0, 0, false, 30, 60, 40),
    [68, 456, 8, 552, false],
  );
  // left-handed: mirrored, and it stays so while the buttons are away
  assertEquals(
    at(560, 192, 0, 0, 0, true, 500, 530, 40),
    [296, 8, 8, 8, true],
  );
  assertEquals(at(560, 192, 0, 0, 0, true, 0, 0, 0), [356, 8, 8, 8, true]);
  // too narrow: one block, under the button it would cover
  assertEquals(
    at(320, 192, 0, 0, 0, false, 10, 40, 40),
    [16, 216, 44, 312, false],
  );
  assertEquals(
    at(320, 192, 0, 0, 0, true, 280, 310, 40),
    [8, 208, 44, 8, true],
  );
  assertEquals(at(320, 192, 0, 0, 0, true, 0, 0, 0), [8, 208, 8, 8, true]);
  // one block beside the buttons, where only that fits
  assertEquals(
    at(400, 192, 0, 0, 0, false, 10, 80, 40),
    [96, 296, 8, 392, false],
  );
});
