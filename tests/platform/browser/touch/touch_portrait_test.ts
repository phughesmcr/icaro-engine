import { assertEqual, assertExists } from "../../../support/assert.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { byId, withTouchControls } from "../../../support/touch_input.ts";
import { ca_connected } from "../../../../src/platform/key_codes.ts";
import { touchPort } from "../../../../src/platform/ports/touch_port.ts";

Deno.test("the upright note: in a level only, gone by a tap or by itself, once a session", async () => {
  // the note's timer, run by hand
  const saved = { ...touchPort };
  const timers: { fn: () => void; ms: number }[] = [];
  using _timeout = stubGlobal(
    "setTimeout",
    (fn: () => void, ms: number) => timers.push({ fn, ms }),
  );
  try {
    await withTouchControls({}, ({ window, touch, body }) => {
      const oldW = window.innerWidth;
      const oldH = window.innerHeight;
      const turn = (w: number, h: number) => {
        window.innerWidth = w;
        window.innerHeight = h;
        window.fire("resize", {});
      };
      const cl = { intermission: 0, stats: [0], items: 0 };
      Object.assign(touchPort, {
        cl,
        cls: { state: ca_connected, demoplayback: false },
      });
      try {
        const note = byId(body, "touch-portrait");
        assertExists(note);
        const shown = () => note.style.display === "block";
        turn(375, 812);
        touch.touchFrame();
        assertEqual(shown(), false, "not while the level loads");
        assertEqual(timers.length, 0, "its time hasn't started");
        cl.stats[0] = 100;
        touch.touchFrame();
        assertEqual(shown(), true, "in a level, upright");
        assertEqual(timers[0].ms, 5000, "for a few seconds");
        touch.touchDisable();
        assertEqual(shown(), false, "a menu hides it");
        touch.touchEnable();
        assertEqual(shown(), true, "and back");
        turn(812, 375);
        assertEqual(shown(), false, "not in landscape");
        turn(375, 812);
        timers[0].fn();
        assertEqual(shown(), false, "then it goes");
        touch.touchDisable();
        touch.touchEnable();
        touch.touchFrame();
        assertEqual(shown(), false, "and stays gone");
        note.fire("click", {}); // a tap does the same
        assertEqual(shown(), false);
      } finally {
        turn(oldW, oldH);
      }
    });
  } finally {
    Object.assign(touchPort, saved);
  }
});
