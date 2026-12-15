// screen_warp.ts: when r_waterwarp warps the view, the FOV wobble, and the
// pass the warp draws in.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const screenwarp = await import("../../src/render/screen_warp.ts");
const postprocess = await import("../../src/render/post_process.ts");
const bspfile = await import("../../src/sim/model/bspfile.ts");
const { r_waterwarp } = await import("../../src/render/frontend/refdef.ts");
const { rBound } = await import("../../src/render/bound.ts");
const { rGammaBeginView } = await import("../../src/render/gamma.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");
const { gl_polyblend } = await import("../../src/render/definitions.ts");
const { vidState } = await import("../../src/platform/vid_state.ts");

Deno.test("r_waterwarp 1 warps in water, slime, lava or when forced", () => {
  const active = screenwarp.rWaterWarpActive;
  assertEqual(active(1, bspfile.CONTENTS_WATER, false), true, "water");
  assertEqual(active(1, bspfile.CONTENTS_SLIME, false), true, "slime");
  assertEqual(active(1, bspfile.CONTENTS_LAVA, false), true, "lava");
  assertEqual(active(1, bspfile.CONTENTS_EMPTY, false), false, "air");
  assertEqual(active(0, bspfile.CONTENTS_WATER, false), false, "off");
  assertEqual(
    active(2, bspfile.CONTENTS_WATER, false),
    false,
    "2 is the FOV warp, not the screen warp",
  );
  assertEqual(active(1, bspfile.CONTENTS_EMPTY, true), true, "forced in air");
  assertEqual(active(0, bspfile.CONTENTS_EMPTY, true), false, "forced, off");
  assertEqual(
    active(2, bspfile.CONTENTS_EMPTY, true),
    false,
    "forced, but 2 is the FOV warp",
  );
});

// A frame that rWarpScreen warps, with gamma and contrast 1 and no blend, and
// a renderer that records what it is asked to draw into
function warpFrame(overrides, run) {
  const targets = [];
  const drawn = [];
  const fake = {
    autoClear: true,
    setClearColor: () => {},
    setRenderTarget: (target) => targets.push(target),
    render: () => drawn.push(targets.length),
    clear: () => {},
  };
  const oldRenderer = vidState.renderer;
  const oldFrame = rBound.rFrame;
  const oldWarp = r_waterwarp.value;
  const view = threeTables.view;
  const oldView = [
    view.gamma,
    view.contrast,
    view.forceunderwater,
    view.contents,
  ];
  try {
    vidState.renderer = fake;
    r_waterwarp.value = 1;
    view.contents = bspfile.CONTENTS_WATER;
    rBound.rFrame = {
      v_gamma: 1,
      v_contrast: 1,
      vBlend: [0, 0, 0, 0],
      forceunderwater: false,
      ...overrides,
    };
    // the view record, as renderView fills it from the frame
    view.gamma = rBound.rFrame.v_gamma;
    view.contrast = rBound.rFrame.v_contrast;
    view.forceunderwater = rBound.rFrame.forceunderwater;
    view.vBlend.set(rBound.rFrame.vBlend);
    rGammaBeginView(view);
    postprocess.rPostprocessBeginView(fake, true, 64, 32);
    postprocess.rPostprocessEndView(fake);
    targets.length = 0;
    screenwarp.rWarpScreen(1, false);
    run(targets, drawn);
  } finally {
    postprocess.rPostprocessBeginView(fake, false, 0, 0);
    vidState.renderer = oldRenderer;
    rBound.rFrame = oldFrame;
    r_waterwarp.value = oldWarp;
    [view.gamma, view.contrast, view.forceunderwater, view.contents] = oldView;
  }
}

Deno.test("the underwater warp draws to the canvas when nothing else needs the gamma pass", () => {
  warpFrame({}, (targets, drawn) => {
    assertEqual(drawn.length, 1, "one pass drawn");
    assertEqual(targets.length, 0, "no second target bound");
    assertEqual(postprocess.rPostprocessPending(), false, "view presented");
  });
});

Deno.test("the underwater warp draws into a target for the gamma pass when gamma or a blend needs it", () => {
  const second = (targets, drawn) => {
    assertEqual(drawn.length, 1, "warp drawn");
    assertEqual(targets.length, 2, "warp target bound, then the canvas");
    assertEqual(targets[1], null, "canvas bound again");
    assertEqual(postprocess.rPostprocessPending(), true, "left for gamma");
    assertEqual(postprocess.rPostprocessWarped(), true, "warped");
  };
  warpFrame({ v_gamma: 1.5 }, second);
  warpFrame({ v_contrast: 1.5 }, second);

  // gl_polyblend 0 leaves the view blend to the gamma pass; otherwise
  // rPolyBlend has drawn it into the view
  const oldBlend = gl_polyblend.value;
  try {
    gl_polyblend.value = 0;
    warpFrame({ vBlend: [1, 0, 0, 0.5] }, second);
    gl_polyblend.value = 1;
    warpFrame({ vBlend: [1, 0, 0, 0.5] }, (targets, drawn) => {
      assertEqual(targets.length, 0, "blend already in the view: canvas");
      assertEqual(drawn.length, 1, "one pass drawn");
    });
  } finally {
    gl_polyblend.value = oldBlend;
  }
});
