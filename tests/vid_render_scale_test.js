// VID_ParseRenderScale: the web-only ?scale= option for weak GPUs.

// vid.ts alone hits a pre-existing import cycle (render.ts vrect_t TDZ);
// load the renderer graph in its safe order first.
await import("../src/render/gl_rsurf.ts");

const { VID_ParseRenderScale } = await import("../src/platform/browser/vid.ts");
const { R_VrectToViewport } = await import("../src/render/gl_rmain.ts");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("VID_ParseRenderScale reads ?scale=, clamps it, and defaults to full resolution", () => {
  assertEqual(VID_ParseRenderScale(""), 1, "no query");
  assertEqual(VID_ParseRenderScale("?game=rogue"), 1, "no scale");
  assertEqual(VID_ParseRenderScale("?scale=0.5"), 0.5, "half");
  assertEqual(
    VID_ParseRenderScale("?game=hipnotic&scale=0.75"),
    0.75,
    "with another param",
  );
  assertEqual(VID_ParseRenderScale("?scale=0.1"), 0.25, "clamped low");
  assertEqual(VID_ParseRenderScale("?scale=2"), 1, "clamped high");
  assertEqual(VID_ParseRenderScale("?scale=abc"), 1, "invalid");
  assertEqual(VID_ParseRenderScale("?scale="), 1, "empty");
  assertEqual(VID_ParseRenderScale("?scale=Infinity"), 1, "infinite");
});

// id's R_SetupGL measures y from the bottom for glViewport; three.js
// setViewport measures it from the top.
Deno.test("R_VrectToViewport measures y from the top of the canvas", () => {
  // 760x473 overlay, UI scale 2, drawing buffer 1520x946 at pixel ratio 2
  const viewport = (vrect) =>
    R_VrectToViewport(new Float64Array(4), vrect, 2, 1, 1520, 946, 2);

  // viewsize 100 above an opaque status bar: the view starts at the top
  const full = viewport({ x: 0, y: 0, width: 760, height: 425 });
  assertEqual(full[1], 0, "full width view's top");
  assertEqual(full[3], 425, "full width view's height");

  // viewsize 60: gl_screen.ts centres the view above the status bar. GLQuake's
  // one-pixel expansion is half a CSS pixel here, and only on the top edge.
  const small = viewport({ x: 152, y: 71, width: 456, height: 283 });
  assertEqual(small[1], 70.5, "small view's top");
  assertEqual(small[1] + small[3], 71 + 283, "small view's bottom");
});

// R_SetupGL's viewport must not depend on ?scale=: the view rectangle is in
// 2D overlay pixels, and only the WebGL buffer shrinks.
Deno.test("R_VrectToViewport gives the same viewport at every render scale", () => {
  // 760x473 CSS page at devicePixelRatio 2, UI scale 2, status bar visible
  const vrect = { x: 0, y: 0, width: 760, height: 402 };
  const uiScale = 2;
  const full = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    1,
    1520,
    946,
    2,
  );
  const half = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    0.5,
    760,
    473,
    1,
  );
  const quarter = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    0.25,
    380,
    236.5,
    0.5,
  );

  for (let i = 0; i < 4; i++) {
    // GLQuake's one-pixel expansion is in buffer pixels, so it may differ by under one CSS pixel
    if (Math.abs(full[i] - half[i]) > 1) {
      throw new Error(`scale 0.5 component ${i}: ${full[i]} vs ${half[i]}`);
    }
    if (Math.abs(full[i] - quarter[i]) > 2) {
      throw new Error(`scale 0.25 component ${i}: ${full[i]} vs ${quarter[i]}`);
    }
  }

  // Without the render scale the view would come out twice as big
  const wrong = R_VrectToViewport(
    new Float64Array(4),
    vrect,
    uiScale,
    1,
    760,
    473,
    1,
  );
  if (Math.abs(wrong[2] - full[2]) < 100) {
    throw new Error("test does not detect a missing render scale");
  }
});
