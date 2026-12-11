// gl_draw.ts: fills and the console notify lines.

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const draw = await import("../../../src/core/draw/gl_draw.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const con = await import("../../../src/core/console/console.ts");
const { drawGetVirtualHeight } = await import(
  "../../../src/core/draw/gl_draw.ts"
);
globalThis.window = { devicePixelRatio: 1, innerWidth: 412, innerHeight: 891 };
cmd.cbufInit();
cmd.cmdInit();
con.conInit();

// drawFill caches one colour string per palette index. The palette is
// rewritten in place (gamma shifts), so the cache must follow its values.
Deno.test("Draw_Fill sets the palette colour and follows in-place palette changes", () => {
  const styles = [];
  const ctx = {
    set fillStyle(v) {
      styles.push(v);
    },
    fillRect() {},
    setTransform() {},
    clearRect() {},
    getContext() {
      return this;
    },
  };
  try {
    draw.drawInit({ width: 640, height: 480, getContext: () => ctx });
  } catch { /* no WAD here: the context is set before the pics load */ }

  const pal = new Uint8Array(768);
  pal.set([10, 20, 30], 5 * 3);
  pal.set([255, 0, 1], 255 * 3);
  draw.drawSetExternals({ hostBasepal: pal });

  draw.drawFill(0, 0, 1, 1, 5);
  draw.drawFill(0, 0, 1, 1, 5);
  draw.drawFill(0, 0, 1, 1, 255);
  pal.set([11, 21, 31], 5 * 3); // vidShiftPalette rewrites in place
  draw.drawFill(0, 0, 1, 1, 5);
  draw.drawFill(0, 0, 1, 1, 256); // out of range

  const expected = [
    "rgb(10,20,30)",
    "rgb(10,20,30)",
    "rgb(255,0,1)",
    "rgb(11,21,31)",
    "#ffffff",
  ];
  if (JSON.stringify(styles) !== JSON.stringify(expected)) {
    throw new Error("fillStyle sequence " + JSON.stringify(styles));
  }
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

// r_draw2d 1: the drawing goes to the 2D command list instead of the overlay
Deno.test("r_draw2d 1 appends fills, fades and clips to the command list", async () => {
  const { d2dList } = await import("../../../src/core/draw/draw2d.ts");
  const pal = new Uint8Array(768);
  pal.set([10, 20, 30], 5 * 3);
  draw.drawSetExternals({ hostBasepal: pal });
  const { vidState } = await import("../../../src/platform/vid_state.ts");
  const renderer = vidState.renderer;
  vidState.renderer = {}; // only its presence is read
  try {
    draw.drawBeginFrame();
    const scale = draw.drawGetUIScale();
    draw.drawFill(2, 3, 4, 5, 5);
    assertGpuFill(d2dList, 0, [2 * scale, 3 * scale], [10, 20, 30, 255]);

    draw.drawSetAlpha(0.5);
    draw.drawFill(0, 0, 1, 1, 5);
    draw.drawSetAlpha(1);
    if (d2dList.color[16 + 3] !== 128) {
      throw new Error("alpha byte " + d2dList.color[16 + 3]);
    }

    draw.drawSetClipRect(0, 0, 10, 10);
    draw.drawFill(0, 0, 1, 1, 5);
    draw.drawResetClipping();
    draw.drawFill(0, 0, 1, 1, 5);
    if (d2dList.batchCount !== 3) {
      throw new Error("batches " + d2dList.batchCount);
    }

    draw.drawFadeScreen();
    if (d2dList.color[(d2dList.quads - 1) * 16 + 3] !== 204) {
      throw new Error("fade alpha");
    }

    // a new frame starts the list over
    draw.drawBeginFrame();
    if (d2dList.quads !== 0) throw new Error("not emptied");
  } finally {
    vidState.renderer = renderer;
    draw.drawBeginFrame(); // back to the overlay for the rest of the file
  }
});

// The pass draws at the buffer's size, so a render scale below 1 (or no
// renderer) keeps 2D on the overlay, which stays full size
Deno.test("2D stays on the overlay with no renderer, below render scale 1 and with r_draw2d 0", async () => {
  const { d2dList } = await import("../../../src/core/draw/draw2d.ts");
  const { vidState } = await import("../../../src/platform/vid_state.ts");
  const renderer = vidState.renderer;
  const renderScale = vidState.vidRenderScale;
  const quadsAfterFill = (setup) => {
    setup();
    draw.drawBeginFrame();
    draw.drawFill(0, 0, 4, 4, 0);
    return d2dList.quads;
  };
  try {
    vidState.renderer = {};
    vidState.vidRenderScale = 1;
    if (quadsAfterFill(() => {}) !== 1) throw new Error("not on the list");
    if (quadsAfterFill(() => (vidState.vidRenderScale = 0.5)) !== 0) {
      throw new Error("render scale 0.5 drew on the list");
    }
    if (quadsAfterFill(() => (vidState.vidRenderScale = 1.5)) !== 1) {
      throw new Error("render scale 1.5 left the list");
    }
    draw.r_draw2d.value = 0;
    if (quadsAfterFill(() => {}) !== 0) throw new Error("r_draw2d 0");
    draw.r_draw2d.value = 1;
    if (quadsAfterFill(() => (vidState.renderer = null)) !== 0) {
      throw new Error("no renderer drew on the list");
    }
  } finally {
    draw.r_draw2d.value = 1;
    vidState.renderer = renderer;
    vidState.vidRenderScale = renderScale;
    draw.drawBeginFrame();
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
