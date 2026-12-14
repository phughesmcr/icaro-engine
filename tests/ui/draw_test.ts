// canvas.ts and primitives.ts: fills, clips and the console notify lines.
// @ts-nocheck: converted from JavaScript, not typed yet

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const {
  drawBeginFrame,
  drawGetUIScale,
  drawResetClipping,
  drawSetAlpha,
  drawSetClipRect,
  drawSetExternals,
} = await import("../../src/ui/canvas.ts");
const { drawFadeScreen, drawFill } = await import("../../src/ui/primitives.ts");
const cmd = await import("../../src/console/cmd.ts");
const con = await import("../../src/console/console.ts");
const { drawGetVirtualHeight } = await import("../../src/ui/canvas.ts");
globalThis.window = { devicePixelRatio: 1, innerWidth: 412, innerHeight: 891 };
cmd.cbufInit();
cmd.cmdInit();
con.conInit();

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

// Tests for conSetNotifyTop: the notify lines start below the touch controls'
// top buttons (a deviation from the C, which draws them from row 0)
const realtime = 1;

let top = -1;

con.conSetExternals({
  drawCharacter: (_x, y) => {
    if (top < 0 || y < top) top = y;
  },
  drawGetVirtualHeight,
  getRealtime: () => realtime,
});

function firstNotifyRow() {
  top = -1;
  con.conDrawNotify();
  return top;
}

Deno.test("notify lines start at row 0 with no offset, as in the C", () => {
  try {
    con.conSetNotifyTop(0);
    con.conPrintf("You got the shells\n");
    const row = firstNotifyRow();
    if (row !== 0) throw new Error(`expected row 0, got ${row}`);
  } finally {
    con.conSetNotifyTop(0);
  }
});

Deno.test("Con_SetNotifyTop moves the notify lines below the buttons", () => {
  try {
    con.conPrintf("You got the nails\n");
    con.conSetNotifyTop(56);
    const expected = Math.ceil(56 * drawGetVirtualHeight() / 891);
    const row = firstNotifyRow();
    if (expected <= 0 || row !== expected) {
      throw new Error(`expected row ${expected}, got ${row}`);
    }

    // touchDisable passes 0: back to the top
    con.conSetNotifyTop(0);
    if (firstNotifyRow() !== 0) throw new Error("offset not cleared");
  } finally {
    con.conSetNotifyTop(0);
  }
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

function assertGpuFill(list, quad, [x, y], rgba) {
  if (list.pos[quad * 8] !== x || list.pos[quad * 8 + 1] !== y) {
    throw new Error(
      "fill at " + list.pos[quad * 8] + "," + list.pos[quad * 8 + 1],
    );
  }
  const got = Array.from(list.color.subarray(quad * 16, quad * 16 + 4));
  if (got.join() !== rgba.join()) throw new Error("colour " + got);
}
