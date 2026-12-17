// touch_look.ts: how far a finger's drag turns the view, against the gyro
// @ts-nocheck: fake DOM events

import { assertEqual, assertNear } from "../../../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const { withTouchControls } = await import("../../../support/touch_input.ts");
const { touchArea } = await import(
  "../../../../src/platform/ports/touch_port.ts"
);

Deno.test("aim slowdown scales a finger's drag, not the gyro", async () => {
  const had = globalThis.DeviceMotionEvent;
  globalThis.DeviceMotionEvent = class {};
  try {
    await withTouchControls(
      { touch_gyro: "1" },
      ({ window, touch, touched }) => {
        // the yaw of a drag, then of the phone turning, at this scale
        const yaws = (scale, at) => {
          touchArea.dragLookScale = scale;
          touched.down(1, 500, 200);
          touched.move(1, 550, 200);
          touched.up(1);
          const drag = touch.touchGetLookDelta().yaw;
          for (const timeStamp of [at, at + 100]) {
            const rotationRate = { alpha: 0, beta: 0, gamma: 90 };
            window.fire("devicemotion", { rotationRate, timeStamp });
          }
          return [drag, touch.touchGetLookDelta().yaw];
        };
        const [drag, gyro] = yaws(1, 1000);
        const [slowedDrag, sameGyro] = yaws(0.5, 2000);
        assertEqual(drag < -1, true, "the drag turned: " + drag);
        assertNear(slowedDrag, drag / 2, 1e-6, "half as far");
        assertEqual(gyro > 1, true, "the gyro turned: " + gyro);
        assertNear(sameGyro, gyro, 1e-6, "as far as before");
      },
    );
  } finally {
    touchArea.dragLookScale = 1;
    globalThis.DeviceMotionEvent = had;
  }
});
