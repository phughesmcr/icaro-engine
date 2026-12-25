import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import {
  byId,
  fingers,
  styleBox,
  withTouchControls,
} from "../../../support/touch_input.ts";
import { ca_connected } from "../../../../src/platform/key_codes.ts";
import {
  touchArea,
  touchPort,
} from "../../../../src/platform/ports/touch_port.ts";
import {
  touch_hints,
  touch_lefthanded,
} from "../../../../src/platform/browser/touch/touch_cvars.ts";

const setHints = (value: number) => {
  touch_hints.value = value;
  touch_hints.string = String(value);
};

type TouchPage = Parameters<Parameters<typeof withTouchControls>[1]>[0];
interface HintsPage extends TouchPage {
  cl: { intermission: number };
  cls: { state: number; demoplayback: boolean };
  run(ms?: number): void;
  label: TouchPage["body"];
  text(): string | null;
  setWeapons(v: boolean): void;
}

// The controls up in a level, the hints starting over. `run(ms)` passes
// frames; `text()` is the hint on screen, or null
async function withHints(fn: (page: HintsPage) => void) {
  const saved = { ...touchPort };
  const now = performance.now;
  let time = 0;
  try {
    await withTouchControls({ touch_hints: "1" }, (page) => {
      const cl = {
        worldmodel: {},
        intermission: 0,
        stats: [100],
        items: 0,
        viewangles: new Float32Array(3),
      };
      const cls = { state: ca_connected, demoplayback: false };
      let weapons = true;
      Object.assign(touchPort, {
        cl,
        cls,
        hasWeapons: () => weapons,
        cbufAddText: () => {},
        cvarSetValue: (name: string, value: number) =>
          name === "touch_hints" && setHints(value),
      });
      performance.now = () => time;
      const run = (ms = 16) => {
        for (; ms > 0; ms -= 50) {
          time += 50;
          page.touch.touchFrame();
        }
      };
      setHints(0);
      run();
      setHints(1);
      run();
      const label = byId(page.body, "touch-hint");
      assertExists(label);
      return fn({
        ...page,
        cl,
        cls,
        run,
        label,
        text: () => label.style.display === "none" ? null : label.textContent,
        setWeapons: (v) => {
          weapons = v;
        },
      });
    });
  } finally {
    Object.assign(touchPort, saved);
    performance.now = now;
    touchArea.gamepad = false;
  }
}

// Does what the hint on screen asks
function obey({ touched, run }: HintsPage, which: number) {
  if (which === 0) {
    touched.down(1, 150, 300);
    touched.move(1, 150, 220);
  } else if (which === 1) {
    touched.down(1, 500, 100);
    touched.move(1, 520, 100);
  } else {
    touched.downOn(1, which === 2 ? "touch-fire" : "touch-weapon-next");
  }
  touched.up(1);
  run();
}

Deno.test("hints: one at a time, each gone once done, then never again", () =>
  withHints((page) => {
    const { text, run, label } = page;
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      seen.push(text() ?? "");
      assertEqual(touch_hints.value, 1, "not yet seen");
      obey(page, i);
    }
    const starts = seen.map((s) => s.split(" ")[0]).join();
    assertEqual(starts, "Drag,Drag,Hold,Tap");
    assert(/look/.test(seen[1]) && /aim/.test(seen[2]), seen.join());
    assertEqual(text(), null);
    assertEqual(touch_hints.value, 0, "remembered");
    run(20000);
    assertEqual(text(), null);
    assert(/pointer-events: none/.test(label.style.cssText), "takes no touch");
  }));

Deno.test("hints: each goes after a few seconds, and one done early is skipped", () =>
  withHints((page) => {
    const { text, run } = page;
    obey(page, 1); // looks around while the move hint is up
    run(4000);
    assert(/move/.test(text() ?? ""), "" + text());
    run(3000);
    assert(/FIRE/.test(text() ?? ""), "look skipped: " + text());
    run(13000);
    assertEqual(touch_hints.value, 0);
  }));

Deno.test("hints: none in a demo, the layout editor, with a gamepad or out of a game", () =>
  withHints(({ text, run, touch, cl, cls }) => {
    for (
      const [on, off, name] of [
        [() => cls.demoplayback = true, () => cls.demoplayback = false, "demo"],
        [
          () => touch.touchSetEditing(true),
          () => touch.touchSetEditing(false),
          "editor",
        ],
        [
          () => touchArea.gamepad = true,
          () => touchArea.gamepad = false,
          "pad",
        ],
        [() => cls.state = 0, () => cls.state = ca_connected, "no game"],
        [() => cl.intermission = 1, () => cl.intermission = 0, "intermission"],
      ] satisfies [on: () => void, off: () => void, name: string][]
    ) {
      on();
      run(20000);
      assertEqual(text(), null, name);
      off();
      run();
      assert(/move/.test(text() ?? ""), "back after " + name);
    }
    assertEqual(touch_hints.value, 1, "none counted as seen");
  }));

