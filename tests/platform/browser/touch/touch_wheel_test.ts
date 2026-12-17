// @ts-nocheck: the fake page is untyped
import { assert, assertEqual } from "../../../support/assert.ts";
import {
  byId,
  fingers,
  styleBox,
  withTouchControls,
} from "../../../support/touch_input.ts";
import {
  touchArea,
  touchPort,
} from "../../../../src/platform/ports/touch_port.ts";

const STAT_SHELLS = 6, STAT_ACTIVEWEAPON = 10;
const SHOTGUN = 1, AXE = 4096, NAILGUN = 4;

// The controls up with an axe, a shotgun and a nailgun with no nails, and a
// fake clock. `covered` is TouchPort.wheelCovers
async function withWheel(covered, fn) {
  const saved = { ...touchPort };
  const { setTimeout, clearTimeout } = globalThis;
  const timers = new Map();
  let now = 0;
  let id = 0;
  try {
    await withTouchControls({ touch_size: "1" }, (page) => {
      globalThis.setTimeout = (callback, ms = 0) => {
        timers.set(++id, [now + ms, callback]);
        return id;
      };
      globalThis.clearTimeout = (timer) => timers.delete(timer);
      const stats = new Array(32).fill(0);
      stats[0] = 100;
      stats[STAT_SHELLS] = 25;
      stats[STAT_ACTIVEWEAPON] = SHOTGUN;
      const cl = { items: AXE | SHOTGUN | NAILGUN, stats, intermission: 0 };
      const sent = [];
      Object.assign(touchPort, {
        cl,
        wheelCovers: () => covered,
        cbufAddText: (text) => sent.push(text.trim()),
      });
      const wheel = byId(page.body, "touch-weapon-wheel");
      const slot = (n) => byId(page.body, "touch-wheel-" + n);
      const { touched } = page;
      return fn({
        ...page,
        cl,
        sent,
        slot,
        open: () => wheel.style.display === "block",
        tick(ms) {
          now += ms;
          for (const [timer, [due, callback]] of timers) {
            if (due <= now && timers.delete(timer)) callback();
          }
        },
        tap(pointer, elementId) {
          touched.downOn(pointer, elementId);
          touched.up(pointer);
        },
      });
    });
  } finally {
    Object.assign(globalThis, { setTimeout, clearTimeout });
    Object.assign(touchPort, saved);
    touchArea.leftHanded = false;
  }
}

Deno.test("wheel: a touch opens it at once, and sliding to a weapon picks it", () =>
  withWheel(true, ({ touched, open, slot, sent }) => {
    touched.downOn(1, "touch-weapon-next");
    assert(open(), "open on the touch");
    const [x, y] = touched.centre("touch-wheel-2");
    touched.move(1, x, y);
    touched.up(1);
    assertEqual(sent.join(), "impulse 2");
    assert(!open(), "closed");
    assertEqual(slot(2).style.display, "flex");
  }));

Deno.test("wheel: a tap leaves it open for a tap on a slot, about 3 seconds", () =>
  withWheel(true, ({ touched, open, tap, tick, sent }) => {
    // a few pixels of drift is still a tap
    const [x, y] = touched.centre("touch-weapon-next");
    touched.down(1, x, y);
    touched.move(1, x + 6, y + 4);
    touched.up(1);
    assert(open(), "left open");
    assertEqual(sent.length, 0);
    tap(2, "touch-wheel-1");
    assertEqual(sent.join(), "impulse 1");
    assert(!open(), "picked");

    tap(1, "touch-weapon-next");
    tick(2900);
    assert(open(), "not yet");
    tick(200);
    assert(!open(), "timed out");

    tap(1, "touch-weapon-next");
    tap(1, "touch-weapon-next");
    assert(!open(), "a second tap on WPN closes");
    assertEqual(sent.length, 1);
  }));

Deno.test("wheel: a tap elsewhere closes it and still does its job", () =>
  withWheel(true, ({ touched, open, tap, sent }) => {
    tap(1, "touch-weapon-next");
    tap(2, "touch-weapon-prev");
    assert(!open(), "closed");
    assertEqual(sent.join(), "impulse 12", "and cycled");

    tap(1, "touch-weapon-next");
    touched.down(3, 150, 300); // the stick's side, off the ring
    assert(!open(), "closed by the stick");
    touched.move(3, 150, 240);
    touched.up(3);

    tap(1, "touch-weapon-next");
    tap(4, "touch-wheel-7"); // a weapon the player lacks has no slot
    assert(!open(), "closed");
    assertEqual(sent.length, 1, "nothing picked");
  }));

