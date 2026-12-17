// @ts-nocheck: the fake page is untyped
import { assertEqual } from "../../../support/assert.ts";
import { byId, withTouchControls } from "../../../support/touch_input.ts";

Deno.test("the upright note goes by itself, once a session", async () => {
  // the note's timer, run by hand
  const { setTimeout } = globalThis;
  let after = 0;
  let fire = () => {};
  globalThis.setTimeout = (fn, ms) => {
    after = ms;
    fire = fn;
    return 1;
  };
  try {
    await withTouchControls({}, ({ window, touch, body }) => {
      const oldW = window.innerWidth;
      const oldH = window.innerHeight;
      const turn = (w, h) => {
        window.innerWidth = w;
        window.innerHeight = h;
        window.fire("resize", {});
      };
      try {
        const note = byId(body, "touch-portrait");
        turn(375, 812);
        assertEqual(note.style.display, "block", "upright shows it");
        assertEqual(after, 5000, "for a few seconds");
        fire();
        assertEqual(note.style.display, "none", "then it goes");
        touch.touchDisable();
        touch.touchEnable();
        turn(812, 375);
        turn(375, 812);
        assertEqual(note.style.display, "none", "and stays gone");
      } finally {
        turn(oldW, oldH);
      }
    });
  } finally {
    globalThis.setTimeout = setTimeout;
  }
});
