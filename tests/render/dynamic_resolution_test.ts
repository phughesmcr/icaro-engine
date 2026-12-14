// Dynamic resolution controller (src/render/dynamic_resolution.ts), driven with
// synthetic
// frame times: no renderer, no browser.
// @ts-nocheck: converted from JavaScript, not typed yet

// video.ts alone hits a pre-existing import cycle (refresh.ts VRect TDZ)
await import("../../src/render/world_surfaces.ts");
const {
  dynresExpected,
  dynresNewState,
  dynresResetTiming,
  dynresSample,
  DYNRES_STEPS,
  DYNRES_TOUCH_REFRESH,
  DYNRES_UP_DELAY,
  DYNRES_UP_DELAY_MAX,
} = await import("../../src/render/dynamic_resolution.ts");
const { vidState } = await import("../../src/platform/vid_state.ts");

/**
 * Feeds frames for `seconds`. `interval` is a number or a function of the
 * current level. Returns the level changes seen, in order.
 */
function run(st, clock, interval, seconds, maxfps, minRefresh = 0) {
  const changes = [];
  const end = clock.t + seconds;
  while (clock.t < end) {
    clock.t += typeof interval === "function" ? interval(st.level) : interval;
    const level = dynresSample(st, clock.t, maxfps, minRefresh);
    if (level !== -1) changes.push(level);
  }
  return changes;
}

function near(a, b) {
  return Math.abs(a - b) < 1e-9;
}

Deno.test("expected interval: the cap rounded up to whole refreshes", () => {
  if (!near(dynresExpected(72, 1 / 60), 1 / 60)) throw new Error("72 @ 60");
  if (!near(dynresExpected(72, 1 / 90), 2 / 90)) throw new Error("72 @ 90");
  if (!near(dynresExpected(72, 1 / 120), 2 / 120)) {
    throw new Error("72 @ 120");
  }
  if (!near(dynresExpected(72, 1 / 72), 1 / 72)) throw new Error("72 @ 72");
  if (!near(dynresExpected(30, 1 / 60), 2 / 60)) throw new Error("30 @ 60");
  if (!near(dynresExpected(0, 1 / 60), 1 / 60)) throw new Error("0 @ 60");
  if (!near(dynresExpected(144, 1 / 60), 1 / 60)) throw new Error("144 @ 60");
  if (!near(dynresExpected(72, Infinity), 1 / 72)) {
    throw new Error("no refresh seen yet: the cap");
  }
});

Deno.test("frames at the expected rate never step down", () => {
  for (
    const [maxfps, hz, every] of [
      [72, 60, 1],
      [72, 90, 2],
      [72, 120, 2],
      [30, 60, 2],
      [0, 60, 1],
      [144, 120, 1],
    ]
  ) {
    const st = dynresNewState();
    const changes = run(st, { t: 100 }, every / hz, 30, maxfps);
    if (changes.length !== 0) {
      throw new Error(`${maxfps} fps @ ${hz} Hz stepped: ${changes}`);
    }
  }
});

Deno.test("GPU-bound frames step down, one step per settle", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 72); // learn the refresh interval
  // frame time follows the pixels drawn, still too slow at the floor
  const gpu = (level) => 0.06 * DYNRES_STEPS[level] ** 2 + 0.01;
  const first = run(st, clock, gpu, 1, 72);
  if (first.length !== 1 || first[0] !== 1) {
    throw new Error(`one step down within a second: ${first}`);
  }
  // still slow: keeps stepping to the floor, then stops there
  const rest = run(st, clock, gpu, 20, 72);
  if (rest.join() !== "2,3,4") throw new Error(`to the floor: ${rest}`);
  if (st.level !== DYNRES_STEPS.length - 1) throw new Error("at the floor");
});

/** 60 Hz timed by late callbacks: intervals from 4.7 to 28.7 ms. */
function jittered60() {
  const late = [0, 12, 0.1, 3, 0, 7, 0.2, 0];
  let frame = 0;
  let last = 0;
  return () => {
    frame++;
    const at = frame / 60 + late[frame % late.length] / 1000;
    const dt = at - last;
    last = at;
    return dt;
  };
}

Deno.test("jittered 60 Hz callbacks don't step down", () => {
  const st = dynresNewState();
  const changes = run(st, { t: 100 }, jittered60(), 60, 250);
  if (changes.length !== 0) throw new Error(`stepped: ${changes}`);
  if (st.vsync < 0.016) throw new Error(`refresh ${st.vsync}`);
});

