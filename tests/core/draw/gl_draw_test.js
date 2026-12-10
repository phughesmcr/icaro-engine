// gl_draw.ts: fills and the console notify lines.

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const draw = await import("../../../src/core/draw/gl_draw.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const con = await import("../../../src/core/console/console.ts");
const { Draw_GetVirtualHeight } = await import(
  "../../../src/core/draw/gl_draw.ts"
);
globalThis.window = { devicePixelRatio: 1, innerWidth: 412, innerHeight: 891 };
cmd.Cbuf_Init();
cmd.Cmd_Init();
con.Con_Init();

// Draw_Fill caches one colour string per palette index. The palette is
// rewritten in place (gamma shifts), so the cache must follow its values.
Deno.test("Draw_Fill sets the palette colour and follows in-place palette changes", () => {
  const styles = [];
  const ctx = {
    set fillStyle(v) {
      styles.push(v);
    },
    fillRect() {},
    getContext() {
      return this;
    },
  };
  try {
    draw.Draw_Init({ width: 640, height: 480, getContext: () => ctx });
  } catch { /* no WAD here: the context is set before the pics load */ }

  const pal = new Uint8Array(768);
  pal.set([10, 20, 30], 5 * 3);
  pal.set([255, 0, 1], 255 * 3);
  draw.Draw_SetExternals({ host_basepal: pal });

  draw.Draw_Fill(0, 0, 1, 1, 5);
  draw.Draw_Fill(0, 0, 1, 1, 5);
  draw.Draw_Fill(0, 0, 1, 1, 255);
  pal.set([11, 21, 31], 5 * 3); // VID_ShiftPalette rewrites in place
  draw.Draw_Fill(0, 0, 1, 1, 5);
  draw.Draw_Fill(0, 0, 1, 1, 256); // out of range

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

// Tests for Con_SetNotifyTop: the notify lines start below the touch controls'
// top buttons (a deviation from the C, which draws them from row 0)
const realtime = 1;

let top = -1;

con.Con_SetExternals({
  Draw_Character: (_x, y) => {
    if (top < 0 || y < top) top = y;
  },
  Draw_GetVirtualHeight,
  getRealtime: () => realtime,
});

function firstNotifyRow() {
  top = -1;
  con.Con_DrawNotify();
  return top;
}

Deno.test("notify lines start at row 0 with no offset, as in the C", () => {
  try {
    con.Con_SetNotifyTop(0);
    con.Con_Printf("You got the shells\n");
    const row = firstNotifyRow();
    if (row !== 0) throw new Error(`expected row 0, got ${row}`);
  } finally {
    con.Con_SetNotifyTop(0);
  }
});

Deno.test("Con_SetNotifyTop moves the notify lines below the buttons", () => {
  try {
    con.Con_Printf("You got the nails\n");
    con.Con_SetNotifyTop(56);
    const expected = Math.ceil(56 * Draw_GetVirtualHeight() / 891);
    const row = firstNotifyRow();
    if (expected <= 0 || row !== expected) {
      throw new Error(`expected row ${expected}, got ${row}`);
    }

    // Touch_Disable passes 0: back to the top
    con.Con_SetNotifyTop(0);
    if (firstNotifyRow() !== 0) throw new Error("offset not cleared");
  } finally {
    con.Con_SetNotifyTop(0);
  }
});
