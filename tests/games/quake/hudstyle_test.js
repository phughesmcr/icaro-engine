// Ironwail's hudstyle cvar (LibreQuake's style_ironwail_modern.cfg sets
// hudstyle 2): its registration and values, the view under the modern HUD,
// and the modern HUD's canvas scale (sbar2.ts Sbar2_CanvasScale).

import { assertEqual } from "../../support/assert.js";
await import("../../../src/render/gl_rsurf.ts");
globalThis.window = { devicePixelRatio: 1 }; // gl_draw.ts sizes the virtual screen from it

const scr = await import("../../../src/core/draw/gl_screen.ts");
import { sbar_state } from "../../../src/games/quake/sbar_state.ts";
const sbar = await import("../../../src/games/quake/sbar.ts");
const sbar_common = await import("../../../src/games/quake/sbar_common.ts");
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const sbar2 = await import("../../../src/games/quake/sbar2.ts");
const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const sprintf_ns = await import("../../../src/core/console/sprintf.ts");
const { cvarFindVar, cvarSet } = await import(
  "../../../src/core/console/cvar.ts"
);
const { cl } = await import("../../../src/core/client/client.ts");
const { r_refdef } = await import("../../../src/core/draw/render.ts");
const { vid } = await import("../../../src/platform/vid_state.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.js";

// SCR_Init registers the HUD cvars through the GameClient (initScreen)
TC_BindClient();

Deno.test("the status bar defaults to Ironwail's translucent overlay", () => {
  scr.SCR_Init();
  const cvar = cvarFindVar("scr_sbaralpha");
  if (cvar === null) throw new Error("scr_sbaralpha not registered");
  assertEqual(cvar.defaultString, "0.75", "scr_sbaralpha default");
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    paused: false,
    worldmodel: null,
    time: 0,
  });
  const restoreRefdef = TC_Set(r_refdef, { vrectScale: 1 });
  const old = cvar.string;
  try {
    cvarSet("scr_sbaralpha", "0.75");
    scr.SCR_CalcRefdef();
    assertEqual(r_refdef.vrect.height, 240, "the view under the bar");
    cvarSet("scr_sbaralpha", "1");
    scr.SCR_CalcRefdef();
    assertEqual(r_refdef.vrect.height, 240 - 48, "scr_sbaralpha 1");
  } finally {
    cvarSet("scr_sbaralpha", old);
    restoreRefdef();
    restoreCl();
  }
});

Deno.test("SCR_Init registers hudstyle, archived, defaulting to classic", () => {
  scr.SCR_Init();
  const cvar = cvarFindVar("hudstyle");
  if (cvar === null) throw new Error("hudstyle not registered");
  assertEqual(cvar, sbar_common.scr_hudstyle, "the sbar_common.ts cvar");
  // Deviation: Ironwail defaults to 2 (modern, side ammo); Icaro keeps the
  // classic status bar unless a config asks for another
  assertEqual(cvar.defaultString, "0", "default");
  assertEqual(cvar.archive, true, "archive");
});

Deno.test("hudstyle values clamp like Ironwail's 0..3", () => {
  const old = sbar_common.scr_hudstyle.string;
  try {
    for (
      const [value, style, modern] of [
        ["0", sbar_common.HUD_CLASSIC, false],
        ["1", sbar_common.HUD_MODERN_CENTERAMMO, true],
        ["2", sbar_common.HUD_MODERN_SIDEAMMO, true],
        ["3", sbar_common.HUD_QUAKEWORLD, false],
        ["2.7", sbar_common.HUD_MODERN_SIDEAMMO, true],
        ["9", sbar_common.HUD_QUAKEWORLD, false],
        ["-1", sbar_common.HUD_CLASSIC, false],
        ["junk", sbar_common.HUD_CLASSIC, false],
      ]
    ) {
      cvarSet("hudstyle", value);
      assertEqual(sbar_common.SCR_HudStyle(), style, "hudstyle " + value);
      assertEqual(sbar_common.SCR_ModernHud(), modern, "modern at " + value);
    }
  } finally {
    cvarSet("hudstyle", old);
  }
});

Deno.test("LibreQuake's hudstyle line is a known command", () => {
  scr.SCR_Init();
  cmd.cbufInit();
  cmd.cmdInit();
  const printed = [];
  common.conSetPrintFunctions(
    (fmt, ...args) =>
      printed.push(
        args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
      ),
    () => {},
  );
  const old = sbar_common.scr_hudstyle.string;
  try {
    cmd.cbufAddText("hudstyle 2\n");
    cmd.cbufExecute();
    const out = printed.join("");
    if (out.includes("Unknown command")) throw new Error(out);
    assertEqual(sbar_common.scr_hudstyle.value, 2, "hudstyle set");
  } finally {
    cvarSet("hudstyle", old);
    common.conSetPrintFunctions(null, null);
  }
});