Deno.test("a short 120 Hz burst doesn't make 60 Hz slow", () => {
  // from page load, and later in the game; bursts at various block phases
  for (const before of [0, 2, 3.1, 3.25, 3.43, 10.25]) {
    for (const burst of [0.1, 0.5, 1.05, 1.15, 1.3, 1.7]) {
      const st = dynresNewState();
      const clock = { t: 100 };
      const changes = [
        ...run(st, clock, 1 / 60, before, 250),
        ...run(st, clock, 1 / 120, burst, 250),
        ...run(st, clock, 1 / 60, 30, 250),
      ];
      if (changes.length !== 0) {
        throw new Error(`${burst} s burst after ${before} s: ${changes}`);
      }
      if (st.vsync < 1 / 61) {
        throw new Error(`${burst} s after ${before} s: ${st.vsync}`);
      }
    }
  }
});

Deno.test("repeated brief touches don't add up to a faster rate", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 250);
  for (let i = 0; i < 40; i++) {
    run(st, clock, 1 / 120, 0.3, 250);
    run(st, clock, 1 / 60, 0.4, 250);
  }
  // nor does a rate held on both sides of a gap (a hidden tab, a map load)
  run(st, clock, 1 / 120, 1.6, 250);
  clock.t += 5;
  dynresSample(st, clock.t, 250);
  run(st, clock, 1 / 120, 1.6, 250);
  if (!near(st.vsync, 1 / 60)) throw new Error(`refresh ${st.vsync}`);
});

Deno.test("a floor under 10% faster is given back, a faster one kept", () => {
  for (const [floor, level] of [[0.037, 0], [0.032, 4]]) {
    const st = dynresNewState();
    const clock = { t: 100 };
    run(st, clock, 1 / 60, 3, 250);
    const gpu = (l) => (l === DYNRES_STEPS.length - 1 ? floor : 0.04);
    run(st, clock, gpu, 12, 250);
    if (st.level !== level) throw new Error(`${floor}: level ${st.level}`);
  }
});

Deno.test("a heavier scene at the floor stays at the floor", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 250);
  let full = 0.045;
  const gpu = (l) =>
    Math.max(1 / 60, full * (0.2 + 0.8 * DYNRES_STEPS[l] ** 2));
  run(st, clock, gpu, 20, 250);
  if (st.level !== 4) throw new Error(`floor first: ${st.level}`);
  full = 0.1;
  const changes = run(st, clock, gpu, 20, 250);
  if (changes.length !== 0) throw new Error(`stepped: ${changes}`);
});

Deno.test("the rate dropping while a step down is given back too", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 120, 5, 250);
  // GPU-bound on 120 Hz: one step keeps up, with a failed probe behind it
  run(st, clock, (l) => (l === 0 ? 1 / 60 : 1 / 120), 9, 250);
  if (st.level !== 1 || st.upDelay === DYNRES_UP_DELAY) {
    throw new Error(`setup: ${st.level}, ${st.upDelay}`);
  }
  const changes = run(st, clock, 1 / 60, 30, 250);
  if (changes.join() !== "2,3,4,0") throw new Error(`${changes}`);
  if (st.upDelay !== DYNRES_UP_DELAY || st.probeAt !== 0) {
    throw new Error("back-off kept");
  }
});

Deno.test("touch: 120 Hz with drops to 60 Hz never steps down", () => {
  for (const [fast, slow] of [[4, 0.5], [4, 1], [4, 2], [10, 1], [30, 3]]) {
    const st = dynresNewState();
    const clock = { t: 100 };
    const min = DYNRES_TOUCH_REFRESH;
    const changes = run(st, clock, 1 / 120, 5, 250, min);
    for (let i = 0; i < 20; i++) {
      changes.push(...run(st, clock, 1 / 60, slow, 250, min));
      changes.push(...run(st, clock, 1 / 120, fast, 250, min));
    }
    changes.push(...run(st, clock, 1 / 60, 60, 250, min));
    if (changes.length !== 0) {
      throw new Error(`${fast} s / ${slow} s: ${changes}`);
    }
  }
});

Deno.test("touch: under 48 fps steps down, and 60 steps back up", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  const min = DYNRES_TOUCH_REFRESH;
  run(st, clock, 1 / 120, 5, 250, min);
  const gpu = (level) => (level === 0 ? 1 / 40 : 1 / 60);
  const down = run(st, clock, gpu, 3, 250, min);
  if (down.join() !== "1") throw new Error(`down: ${down}`);
  run(st, clock, 1 / 60, 10, 250, min);
  if (st.level !== 0) throw new Error(`level ${st.level}`);
});

Deno.test("jitter doesn't stop a step back up", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 250);
  run(st, clock, 1 / 30, 1.6, 250);
  if (st.level === 0) throw new Error("setup");
  run(st, clock, jittered60(), 60, 250);
  if (st.level !== 0) throw new Error(`level ${st.level}`);
});

