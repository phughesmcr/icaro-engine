import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../../../support/assert.ts";
import { byId, withTouchControls } from "../../../support/touch_input.ts";

// On a 640x480 page at touch_size 1 the stick's radius is 60, and its side of
// the screen is left of x 288

Deno.test("stick: floating stays where the thumb landed, and rests as a hint", () =>
  withTouchControls({ touch_stick: "0" }, ({ body, touch, touched }) => {
    const base = byId(body, "touch-stick");
    assertExists(base);
    touched.down(1, 150, 300);
    touched.move(1, 150, 200);
    assertNear(touch.touchGetMoveInput().forward, 1, 1e-9, "full forward");
    assertEqual(touch.touchGetMoveInput().run, true, "running");
    assertEqual(base.style.transform, "translate(90px,240px)", "base stays");
    // 80 px back is still above where the thumb landed
    touched.move(1, 150, 280);
    assertEqual(touch.touchGetMoveInput().forward > 0, true, "still forward");
    touched.up(1);
    assertEqual(touch.touchGetMoveInput().forward, 0, "stopped");
    assertEqual(base.style.transform, "translate(48px,288px)", "rests");
    assert(Number(base.style.opacity) > 0, "faintly");
  }));

Deno.test("stick: trailing follows past the rim, so a reversal answers at once", () =>
  withTouchControls({ touch_stick: "1" }, ({ body, touch, touched }) => {
    touched.down(1, 150, 300);
    touched.move(1, 150, 200);
    assertEqual(
      byId(body, "touch-stick")?.style.transform,
      "translate(90px,200px)",
      "the base followed, the thumb on its rim",
    );
    touched.move(1, 150, 280);
    assertEqual(touch.touchGetMoveInput().forward < 0, true, "backward");
  }));

Deno.test("stick: fixed stays at its place wherever the thumb lands", () =>
  withTouchControls({ touch_stick: "2" }, ({ body, touch, touched }) => {
    const base = byId(body, "touch-stick");
    assertExists(base);
    const at = base.style.transform;
    assertEqual(at, "translate(48px,288px)", "shown at rest");
    assertEqual(Number(base.style.opacity) > 0, true, "faintly");
    // Its centre is (108, 348): a thumb above it moves at once
    touched.down(1, 108, 280);
    assertNear(touch.touchGetMoveInput().forward, 1, 1e-9, "full forward");
    touched.move(1, 250, 348);
    assertNear(touch.touchGetMoveInput().right, 1, 1e-9, "full right");
    assertEqual(base.style.transform, at, "the base stays");
  }));
