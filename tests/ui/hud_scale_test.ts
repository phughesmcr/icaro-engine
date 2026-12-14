// Tests for the Ironwail HUD scale cvars (scr_sbarscale, scr_conscale):
// canvas.ts canvas scales and the status bar lines scrCalcRefdef leaves
// for the status bar.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
await import("../../src/render/world_surfaces.ts");
globalThis.window = { devicePixelRatio: 1 }; // canvas.ts sizes the virtual screen from it

const {
  drawBeginFrame,
  drawGetCanvasScale,
  drawGetUIScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} = await import("../../src/ui/canvas.ts");

const { drawFill } = await import("../../src/ui/primitives.ts");
const { scrCalcRefdef } = await import("../../src/ui/screen/view_size.ts");
const sbar_common = await import(
  "../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../src/games/shared/hud_cvars.ts");
const hud = await import("../../src/games/quake/status_hud.ts");
const { cl } = await import("../../src/client/session.ts");
const { rRefdef } = await import("../../src/render/frontend/refresh.ts");
import { TC_BindClient, TC_Set } from "../support/client_bind.ts";

// scrCalcRefdef asks the GameClient for the status bar lines
TC_BindClient();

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

Deno.test("SCR_CalcRefdef leaves room for the scaled status bar", () => {
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    paused: 0,
    worldmodel: null,
    time: 0,
  });
  const restoreRefdef = TC_Set(rRefdef, { vrectScale: 1 });

  const saved = hud_cvars.scr_sbarscale.value;
  const savedAlpha = sbar_common.scr_sbaralpha.value;
  try {
    sbar_common.scr_sbaralpha.value = 1; // an opaque bar takes lines from the view
    // viewsize 100: a 48-line status bar, in 2x UI units
    for (
      const [value, height] of [[0, 240 - 48], [1, 240 - 24], [1.5, 240 - 36], [
        2,
        240 - 48,
      ], [4, 240 - 48]]
    ) {
      hud_cvars.scr_sbarscale.value = value;
      scrCalcRefdef();
      assertEqual(
        rRefdef.vrect.height,
        height,
        "view height at scr_sbarscale " + value,
      );
    }

    // A translucent status bar or the intermission takes no lines at any scale
    hud_cvars.scr_sbarscale.value = 1;
    sbar_common.scr_sbaralpha.value = 0.5;
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240, "translucent status bar");
    sbar_common.scr_sbaralpha.value = 1;

    cl.intermission = 1;
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240, "intermission");
  } finally {
    hud_cvars.scr_sbarscale.value = saved;
    sbar_common.scr_sbaralpha.value = savedAlpha;
    restoreRefdef();
    restoreCl();
  }
});

// sbarDraw's drawTileClear calls. On the 320x240 virtual screen: the bar is
// 320 * scr_sbarscale physical pixels of 640 wide.
Deno.test("Sbar_Draw tiles beside a status bar narrower than the screen", () => {
  const restoreCl = TC_Set(cl, { intermission: 0, gametype: 0 });
  const savedScale = hud_cvars.scr_sbarscale.value;
  const savedAlpha = sbar_common.scr_sbaralpha.value;
  const savedStyle = sbar_common.scr_hudstyle.value;
  const strips = (size = 100) => {
    const lines = hud.scrHudLines(size, 2);
    const n = hud.scrSbarStrips();
    return `${lines}:${Array.from(hud.sbarStrips.subarray(0, n * 2))}`;
  };
  try {
    sbar_common.scr_hudstyle.value = 0;
    sbar_common.scr_sbaralpha.value = 1;
    hud_cvars.scr_sbarscale.value = 1; // 160 of 320 virtual pixels
    assertEqual(strips(100), "24:0,80,240,80", "viewsize 100");
    assertEqual(strips(110), "12:0,80,240,80", "viewsize 110");
    assertEqual(strips(120), "0:", "viewsize 120");

    cl.gametype = 1; // deathmatch: the bar is on the left
    assertEqual(strips(), "24:160,160", "deathmatch");
    cl.gametype = 0;

    cl.intermission = 1;
    assertEqual(strips(), "24:", "intermission");
    cl.intermission = 0;

    hud_cvars.scr_sbarscale.value = 0; // the bar is as wide as the screen
    assertEqual(strips(), "48:", "full-width bar");
    hud_cvars.scr_sbarscale.value = 1;

    // the view is under the bar
    for (const alpha of [0.75, 0]) {
      sbar_common.scr_sbaralpha.value = alpha;
      assertEqual(strips(), "0:", "scr_sbaralpha " + alpha);
    }
    sbar_common.scr_sbaralpha.value = 1;
    sbar_common.scr_hudstyle.value = 1;
    assertEqual(strips(), "0:", "modern HUD");
  } finally {
    hud_cvars.scr_sbarscale.value = savedScale;
    sbar_common.scr_sbaralpha.value = savedAlpha;
    sbar_common.scr_hudstyle.value = savedStyle;
    restoreCl();
  }
});
