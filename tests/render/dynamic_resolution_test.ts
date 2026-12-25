// dynamic_resolution.ts: the page's once-a-frame call and the scale it sets
// (the controller is tests/util/dynres_test.ts).

import { fakeRenderer, fakeXr } from "../support/render_fakes.ts";
import { stubWindow } from "../support/stub_window.ts";

// video.ts alone hits a pre-existing import cycle (refdef.ts VRect TDZ)
await import("../../src/render/world_surfaces.ts");
const { DYNRES_STEPS, dynresNewState } = await import(
  "../../src/util/dynres.ts"
);
const { vidState } = await import("../../src/platform/vid_state.ts");

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9;
}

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

/**
 * A renderer stub that records setPixelRatio, with a DPR 2 window. `fn` gets
 * the one field of its `xr` that is read, to change, and the calls.
 */
function withRenderer(
  basescale: number,
  fn: (xr: { isPresenting: boolean }, calls: number[]) => void,
): void {
  const restoreWindow = stubWindow({
    location: { search: "" },
    devicePixelRatio: 2,
  });
  const calls: number[] = [];
  const xr = { isPresenting: false };
  const r = fakeRenderer({
    xr: fakeXr(xr),
    setPixelRatio: (pr: number) => {
      calls.push(pr);
    },
  });
  const oldValue = vid_dynres.value;
  try {
    vidSetTestRenderer(r, basescale);
    fn(xr, calls);
  } finally {
    vidSetTestRenderer(null, 1);
    vid_dynres.value = oldValue;
    dynresState.level = 0;
    restoreWindow();
  }
}

Deno.test("VID_SetDynamicScale multiplies ?scale= and skips XR", async () => {
  const vid = await import("../../src/platform/browser/video.ts");
  withRenderer(0.5, (xr, calls) => {
    vid.vidSetDynamicScale(0.7);
    if (!near(vidState.vidRenderScale, 0.35)) throw new Error("product");
    if (calls.length !== 1 || !near(calls[0], 2)) {
      throw new Error(`setPixelRatio ${calls}`);
    }
    xr.isPresenting = true;
    vid.vidSetDynamicScale(1);
    if (calls.length !== 1) throw new Error("XR presenting: left alone");
    if (!near(vidState.vidRenderScale, 0.5)) {
      throw new Error("scale still kept");
    }
  });
});

Deno.test("VID_DynResFrame puts the full scale back when off or held", async () => {
  const vid = await import("../../src/platform/browser/video.ts");
  withRenderer(1, (_xr, calls) => {
    vid_dynres.value = 0;
    vidDynResFrame(72, false, 1);
    if (calls.length !== 0) throw new Error("off at full scale: no call");

    for (const [on, hold] of [[0, false], [1, true]] as const) {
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

Deno.test("VID_DynResFrame keeps the step while r_bench holds it", () => {
  withRenderer(1, () => {
    vid_dynres.value = 1;
    Object.assign(dynresState, dynresNewState());
    let now = 100;
    const run = (hz: number, seconds: number) => {
      for (let i = 0; i < hz * seconds; i++) {
        vidDynResFrame(72, false, now += 1 / hz);
      }
    };
    run(72, 5);
    vidState.holdAdaptive = true;
    run(30, 5);
    const held = dynresState.level;
    vidState.holdAdaptive = false;
    run(30, 3);
    const after = dynresState.level;
    vid_dynres.value = 0;
    vidDynResFrame(72, false, now);
    Object.assign(dynresState, dynresNewState());
    if (held !== 0 || after === 0) throw new Error(`${held} then ${after}`);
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
