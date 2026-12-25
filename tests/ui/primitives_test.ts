// primitives.ts: fills, fades and the CSQC fill, against the 2D command list.

import type { D2DList } from "../../src/ui/draw2d.ts";
import { assertJson } from "../support/assert.ts";
import { drawn, red } from "../support/csqc_draw.ts";

const {
  drawBeginFrame,
  drawGetAlpha,
  drawGetUIScale,
  drawResetClipping,
  drawSetAlpha,
  drawSetClipRect,
  drawSetExternals,
} = await import("../../src/ui/canvas.ts");
const { drawFadeScreen, drawFill, drawFillEx } = await import(
  "../../src/ui/primitives.ts"
);

// drawFill reads the palette when it draws, and the palette is rewritten in
// place (gamma shifts), so a fill follows the values it has now.
Deno.test("Draw_Fill uses the palette colour and follows in-place palette changes", async () => {
  const { d2dList } = await import("../../src/ui/draw2d.ts");
  const pal = new Uint8Array(768);
  pal.set([10, 20, 30], 5 * 3);
  pal.set([255, 0, 1], 255 * 3);
  drawSetExternals({ hostBasepal: pal });

  drawBeginFrame();
  drawFill(0, 0, 1, 1, 5);
  drawFill(0, 0, 1, 1, 255);
  pal.set([11, 21, 31], 5 * 3); // vidShiftPalette rewrites in place
  drawFill(0, 0, 1, 1, 5);
  drawFill(0, 0, 1, 1, 256); // out of range

  const colors = [];
  for (let q = 0; q < d2dList.quads; q++) {
    colors.push(Array.from(d2dList.color.subarray(q * 16, q * 16 + 4)));
  }
  const expected = [
    [10, 20, 30, 255],
    [255, 0, 1, 255],
    [11, 21, 31, 255],
    [255, 255, 255, 255],
  ];
  if (JSON.stringify(colors) !== JSON.stringify(expected)) {
    throw new Error("fill colours " + JSON.stringify(colors));
  }
  drawBeginFrame();
});

// The HUD, menus and console draw into the 2D command list
Deno.test("fills, fades and clips go to the command list", async () => {
  const { d2dList } = await import("../../src/ui/draw2d.ts");
  const pal = new Uint8Array(768);
  pal.set([10, 20, 30], 5 * 3);
  drawSetExternals({ hostBasepal: pal });
  try {
    drawBeginFrame();
    const scale = drawGetUIScale();
    drawFill(2, 3, 4, 5, 5);
    assertGpuFill(d2dList, 0, [2 * scale, 3 * scale], [10, 20, 30, 255]);

    drawSetAlpha(0.5);
    drawFill(0, 0, 1, 1, 5);
    drawSetAlpha(1);
    if (d2dList.color[16 + 3] !== 128) {
      throw new Error("alpha byte " + d2dList.color[16 + 3]);
    }

    drawSetClipRect(0, 0, 10, 10);
    drawFill(0, 0, 1, 1, 5);
    drawResetClipping();
    drawFill(0, 0, 1, 1, 5);
    if (d2dList.batchCount !== 3) {
      throw new Error("batches " + d2dList.batchCount);
    }

    drawFadeScreen();
    if (d2dList.color[(d2dList.quads - 1) * 16 + 3] !== 204) {
      throw new Error("fade alpha");
    }

    // a new frame starts the list over
    drawBeginFrame();
    if (d2dList.quads !== 0) throw new Error("not emptied");
  } finally {
    drawBeginFrame();
  }
});

function assertGpuFill(
  list: D2DList,
  quad: number,
  [x, y]: [x: number, y: number],
  rgba: number[],
): void {
  if (list.pos[quad * 8] !== x || list.pos[quad * 8 + 1] !== y) {
    throw new Error(
      "fill at " + list.pos[quad * 8] + "," + list.pos[quad * 8 + 1],
    );
  }
  const got = Array.from(list.color.subarray(quad * 16, quad * 16 + 4));
  if (got.join() !== rgba.join()) throw new Error("colour " + got);
}

Deno.test("Draw_FillEx fills in a colour with alpha", () => {
  const [fill] = drawn(() => drawFillEx(1, 2, 3, 4, [0.5, 2, -1], 0.25));
  assertJson(fill.box, [1, 2, 3, 4], "box");
  assertJson(fill.rgba, [128, 255, 0, 64], "colour and alpha as bytes");
  assertJson(
    drawn(() => drawFillEx(0, 0, 1, 1, red, 0)),
    [],
    "alpha 0",
  );
  assertJson(drawGetAlpha(), 1, "alpha put back");
});