Deno.test("wheel: holding WPN and lifting off the slots closes it", () =>
  withWheel(true, ({ touched, open, tick, sent }) => {
    touched.downOn(1, "touch-weapon-next");
    tick(400);
    touched.up(1);
    assert(!open());
    touched.downOn(1, "touch-weapon-next");
    touched.cancel(1);
    assert(!open(), "cancelled");
    assertEqual(sent.length, 0);
  }));

Deno.test("wheel: slots show ammo while open, dim without, and mark the weapon", () =>
  withWheel(true, ({ tap, slot, cl, touch, open }) => {
    tap(1, "touch-weapon-next");
    assertEqual(slot(1).textContent, "AXE");
    assertEqual(slot(2).textContent, "SG\n25");
    assertEqual(slot(2).style.borderColor, "#ffc83c", "in hand");
    assert(slot(1).style.borderColor !== "#ffc83c", "not in hand");
    assertEqual(slot(4).textContent, "NG\n0");
    assertEqual(slot(4).style.opacity, "0.4", "no nails");
    assertEqual(slot(3).style.display, "none", "not owned");

    cl.stats[STAT_SHELLS] = 24;
    cl.stats[STAT_ACTIVEWEAPON] = AXE;
    cl.items |= 2;
    touch.touchFrame();
    assertEqual(slot(2).textContent, "SG\n24");
    assertEqual(slot(1).style.borderColor, "#ffc83c", "now in hand");
    assert(slot(2).style.borderColor !== "#ffc83c", "no longer");
    assertEqual(slot(3).style.display, "flex", "picked up");

    cl.stats[STAT_ACTIVEWEAPON] = 0; // the axe, as a server's byte sends it
    touch.touchFrame();
    assertEqual(slot(1).style.borderColor, "#ffc83c", "the axe as 0");

    cl.stats[0] = 0;
    touch.touchFrame();
    assert(!open(), "dead");
  }));

Deno.test("wheel: a game it doesn't cover keeps tap to cycle and hold to open", () =>
  withWheel(false, ({ touched, open, tap, tick, sent }) => {
    tap(1, "touch-weapon-next");
    assert(!open(), "not left open");
    assertEqual(sent.join(), "impulse 10", "cycled");

    touched.downOn(1, "touch-weapon-next");
    assert(!open(), "not at once");
    tick(350);
    assert(open(), "held");
    const [x, y] = touched.centre("touch-wheel-2");
    touched.move(1, x, y);
    touched.up(1);
    assertEqual(sent.join(), "impulse 10,impulse 2");
  }));

Deno.test("wheel: the ring is on screen at 740x360, 667x375 and left-handed", async () => {
  for (const [width, height] of [[740, 360], [667, 375]]) {
    for (const left of [false, true]) {
      await withTouchControls(
        { touch_lefthanded: left ? "1" : "0" },
        (page) => {
          const { body, window, touch } = page;
          const wheelCovers = touchPort.wheelCovers;
          const cl = touchPort.cl;
          const touched = fingers(body, width, height);
          try {
            window.innerWidth = width;
            window.innerHeight = height;
            touchArea.leftHanded = left;
            touchPort.wheelCovers = () => true;
            touchPort.cl = {
              items: -1,
              stats: new Array(32).fill(100),
              intermission: 0,
            };
            touch.touchFrame();
            touched.downOn(1, "touch-weapon-next");
            for (let n = 1; n <= 8; n++) {
              const b = styleBox(byId(body, "touch-wheel-" + n), width, height);
              assert(
                b.left >= 0 && b.top >= 0 && b.right <= width &&
                  b.bottom <= height,
                `slot ${n} at ${width}x${height} left ${left}`,
              );
            }
            touched.cancel(1);
          } finally {
            touchPort.wheelCovers = wheelCovers;
            touchPort.cl = cl;
            touchArea.leftHanded = false;
            window.innerWidth = 640;
            window.innerHeight = 480;
          }
        },
      );
    }
  }
});