Deno.test("a sustained 120 Hz is expected: 60 fps on it steps down", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 120, 5, 250);
  if (!near(st.vsync, 1 / 120)) throw new Error(`refresh ${st.vsync}`);
  const gpu = (level) => (level === 0 ? 1 / 60 : 1 / 120);
  const changes = run(st, clock, gpu, 3, 250);
  if (changes.join() !== "1") throw new Error(`stepped: ${changes}`);
});

Deno.test("steps that buy nothing are given back (120 Hz, then 60)", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 120, 5, 250);
  const changes = run(st, clock, 1 / 60, 60, 250);
  if (changes.join() !== "1,2,3,4,0") throw new Error(`${changes}`);
  if (!near(st.vsync, 1 / 60)) throw new Error(`refresh ${st.vsync}`);
  // and 120 Hz is learned again when it holds
  run(st, clock, 1 / 120, 5, 250);
  if (!near(st.vsync, 1 / 120)) throw new Error(`again ${st.vsync}`);
});

Deno.test("a really slow GPU steps down and stays down", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 250);
  // 30 fps at full scale and one step down, 60 from there
  const gpu = (level) => (level < 2 ? 1 / 30 : 1 / 60);
  run(st, clock, gpu, 60, 250);
  if (st.level !== 2 && st.level !== 1) throw new Error(`level ${st.level}`);
  if (!near(st.vsync, 1 / 60)) throw new Error(`refresh ${st.vsync}`);
});

Deno.test("a short hitch doesn't step down", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 72);
  const changes = [
    ...run(st, clock, 1 / 20, 0.15, 72),
    ...run(st, clock, 1 / 60, 3, 72),
  ];
  if (changes.length !== 0) throw new Error(`stepped: ${changes}`);
});

Deno.test("gaps over a quarter second are not samples", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 72);
  // a hidden tab: one frame a second for a minute
  const changes = run(st, clock, 1, 60, 72);
  if (changes.length !== 0) throw new Error(`stepped: ${changes}`);
});

/** Runs until the level changes; returns { t, level } or null. */
function next(st, clock, interval, limit, maxfps) {
  const end = clock.t + limit;
  while (clock.t < end) {
    clock.t += interval(st.level);
    const level = dynresSample(st, clock.t, maxfps);
    if (level !== -1) return { t: clock.t, level };
  }
  return null;
}

Deno.test("steps up as a probe after the delay; a failed probe doubles it", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 72);
  // full scale too slow, one step down keeps up
  const gpu = (level) => (level === 0 ? 1 / 30 : 1 / 60);
  let down = next(st, clock, gpu, 2, 72);
  if (down === null || down.level !== 1) throw new Error("down");

  // each probe waits the settle plus the delay; each failure doubles the
  // delay, up to the maximum
  let delay = DYNRES_UP_DELAY;
  for (let i = 0; i < 6; i++) {
    const up = next(st, clock, gpu, 120, 72);
    if (up === null || up.level !== 0) throw new Error(`probe ${i}`);
    const waited = up.t - down.t;
    if (waited < delay + 1 || waited > delay + 1.1) {
      throw new Error(`probe ${i} after ${waited} s, want ${delay + 1}`);
    }
    down = next(st, clock, gpu, 3, 72);
    if (down === null || down.level !== 1) throw new Error(`fail ${i}`);
    delay = Math.min(delay * 2, DYNRES_UP_DELAY_MAX);
    if (st.upDelay !== delay) {
      throw new Error(`delay ${st.upDelay}, want ${delay}`);
    }
  }
  if (st.upDelay !== DYNRES_UP_DELAY_MAX) throw new Error("capped");
});

Deno.test("a probe that holds resets the back-off", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 72);
  let heavy = true;
  const gpu = (level) => (heavy && level === 0 ? 1 / 30 : 1 / 60);
  run(st, clock, gpu, 1.6, 72); // down to 1
  run(st, clock, gpu, DYNRES_UP_DELAY + 2, 72); // probe to 0
  run(st, clock, gpu, 2, 72); // fails: back to 1, delay doubled
  if (st.upDelay !== DYNRES_UP_DELAY * 2) throw new Error("doubled");
  heavy = false; // the scene got lighter
  const up = run(st, clock, gpu, DYNRES_UP_DELAY * 2 + 2, 72);
  if (up.join() !== "0") throw new Error(`up: ${up}`);
  run(st, clock, gpu, 11, 72); // held
  if (st.upDelay !== DYNRES_UP_DELAY) throw new Error("reset");
  if (st.probeAt !== 0) throw new Error("probation over");
});