Deno.test("the modern HUD takes no lines from the view", () => {
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    paused: false,
    worldmodel: null,
    time: 0,
  });
  const restoreRefdef = TC_Set(r_refdef, { vrectScale: 1 });
  const old = sbar_common.scr_hudstyle.string;
  const oldScale = hud_cvars.scr_sbarscale.value;
  const oldAlpha = sbar_common.scr_sbaralpha.value;
  try {
    hud_cvars.scr_sbarscale.value = 0;
    sbar_common.scr_sbaralpha.value = 1; // an opaque classic bar
    // 640x480 at the automatic 2x UI scale: a 320x240 virtual screen, the
    // classic bar 48 lines of it at viewsize 100
    for (
      const [value, height] of [
        ["0", 240 - 48],
        ["1", 240],
        ["2", 240],
        ["3", 240 - 48], // QuakeWorld isn't ported: drawn classic
      ]
    ) {
      cvarSet("hudstyle", value);
      scr.SCR_CalcRefdef();
      assertEqual(r_refdef.vrect.height, height, "view at hudstyle " + value);
    }
  } finally {
    cvarSet("hudstyle", old);
    hud_cvars.scr_sbarscale.value = oldScale;
    sbar_common.scr_sbaralpha.value = oldAlpha;
    restoreRefdef();
    restoreCl();
  }
});

Deno.test("Sbar2_CanvasScale: CLAMP (1, scr_sbarscale, min (w / 400, h / 225))", () => {
  for (
    const [sbarscale, w, h, auto, expected] of [
      [2, 1920, 1080, 4, 2],
      [8, 1920, 1080, 4, 4.8], // 1080 / 225
      [8, 1600, 1200, 4, 4], // 1600 / 400
      [0.5, 1920, 1080, 4, 1],
      [0, 1920, 1080, 4, 4], // Icaro's automatic scale
      [0, 640, 480, 2, 1.6], // 640 / 400
      [0.5, 640, 480, 2, 1], // never under 1...
      [0, 320, 200, 1, 0.8], // ...unless the screen is (CLAMP tests max last)
    ]
  ) {
    const got = sbar2.Sbar2_CanvasScale(sbarscale, w, h, auto);
    if (Math.abs(got - expected) > 1e-9) {
      throw new Error(
        `scr_sbarscale ${sbarscale} at ${w}x${h}: expected ${expected}, got ${got}`,
      );
    }
  }
});

Deno.test("Sbar_GetFootprint gives the HUD's area in CSS pixels", () => {
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    gametype: 0,
    items: 0,
    stats: new Array(32).fill(0),
  });
  cl.stats[0] = 100; // STAT_HEALTH
  const restoreVid = TC_Set(vid, { width: 640, height: 480 });
  const old = sbar_common.scr_hudstyle.string;
  const oldScale = hud_cvars.scr_sbarscale.value;
  const oldLines = sbar_state.sb_lines;
  const used = (rects) => rects.filter((r) => r.w > 0 && r.h > 0);
  try {
    hud_cvars.scr_sbarscale.value = 0;

    // classic at the automatic 2x scale: 320 x 48 centred at the bottom
    cvarSet("hudstyle", "0");
    sbar_state.sb_lines = 48;
    let rects = sbar.Sbar_GetFootprint();
    assertEqual(rects.length, 4, "a fixed array");
    let r = used(rects);
    assertEqual(r.length, 1, "classic rectangles");
    assertEqual(
      [r[0].x, r[0].y, r[0].w, r[0].h].join(),
      "0,384,640,96",
      "classic bar",
    );
    sbar_state.sb_lines = 0;
    assertEqual(used(sbar.Sbar_GetFootprint()).length, 0, "viewsize 120");

    // hudstyle 2 on CANVAS_SBAR2 at 640 / 400 = 1.6: the bottom corners and
    // the weapon column
    sbar_state.sb_lines = 48;
    cvarSet("hudstyle", "2");
    rects = sbar.Sbar_GetFootprint();
    r = used(rects);
    assertEqual(r.length, 3, "modern rectangles");
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    // left: x 16, y 300 - 10 - 48, 104 x 48 canvas pixels
    if (
      !near(r[0].x, 16 * 1.6) || !near(r[0].y, 242 * 1.6) ||
      !near(r[0].w, 104 * 1.6) || !near(r[0].h, 48 * 1.6)
    ) {
      throw new Error("left corner: " + JSON.stringify(r[0]));
    }
    if (!near(r[1].x + r[1].w, 640 - 16 * 1.6)) {
      throw new Error("right corner: " + JSON.stringify(r[1]));
    }
    if (!near(r[2].x + r[2].w, 640)) {
      throw new Error("weapon column: " + JSON.stringify(r[2]));
    }
    assertEqual(sbar.Sbar_GetFootprint(), rects, "the same array each call");

    cvarSet("hudstyle", "1");
    assertEqual(used(sbar.Sbar_GetFootprint()).length, 4, "the ammo strip");
  } finally {
    cvarSet("hudstyle", old);
    hud_cvars.scr_sbarscale.value = oldScale;
    sbar_state.sb_lines = oldLines;
    restoreVid();
    restoreCl();
  }
});
