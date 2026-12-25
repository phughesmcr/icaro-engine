import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import {
  byId,
  styleBox,
  withTouchControls,
} from "../../../support/touch_input.ts";
import { inDown } from "../../../../src/client/input.ts";
import { Model } from "../../../../src/sim/model/types.ts";
import { touchPort } from "../../../../src/platform/ports/touch_port.ts";

Deno.test("place: DOWN shows only while it does something, and lets go when it hides", () =>
  withTouchControls({}, ({ body, touch, touched }) => {
    const down = byId(body, "touch-movedown");
    assertExists(down);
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
    tl.tlHideButton("touch-movedown", true);
    touch.touchFrame();
    assertEqual(byId(body, "touch-movedown")?.style.display, "none");
    touch.touchSetEditing(true);
    touch.touchSetEditing(false);
    assertEqual(byId(body, "touch-movedown")?.style.display, "none");
  }));

type TouchPage = Parameters<Parameters<typeof withTouchControls>[1]>[0];

// The controls on an upright phone as circles, the stick as its resting base
function uprightCircles(page: TouchPage, w: number, h: number) {
  const circles = [];
  for (
    const id of [
      "touch-fire",
      "touch-fire2",
      "touch-jump",
      "touch-weapon-next",
      "touch-weapon-prev",
      "touch-movedown",
      "touch-custom-1",
      "touch-custom-2",
      "touch-game-1",
      "touch-game-2",
      "touch-game-3",
      "touch-game-4",
    ]
  ) {
    const el = byId(page.body, id);
    assertExists(el, id + " is shown");
    assert(el.style.display !== "none", id + " is shown");
    const r = styleBox(el, w, h);
    circles.push({
      id,
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      r: r.width / 2,
    });
  }
  const stick = byId(page.body, "touch-stick");
  assertExists(stick);
  const place = stick.style.transform.match(/-?[\d.]+/g);
  assertExists(place);
  const [x, y] = place.map(Number);
  const radius = parseFloat(stick.style.width) / 2;
  circles.push({ id: "stick", x: x + radius, y: y + radius, r: radius });
  return circles;
}

Deno.test("upright, the controls keep on screen, apart and under the crosshair", async () => {
  for (const size of ["1", "1.3"]) {
    for (const lefthanded of ["0", "1"]) {
      await withTouchControls(
        { touch_size: size, touch_lefthanded: lefthanded },
        (page) => {
          const { window, tl, touch } = page;
          const oldW = window.innerWidth;
          const oldH = window.innerHeight;
          const { gameButtons, cl } = touchPort;
          assertExists(cl);
          try {
            // a map, so the controls read the game's buttons
            touchPort.cl = { ...cl, worldmodel: new Model() };
            touchPort.gameButtons = () =>
              ["USE", "GADGET", "BUILD", "SHOP"].map((label, i) => ({
                label,
                impulse: 30 + i,
                stat: null,
              }));
            tl.tlHideButton("touch-fire2", false);
            tl.tlAddCustom("USE", "impulse 1");
            tl.tlAddCustom("GO", "impulse 2");
            for (const [w, h] of [[375, 812], [360, 740], [320, 568]]) {
              window.innerWidth = w;
              window.innerHeight = h;
              touch.touchFrame();
              const at = `${w}x${h} size ${size} left ${lefthanded}`;
              const circles = uprightCircles(page, w, h);
              for (const [i, a] of circles.entries()) {
                assert(
                  a.x - a.r >= 0 && a.x + a.r <= w && a.y - a.r >= 0 &&
                    a.y + a.r <= h,
                  `${a.id} is on screen, ${at}`,
                );
                assert(
                  Math.hypot(a.x - w / 2, a.y - h / 2) > a.r + 8,
                  `${a.id} is off the crosshair, ${at}`,
                );
                for (const b of circles.slice(i + 1)) {
                  assert(
                    Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r,
                    `${a.id} and ${b.id} are apart, ${at}`,
                  );
                }
              }
            }
            // over a status bar (touch_hud 0) the whole stack rises together
            const { sbarGetFootprint } = touchPort;
            try {
              for (const [w, h] of [[375, 812], [320, 568]]) {
                window.innerWidth = w;
                window.innerHeight = h;
                const bar = { x: 0, y: h - 54, w, h: 54 };
                touchPort.sbarGetFootprint = () => [bar];
                touch.touchFrame();
                const at = `${w}x${h} size ${size} over the status bar`;
                const circles = uprightCircles(page, w, h);
                for (const [i, a] of circles.entries()) {
                  assert(a.y + a.r <= bar.y || a.id === "stick", a.id + at);
                  for (const b of circles.slice(i + 1)) {
                    assert(
                      Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r,
                      `${a.id} and ${b.id} are apart, ${at}`,
                    );
                  }
                }
              }
            } finally {
              touchPort.sbarGetFootprint = sbarGetFootprint;
            }
            // a button the player moved keeps their place, on screen
            tl.tlMoveButton("touch-fire", true, 600, 112);
            touch.touchFrame();
            const fire = byId(page.body, "touch-fire");
            assertExists(fire);
            const r = styleBox(fire, 320, 568);
            assert(
              r.left >= 0 && r.right <= 320,
              "a moved button is on screen",
            );
          } finally {
            touchPort.gameButtons = gameButtons;
            touchPort.cl = cl;
            window.innerWidth = oldW;
            window.innerHeight = oldH;
          }
        },
      );
    }
  }
});