Deno.test("a reset keeps the level, the back-off and the refresh interval", () => {
  const st = dynresNewState();
  const clock = { t: 100 };
  run(st, clock, 1 / 60, 3, 72);
  run(st, clock, 1 / 30, 1.6, 72);
  const level = st.level;
  dynresResetTiming(st);
  if (st.level !== level || level === 0) throw new Error("level kept");
  if (!near(st.vsync, 1 / 60)) throw new Error("refresh interval kept");
  if (st.last !== 0 || st.ema !== 0) throw new Error("timing cleared");
  if (st.blockFrames !== 0 || st.held !== 0) throw new Error("blocks cleared");
  // the first frame after a reset is not a sample
  if (dynresSample(st, clock.t + 5, 72) !== -1) throw new Error("sampled");
});

const { vidSetTestRenderer } = await import(
  "../../src/platform/browser/video.ts"
);
const { vidDynResFrame, dynresState, vid_dynres } = await import(
  "../../src/render/dynamic_resolution.ts"
);
// The drivers this file loads, as a root's compose installs them
const { vidDriverInstall } = await import("../../src/platform/vid_state.ts");
const { videoDriver } = await import("../../src/platform/browser/video.ts");
vidDriverInstall(videoDriver);

/** A renderer stub that records setPixelRatio, with a DPR 2 window. */
function withRenderer(basescale, fn) {
  const hadWindow = "window" in globalThis;
  const oldWindow = globalThis.window;
  globalThis.window = { location: { search: "" }, devicePixelRatio: 2 };
  const calls = [];
  const r = {
    xr: { isPresenting: false },
    setPixelRatio: (pr) => calls.push(pr),
  };
  const oldValue = vid_dynres.value;
  try {
    vidSetTestRenderer(r, basescale);
    fn(r, calls);
  } finally {
    vidSetTestRenderer(null, 1);
    vid_dynres.value = oldValue;
    dynresState.level = 0;
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
}

Deno.test("VID_SetDynamicScale multiplies ?scale= and skips XR", async () => {
  const vid = await import("../../src/platform/browser/video.ts");
  withRenderer(0.5, (r, calls) => {
    vid.vidSetDynamicScale(0.7);
    if (!near(vidState.vidRenderScale, 0.35)) throw new Error("product");
    if (calls.length !== 1 || !near(calls[0], 2)) {
      throw new Error(`setPixelRatio ${calls}`);
    }
    r.xr.isPresenting = true;
    vid.vidSetDynamicScale(1);
    if (calls.length !== 1) throw new Error("XR presenting: left alone");
    if (!near(vidState.vidRenderScale, 0.5)) {
      throw new Error("scale still kept");
    }
  });
});

Deno.test("VID_DynResFrame puts the full scale back when off or held", async () => {
  const vid = await import("../../src/platform/browser/video.ts");
  withRenderer(1, (_r, calls) => {
    vid_dynres.value = 0;
    vidDynResFrame(72, false, 1);
    if (calls.length !== 0) throw new Error("off at full scale: no call");

    for (const [on, hold] of [[0, false], [1, true]]) {
      vid_dynres.value = on;
      dynresState.level = 3;
      vid.vidSetDynamicScale(DYNRES_STEPS[3]);
      calls.length = 0;
      vidDynResFrame(72, hold, 1);
      if (dynresState.level !== 0) throw new Error("level reset");
      if (calls.length !== 1 || !near(calls[0], 2)) {
        throw new Error(`full scale back: ${calls}`);
      }
      if (dynresState.last !== 0) throw new Error("timing dropped");
    }
  });
});

Deno.test("VID_DynResFrame caps the expected rate on touch devices", () => {
  const touch = vidState.touchPrimary;
  try {
    withRenderer(1, () => {
      vid_dynres.value = 1;
      vidState.touchPrimary = true;
      Object.assign(dynresState, dynresNewState());
      let now = 100;
      for (const [hz, seconds] of [[120, 5], [60, 10]]) {
        for (let i = 0; i < hz * seconds; i++) {
          now += 1 / hz;
          vidDynResFrame(250, false, now);
        }
      }
      if (dynresState.level !== 0) {
        throw new Error(`level ${dynresState.level}`);
      }
    });
  } finally {
    vidState.touchPrimary = touch;
    Object.assign(dynresState, dynresNewState());
  }
});

Deno.test("VID_DynResFrame does nothing without a renderer", () => {
  const oldValue = vid_dynres.value;
  try {
    vid_dynres.value = 1;
    dynresState.level = 2;
    vidDynResFrame(72, true, 1);
    if (dynresState.level !== 2) throw new Error("touched");
  } finally {
    vid_dynres.value = oldValue;
    dynresState.level = 0;
  }
});
