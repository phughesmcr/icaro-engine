// Ironwail's hudstyle cvar (LibreQuake's style_ironwail_modern.cfg sets
// hudstyle 2): its registration and values, the view under the modern HUD,
// and the modern HUD's canvas scale (status_bar_alt.ts sbar2CanvasScale).

import { assertEqual } from "../../support/assert.ts";
import { stubWindow } from "../../support/stub_window.ts";
await import("../../../src/render/world_surfaces.ts");
stubWindow({ devicePixelRatio: 1 }); // canvas.ts sizes the virtual screen from it

const { scrCalcRefdef } = await import("../../../src/ui/screen/view_size.ts");

const { scrInit } = await import("../../../src/ui/screen/screen.ts");
import { touchArea } from "../../../src/platform/ports/touch_port.ts";
import { sbarState } from "../../../src/games/quake/status_bar_state.ts";
const sbar = await import("../../../src/games/quake/status_bar.ts");
const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const sbar2 = await import("../../../src/games/quake/status_bar_alt.ts");
const common = await import("../../../src/console/print.ts");
const cmd = await import("../../../src/console/cmd.ts");
const sprintf_ns = await import("../../../src/console/sprintf.ts");
const { cvarFindVar, cvarSet } = await import(
  "../../../src/console/cvar.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const { rRefdef } = await import("../../../src/render/frontend/refdef.ts");
const { vid } = await import("../../../src/platform/vid_state.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.ts";

// scrInit registers the HUD cvars through the GameClient (initScreen)
TC_BindClient();

Deno.test("the status bar defaults to Ironwail's translucent overlay", () => {
  scrInit();
  const cvar = cvarFindVar("scr_sbaralpha");
  if (cvar === null) throw new Error("scr_sbaralpha not registered");
  assertEqual(cvar.defaultString, "0.75", "scr_sbaralpha default");
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    paused: false,
    worldmodel: null,
    time: 0,
  });
  const restoreRefdef = TC_Set(rRefdef, { vrectScale: 1 });
  const old = cvar.string;
  const oldStyle = sbar_common.scr_hudstyle.string;
  try {
    assertEqual(
      cvarFindVar("hudstyle")?.defaultString,
      "2",
      "hudstyle default",
    );
    cvarSet("scr_sbaralpha", "1");
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240, "the modern HUD takes no lines");
    cvarSet("hudstyle", "0");
    cvarSet("scr_sbaralpha", "0.75");
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240, "the view under the bar");
    cvarSet("scr_sbaralpha", "1");
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240 - 48, "scr_sbaralpha 1");
  } finally {
    cvarSet("hudstyle", oldStyle);
    cvarSet("scr_sbaralpha", old);
    restoreRefdef();
    restoreCl();
  }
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
      ] as const
    ) {
      cvarSet("hudstyle", value);
      assertEqual(sbar_common.scrHudStyle(), style, "hudstyle " + value);
      assertEqual(sbar_common.scrModernHud(), modern, "modern at " + value);
    }
  } finally {
    cvarSet("hudstyle", old);
  }
});

Deno.test("LibreQuake's hudstyle line is a known command", () => {
  scrInit();
  cmd.cbufInit();
  cmd.cmdInit();
  const printed: string[] = [];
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
    if (/Unknown command|commands? contain/.test(out)) throw new Error(out);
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
  const restoreRefdef = TC_Set(rRefdef, { vrectScale: 1 });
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
      ] as const
    ) {
      cvarSet("hudstyle", value);
      scrCalcRefdef();
      assertEqual(rRefdef.vrect.height, height, "view at hudstyle " + value);
    }
  } finally {
    touchArea.active = false;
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
    const got = sbar2.sbar2CanvasScale(sbarscale, w, h, auto);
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
    stats: new Int32Array(32),
  });
  cl.stats[0] = 100; // STAT_HEALTH
  const restoreVid = TC_Set(vid, { width: 640, height: 480 });
  const old = sbar_common.scr_hudstyle.string;
  const oldScale = hud_cvars.scr_sbarscale.value;
  const oldLines = sbarState.sbLines;
  const used = (rects: ReturnType<typeof sbar.sbarGetFootprint>) =>
    rects.filter((r) => r.w > 0 && r.h > 0);
  try {
    hud_cvars.scr_sbarscale.value = 0;

    // classic at the automatic 2x scale: 320 x 48 centred at the bottom
    cvarSet("hudstyle", "0");
    sbarState.sbLines = 48;
    let rects = sbar.sbarGetFootprint();
    assertEqual(rects.length, 4, "a fixed array");
    let r = used(rects);
    assertEqual(r.length, 1, "classic rectangles");
    assertEqual(
      [r[0].x, r[0].y, r[0].w, r[0].h].join(),
      "0,384,640,96",
      "classic bar",
    );
    sbarState.sbLines = 0;
    assertEqual(used(sbar.sbarGetFootprint()).length, 0, "viewsize 120");

    // hudstyle 2 on CANVAS_SBAR2 at 640 / 400 = 1.6: the bottom corners and
    // the weapon column
    sbarState.sbLines = 48;
    cvarSet("hudstyle", "2");
    rects = sbar.sbarGetFootprint();
    r = used(rects);
    assertEqual(r.length, 3, "modern rectangles");
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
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
    assertEqual(sbar.sbarGetFootprint(), rects, "the same array each call");

    cvarSet("hudstyle", "1");
    assertEqual(used(sbar.sbarGetFootprint()).length, 4, "the ammo strip");

    // by touch the HUD is at the top, and only the scoreboard is down there
    touchArea.active = true;
    assertEqual(used(sbar.sbarGetFootprint()).length, 0, "the touch HUD");
    cl.stats[0] = 0; // dead
    assertEqual(used(sbar.sbarGetFootprint()).length, 1, "the scoreboard");
  } finally {
    cvarSet("hudstyle", old);
    hud_cvars.scr_sbarscale.value = oldScale;
    sbarState.sbLines = oldLines;
    restoreVid();
    restoreCl();
  }
});
