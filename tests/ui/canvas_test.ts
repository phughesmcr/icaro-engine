// canvas.ts: the canvas scales (Ironwail scr_sbarscale and scr_conscale) and
// the clip rectangle of the CSQC drawing.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertJson } from "../support/assert.ts";
import { red } from "../support/csqc_draw.ts";

const {
  drawBeginFrame,
  drawGetCanvasScale,
  drawGetUIScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawResetClipping,
  drawSetCanvasScale,
  drawSetClipRect,
} = await import("../../src/ui/canvas.ts");
const { drawFill, drawFillEx } = await import("../../src/ui/primitives.ts");
const { D2D_B_CLIP, D2D_BATCH_INTS, d2dList } = await import(
  "../../src/ui/draw2d.ts"
);

// gl_draw's default video size is 640x480: the automatic UI scale is
// floor( 480 / 240 ) = 2, a 320x240 virtual screen.

Deno.test("Draw_GetCanvasScale clamps like Ironwail and 0 keeps the automatic scale", () => {
  assertEqual(drawGetUIScale(), 2, "automatic UI scale");
  assertEqual(drawGetCanvasScale(0), 2, "scale 0 is automatic");
  assertEqual(drawGetCanvasScale(-1), 2, "negative is automatic");
  assertEqual(drawGetCanvasScale(0.5), 1, "clamped up to 1");
  assertEqual(drawGetCanvasScale(1.5), 1.5, "fractional scales kept");
  assertEqual(drawGetCanvasScale(5), 2, "clamped to width / 320");
});

Deno.test("Draw_SetCanvasScale sizes the virtual screen and the list's scale", async () => {
  const { d2dList } = await import("../../src/ui/draw2d.ts");
  // where a one pixel wide fill at x = 10 starts, in physical pixels
  const fillX = () => {
    const quad = d2dList.quads;
    drawFill(10, 0, 1, 1, 0);
    return d2dList.pos[quad * 8];
  };
  try {
    drawBeginFrame();
    drawSetCanvasScale(1);
    assertEqual(drawGetVirtualWidth(), 640, "scale 1 width");
    assertEqual(drawGetVirtualHeight(), 480, "scale 1 height");
    assertEqual(drawGetUIScale(), 2, "the UI scale is unchanged");
    assertEqual(fillX(), 10, "scale 1 draws x = 10 at 10");

    drawSetCanvasScale(1.5);
    assertEqual(
      drawGetVirtualWidth(),
      Math.ceil(640 / 1.5),
      "scale 1.5 width",
    );
    assertEqual(fillX(), 15, "scale 1.5 draws x = 10 at 15");

    drawSetCanvasScale(0);
    assertEqual(drawGetVirtualWidth(), 320, "reset width");
    assertEqual(fillX(), 20, "the UI scale draws x = 10 at 20");

    // drawBeginFrame drops a canvas scale left set
    drawSetCanvasScale(1);
    drawBeginFrame();
    assertEqual(
      drawGetVirtualWidth(),
      320,
      "BeginFrame resets the canvas",
    );
  } finally {
    drawSetCanvasScale(0);
  }
});

/** Whether the batches of the list after fn are clipped, in order */
function clips(fn) {
  drawBeginFrame();
  fn();
  const out = [];
  for (let b = 0; b < d2dList.batchCount; b++) {
    out.push(d2dList.batches[b * D2D_BATCH_INTS + D2D_B_CLIP] === 1);
  }
  return out;
}

Deno.test("a clip rectangle ends with the frame and with its canvas", () => {
  assertJson(
    clips(() => {
      drawSetClipRect(1, 2, 3, 4);
      drawFillEx(0, 0, 1, 1, red, 1);
      drawBeginFrame();
      drawFillEx(0, 0, 1, 1, red, 1);
    }),
    [false],
    "unclipped after the new frame",
  );

  assertJson(
    clips(() => {
      drawSetClipRect(1, 2, 3, 4);
      drawFillEx(0, 0, 1, 1, red, 1);
      drawSetCanvasScale(0);
      drawFillEx(0, 0, 1, 1, red, 1);
      drawResetClipping(); // already reset
      drawFillEx(0, 0, 1, 1, red, 1);
    }),
    [true, false],
    "unclipped by the new canvas scale",
  );
});
