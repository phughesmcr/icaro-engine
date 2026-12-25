import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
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

import { touchFiring } from "../../../../src/platform/browser/touch/touch_controls.ts";
import { touchSyncCustom } from "../../../../src/platform/browser/touch/touch_buttons.ts";

const STAT_SHELLS = 6, STAT_ACTIVEWEAPON = 10;
const SHOTGUN = 1, AXE = 4096, NAILGUN = 4;

type TouchPage = Parameters<Parameters<typeof withTouchControls>[1]>[0];
type FakeElement = TouchPage["body"];
interface Client {
  items: number;
  stats: number[];
  intermission: number;
}
interface WheelPage extends TouchPage {
  cl: Client;
  sent: string[];
  slot(n: number): FakeElement;
  open(): boolean;
  tick(ms: number): void;
  tap(pointer: number, elementId: string): void;
}

function elementById(body: FakeElement, id: string): FakeElement {
  const el = byId(body, id);
  assertExists(el, "no element " + id);
  return el;
}

// The controls up with an axe, a shotgun and a nailgun with no nails, and a
// fake clock. `covered` is TouchPort.wheelCovers
async function withWheel(covered: boolean, fn: (page: WheelPage) => void) {
  const saved = { ...touchPort };
  using globals = new DisposableStack();
  const timers = new Map<number, [due: number, callback: () => void]>();
  let now = 0;
  let id = 0;
  try {
    await withTouchControls({ touch_size: "1" }, (page) => {
      globals.use(stubGlobal("setTimeout", (callback: () => void, ms = 0) => {
        timers.set(++id, [now + ms, callback]);
        return id;
      }));
      globals.use(
        stubGlobal("clearTimeout", (timer: number) => timers.delete(timer)),
      );
      const stats: number[] = new Array(32).fill(0);
      stats[0] = 100;
      stats[STAT_SHELLS] = 25;
      stats[STAT_ACTIVEWEAPON] = SHOTGUN;
      const cl = { items: AXE | SHOTGUN | NAILGUN, stats, intermission: 0 };
      const sent: string[] = [];
      Object.assign(touchPort, {
        cl,
        wheelCovers: () => covered,
        cbufAddText: (text: string) => sent.push(text.trim()),
      });
      const wheel = elementById(page.body, "touch-weapon-wheel");
      const slot = (n: number) => elementById(page.body, "touch-wheel-" + n);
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
    Object.assign(touchPort, saved);
    touchArea.leftHanded = false;
  }
}

Deno.test("wheel: sliding from WPN to a weapon picks it", () =>
  withWheel(true, ({ touched, open, slot, sent }) => {
    touched.downOn(1, "touch-weapon-next");
    const [x, y] = touched.centre("touch-weapon-next");
    touched.move(1, x + 65, y - 65); // the ring's second slot
    assert(open(), "open at the slide");
    touched.up(1);
    assertEqual(sent.join(), "impulse 2");
    assert(!open(), "closed");
    assertEqual(slot(2).style.display, "flex");
  }));

Deno.test("wheel: a tap leaves a row open to tap a slot, about 3 seconds", () =>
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
  withWheel(true, ({ touched, open, tap, slot, sent }) => {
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
    assertEqual(slot(7).style.display, "none", "no slot for one not owned");
    tap(4, "touch-fire");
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

    cl.stats[STAT_ACTIVEWEAPON] = 4096; // the axe, whole
    touch.touchFrame();
    assertEqual(slot(1).style.borderColor, "#ffc83c", "the axe");
    cl.stats[STAT_ACTIVEWEAPON] = 0; // none, not the axe
    touch.touchFrame();
    assert(slot(1).style.borderColor !== "#ffc83c", "0 is no weapon");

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

Deno.test("wheel: the ring waits for a slide or a still finger", () =>
  withWheel(true, ({ touched, open, slot, tick, sent }) => {
    const [x, y] = touched.centre("touch-weapon-next");
    touched.down(1, x, y);
    assert(!open(), "not at once");
    tick(130);
    assert(open(), "held");
    assertEqual(slot(2).style.borderRadius, "50%", "a ring");
    touched.cancel(1);

    // straight up is the axe: the slide shows the ring and picks by it
    touched.down(1, x, y);
    touched.move(1, x, y - 110);
    assert(open(), "slid");
    touched.up(1);
    // and one so quick that no pointermove arrives
    touched.down(1, x, y);
    touched.up(1, x, y - 110);
    assertEqual(sent.join(), "impulse 1,impulse 1");
    assert(!open(), "picked");
  }));

interface ScreenPage extends Pick<TouchPage, "touched" | "touch" | "tl"> {
  box(id: string): DOMRect;
  slots(): DOMRect[];
  open(): boolean;
  /** The screen, for messages */
  at: string;
  sent: string[];
  cl: Client;
}

/**
 * Runs fn with every weapon owned on a width x height screen, under a HUD that
 * reaches 126 px down, as the touch HUD does at 740x360
 */
async function onScreen(
  width: number,
  height: number,
  left: boolean,
  fn: (page: ScreenPage) => void,
) {
  const hand = left ? "1" : "0";
  await withTouchControls({ touch_lefthanded: hand }, (page) => {
    const { body, window, touch, tl } = page;
    const saved = { ...touchPort };
    const cl = { items: -1, stats: new Array(32).fill(100), intermission: 0 };
    const touched = fingers(body, width, height);
    const sent: string[] = [];
    try {
      window.innerWidth = width;
      window.innerHeight = height;
      touchArea.leftHanded = left;
      Object.assign(touchPort, {
        wheelCovers: () => true,
        hudBottom: () => 126,
        cbufAddText: (text: string) => sent.push(text.trim()),
        cl,
      });
      touch.touchFrame();
      const box = (id: string) =>
        styleBox(elementById(body, id), width, height);
      const slots = () =>
        [1, 2, 3, 4, 5, 6, 7, 8].map((n) => box("touch-wheel-" + n));
      const at = `${width}x${height}${left ? " left-handed" : ""}`;
      const wheel = elementById(body, "touch-weapon-wheel");
      const open = () => wheel.style.display === "block";
      fn({ touched, box, slots, open, at, sent, touch, tl, cl });
    } finally {
      Object.assign(touchPort, saved);
      touchArea.leftHanded = false;
      window.innerWidth = 640;
      window.innerHeight = 480;
    }
  });
}

const SCREENS: [width: number, height: number, left: boolean][] = [
  [740, 360, false],
  [740, 360, true],
  [667, 375, false],
  [667, 375, true],
];

/** Does box b reach into the circle drawn in box c */
function covers(b: DOMRect, c: DOMRect) {
  const x = c.left + c.width / 2, y = c.top + c.height / 2;
  const dx = Math.max(b.left - x, 0, x - b.right);
  const dy = Math.max(b.top - y, 0, y - b.bottom);
  return Math.hypot(dx, dy) < c.width / 2;
}

Deno.test("wheel: the ring is on screen", async () => {
  for (const [width, height, left] of SCREENS) {
    await onScreen(width, height, left, ({ touched, slots, at }) => {
      const [x, y] = touched.centre("touch-weapon-next");
      touched.down(1, x, y);
      touched.move(1, x, y + 20);
      for (const b of slots()) {
        assert(
          b.left >= 0 && b.top >= 0 && b.right <= width && b.bottom <= height,
          at,
        );
      }
    });
  }
});

Deno.test("wheel: a tap that drifts on WPN picks nothing", async () => {
  for (const [width, height, left] of SCREENS) {
    await onScreen(width, height, left, ({ touched, slots, at, sent }) => {
      const [x, y] = touched.centre("touch-weapon-next");
      // outward, where the pushed-in ring has a sector under the button
      touched.down(1, x, y);
      touched.up(1, x + (left ? -20 : 20), y);
      assertEqual(sent.length, 0, at);
      assertEqual(slots()[0].top, slots()[7].top, "the row " + at);
    });
  }
});

Deno.test("wheel: upright, where slots sit on WPN, a drifting tap picks nothing", async () => {
  await onScreen(375, 812, false, ({ touched, sent }) => {
    const [x, y] = touched.centre("touch-weapon-next");
    for (const [dx, dy] of [[14, 0], [-14, 0], [0, 14], [0, -14]]) {
      touched.down(1, x, y);
      touched.move(1, x + dx, y + dy);
      touched.up(1);
      touched.down(2, 10, 200); // elsewhere: the row closes
      touched.up(2);
    }
    assertEqual(sent.length, 0);
  });
});

Deno.test("wheel: a tap lays the weapons in a row clear of what matters", async () => {
  for (const [width, height, left] of SCREENS) {
    await onScreen(width, height, left, ({ touched, box, slots, at }) => {
      touched.downOn(1, "touch-weapon-next");
      touched.up(1);
      const wpn = box("touch-weapon-next");
      const row = slots();
      for (let i = 0; i < 8; i++) {
        const b = row[i];
        assertEqual(b.top, row[0].top, "one row");
        assert(b.width >= 32 && b.height >= 32, "touchable " + at);
        assert(b.left >= 0 && b.right <= width, "on screen " + at);
        assert(b.top >= 126, "below the HUD " + at);
        assert(b.bottom < height / 2 - 8, "above the crosshair " + at);
        assert(
          left ? b.left >= wpn.right : b.right <= wpn.left,
          "inward " + at,
        );
        if (i > 0) assert(b.left >= row[i - 1].right, "apart " + at);
        for (const id of ["touch-fire", "touch-jump", "touch-weapon-prev"]) {
          assert(!covers(b, box(id)), `${id} covered ${at}`);
        }
      }
    });
  }
});

Deno.test("wheel: FIRE and JUMP with the row open work and pick nothing", async () => {
  for (const [width, height, left] of SCREENS) {
    await onScreen(width, height, left, (page) => {
      const { touched, box, open, at, sent, touch, tl } = page;
      const tapRow = () => {
        touched.downOn(1, "touch-weapon-next");
        touched.up(1);
      };
      tapRow();
      touched.downOn(2, "touch-fire");
      assert(touchFiring(), "fired " + at);
      touched.up(2);
      assertEqual(sent.length, 0, "picked nothing " + at);

      // a custom layout with FIRE under the row: the button still wins
      tapRow();
      const slot = box("touch-wheel-4");
      const x = slot.left + slot.width / 2, y = slot.top + slot.height / 2;
      tl.tlMoveButton("touch-fire", false, left ? x : width - x, height - y);
      touch.touchFrame();
      touched.down(3, x, y);
      assert(touchFiring(), "FIRE over a slot " + at);
      assert(!open(), "closed " + at);
      touched.up(3);
      assertEqual(sent.length, 0, "picked nothing " + at);

      tl.tlResetButtons(false);
      tl.tlMoveButton("touch-jump", false, left ? x : width - x, height - y);
      touch.touchFrame();
      tapRow();
      touched.down(4, x, y);
      assert(!open(), "JUMP over a slot " + at);
      touched.up(4);
      assertEqual(sent.length, 0, "picked nothing " + at);
    });
  }
});

const BUTTONS = [
  "touch-fire",
  "touch-jump",
  "touch-weapon-next",
  "touch-weapon-prev",
];

Deno.test("wheel: upright, the row sits on the action buttons by the thumb", async () => {
  for (const [width, height] of [[375, 812], [360, 740]]) {
    for (const left of [false, true]) {
      await onScreen(width, height, left, ({ touched, box, slots, at }) => {
        touched.downOn(1, "touch-weapon-next");
        touched.up(1);
        const top = Math.min(...BUTTONS.map((id) => box(id).top));
        for (const b of slots()) {
          assert(b.bottom <= top && b.bottom >= top - 8, "on them " + at);
          assert(b.top >= height / 2 + 8, "below the crosshair " + at);
          assert(b.left >= 0 && b.right <= width, "on screen " + at);
          assert(b.width >= 32 && b.height >= 32, "touchable " + at);
        }
      });
    }
  }
});

Deno.test("wheel: upright without room by the thumb, the row is above the crosshair", async () => {
  const above = ({ touched, slots, at }: ScreenPage) => {
    touched.downOn(1, "touch-weapon-next");
    touched.up(1);
    for (const b of slots()) assert(b.bottom < 1000 && b.top >= 0, at);
    return slots()[0].bottom;
  };
  await onScreen(320, 568, false, (page) => {
    assert(above(page) < 568 / 2 - 8, "a short screen");
  });
  await onScreen(375, 812, false, (page) => {
    for (let i = 0; i < 8; i++) page.tl.tlAddCustom("C" + i, "impulse 1");
    touchSyncCustom();
    page.touch.touchFrame();
    assert(above(page) < 812 / 2 - 8, "many custom buttons");
  });
});

Deno.test("wheel: turning the screen closes the row", async () => {
  await onScreen(375, 812, false, ({ touched, open, touch }) => {
    touched.downOn(1, "touch-weapon-next");
    touched.up(1);
    assert(open());
    window.innerWidth = 812;
    window.innerHeight = 375;
    touch.touchFrame();
    assert(!open());
  });
});

Deno.test("wheel: the row takes in a weapon picked up while it is open", async () => {
  await onScreen(740, 360, false, ({ touched, box, cl, touch, sent }) => {
    cl.items = AXE | NAILGUN;
    touched.downOn(1, "touch-weapon-next");
    touched.up(1);
    const before = box("touch-wheel-4").left;
    cl.items |= SHOTGUN;
    touch.touchFrame();
    assert(box("touch-wheel-2").right < box("touch-wheel-4").left, "in order");
    assertEqual(box("touch-wheel-4").left, before, "the row grows inward");
    touched.downOn(2, "touch-wheel-2");
    touched.up(2);
    assertEqual(sent.join(), "impulse 2");
  });
});
