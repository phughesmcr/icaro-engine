// @ts-nocheck: the fake page is untyped
import { assertEqual } from "../../../support/assert.ts";
import { byId, withTouchControls } from "../../../support/touch_input.ts";
import { inDown } from "../../../../src/client/input.ts";
import { touchPort } from "../../../../src/platform/ports/touch_port.ts";

Deno.test("place: DOWN shows only while it does something, and lets go when it hides", () =>
  withTouchControls({}, ({ body, touch, touched }) => {
    const down = byId(body, "touch-movedown");
    const { canDescend } = touchPort;
    try {
      touchPort.canDescend = () => true;
      touch.touchFrame();
      assertEqual(down.style.display, "flex", "in water");
      touched.downOn(1, "touch-movedown");
      assertEqual(inDown.state & 1, 1, "held");
      touchPort.canDescend = () => false;
      touch.touchFrame();
      assertEqual(down.style.display, "none", "out of the water");
      assertEqual(inDown.state & 1, 0, "let go");
      touched.up(1);
      assertEqual(inDown.state & 1, 0, "the lift does nothing");
      touch.touchSetEditing(true);
      assertEqual(down.style.display, "flex", "the layout editor has it");
    } finally {
      touch.touchSetEditing(false);
      touchPort.canDescend = canDescend;
    }
  }));

Deno.test("place: DOWN hidden in the layout stays hidden in water", () =>
  withTouchControls({}, ({ body, touch, tl }) => {
    tl.tlSetButton("touch-movedown", 176, 100, 44, true);
    touch.touchFrame();
    assertEqual(byId(body, "touch-movedown").style.display, "none");
    touch.touchSetEditing(true);
    touch.touchSetEditing(false);
    assertEqual(byId(body, "touch-movedown").style.display, "none");
  }));
