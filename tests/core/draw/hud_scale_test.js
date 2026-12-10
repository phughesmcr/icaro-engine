// Tests for the Ironwail HUD scale cvars (scr_sbarscale, scr_conscale):
// gl_draw.ts canvas scales and the status bar lines SCR_CalcRefdef leaves
// for the status bar.

import { assertEqual } from "../../support/assert.js";
await import("../../../src/render/gl_rsurf.ts");
globalThis.window = { devicePixelRatio: 1 }; // gl_draw.ts sizes the virtual screen from it

const draw = await import("../../../src/core/draw/gl_draw.ts");
const scr = await import("../../../src/core/draw/gl_screen.ts");
const sbar_common = await import("../../../src/games/quake/sbar_common.ts");
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const hud = await import("../../../src/games/quake/gl_screen_hud.ts");
const { cl } = await import("../../../src/core/client/client.ts");
const { r_refdef } = await import("../../../src/core/draw/render.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.js";

// SCR_CalcRefdef asks the GameClient for the status bar lines
TC_BindClient();

// gl_draw's default video size is 640x480: the automatic UI scale is
// floor( 480 / 240 ) = 2, a 320x240 virtual screen.

Deno.test("Draw_GetCanvasScale clamps like Ironwail and 0 keeps the automatic scale", () => {
  assertEqual(draw.Draw_GetUIScale(), 2, "automatic UI scale");
  assertEqual(draw.Draw_GetCanvasScale(0), 2, "scale 0 is automatic");
  assertEqual(draw.Draw_GetCanvasScale(-1), 2, "negative is automatic");
  assertEqual(draw.Draw_GetCanvasScale(0.5), 1, "clamped up to 1");
  assertEqual(draw.Draw_GetCanvasScale(1.5), 1.5, "fractional scales kept");
  assertEqual(draw.Draw_GetCanvasScale(5), 2, "clamped to width / 320");
});

Deno.test("Draw_SetCanvasScale sizes the virtual screen and the overlay transform", () => {
  const transforms = [];
  const ctx = {
    setTransform: (a) => transforms.push(a),
    clearRect: () => {},
    drawImage: () => {},
    fillText: () => {},
    fillRect: () => {},
  };
  try {
    draw.Draw_Init({ width: 640, height: 480, getContext: () => ctx });
  } catch {
    // no WAD in tests; only the overlay context matters here
  }

  try {
    if (draw.Draw_GetOverlayCanvas() === null) {
      throw new Error("test setup: Draw_Init set no overlay");
    }
    transforms.length = 0;
    draw.Draw_SetCanvasScale(1);
    assertEqual(draw.Draw_GetVirtualWidth(), 640, "scale 1 width");
    assertEqual(draw.Draw_GetVirtualHeight(), 480, "scale 1 height");
    assertEqual(draw.Draw_GetUIScale(), 2, "the UI scale is unchanged");

    draw.Draw_SetCanvasScale(1.5);
    assertEqual(
      draw.Draw_GetVirtualWidth(),
      Math.ceil(640 / 1.5),
      "scale 1.5 width",
    );

    draw.Draw_SetCanvasScale(0);
    assertEqual(draw.Draw_GetVirtualWidth(), 320, "reset width");
    assertEqual(transforms.join(","), "1,1.5,2", "overlay transforms");

    // Draw_BeginFrame drops a canvas scale left set
    draw.Draw_SetCanvasScale(1);
    draw.Draw_BeginFrame();
    assertEqual(
      draw.Draw_GetVirtualWidth(),
      320,
      "BeginFrame resets the canvas",
    );
  } finally {
    draw.Draw_SetCanvasScale(0);
  }
});

Deno.test("SCR_CalcRefdef leaves room for the scaled status bar", () => {
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    paused: 0,
    worldmodel: null,
    time: 0,
  });
  const restoreRefdef = TC_Set(r_refdef, { vrectScale: 1 });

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
      scr.SCR_CalcRefdef();
      assertEqual(
        r_refdef.vrect.height,
        height,
        "view height at scr_sbarscale " + value,
      );
    }

    // A translucent status bar or the intermission takes no lines at any scale
    hud_cvars.scr_sbarscale.value = 1;
    sbar_common.scr_sbaralpha.value = 0.5;
    scr.SCR_CalcRefdef();
    assertEqual(r_refdef.vrect.height, 240, "translucent status bar");
    sbar_common.scr_sbaralpha.value = 1;

    cl.intermission = 1;
    scr.SCR_CalcRefdef();
    assertEqual(r_refdef.vrect.height, 240, "intermission");
  } finally {
    hud_cvars.scr_sbarscale.value = saved;
    sbar_common.scr_sbaralpha.value = savedAlpha;
    restoreRefdef();
    restoreCl();
  }
});

// Sbar_Draw's Draw_TileClear calls. On the 320x240 virtual screen: the bar is
// 320 * scr_sbarscale physical pixels of 640 wide.
Deno.test("Sbar_Draw tiles beside a status bar narrower than the screen", () => {
  const restoreCl = TC_Set(cl, { intermission: 0, gametype: 0 });
  const savedScale = hud_cvars.scr_sbarscale.value;
  const savedAlpha = sbar_common.scr_sbaralpha.value;
  const savedStyle = sbar_common.scr_hudstyle.value;
  const strips = (size = 100) => {
    const lines = hud.SCR_HudLines(size, 2);
    const n = hud.SCR_SbarStrips();
    return `${lines}:${Array.from(hud.sbar_strips.subarray(0, n * 2))}`;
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
