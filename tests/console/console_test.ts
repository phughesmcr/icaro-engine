// console.ts: the notify lines' top row.
// @ts-nocheck: converted from JavaScript, not typed yet

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const cmd = await import("../../src/console/cmd.ts");
const con = await import("../../src/console/console.ts");
const { conState } = await import("../../src/console/console_state.ts");
const { drawGetVirtualHeight } = await import("../../src/ui/canvas.ts");
globalThis.window = { devicePixelRatio: 1, innerWidth: 412, innerHeight: 891 };
cmd.cbufInit();
cmd.cmdInit();
con.conInit();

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

    // a client program's HUD along the top may reach lower than the buttons
    conState.conHudTop = 80;
    const below = Math.ceil(80 * drawGetVirtualHeight() / 891);
    if (firstNotifyRow() !== below) throw new Error("not below the HUD");
    conState.conHudTop = 0;

    // touchDisable passes 0: back to the top
    con.conSetNotifyTop(0);
    if (firstNotifyRow() !== 0) throw new Error("offset not cleared");
  } finally {
    con.conSetNotifyTop(0);
  }
});
