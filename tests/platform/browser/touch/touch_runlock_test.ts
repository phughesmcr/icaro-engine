import { assertEqual, assertExists } from "../../../support/assert.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { byId, withTouchControls } from "../../../support/touch_input.ts";
import { Model } from "../../../../src/sim/model/types.ts";

const { touchPort } = await import(
  "../../../../src/platform/ports/touch_port.ts"
);
const { ca_connected } = await import("../../../../src/platform/key_codes.ts");

// Stands in for the timers while `fn` runs; tick(ms) fires the ones that are due
async function withFakeClock(
  fn: (tick: (ms: number) => void) => Promise<void>,
) {
  const timers = new Map<number, [due: number, callback: () => void]>();
  let now = 0;
  let id = 0;
  using _set = stubGlobal("setTimeout", (callback: () => void, ms = 0) => {
    timers.set(++id, [now + ms, callback]);
    return id;
  });
  using _clear = stubGlobal(
    "clearTimeout",
    (timer: number) => timers.delete(timer),
  );
  await fn((ms) => {
    now += ms;
    for (const [timer, [due, callback]] of timers) {
      if (due <= now && timers.delete(timer)) callback();
    }
  });
}

type Cvars = Parameters<typeof withTouchControls>[0];
type TouchPage = Parameters<Parameters<typeof withTouchControls>[1]>[0];
interface GamePage extends TouchPage {
  state: { worldmodel: Model; intermission: number; stats: number[] };
  push(ms?: number): void;
  lock(): void;
  running(): boolean;
  target: TouchPage["body"];
}

// Fingers on a page in a level, alive; the clock is faked
async function inGame(cvars: Cvars, fn: (page: GamePage) => void) {
  const { cl, cls } = touchPort;
  try {
    await withFakeClock((tick) =>
      withTouchControls(cvars, (page) => {
        const state = {
          viewangles: new Float32Array(3),
          paused: 0,
          worldmodel: new Model(),
          intermission: 0,
          stats: [100],
          items: 0,
        };
        touchPort.cl = state;
        touchPort.cls = { state: ca_connected, demoplayback: false };
        // Holds the stick (floating, at (150, 300)) full forward for ms
        const push = (ms = 600) => {
          page.touched.down(1, 150, 300);
          page.touched.move(1, 150, 240);
          tick(ms);
        };
        const target = byId(page.body, "touch-runlock");
        assertExists(target);
        const running = () => page.touch.touchGetMoveInput().forward === 1;
        // Lifts the thumb on the target, 2 radii above the base
        const lock = () => {
          push();
          page.touched.move(1, 150, 180);
          page.touched.up(1);
          assertEqual(running(), true, "locked");
        };
        fn({ ...page, state, push, lock, running, target });
      })
    );
  } finally {
    touchPort.cl = cl;
    touchPort.cls = cls;
  }
}

// A floating stick and a trailing one, whose base follows the thumb up
for (const stick of ["0", "1"]) {
  Deno.test(`run lock: the target shows after half a second, and lifting on it keeps running (touch_stick ${stick})`, () =>
    inGame({ touch_runlock: "1", touch_stick: stick }, (p) => {
      p.push(400);
      assertEqual(p.target.style.display, "none", "not yet");
      p.touched.up(1);
      p.push();
      assertEqual(p.target.style.display, "flex", "shown");
      p.touched.up(1); // not on the target
      assertEqual(p.running(), false, "lifted elsewhere: stopped");

      p.lock();
      p.touch.touchFrame();
      assertEqual(p.running(), true, "goes on running");
      p.touched.down(2, 150, 300);
      assertEqual(p.running(), false, "touching the stick ends it");
      assertEqual(p.target.style.display, "none", "target gone");
    }));
}

Deno.test("run lock ends with a menu, death, a level change and lost focus", () =>
  inGame({ touch_runlock: "1", touch_stick: "0" }, (p) => {
    const ends = (what: string, happen: () => void) => {
      p.state.stats[0] = 100;
      p.state.intermission = 0;
      p.touch.touchEnable();
      p.lock();
      happen();
      p.touch.touchFrame();
      assertEqual(p.running(), false, what);
    };
    ends("menu", () => p.touch.touchDisable()); // as web_input does
    ends("death", () => p.state.stats[0] = 0);
    ends("level change", () => p.state.worldmodel = new Model());
    ends("intermission", () => p.state.intermission = 1);
    ends("lost focus", () => p.window.fire("blur", {}));
  }));

Deno.test("run lock: off by default", () =>
  inGame({ touch_stick: "0" }, (p) => {
    p.push();
    assertEqual(p.target.style.display, "none", "no target");
    p.touched.move(1, 150, 180);
    p.touched.up(1);
    assertEqual(p.running(), false, "stopped");
  }));