Deno.test("hints: without weapons the weapons hint waits for the first one", () =>
  withHints((page) => {
    const { text, run, setWeapons } = page;
    setWeapons(false);
    for (let i = 0; i < 3; i++) obey(page, i);
    run(20000);
    assertEqual(text(), null);
    assertEqual(touch_hints.value, 2, "still owed");
    setHints(1); // Show Hints, while only the weapons one is owed
    run();
    assert(/move/.test(text() ?? ""), "all of them again: " + text());
    for (let i = 0; i < 3; i++) obey(page, i);
    assertEqual(touch_hints.value, 2, "owed again");
    setWeapons(true);
    run();
    assert(/weapon/.test(text() ?? ""), "" + text());
    run(7000);
    assertEqual(touch_hints.value, 0);
  }));

Deno.test("hints: upright, each sits on its controls, or above the crosshair without room", async () => {
  for (const [width, height] of [[375, 812], [320, 568]]) {
    await withHints(({ run, label, body, window, touch }) => {
      try {
        window.innerWidth = width;
        window.innerHeight = height;
        Object.assign(label, { offsetHeight: 50 });
        touch.touchFrame(); // lays the controls out
        fingers(body, width, height).centre("touch-fire"); // boxes this size
        for (let step = 0; step < 4; step++) {
          touch.touchFrame();
          const at = `${width}x${height} step ${step}`;
          assert(label.style.display !== "none", at + " shows");
          const bottom = parseFloat(label.style.bottom);
          const top = bottom + 50; // from the screen's bottom
          assert(
            bottom > height / 2 || top < height / 2,
            `${at}: ${bottom} is off the crosshair`,
          );
          const next = byId(body, "touch-weapon-next");
          assertExists(next);
          const fire = styleBox(next, width, height);
          if (step >= 2) assert(bottom >= height - fire.top, at + " over WPN");
          run(6200);
        }
      } finally {
        Reflect.deleteProperty(label, "offsetHeight");
        window.innerWidth = 640;
        window.innerHeight = 480;
      }
    });
  }
});

Deno.test("hints: none for a button the layout hides", () =>
  withHints(({ text, run, tl, touched }) => {
    tl.tlHideButton("touch-fire", true);
    run();
    touched.down(1, 150, 300);
    touched.move(1, 150, 220);
    touched.up(1);
    run(7000); // past look
    assert(/weapon/.test(text() ?? ""), "no FIRE hint: " + text());
  }));

Deno.test("hints: each is wholly above or below the crosshair, on either hand", async () => {
  for (const [width, height] of [[740, 360], [667, 375]]) {
    for (const left of [false, true]) {
      await withHints(({ run, label, body, window, touch }) => {
        const hand = touch_lefthanded.value;
        try {
          touch_lefthanded.value = left ? 1 : 0;
          touchArea.leftHanded = left;
          window.innerWidth = width;
          window.innerHeight = height;
          fingers(body, width, height).centre("touch-fire"); // boxes this size
          for (let step = 0; step < 4; step++) {
            touch.touchFrame();
            const at = `${width}x${height} left ${left} step ${step}`;
            const { top, bottom } = label.style;
            const clear = parseFloat(top || bottom);
            assert(clear > height / 2, at + ": " + (top || bottom));
            const box = styleBox(label, width, height);
            assert(box.left >= 0 && box.left <= width, at + " on screen");
            run(6200);
          }
        } finally {
          touch_lefthanded.value = hand;
          touchArea.leftHanded = false;
          window.innerWidth = 640;
          window.innerHeight = 480;
        }
      });
    }
  }
});

Deno.test("hints: where a touch opens the wheel it says so, and goes as it opens", () =>
  withHints((page) => {
    const { text, touched, run } = page;
    touchPort.wheelCovers = () => true;
    for (let i = 0; i < 3; i++) obey(page, i);
    assertEqual(text(), "Tap WPN▶ to pick a weapon");
    touched.downOn(1, "touch-weapon-next");
    run();
    assertEqual(text(), null);
    touched.cancel(1);
  }));