// The controls with the game's buttons (icaro.json "touch") USE, on stat 69,
// and GADGET, always; the taps' commands go to sent
function withGameButtons(
  fn: (page: TouchPage & { stats: number[]; sent: string[] }) => void,
) {
  return withTouchControls({}, (page) => {
    const saved = { ...touchPort };
    const stats: number[] = new Array(256).fill(0);
    stats[0] = 100;
    const sent: string[] = [];
    try {
      Object.assign(touchPort, {
        cl: { items: 0, stats, intermission: 0, worldmodel: {} }, // a map
        cbufAddText: (text: string) => sent.push(text.trim()),
        gameButtons: () => [
          { label: "USE", impulse: 30, stat: 69 },
          { label: "GADGET", impulse: 40, stat: null },
        ],
      });
      page.touch.touchFrame();
      return fn({ ...page, stats, sent });
    } finally {
      page.touch.touchSetEditing(false);
      Object.assign(touchPort, saved);
      page.touch.touchFrame();
    }
  });
}

Deno.test("place: a game's button shows while its stat is nonzero, and a tap sends its impulse", () =>
  withGameButtons(({ body, touch, touched, stats, sent }) => {
    const use = byId(body, "touch-game-1");
    const gadget = byId(body, "touch-game-2");
    assertExists(use);
    assertExists(gadget);
    assertEqual(use.textContent, "USE");
    assertEqual(gadget.textContent, "GADGET");
    assertEqual(use.style.display, "none", "stat 69 is 0");
    assertEqual(gadget.style.display, "flex", "no stat: always");
    for (let i = 3; i <= 8; i++) {
      assertEqual(byId(body, "touch-game-" + i)?.style.display, "none", "" + i);
    }
    stats[69] = 1;
    touch.touchFrame();
    assertEqual(use.style.display, "flex", "stat 69 set");
    touched.downOn(1, "touch-game-1");
    touched.up(1);
    touched.downOn(2, "touch-game-2");
    touched.up(2);
    assertEqual(sent.join(), "impulse 30,impulse 40");
    stats[69] = 0;
    touch.touchFrame();
    assertEqual(use.style.display, "none", "hidden again");
    touch.touchSetEditing(true);
    assertEqual(use.style.display, "flex", "the layout editor has it");
    assertEqual(
      byId(body, "touch-game-3")?.style.display,
      "none",
      "but not one the game hasn't",
    );
  }));

Deno.test("place: the layout editor moves and hides a game's button, by its id", () =>
  withGameButtons(({ body, touch, tl }) => {
    const targets = touch.touchEditTargets([]).map((t) => t.id);
    assert(targets.includes("touch-game-1"), "USE can be picked");
    assert(!targets.includes("touch-game-3"), "a button the game hasn't can't");
    assert(tl.tlMovable("touch-game-1"), "it moves");
    tl.tlHideButton("touch-game-2", true);
    touch.touchFrame();
    assertEqual(byId(body, "touch-game-2")?.style.display, "none", "hidden");
    tl.tlMoveButton("touch-game-1", false, 120, 300);
    const b = tl.tlButton("touch-game-1", false, {
      cx: 0,
      cy: 0,
      size: 0,
      hidden: false,
      atDefault: true,
    });
    assertEqual([b.cx, b.cy, b.atDefault].join(), "120,300,false", "moved");
    assertEqual(
      tl.tlParse(JSON.stringify(tl.tlStore())).profiles[0].buttons[
        "touch-game-2"
      ].hidden,
      true,
      "the profile keeps it",
    );
  }));
