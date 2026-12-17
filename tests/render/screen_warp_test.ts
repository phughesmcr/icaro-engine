// screen_warp.ts: when r_waterwarp warps the view.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const screenwarp = await import("../../src/render/screen_warp.ts");

Deno.test("r_waterwarp 1 warps in a liquid or when forced", () => {
  const active = screenwarp.rWaterWarpActive;
  assertEqual(active(1, true, false), true, "in a liquid");
  assertEqual(active(1, false, false), false, "air");
  assertEqual(active(0, true, false), false, "off");
  assertEqual(
    active(2, true, false),
    false,
    "2 is the FOV warp, not the screen warp",
  );
  assertEqual(active(1, false, true), true, "forced in air");
  assertEqual(active(0, false, true), false, "forced, off");
  assertEqual(
    active(2, false, true),
    false,
    "forced, but 2 is the FOV warp",
  );
});
