import { assertEqual, assertExists } from "../../../support/assert.ts";
import { byId, withTouchControls } from "../../../support/touch_input.ts";

const cl_input = await import("../../../../src/client/input.ts");

const attacking = () => cl_input.inAttack.state & 1;
const resetButtons = () => {
  for (const b of [cl_input.inAttack, cl_input.inJump, cl_input.inDown]) {
    b.state = 0;
    b.down[0] = b.down[1] = 0;
  }
};

Deno.test("pointers: move, look and fire at once, each on its own", () =>
  withTouchControls({}, ({ touch, touched }) => {
    resetButtons();
    touched.down(1, 150, 300); // stick
    touched.move(1, 150, 200);
    touched.downOn(2, "touch-fire");
    touched.down(3, 420, 100); // look area
    touched.move(3, 440, 100);
    assertEqual(touch.touchGetMoveInput().run, true, "moving");
    assertEqual(touch.touchGetLookDelta().yaw < 0, true, "aiming");
    assertEqual(attacking(), 1, "firing");
    touched.up(2);
    assertEqual(attacking(), 0, "let go of FIRE");
    assertEqual(touch.touchGetMoveInput().run, true, "still moving");
  }));

Deno.test("pointers: cancel, lost capture, blur and a hidden page let go", () =>
  withTouchControls({}, ({ body, window, document, touch, touched }) => {
    // FakePage's document type is never: its textContent types conflict
    const doc: {
      visibilityState: DocumentVisibilityState;
      fire(type: string, event: object): void;
    } = document;
    const hold = () => {
      resetButtons();
      touched.down(1, 150, 300);
      touched.move(1, 150, 200);
      touched.downOn(2, "touch-fire");
      assertEqual(attacking(), 1, "firing");
    };
    const released = (what: string) => {
      assertEqual(touch.touchGetMoveInput().forward, 0, `${what}: stick`);
      assertEqual(attacking(), 0, `${what}: FIRE`);
    };

    hold();
    touched.cancel(1);
    touched.cancel(2);
    released("pointercancel");

    hold();
    // A child losing the pointer to the overlay's capture is not a loss
    byId(body, "touch-controls")?.fire("lostpointercapture", {
      pointerId: 1,
      target: byId(body, "touch-fire"),
    });
    assertEqual(touch.touchGetMoveInput().run, true, "still held");
    touched.lose(1);
    touched.lose(2);
    released("lostpointercapture");

    hold();
    window.fire("blur", {});
    released("blur");

    hold();
    doc.visibilityState = "hidden";
    doc.fire("visibilitychange", {});
    released("hidden page");
    doc.visibilityState = "visible";
  }));

Deno.test("hit areas reach past the drawn button, and the nearest centre wins", () =>
  withTouchControls({}, ({ touched }) => {
    resetButtons();
    const held = (x: number, y: number) => {
      touched.down(1, x, y);
      const out = [attacking(), cl_input.inDown.state & 1];
      touched.up(1);
      return out.join();
    };
    // FIRE (radius 44) and DOWN (radius 22) are 11 px apart
    const [fx, fy] = touched.centre("touch-fire");
    const [dx, dy] = touched.centre("touch-movedown");
    assertEqual(held(dx - 28, dy), "0,1", "past DOWN's edge");
    assertEqual(held(dx + 27, dy), "0,1", "in both margins: DOWN is nearer");
    assertEqual(held(dx + 31, dy - 3), "1,0", "past DOWN's margin: FIRE");
    assertEqual(held(fx - 40, fy), "1,0", "on FIRE's drawn face");
  }));

Deno.test("the second FIRE is hidden until shown, then fires on its own", () =>
  withTouchControls({}, ({ body, tl, touch, touched }) => {
    resetButtons();
    const fire2 = byId(body, "touch-fire2");
    assertExists(fire2);
    assertEqual(fire2.style.display, "none", "hidden at first");

    tl.tlHideButton("touch-fire2", false);
    touch.touchFrame();
    assertEqual(fire2.style.display, "flex", "shown");
    for (const first of [1, 2]) {
      touched.downOn(1, "touch-fire");
      touched.downOn(2, "touch-fire2");
      assertEqual(attacking(), 1, "firing");
      touched.up(first);
      assertEqual(attacking(), 1, `still firing after ${first} lifts`);
      touched.up(3 - first);
      assertEqual(attacking(), 0, "released");
    }

    const [x, y] = touched.centre("touch-fire2");
    touched.down(3, x, y);
    touched.move(3, x + 20, y);
    assertEqual(touch.touchGetLookDelta().yaw < 0, true, "drag aims");
    assertEqual(attacking(), 1, "while firing");
  }));
